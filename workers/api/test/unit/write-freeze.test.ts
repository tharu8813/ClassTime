import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ErrorResponse } from '../../../../packages/api-contract/src/index.ts';
import { handleScheduled } from '../../src/jobs/scheduled.ts';
import { JobRegistry } from '../../src/jobs/registry.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { validClaims } from '../helpers/tokens.ts';
import { requireAuth } from '../../src/middleware/auth.ts';
import { readOnlyBucket } from '../../src/middleware/write-freeze.ts';
import { privilegedDb } from '../../src/db/privileged.ts';

// Backup write freeze (docs/backend/BACKUP_WRITE_FREEZE.md). MAINTENANCE_MODE alone blocks nothing.
describe('WRITE_FREEZE gate', () => {
  const writes: Array<[string, string]> = [
    ['POST', '/v1/workspaces'],
    ['PATCH', '/v1/me/profile'],
    ['PUT', '/v1/storage/uploads/x'],
    ['DELETE', '/v1/workspaces/x'],
    ['POST', '/v1/webhooks/resend'],
    ['POST', '/v1/me/sessions:revoke-all'],
  ];

  it('rejects every non-safe method before any upstream call and keeps reads available', async () => {
    const upstream: string[] = [];
    const { request, signer } = await makeTestApp({
      fetch: async (input) => {
        upstream.push(String(input));
        return Response.json([]);
      },
    });
    const frozen = { ...env, WRITE_FREEZE: 'true' } as Env;
    const token = await signer.sign(validClaims());
    for (const [method, path] of writes) {
      const res = await request(path, { method, headers: { ...bearer(token), 'Content-Type': 'application/json' }, body: '{}' }, frozen);
      expect(res.status, `${method} ${path}`).toBe(503);
      const body = ErrorResponse.parse(await res.json());
      expect(body.error.code).toBe('maintenance');
      expect(body.error.details).toEqual([{ field: 'service', issue: 'write_freeze' }]);
    }
    expect(upstream).toEqual([]);
    expect((await request('/v1/health', {}, frozen)).status).toBe(200);
  });

  it('rejects every registered write route, not only a sample', async () => {
    const upstream: string[] = [];
    const { app, request, signer } = await makeTestApp({ fetch: async (input) => { upstream.push(String(input)); return Response.json([]); } });
    const frozen = { ...env, WRITE_FREEZE: 'true' } as Env;
    const token = await signer.sign(validClaims());
    const routes = app.routes.filter((r) => !['GET', 'HEAD', 'OPTIONS', 'ALL'].includes(r.method));
    expect(routes.length).toBeGreaterThan(50);
    for (const route of routes) {
      const path = route.path.replace(/:[A-Za-z]+(\{[^}]*\})?/g, '00000000-0000-4000-8000-000000000000');
      const res = await request(path, { method: route.method, headers: { ...bearer(token), 'Content-Type': 'application/json' }, body: '{}' }, frozen);
      expect(res.status, `${route.method} ${route.path}`).toBe(503);
    }
    expect(upstream).toEqual([]);
  });

  it('fails a read request closed if its handler tries to write to Supabase or R2', async () => {
    const upstream: Array<[string, string]> = [];
    const { app, request, signer } = await makeTestApp({
      liveSession: { isLive: async () => true },
      fetch: async (input, init) => { upstream.push([init?.method ?? 'GET', new URL(String(input)).pathname]); return Response.json(true); },
    });
    // Probe handlers standing in for any GET that might write internally.
    app.get('/v1/test-freeze-db', requireAuth({ liveSession: true }), async (c) => {
      const db = privilegedDb({ env: c.env, deps: c.get('deps'), requestId: c.get('requestId') } as never);
      await db.rpc('verify_live_session', {}, { schema: 'public', readOnly: true });
      await db.rpc('mark_storage_objects_deleted', {}, { schema: 'public', readOnly: false });
      return c.json({ data: {} });
    });
    app.get('/v1/test-freeze-r2', requireAuth({ liveSession: true }), async (c) => {
      expect(await c.env.CLASSTIME_STORAGE.head('missing')).toBeNull();
      await c.env.CLASSTIME_STORAGE.put('freeze-probe', 'x');
      return c.json({ data: {} });
    });
    const frozen = { ...env, WRITE_FREEZE: 'true' } as Env;
    const headers = bearer(await signer.sign(validClaims()));
    for (const path of ['/v1/test-freeze-db', '/v1/test-freeze-r2']) {
      const res = await request(path, { headers }, frozen);
      expect(res.status, path).toBe(503);
      expect(ErrorResponse.parse(await res.json()).error.details).toEqual([{ field: 'service', issue: 'write_freeze' }]);
    }
    expect(upstream).toEqual([['POST', '/rest/v1/rpc/verify_live_session']]);
    expect(await env.CLASSTIME_STORAGE.head('freeze-probe')).toBeNull();
  });

  it('the read-only bucket view still reads and lists', async () => {
    await env.CLASSTIME_STORAGE.put('freeze-read', 'ok');
    const view = readOnlyBucket(env.CLASSTIME_STORAGE);
    expect(await (await view.get('freeze-read'))?.text()).toBe('ok');
    expect((await view.list({ prefix: 'freeze-read' })).objects.map((o) => o.key)).toEqual(['freeze-read']);
    for (const write of [() => view.put('k', 'v'), () => view.delete('freeze-read'), () => view.createMultipartUpload('k')]) {
      expect(write).toThrow();
    }
    expect(await env.CLASSTIME_STORAGE.head('freeze-read')).not.toBeNull();
    await env.CLASSTIME_STORAGE.delete('freeze-read');
  });

  it('writes work again once the freeze is released (recovery)', async () => {
    const upstream: string[] = [];
    const { request, signer } = await makeTestApp({ fetch: async (input) => { upstream.push(String(input)); return Response.json([]); } });
    const headers = { ...bearer(await signer.sign(validClaims())), 'Content-Type': 'application/json' };
    const frozen = await request('/v1/me/sessions:revoke-all', { method: 'POST', headers }, { ...env, WRITE_FREEZE: 'true' } as Env);
    expect(frozen.status).toBe(503);
    expect(upstream).toEqual([]);
    const released = await request('/v1/me/sessions:revoke-all', { method: 'POST', headers }, { ...env, WRITE_FREEZE: 'false' } as Env);
    expect(released.status).not.toBe(503);
    expect(upstream.length).toBeGreaterThan(0);
  });

  it('only the exact value "true" freezes, so MAINTENANCE_MODE does not', async () => {
    const { request } = await makeTestApp();
    for (const bindings of [
      { ...env, MAINTENANCE_MODE: 'true' },
      { ...env, WRITE_FREEZE: 'TRUE' },
      { ...env, WRITE_FREEZE: '1' },
    ] as Env[]) {
      const res = await request('/v1/workspaces', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } }, bindings);
      expect(res.status).not.toBe(503);
    }
  });

  it('skips every Cron job, including job bookkeeping writes', async () => {
    let ran = 0;
    const registry = new JobRegistry().register({
      code: 'probe',
      idempotencyKey: (t) => `probe:${t}`,
      run: async () => {
        ran++;
        return { processedCount: 1 };
      },
    });
    const calls: string[] = [];
    const outcomes = await handleScheduled({ scheduledTime: 1, cron: '*/5 * * * *' }, { ...env, WRITE_FREEZE: 'true' } as Env,
      undefined, { registry, deps: { fetch: async (input) => { calls.push(String(input)); return Response.json([]); } } });
    expect(outcomes).toEqual([]);
    expect(ran).toBe(0);
    expect(calls).toEqual([]);
  });
});
