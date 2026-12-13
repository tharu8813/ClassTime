import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

// These bindings exist only in the local Vitest/Miniflare configuration.
const local = env as unknown as {
  BACKUP_REHEARSAL_SOURCE: R2Bucket;
  BACKUP_REHEARSAL_TARGET: R2Bucket;
};
type RegistryRow = { key: string; size: number; sha256: string };
type BackupEntry = RegistryRow & {
  bytes: ArrayBuffer;
  httpMetadata: R2HTTPMetadata;
  customMetadata: Record<string, string>;
};
// Copy fixture bytes into a non-shared buffer for R2 and Web Crypto.
function ownedBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}
async function hash(bytes: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    b => b.toString(16).padStart(2, '0')).join('');
}
async function keys(bucket: R2Bucket, prefix: string): Promise<string[]> {
  let cursor: string | undefined;
  const seen = new Set<string>();
  const result: string[] = [];
  do {
    const page = await bucket.list({ prefix, limit: 1, cursor });
    for (const object of page.objects) {
      if (seen.has(object.key)) throw new Error('Duplicate listed key');
      seen.add(object.key);
      result.push(object.key);
    }
    if (!page.truncated) return result.sort();
    if (!page.cursor || page.cursor === cursor) throw new Error('Invalid list cursor');
    cursor = page.cursor;
  } while (true);
}
async function capture(bucket: R2Bucket, prefix: string, registry: RegistryRow[]): Promise<BackupEntry[]> {
  const expected = new Map(registry.map(row => [row.key, row]));
  if (expected.size !== registry.length) throw new Error('Duplicate registry key');
  const listed = await keys(bucket, prefix);
  if (listed.length !== expected.size || listed.some(key => !expected.has(key))) {
    throw new Error('Registry and object key set mismatch');
  }
  const entries: BackupEntry[] = [];
  for (const key of listed) {
    const row = expected.get(key)!;
    const object = await bucket.get(key);
    if (!object) throw new Error('Missing object');
    const bytes = await object.arrayBuffer();
    if (object.size !== row.size || bytes.byteLength !== row.size || await hash(bytes) !== row.sha256) {
      throw new Error('Object integrity mismatch');
    }
    entries.push({ ...row, bytes, httpMetadata: object.httpMetadata ?? {}, customMetadata: object.customMetadata ?? {} });
  }
  return entries;
}
async function restore(bucket: R2Bucket, prefix: string, entries: BackupEntry[]): Promise<void> {
  const unique = new Set<string>();
  // Check all backup bytes and duplicate/out-of-scope keys before writes.
  for (const entry of entries) {
    if (!entry.key.startsWith(prefix) || unique.has(entry.key)
        || entry.bytes.byteLength !== entry.size || await hash(entry.bytes) !== entry.sha256) {
      throw new Error('Invalid backup entry');
    }
    unique.add(entry.key);
  }
  if ((await keys(bucket, prefix)).length) throw new Error('Restore namespace is not empty');
  for (const entry of entries) {
    const result = await bucket.put(entry.key, entry.bytes, {
      httpMetadata: entry.httpMetadata,
      customMetadata: entry.customMetadata,
      onlyIf: { etagDoesNotMatch: '*' },
    });
    if (!result) throw new Error('Restore destination already exists');
  }
}
async function fixture() {
  const prefix = 'synthetic-backup/' + crypto.randomUUID() + '/';
  const values = [
    { key: prefix + 'published/lesson.json', bytes: ownedBuffer(new TextEncoder().encode('{"synthetic":true}')),
      httpMetadata: { contentType: 'application/json', cacheControl: 'private, no-store' }, customMetadata: { kind: 'student', fixture: 'true' } },
    { key: prefix + 'published/../CON/과제.bin', bytes: ownedBuffer(new Uint8Array([0, 1, 128, 255])),
      httpMetadata: { contentType: 'application/octet-stream', contentDisposition: 'attachment' }, customMetadata: { kind: 'private', fixture: 'true' } },
    { key: prefix + 'submission/empty', bytes: new ArrayBuffer(0),
      httpMetadata: { contentType: 'application/octet-stream' }, customMetadata: { kind: 'submission', fixture: 'true' } },
  ];
  const registry = await Promise.all(values.map(async item => ({
    key: item.key, size: item.bytes.byteLength, sha256: await hash(item.bytes),
  })));
  for (const item of values) {
    expect(await local.BACKUP_REHEARSAL_SOURCE.put(item.key, item.bytes, {
      httpMetadata: item.httpMetadata, customMetadata: item.customMetadata,
    })).not.toBeNull();
  }
  return { prefix, registry, values };
}
describe('offline R2 backup recovery rehearsal', () => {
  it('copies all paginated objects to a distinct local bucket with unchanged keys, bytes and metadata', async () => {
    const { prefix, registry, values } = await fixture();
    const source = local.BACKUP_REHEARSAL_SOURCE, target = local.BACKUP_REHEARSAL_TARGET;
    expect(await keys(target, prefix)).toEqual([]);
    const backup = await capture(source, prefix, registry);
    expect(backup).toHaveLength(3);
    await restore(target, prefix, backup);
    const restored = await capture(target, prefix, registry);
    expect(restored).toEqual(backup);
    for (const item of values) {
      const entry = restored.find(row => row.key === item.key)!;
      expect(entry.httpMetadata).toMatchObject(item.httpMetadata);
      expect(entry.customMetadata).toEqual(item.customMetadata);
      expect(new Uint8Array(entry.bytes)).toEqual(new Uint8Array(item.bytes));
    }
    expect(await capture(source, prefix, registry)).toEqual(backup);
  });
  it('rejects missing and unexpected keys or duplicate registry records', async () => {
    const { prefix, registry } = await fixture();
    const source = local.BACKUP_REHEARSAL_SOURCE;
    await expect(capture(source, prefix, registry.slice(1))).rejects.toThrow('key set mismatch');
    await expect(capture(source, prefix, [...registry, registry[0]!])).rejects.toThrow('Duplicate registry');
    await source.delete(registry[0]!.key);
    await expect(capture(source, prefix, registry)).rejects.toThrow('key set mismatch');
  });
  it('rejects changed source bytes with unchanged length', async () => {
    const { prefix, registry } = await fixture();
    const row = registry[0]!;
    await local.BACKUP_REHEARSAL_SOURCE.put(row.key, new Uint8Array(row.size).fill(42));
    await expect(capture(local.BACKUP_REHEARSAL_SOURCE, prefix, registry)).rejects.toThrow('integrity mismatch');
  });
  it('rejects corrupted backup before any destination writes', async () => {
    const { prefix, registry } = await fixture();
    const backup = await capture(local.BACKUP_REHEARSAL_SOURCE, prefix, registry);
    const entry = backup.find(row => row.size > 0)!;
    const bytes = new Uint8Array(entry.bytes);
    bytes[0] = bytes[0]! ^ 1;
    await expect(restore(local.BACKUP_REHEARSAL_TARGET, prefix, backup)).rejects.toThrow('Invalid backup entry');
    expect(await keys(local.BACKUP_REHEARSAL_TARGET, prefix)).toEqual([]);
  });
  it('refuses to overwrite an existing destination object', async () => {
    const { prefix, registry } = await fixture();
    const backup = await capture(local.BACKUP_REHEARSAL_SOURCE, prefix, registry);
    const target = local.BACKUP_REHEARSAL_TARGET;
    await target.put(registry[0]!.key, 'existing fixture');
    await expect(restore(target, prefix, backup)).rejects.toThrow('not empty');
    expect(await (await target.get(registry[0]!.key))!.text()).toBe('existing fixture');
    expect(await keys(target, prefix)).toEqual([registry[0]!.key]);
  });
});
