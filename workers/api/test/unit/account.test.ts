import { describe, expect, it } from 'vitest';
import { DeviceSession, Entitlements, ErrorResponse, dataEnvelope } from '../../../../packages/api-contract/src/index.ts';
import { z } from 'zod';
import { chooseEntitlement, limitValue } from '../../src/services/entitlements.ts';
import type { EntitlementRow } from '../../src/db/entitlements.ts';
import {
  entitlementRow,
  fakeDb,
  ORG_ACCOUNT_ID,
  ORG_ID,
  OTHER_USER_ID,
  PERSONAL_ACCOUNT_ID,
} from '../helpers/fake-db.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { TEST_SESSION_ID, TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

async function call(path: string, init: RequestInit = {}, db = fakeDb(), claims = validClaims(), bindings?: Env) {
  const { request, signer } = await makeTestApp({ fetch: db.fetch });
  const headers = { ...bearer(await signer.sign(claims)), ...(init.headers as Record<string, string> | undefined) };
  const res = await request(path, { ...init, headers }, bindings);
  return { res, db };
}

/** Every grade S/R call must carry the server key on `apikey` only and be scoped to the verified actor. */
function expectServerCallsScoped(db: ReturnType<typeof fakeDb>) {
  const serverCalls = db.calls.filter((c) => c.headers.get('apikey') === 'test-server-key-not-real');
  expect(serverCalls.length).toBeGreaterThan(0);
  for (const c of serverCalls) {
    expect(c.headers.get('Authorization'), c.url.pathname).toBeNull();
    const serialized = `${c.url.search} ${JSON.stringify(c.body ?? {})}`;
    expect(serialized, c.url.pathname).not.toContain(OTHER_USER_ID);
  }
}

describe('GET /v1/me/entitlements', () => {
  it('falls back to the free plan when the caller has no billing account', async () => {
    const { res, db } = await call('/v1/me/entitlements');
    expect(res.status).toBe(200);
    const data = dataEnvelope(Entitlements).parse(await res.json()).data;
    expect(data).toMatchObject({ billingAccountId: null, planCode: 'free', accessState: 'free', canWrite: true, features: ['local_editor'] });
    expect(data.limits).toMatchObject({ maxWorkspaces: 3, storageBytes: 1000000000, submissionRetentionDays: null });
    expectServerCallsScoped(db);
    const personal = db.callsTo('GET', '/rest/v1/billing_entitlements')[0];
    expect(personal?.url.searchParams.get('owner_user_id')).toBe(`eq.${TEST_USER_ID}`);
    expect(db.callsTo('GET', '/rest/v1/licenses')[0]?.url.searchParams.get('user_id')).toBe(`eq.${TEST_USER_ID}`);
    expect(db.callsTo('GET', '/rest/v1/organization_members')[0]?.url.searchParams.get('user_id')).toBe(`eq.${TEST_USER_ID}`);
  });

  it('returns an active personal Pro trial', async () => {
    const db = fakeDb({
      entitlements: [entitlementRow({ access_state: 'active', effective_plan_code: 'pro', source: 'trial', access_end: '2027-01-07 03:00:00+00', storage_bytes: '15000000000' })],
    });
    const { res } = await call('/v1/me/entitlements', {}, db);
    const data = dataEnvelope(Entitlements).parse(await res.json()).data;
    expect(data).toMatchObject({ billingAccountId: PERSONAL_ACCOUNT_ID, planCode: 'pro', accessState: 'active', accessEnd: '2027-01-07T03:00:00.000Z' });
    expect(data.features).toEqual(['local_editor', 'cloud_sync']);
    expect(data.limits['storageBytes']).toBe(15000000000);
  });

  it('uses an organization account only with an active licence AND staff membership', async () => {
    const orgRow = entitlementRow({ billing_account_id: ORG_ACCOUNT_ID, scope: 'organization', access_state: 'active', effective_plan_code: 'education' });
    const licensedOnly = fakeDb({ entitlements: [entitlementRow(), orgRow], licenses: [{ billing_account_id: ORG_ACCOUNT_ID }] });
    const first = await call('/v1/me/entitlements', {}, licensedOnly);
    expect(dataEnvelope(Entitlements).parse(await first.res.json()).data.planCode).toBe('free');
    expect(licensedOnly.callsTo('GET', '/rest/v1/organizations')).toHaveLength(0);

    const full = fakeDb({
      entitlements: [entitlementRow(), orgRow],
      licenses: [{ billing_account_id: ORG_ACCOUNT_ID }],
      memberships: [{ organization_id: ORG_ID }],
      organizations: [{ billing_account_id: ORG_ACCOUNT_ID }],
    });
    const second = await call('/v1/me/entitlements', {}, full);
    const data = dataEnvelope(Entitlements).parse(await second.res.json()).data;
    expect(data).toMatchObject({ billingAccountId: ORG_ACCOUNT_ID, planCode: 'education', accessState: 'active' });
    const org = full.callsTo('GET', '/rest/v1/organizations')[0];
    expect(org?.url.searchParams.get('id')).toBe(`in.(${ORG_ID})`);
    expect(org?.url.searchParams.get('billing_account_id')).toBe(`in.(${ORG_ACCOUNT_ID})`);
    expectServerCallsScoped(full);
  });

  it('answers 503 (fail closed) without the server key', async () => {
    const { env } = await import('cloudflare:test');
    const { res } = await call('/v1/me/entitlements', {}, fakeDb(), validClaims(), { ...env, SUPABASE_SECRET_KEY: undefined } as Env);
    expect(res.status).toBe(503);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('upstream_unavailable');
  });
});

