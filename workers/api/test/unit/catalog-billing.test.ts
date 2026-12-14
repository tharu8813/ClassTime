import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Addon, ClientCompat, ErrorResponse, Feature, Plan, Subscription, dataEnvelope } from '../../../../packages/api-contract/src/index.ts';
import { resetMaintenanceCache } from '../../src/services/maintenance.ts';
import { cacheKey } from '../../src/services/cache.ts';
import { fakeDb, TRIAL_SUBSCRIPTION_ID } from '../helpers/fake-db.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { makeLegacyBillingApp } from '../helpers/legacy-billing-app.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

async function clearCatalogCache() {
  const cache = (caches as unknown as { default: Cache }).default;
  for (const name of ['plans', 'features', 'addons']) await cache.delete(cacheKey('catalog-cache', `v1:${name}`));
}

describe('GET /v1/catalog/*', () => {
  beforeEach(clearCatalogCache);

  it('serves plans with features and add-ons using the publishable key only (grade P)', async () => {
    const db = fakeDb();
    const { request } = await makeTestApp({ fetch: db.fetch });
    const res = await request('/v1/catalog/plans');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
    const plans = z.object({ data: z.array(Plan) }).parse(await res.json()).data;
    expect(plans.map((p) => p.code)).toEqual(['free', 'pro', 'education']);
    expect(plans[1]).toMatchObject({ code: 'pro', monthlyPrice: 9900, features: ['local_editor', 'cloud_sync'], addons: ['storage_5gb'] });
    for (const c of db.calls) {
      expect(c.headers.get('apikey')).toBe('sb_publishable_test_only');
      expect(c.headers.get('Authorization')).toBeNull();
    }
  });

  it('caches catalog responses (second request makes no upstream call)', async () => {
    const db = fakeDb();
    const { request } = await makeTestApp({ fetch: db.fetch });
    const first = z.object({ data: z.array(Feature) }).parse(await (await request('/v1/catalog/features')).json());
    const count = db.calls.length;
    const second = z.object({ data: z.array(Feature) }).parse(await (await request('/v1/catalog/features')).json());
    expect(second).toEqual(first);
    expect(db.calls.length).toBe(count);
    expect(first.data[0]).toEqual({ code: 'local_editor', category: 'editor', nameKo: '로컬 편집기' });
  });

  it('lists active add-ons', async () => {
    const db = fakeDb();
    const { request } = await makeTestApp({ fetch: db.fetch });
    const res = await request('/v1/catalog/addons');
    const addons = z.object({ data: z.array(Addon) }).parse(await res.json()).data;
    expect(addons).toEqual([{ code: 'storage_5gb', nameKo: '저장 공간 5GB', metric: 'storage_bytes', increment: 5000000000, monthlyPrice: 990, annualPrice: 9900 }]);
    expect(db.calls[0]?.url.searchParams.get('active')).toBe('is.true');
  });

  it('does not cache upstream failures', async () => {
    let fail = true;
    const db = fakeDb({}, { 'GET /rest/v1/addons': () => (fail ? new Response('{}', { status: 503 }) : Response.json([])) });
    const { request } = await makeTestApp({ fetch: db.fetch });
    expect((await request('/v1/catalog/addons')).status).toBe(502);
    fail = false;
    expect((await request('/v1/catalog/addons')).status).toBe(200);
  });
});

async function claim(db = fakeDb(), headers: Record<string, string> = {}, body?: string, legacy = true) {
  const { request, signer } = await makeTestApp({ fetch: db.fetch }, undefined, legacy ? makeLegacyBillingApp : undefined);
  const res = await request('/v1/billing/trial:claim', {
    method: 'POST',
    headers: {
      ...bearer(await signer.sign(validClaims())),
      'Idempotency-Key': crypto.randomUUID(),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': String(body.length) }),
      ...headers,
    },
    ...(body === undefined ? {} : { body }),
  });
  return { res, db };
}

