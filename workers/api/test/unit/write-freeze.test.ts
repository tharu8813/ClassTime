import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';
import { readOnlyBucket } from '../../src/middleware/write-freeze.ts';

const routes = () => createApp().routes.filter((r) => r.path.startsWith('/v1/') && r.method !== 'ALL');

function bucket() {
  const objects = new Map<string, string>([['k', 'v']]);
  return {
    objects,
    get: async (key: string) => (objects.has(key) ? { body: objects.get(key) } : null),
    put: async (key: string, value: string) => { objects.set(key, value); },
    delete: async (key: string) => { objects.delete(key); },
  } as unknown as R2Bucket & { objects: Map<string, string> };
}

describe('backup write freeze (v19 port)', () => {
  it('refuses every non-safe route with 503 before any upstream call', async () => {
    const calls: string[] = [];
    const app = createApp({ fetch: (async (input: RequestInfo | URL) => { calls.push(String(input)); return new Response('[]'); }) as typeof fetch });
    const writes = routes().filter((r) => !['GET', 'HEAD', 'OPTIONS'].includes(r.method));
    expect(writes.length).toBeGreaterThan(25);
    for (const r of writes) {
      const path = r.path.replace(/:[A-Za-z]+/g, '00000000-0000-4000-8000-000000000000');
      const res = await app.request(path, { method: r.method, headers: { 'Content-Type': 'application/json' }, body: '{}' },
        { WRITE_FREEZE: 'true', SUPABASE_URL: 'http://127.0.0.1:9' } as never);
      expect(res.status, `${r.method} ${r.path}`).toBe(503);
      const body = await res.json() as { error: { code: string; details: { issue: string }[] } };
      expect(body.error.code).toBe('maintenance');
      expect(body.error.details[0]?.issue).toBe('write_freeze');
    }
    expect(calls).toEqual([]);
  });

  it('leaves the API unchanged unless the var is exactly true', async () => {
    for (const value of [undefined, 'false', 'TRUE', '1']) {
      const res = await createApp().request('/v1/workspaces', { method: 'POST' }, { WRITE_FREEZE: value } as never);
      expect(res.status).not.toBe(503);
    }
  });

  it('gives safe requests a bucket that reads but cannot write or delete', async () => {
    const b = bucket();
    const ro = readOnlyBucket(b);
    expect(await ro.get('k')).toEqual({ body: 'v' });
    expect(() => ro.put('x', 'y' as never)).toThrow();
    expect(() => ro.delete('k')).toThrow();
    expect([...b.objects.keys()]).toEqual(['k']);
  });
});