describe('chooseEntitlement', () => {
  const row = (scope: string, access_state: string) => entitlementRow({ scope, access_state }) as unknown as EntitlementRow;
  it('prefers the higher access state, then the individual account', () => {
    expect(chooseEntitlement([row('individual', 'free'), row('organization', 'active')])?.scope).toBe('organization');
    expect(chooseEntitlement([row('organization', 'active'), row('individual', 'active')])?.scope).toBe('individual');
    expect(chooseEntitlement([row('organization', 'read_only'), row('individual', 'free')])?.scope).toBe('individual');
    expect(chooseEntitlement([row('organization', 'organization_grace'), row('individual', 'free')])?.scope).toBe('organization');
    expect(chooseEntitlement([row('individual', 'unknown_state')])).toBeUndefined();
    expect(chooseEntitlement([])).toBeUndefined();
  });
  it('normalises numeric limits', () => {
    expect(limitValue('15000000000')).toBe(15000000000);
    expect(limitValue(null)).toBeNull();
    expect(limitValue('1e400')).toBeNull();
  });
});

describe('GET /v1/me/sessions', () => {
  it('lists the caller’s sessions through api.list_my_sessions and marks the current one', async () => {
    const { res, db } = await call('/v1/me/sessions');
    expect(res.status).toBe(200);
    const data = z.object({ data: z.array(DeviceSession) }).parse(await res.json()).data;
    expect(data[0]).toEqual({ id: TEST_SESSION_ID, createdAt: '2026-12-08T03:00:00.123Z', userAgent: 'ClassTime editor/2.0.1', current: true });
    expect(data[1]?.current).toBe(false);
    const rpc = db.callsTo('POST', '/rest/v1/rpc/list_my_sessions')[0];
    expect(rpc?.body).toEqual({ p_actor_id: TEST_USER_ID });
    expect(rpc?.headers.get('Content-Profile')).toBe('api');
    expect(rpc?.headers.get('Accept-Profile')).toBe('api');
    expect(JSON.stringify(data)).not.toMatch(/ip|192\.0\.2/);
    expectServerCallsScoped(db);
  });

  it('answers 503 while the api schema is not exposed (PGRST106)', async () => {
    const db = fakeDb({}, {
      'POST /rest/v1/rpc/list_my_sessions': () => Response.json({ code: 'PGRST106', message: 'Invalid schema: api' }, { status: 406 }),
    });
    const { res } = await call('/v1/me/sessions', {}, db);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toMatch(/Invalid schema/);
  });
});

describe('POST /v1/me/sessions:revoke-all', () => {
  it('signs out globally with the caller’s own token and answers 204', async () => {
    const { res, db } = await call('/v1/me/sessions:revoke-all', { method: 'POST' });
    expect(res.status).toBe(204);
    const logout = db.callsTo('POST', '/auth/v1/logout')[0];
    expect(logout?.url.searchParams.get('scope')).toBe('global');
    expect(logout?.headers.get('Authorization')).toMatch(/^Bearer ey/);
    expect(logout?.headers.get('apikey')).toBe('sb_publishable_test_only');
  });

  it('answers 401 session_revoked once the session is gone (no second logout call)', async () => {
    const { res, db } = await call('/v1/me/sessions:revoke-all', { method: 'POST' }, fakeDb({ live: false }));
    expect(res.status).toBe(401);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('session_revoked');
    expect(db.callsTo('POST', '/auth/v1/logout')).toHaveLength(0);
  });
});

describe('GET /v1/me', () => {
  it('answers 401 session_revoked to a banned or deleted account instead of an RLS 404', async () => {
    const { res, db } = await call('/v1/me', {}, fakeDb({ live: false }));
    expect(res.status).toBe(401);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('session_revoked');
    expect(db.callsTo('GET', '/rest/v1/profiles')).toHaveLength(0);
  });
});

describe('POST /v1/me/roles:request-teacher', () => {
  it('is disabled: 403 with a stable issue and no DB write', async () => {
    const { res, db } = await call('/v1/me/roles:request-teacher', { method: 'POST' });
    expect(res.status).toBe(403);
    const error = ErrorResponse.parse(await res.json()).error;
    expect(error).toMatchObject({ code: 'forbidden', details: [{ issue: 'teacher_role_request_disabled' }] });
    expect(db.calls.filter((c) => c.method !== 'GET' && c.url.pathname !== '/rest/v1/rpc/verify_live_session')).toHaveLength(0);
  });

  it('ignores role claims inside the token (roles come from public.user_roles only)', async () => {
    const claims = validClaims({ user_metadata: { role: 'teacher' }, app_metadata: { roles: ['admin'] } });
    const { res } = await call('/v1/me', {}, fakeDb(), claims);
    const body = await res.json() as { data: { roles: string[] } };
    expect(body.data.roles).toEqual(['student']);
  });
});
