import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { AdminUsageCollectResult, dataEnvelope } from '../../../../packages/api-contract/src/index.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const BUDGET_ID = '11111111-2222-4333-8444-555555555555';
const NOW = '2026-12-09T10:30:00.000Z';

describe('POST /v1/admin/usage:collect (daily usage & free-tier budget alert)', () => {
  it('collects R2/DB/email samples and queues an idempotent operator alert when budget >= 80%', async () => {
    const samplesUpserted: Record<string, unknown>[] = [];
    const alertsQueued: Record<string, unknown>[] = [];

    const db = fakeDb(
      { roles: ['admin'] },
      {
        'GET /rest/v1/storage_objects': () => Response.json([{ size_bytes: 5_000_000_000 }, { size_bytes: 3_500_000_000 }]),
        'GET /rest/v1/profiles': () => Response.json([{ id: TEST_USER_ID }]),
        'GET /rest/v1/workspaces': () => Response.json([{ id: BUDGET_ID }]),
        'GET /rest/v1/publications': () => Response.json([{ id: BUDGET_ID }]),
        'GET /rest/v1/email_deliveries': () => Response.json([{ id: BUDGET_ID }, { id: '22222222-2222-4222-8222-222222222222' }]),
        'GET /rest/v1/user_roles': (call) => {
          if (call.url.searchParams.get('role') === 'eq.admin') {
            return Response.json([{ user_id: TEST_USER_ID, role: 'admin' }]);
          }
          return Response.json([{ role: 'admin' }]);
        },
        'POST /rest/v1/service_usage_samples': (call) => {
          samplesUpserted.push(call.body as Record<string, unknown>);
          return new Response(null, { status: 201 });
        },
        'GET /rest/v1/service_budget_status': () =>
          Response.json([
            {
              id: BUDGET_ID,
              component_code: 'storage',
              metric: 'storage_bytes',
              unit: 'bytes',
              period_start: NOW,
              period_end: '2026-12-10T00:00:00.000Z',
              source: 'internal',
              limit_amount: 10_000_000_000,
              warning_percent: 80,
              observed_amount: 8_500_000_000,
              collected_at: NOW,
              budget_status: 'warning',
            },
          ]),
        'POST /rest/v1/email_deliveries': (call) => {
          alertsQueued.push(call.body as Record<string, unknown>);
          return new Response(null, { status: 201 });
        },
        'POST /rest/v1/audit_logs': () => new Response(null, { status: 201 }),
      },
    );

    const app = await makeTestApp({ fetch: db.fetch });
    const adminAuth = bearer(await app.signer.sign(validClaims()));

    const res = await app.request('/v1/admin/usage:collect', { method: 'POST', headers: adminAuth }, serverEnv());
    expect(res.status).toBe(200);
    const parsed = dataEnvelope(AdminUsageCollectResult).parse(await res.json());
    expect(parsed.data.samplesWritten).toBe(5);
    expect(parsed.data.alertsQueued).toBe(1);
    expect(parsed.data.storageBytes).toBe(8_500_000_000);
    expect(parsed.data.dailyEmails).toBe(2);

    expect(samplesUpserted).toHaveLength(5);
    expect(alertsQueued).toHaveLength(1);
    expect(alertsQueued[0]?.['template_code']).toBe('ops_budget_alert');
    expect(alertsQueued[0]?.['recipient_user_id']).toBe(TEST_USER_ID);
  });
});