describe('archived commercial POST /v1/billing/trial:claim (isolated router)', () => {
  it('claims the trial for the verified user only and returns the subscription', async () => {
    const { res, db } = await claim(fakeDb({ roles: ['student', 'teacher'] }), {}, '{}');
    expect(res.status).toBe(200);
    const sub = dataEnvelope(Subscription).parse(await res.json()).data;
    expect(sub).toEqual({
      id: TRIAL_SUBSCRIPTION_ID,
      planCode: 'pro',
      source: 'trial',
      billingCycle: 'none',
      status: 'active',
      periodStart: '2026-12-08T03:00:00.000Z',
      periodEnd: '2027-01-07T03:00:00.000Z',
      cancelAtPeriodEnd: true,
    });
    expect(db.callsTo('POST', '/rest/v1/rpc/claim_pro_trial')[0]?.body).toEqual({ p_user_id: TEST_USER_ID });
    const account = db.callsTo('GET', '/rest/v1/billing_accounts')[0];
    expect(account?.url.searchParams.get('owner_user_id')).toBe(`eq.${TEST_USER_ID}`);
    const subscription = db.callsTo('GET', '/rest/v1/subscriptions')[0];
    expect(subscription?.url.searchParams.get('billing_account_id')).toMatch(/^eq\./);
  });

  it('maps the DB guard for non-teachers to 403 role_required', async () => {
    const { res } = await claim();
    expect(res.status).toBe(403);
    const text = await res.text();
    expect(ErrorResponse.parse(JSON.parse(text)).error).toMatchObject({ code: 'role_required', details: [{ issue: 'teacher_role_required' }] });
    expect(text).not.toContain('Teacher role required');
  });

  it('maps a second claim to 409 state_conflict', async () => {
    const db = fakeDb({ roles: ['teacher'] }, {
      'POST /rest/v1/rpc/claim_pro_trial': () => Response.json({ code: 'P0001', message: 'Trial already claimed' }, { status: 400 }),
    });
    const { res } = await claim(db);
    expect(res.status).toBe(409);
    expect(ErrorResponse.parse(await res.json()).error.details).toEqual([{ issue: 'trial_already_claimed' }]);
  });

  it('rejects a body that tries to choose the user, plan or period', async () => {
    for (const body of [JSON.stringify({ userId: crypto.randomUUID() }), JSON.stringify({ planCode: 'education' })]) {
      const { res, db } = await claim(fakeDb({ roles: ['teacher'] }), {}, body);
      expect(res.status).toBe(400);
      expect(db.callsTo('POST', '/rest/v1/rpc/claim_pro_trial')).toHaveLength(0);
    }
  });

  it('requires a UUID Idempotency-Key', async () => {
    expect((await claim(fakeDb({ roles: ['teacher'] }), { 'Idempotency-Key': '' })).res.status).toBe(400);
    expect((await claim(fakeDb({ roles: ['teacher'] }), { 'Idempotency-Key': 'not-a-uuid' })).res.status).toBe(400);
  });

  it('replays the first result for the same key (Cache API)', async () => {
    const db = fakeDb({ roles: ['teacher'] });
    const key = crypto.randomUUID();
    const first = await claim(db, { 'Idempotency-Key': key });
    expect(first.res.status).toBe(200);
    const second = await claim(db, { 'Idempotency-Key': key });
    expect(second.res.status).toBe(200);
    expect(second.res.headers.get('Idempotent-Replayed')).toBe('true');
    expect(await second.res.json()).toEqual(await first.res.json());
    expect(db.callsTo('POST', '/rest/v1/rpc/claim_pro_trial')).toHaveLength(1);
  });
});

describe('private classroom POST /v1/billing/trial:claim (production app)', () => {
  it('denies claims for teacher and student regardless of the quota flag or its absence', async () => {
    for (const roles of [['teacher'], ['student'], ['teacher', 'admin']]) {
      for (const flagRows of [[{ enabled: true }], [{ enabled: false }], []]) {
        const db = fakeDb({ roles }, {
          'GET /rest/v1/service_feature_flags': () => Response.json(flagRows),
        });
        const { res } = await claim(db, {}, '{}', false);
        expect(res.status).toBe(403);
        expect(ErrorResponse.parse(await res.json()).error.code).toBe('trial_disabled_during_free_launch');
        expect(db.callsTo('POST', '/rest/v1/rpc/claim_pro_trial')).toHaveLength(0);
        expect(db.callsTo('GET', '/rest/v1/billing_accounts')).toHaveLength(0);
        expect(db.callsTo('GET', '/rest/v1/subscriptions')).toHaveLength(0);
        expect(db.callsTo('GET', '/rest/v1/service_feature_flags')).toHaveLength(0);
      }
    }
  });

  it('does not replay a successful legacy idempotency result', async () => {
    const db = fakeDb({ roles: ['teacher'] });
    const headers = { 'Idempotency-Key': crypto.randomUUID() };
    const legacy = await claim(db, headers);
    expect(legacy.res.status).toBe(200);
    const denied = await claim(db, headers, undefined, false);
    expect(denied.res.status).toBe(403);
    expect(denied.res.headers.get('Idempotent-Replayed')).toBeNull();
    expect(db.callsTo('POST', '/rest/v1/rpc/claim_pro_trial')).toHaveLength(1);
  });
});

describe('GET /v1/client-compat maintenance flag', () => {
  beforeEach(resetMaintenanceCache);

  it('reads service_feature_flags.maintenance_mode with the server key', async () => {
    const db = fakeDb({ flags: { maintenance_mode: true } });
    const { request } = await makeTestApp({ fetch: db.fetch });
    const res = await request('/v1/client-compat');
    expect(dataEnvelope(ClientCompat).parse(await res.json()).data.maintenance).toBe(true);
    expect(db.callsTo('GET', '/rest/v1/service_feature_flags')[0]?.headers.get('apikey')).toBe('test-server-key-not-real');
  });

  it('falls back to the Worker var when the server key is missing or the DB fails', async () => {
    const db = fakeDb({ flags: { maintenance_mode: true } });
    const { request } = await makeTestApp({ fetch: db.fetch });
    const noKey = await request('/v1/client-compat', {}, { ...env, SUPABASE_SECRET_KEY: undefined } as Env);
    expect(noKey.status).toBe(200);
    expect(dataEnvelope(ClientCompat).parse(await noKey.json()).data.maintenance).toBe(false);
    expect(db.calls).toHaveLength(0);

    resetMaintenanceCache();
    const down = fakeDb({}, { 'GET /rest/v1/service_feature_flags': () => { throw new TypeError('down'); } });
    const app2 = await makeTestApp({ fetch: down.fetch });
    const res = await app2.request('/v1/client-compat');
    expect(res.status).toBe(200);
    expect(dataEnvelope(ClientCompat).parse(await res.json()).data.maintenance).toBe(false);
  });
});
