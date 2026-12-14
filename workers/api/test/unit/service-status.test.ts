import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ServiceStatusResponse, dataEnvelope } from '../../../../packages/api-contract/src/index.ts';
import { resetMaintenanceCache } from '../../src/services/maintenance.ts';
import { resetProbeCache } from '../../src/services/health-probes.ts';
import { makeTestApp } from '../helpers/app.ts';
import { fakeDb, pgError } from '../helpers/fake-db.ts';

const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const INC_PUBLIC = '11111111-1111-4111-8111-111111111111';
const INC_PRIVATE = '22222222-2222-4222-8222-222222222222';
const UPD_ID = '33333333-3333-4333-8333-333333333333';
const ANN_ID = '44444444-4444-4444-8444-444444444444';
const NOW = '2026-12-09T09:00:00.000Z';

describe('GET /v1/service-status', () => {
  beforeEach(() => {
    resetMaintenanceCache();
    resetProbeCache();
  });

  it('returns measured components, public-visible incidents only, and active announcements', async () => {
    const db = fakeDb(
      { flags: { maintenance_mode: false } },
      {
        'GET /rest/v1/service_components': () =>
          Response.json([
            { code: 'api', name: 'ClassTime API', status: 'operational', observed_at: NOW },
            { code: 'database', name: 'Supabase Database', status: 'degraded', observed_at: NOW },
          ]),
        'GET /auth/v1/health': () => Response.json({ name: 'GoTrue' }),
        'GET /rest/v1/service_incidents': (call) => {
          expect(call.url.searchParams.get('public_visible')).toBe('eq.true');
          return Response.json([
            {
              id: INC_PUBLIC,
              component_code: 'database',
              title: 'DB 응답 지연',
              severity: 'major',
              status: 'monitoring',
              public_visible: true,
              opened_at: NOW,
              resolved_at: null,
            },
          ]);
        },
        'GET /rest/v1/service_incident_updates': (call) => {
          expect(call.url.searchParams.get('public_visible')).toBe('eq.true');
          return Response.json([
            { id: UPD_ID, incident_id: INC_PUBLIC, body: '모니터링 중입니다.', public_visible: true, created_at: NOW },
          ]);
        },
        'GET /rest/v1/active_service_announcements': () =>
          Response.json([
            {
              id: ANN_ID,
              title: '정기 점검 안내',
              body: '새벽 2시 점검 예정입니다.',
              audience: 'all',
              kind: 'maintenance',
              starts_at: NOW,
              ends_at: null,
            },
          ]),
      },
    );

    const app = await makeTestApp({ fetch: db.fetch });
    const res = await app.request('/v1/service-status', {}, serverEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toContain('max-age=60');
    const body = dataEnvelope(ServiceStatusResponse).parse(await res.json());
    expect(body.data.overallStatus).toBe('degraded');
    expect(body.data.maintenanceMode).toBe(false);
    // Measured, not operator-chosen: the operator's 'degraded' database row is ignored.
    expect(body.data.components.map((comp) => [comp.code, comp.status])).toEqual([
      ['api', 'operational'], ['database', 'operational'], ['auth', 'operational'], ['storage', 'operational'],
    ]);
    expect(body.data.incidents).toHaveLength(1);
    expect(body.data.incidents[0]?.id).toBe(INC_PUBLIC);
    expect(body.data.incidents[0]?.id).not.toBe(INC_PRIVATE);
    expect(body.data.incidents[0]?.updates).toHaveLength(1);
    expect(body.data.announcements).toHaveLength(1);
  });

  it('reports maintenance overallStatus when maintenance_mode flag is enabled', async () => {
    const db = fakeDb(
      { flags: { maintenance_mode: true } },
      {
        'GET /rest/v1/service_components': () =>
          Response.json([{ code: 'api', name: 'ClassTime API', status: 'operational', observed_at: NOW }]),
        'GET /rest/v1/service_incidents': () => Response.json([]),
        'GET /rest/v1/active_service_announcements': () => Response.json([]),
      },
    );

    const app = await makeTestApp({ fetch: db.fetch });
    const res = await app.request('/v1/service-status', {}, serverEnv());
    expect(res.status).toBe(200);
    const body = dataEnvelope(ServiceStatusResponse).parse(await res.json());
    expect(body.data.overallStatus).toBe('maintenance');
    expect(body.data.maintenanceMode).toBe(true);
  });

  it('degrades gracefully without leaking upstream errors when DB is unreachable', async () => {
    const db = fakeDb({}, {
      'GET /rest/v1/service_feature_flags': () => pgError(503, 'XX000', 'internal db detail secret'),
      'GET /rest/v1/service_components': () => pgError(503, 'XX000', 'internal db detail secret'),
    });

    const app = await makeTestApp({ fetch: db.fetch });
    const res = await app.request('/v1/service-status', {}, serverEnv());
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain('internal db detail secret');
    const body = dataEnvelope(ServiceStatusResponse).parse(JSON.parse(raw));
    expect(body.data.overallStatus).toBe('outage');
    expect(body.data.components.find((comp) => comp.code === 'database')?.status).toBe('outage');
  });

  it('reports a failing Auth health check as an outage and keeps operator maintenance', async () => {
    const db = fakeDb({}, {
      'GET /rest/v1/service_components': () =>
        Response.json([
          { code: 'storage', name: 'R2', status: 'maintenance', observed_at: NOW },
          { code: 'payment', name: '결제', status: 'unknown', observed_at: null },
        ]),
      'GET /rest/v1/service_incidents': () => Response.json([]),
      'GET /rest/v1/active_service_announcements': () => Response.json([]),
      'GET /auth/v1/health': () => new Response('down', { status: 503 }),
    });
    const app = await makeTestApp({ fetch: db.fetch });
    const body = dataEnvelope(ServiceStatusResponse).parse(await (await app.request('/v1/service-status', {}, serverEnv())).json());
    const status = Object.fromEntries(body.data.components.map((comp) => [comp.code, comp.status]));
    expect(status).toEqual({ api: 'operational', database: 'operational', auth: 'outage', storage: 'maintenance' });
    expect(body.data.overallStatus).toBe('maintenance');
    expect(db.calls.filter((call) => call.url.pathname === '/auth/v1/health')).toHaveLength(1);

    // A second request within the cache window does not probe Auth again.
    await app.request('/v1/service-status', {}, serverEnv());
    expect(db.calls.filter((call) => call.url.pathname === '/auth/v1/health')).toHaveLength(1);
  });
});
