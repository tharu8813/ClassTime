import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ErrorResponse } from '../../../../packages/api-contract/src/index.ts';
import { handleScheduled } from '../../src/jobs/scheduled.ts';
import { JobRegistry } from '../../src/jobs/registry.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { validClaims } from '../helpers/tokens.ts';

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
