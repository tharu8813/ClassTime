import type { WorkspaceDraft } from '../../../../packages/api-contract/src/index.ts';
import { MAX_STORAGE_OBJECT_BYTES } from '../../../../packages/api-contract/src/index.ts';
import type { ActorStorageObjectRow } from '../db/storage.ts';
import { ApiError } from '../errors.ts';

export const PUBLIC_TEST_LOOKUP_BATCH = 250;
export const PUBLIC_TEST_READ_CONCURRENCY = 4;
// Leave headroom below the Free plan's 1,000 Cloudflare-service subrequests.
export const MAX_PUBLIC_TEST_OBJECTS = 800;

const unavailable = () => new ApiError('upstream_unavailable', { status: 502, details: [{ issue: 'publication_test_payload_unavailable' }] });

export async function hydratePublicPublicationTests(
  draft: WorkspaceDraft,
  workspaceId: string,
  bucket: Pick<R2Bucket, 'get'>,
  lookup: (ids: string[]) => Promise<ActorStorageObjectRow[]>,
): Promise<WorkspaceDraft['tests']> {
  const modes = new Map(draft.problems.map(p => [String(p['id']), String(p['assessmentMode'] ?? 'learning')]));
  const wanted = new Map<string, Record<string, unknown>[]>();
  for (const test of draft.tests) {
    const mode = modes.get(String(test['problemId']));
    if (mode === undefined || mode === 'assessment' || test['visibility'] === 'hidden' || test['officialOnly'] === true) continue;
    if (typeof test['objectRequestId'] !== 'string' || test['config']) continue;
    const id = test['objectRequestId'];
    const group = wanted.get(id) ?? [];
    group.push(test);
    wanted.set(id, group);
  }
  const ids = [...wanted.keys()];
  if (!ids.length) return draft.tests;
  if (ids.length > MAX_PUBLIC_TEST_OBJECTS) throw new ApiError('limit_exceeded', { details: [{ issue: 'publication_test_object_limit' }] });
  const found = new Map<string, ActorStorageObjectRow>();
  for (let offset = 0; offset < ids.length; offset += PUBLIC_TEST_LOOKUP_BATCH) {
    const batch = ids.slice(offset, offset + PUBLIC_TEST_LOOKUP_BATCH);
    const requested = new Set(batch);
    for (const row of await lookup(batch)) {
      if (!requested.has(row.request_id) || found.has(row.request_id) || row.workspace_id !== workspaceId || row.purpose !== 'test' || row.status !== 'ready') throw unavailable();
      found.set(row.request_id, row);
    }
  }
  if (found.size !== ids.length) throw unavailable();
  const configs = new Map<string, Record<string, unknown>>();
  // Validate size and hash against registry AND draft metadata before publishing.
  for (let offset = 0; offset < ids.length; offset += PUBLIC_TEST_READ_CONCURRENCY) {
    await Promise.all(ids.slice(offset, offset + PUBLIC_TEST_READ_CONCURRENCY).map(async id => {
      const row = found.get(id)!;
      const size = Number(row.size_bytes);
      if (row.size_bytes == null || !Number.isSafeInteger(size) || size < 0 || size > MAX_STORAGE_OBJECT_BYTES || typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256)) throw unavailable();
      for (const test of wanted.get(id)!) {
        if (test['sha256'] !== row.sha256 || test['sizeBytes'] == null || Number(test['sizeBytes']) !== size) throw unavailable();
      }
      const object = await bucket.get(row.object_key);
      if (!object || object.size !== size) throw unavailable();
      const bytes = await object.arrayBuffer();
      if (bytes.byteLength !== size) throw unavailable();
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
      if (hash !== row.sha256) throw unavailable();
      let parsed: unknown;
      try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)); } catch { throw unavailable(); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw unavailable();
      configs.set(id, parsed as Record<string, unknown>);
    }));
  }
  return draft.tests.map(test => {
    const mode = modes.get(String(test['problemId']));
    if (mode === undefined || mode === 'assessment' || test['visibility'] === 'hidden' || test['officialOnly'] === true || test['config']) return test;
    const id = test['objectRequestId'];
    return typeof id === 'string' && configs.has(id) ? { ...test, config: configs.get(id)! } : test;
  });
}
