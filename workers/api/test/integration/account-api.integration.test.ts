import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { dockerArgs, dockerBin } from './docker.ts';
import { z } from 'zod';
import {
  Addon,
  DeviceSession,
  Entitlements,
  ErrorResponse,
  Feature,
  Me,
  Plan,
  Subscription,
  dataEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { createApp } from '../../src/app.ts';
import { ApiError } from '../../src/errors.ts';
import type { AppDeps } from '../../src/deps.ts';
import { makeLegacyBillingApp } from '../helpers/legacy-billing-app.ts';

/**
 * Worker ↔ real Postgres/PostgREST/Auth integration (docs/backend/TEST_STRATEGY.md 1, Phase 3).
 * Runs only in CI against a DISPOSABLE local Supabase stack (.github/workflows/worker-db-integration.yml), never
 * against the remote dev project. Without CLASSTIME_INTEGRATION=1 the suite is skipped.
 *
 * Token signature checks are covered by the unit tests (JWKS path). Here the local Auth server validates the token
 * (`GET /auth/v1/user`) because a local CLI stack may sign with a key type the Worker does not accept.
 * Users are synthetic (`*@example.test`), created through the local Auth admin API.
 */

const enabled = process.env['CLASSTIME_INTEGRATION'] === '1';
const SUPABASE_URL = process.env['SUPABASE_URL'] ?? '';
const PUBLISHABLE = process.env['SUPABASE_PUBLISHABLE_KEY'] ?? '';
const SECRET = process.env['SUPABASE_SECRET_KEY'] ?? '';

const bindings = {
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
  SUPABASE_SECRET_KEY: SECRET,
  API_VERSION: '1.0',
  BUILD_COMMIT: 'integration',
  MIN_CLIENT_VERSION: '2.0.0',
  RECOMMENDED_CLIENT_VERSION: '2.0.1',
  MAINTENANCE_MODE: 'false',
} as unknown as Env;

function serverHeaders(): Record<string, string> {
  return SECRET.startsWith('eyJ') ? { apikey: SECRET, Authorization: `Bearer ${SECRET}` } : { apikey: SECRET };
}

function claimsOf(token: string): { sub: string; session_id: string; exp: number } {
  const payload = token.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

// Stand-in for the production JWKS check (the local stack may still sign HS256). A signature stays
// valid until `exp` even after logout, so a token is checked against Auth once and then trusted, exactly
// like a cached JWKS verification. Revocation must therefore come from the Worker's live-session check.
const signatureVerified = new Set<string>();

const deps: Partial<AppDeps> = {
  rateLimit: async () => true,
  async verifyAccessToken(token) {
    if (!signatureVerified.has(token)) {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: PUBLISHABLE, Authorization: `Bearer ${token}` } });
      await res.body?.cancel();
      if (!res.ok) throw new ApiError('unauthorized');
      signatureVerified.add(token);
    }
    const claims = claimsOf(token);
    return { sub: claims.sub, sessionId: claims.session_id, exp: claims.exp };
  },
};
const app = createApp(deps);
const legacyBillingApp = makeLegacyBillingApp(deps);

const request = (path: string, init: RequestInit = {}) => app.request(path, init, bindings);
const legacyRequest = (path: string, init: RequestInit = {}) => legacyBillingApp.request(path, init, bindings);

interface TestUser {
  id: string;
  token: string;
}

async function createUser(label: string): Promise<TestUser> {
  const email = `ct-it-${label}-${crypto.randomUUID()}@example.test`;
  const password = `It-${crypto.randomUUID()}`;
  const created = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { ...serverHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  expect(created.status, 'admin create user').toBeLessThan(300);
  return signIn(email, password);
}

async function signIn(email: string, password: string): Promise<TestUser> {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: PUBLISHABLE, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status, 'password sign-in').toBe(200);
  const body = (await res.json()) as { access_token: string; user: { id: string } };
  return { id: body.user.id, token: body.access_token };
}

async function grantRole(userId: string, role: 'teacher' | 'admin' = 'teacher'): Promise<void> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/user_roles`, {
    method: 'POST',
    headers: { ...serverHeaders(), 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ user_id: userId, role }),
  });
  expect(res.status, 'grant test role').toBe(201);
}

function dbSql(sql: string): string {
  const names = execFileSync(dockerBin, dockerArgs(['ps', '--filter', 'name=supabase_db_', '--format', '{{.Names}}']), { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean);
  expect(names, 'one disposable database container').toHaveLength(1);
  return execFileSync(dockerBin, dockerArgs(['exec', '-i', names[0]!, 'psql', '-X', '-At', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1']),
    { input: sql, encoding: 'utf8' }).trim();
}

// The private classroom rehearsal migration narrows service administration to the single classroom owner
// (private.is_service_admin = is_classroom_owner and admin role). On that schema the launch flag may only be
// recorded against the configured owner, who also needs the admin role. The older CI schema has no such table.
const classroomOwnerSchema = () => dbSql("select to_regclass('private.classroom_owner') is not null;") === 't';

/** The id an owner-schema launch-flag change must record: the configured classroom owner. */
function authorizedOperator(operatorId: string): string {
  if (!classroomOwnerSchema()) return operatorId;
  const ownerId = dbSql('select owner_id from private.classroom_owner where singleton;');
  if (!ownerId) {
    dbSql(`insert into private.classroom_owner(owner_id) values ('${operatorId}');`);
    return operatorId;
  }
  dbSql(`insert into public.user_roles(user_id, role)
    select '${ownerId}', 'admin'
    where not exists (select 1 from public.user_roles where user_id = '${ownerId}' and role = 'admin');`);
  return ownerId;
}

async function patchFreeLaunch(operatorId: string, enabled: boolean): Promise<Response> {
  return fetch(`${SUPABASE_URL}/rest/v1/service_feature_flags?code=eq.free_launch_mode`, {
    method: 'PATCH',
    headers: { ...serverHeaders(), 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify({ enabled, updated_by: operatorId }),
  });
}

async function setFreeLaunch(operatorId: string, enabled: boolean): Promise<void> {
  const res = await patchFreeLaunch(operatorId, enabled);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject([{ code: 'free_launch_mode', enabled }]);
}

const auth = (user: TestUser, extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${user.token}`, ...extra });

function jsonInit(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return { method, body: text, headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) } };
}

describe.skipIf(!enabled)('Worker ↔ disposable Supabase (Phase 3)', () => {
  let alice: TestUser;
  let bob: TestUser;

  beforeAll(async () => {
    expect(SUPABASE_URL).toMatch(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/); // never a remote project
    alice = await createUser('alice');
    bob = await createUser('bob');
  });

  it('GET /v1/me reads the caller’s own profile through RLS', async () => {
    const res = await request('/v1/me', { headers: auth(alice) });
    expect(res.status).toBe(200);
    const me = dataEnvelope(Me).parse(await res.json()).data;
    expect(me).toMatchObject({ id: alice.id, roles: ['student'] });
  });

  it('PATCH /v1/me/profile changes only the caller’s row', async () => {
    const before = dataEnvelope(Me).parse(await (await request('/v1/me', { headers: auth(bob) })).json()).data;
    const current = dataEnvelope(Me).parse(await (await request('/v1/me', { headers: auth(alice) })).json()).data;
    const res = await request('/v1/me/profile', jsonInit('PATCH', { displayName: 'Integration A', locale: 'en-US' }, auth(alice, { 'If-Match': `"${current.revision}"` })));
    expect(res.status).toBe(200);
    expect(dataEnvelope(Me).parse(await res.json()).data).toMatchObject({ id: alice.id, displayName: 'Integration A', locale: 'en-US' });
    const after = dataEnvelope(Me).parse(await (await request('/v1/me', { headers: auth(bob) })).json()).data;
    expect(after).toEqual(before);

    const stale = await request('/v1/me/profile', jsonInit('PATCH', { locale: 'ko-KR' }, auth(alice, { 'If-Match': `"${current.revision}"` })));
    expect(stale.status).toBe(409);
    const injected = await request('/v1/me/profile', jsonInit('PATCH', { id: bob.id }, auth(alice, { 'If-Match': '"0"' })));
    expect(injected.status).toBe(400);
  });

  it('entitlements, trial claim and DB guard mapping', async () => {
    const free = dataEnvelope(Entitlements).parse(await (await request('/v1/me/entitlements', { headers: auth(alice) })).json()).data;
    expect(free).toMatchObject({ planCode: 'free', accessState: 'free', billingAccountId: null });
    expect(free.features.length).toBeGreaterThan(0);
    expect(free.serviceMode).toBe('free_open_launch');
    expect(free.limits.storageBytes).toBe(200_000_000);
    const disabled = await request('/v1/billing/trial:claim', { method: 'POST', headers: auth(alice, { 'Idempotency-Key': crypto.randomUUID() }) });
    expect(disabled.status).toBe(403);
    expect(ErrorResponse.parse(await disabled.json()).error.code).toBe('trial_disabled_during_free_launch');
    const operator = await createUser('operator');
    await grantRole(operator.id, 'admin');
    let recordedBy = operator.id;
    if (classroomOwnerSchema()) {
      // A plain administrator (admin role, not the classroom owner) must not change the service flag.
      const refused = await patchFreeLaunch(operator.id, false);
      expect([400, 403], 'non-owner administrator refused').toContain(refused.status);
      recordedBy = authorizedOperator(operator.id);
    }
    // Exercise the legacy policy only on the disposable DB, then restore the launch default.
    await setFreeLaunch(recordedBy, false);
    try {
      const deniedStudent = await request('/v1/billing/trial:claim', { method: 'POST', headers: auth(alice, { 'Idempotency-Key': crypto.randomUUID() }) });
      expect(deniedStudent.status).toBe(403);
      expect(ErrorResponse.parse(await deniedStudent.json()).error.code).toBe('trial_disabled_during_free_launch');
      const student = await legacyRequest('/v1/billing/trial:claim', { method: 'POST', headers: auth(alice, { 'Idempotency-Key': crypto.randomUUID() }) });
      expect(student.status).toBe(403);
      expect(ErrorResponse.parse(await student.json()).error.code).toBe('role_required');

      await grantRole(alice.id);
      const deniedTeacher = await request('/v1/billing/trial:claim', { method: 'POST', headers: auth(alice, { 'Idempotency-Key': crypto.randomUUID() }) });
      expect(deniedTeacher.status).toBe(403);
      expect(ErrorResponse.parse(await deniedTeacher.json()).error.code).toBe('trial_disabled_during_free_launch');
      const unchanged = dataEnvelope(Entitlements).parse(await (await request('/v1/me/entitlements', { headers: auth(alice) })).json()).data;
      expect(unchanged.planCode).toBe('free');
      const claimed = await legacyRequest('/v1/billing/trial:claim', { method: 'POST', headers: auth(alice, { 'Idempotency-Key': crypto.randomUUID() }) });
      expect(claimed.status).toBe(200);
      expect(dataEnvelope(Subscription).parse(await claimed.json()).data).toMatchObject({ planCode: 'pro', source: 'trial', status: 'active' });

      const again = await legacyRequest('/v1/billing/trial:claim', { method: 'POST', headers: auth(alice, { 'Idempotency-Key': crypto.randomUUID() }) });
      expect(again.status).toBe(409);
      expect(ErrorResponse.parse(await again.json()).error.details).toEqual([{ issue: 'trial_already_claimed' }]);

      const pro = dataEnvelope(Entitlements).parse(await (await request('/v1/me/entitlements', { headers: auth(alice) })).json()).data;
      expect(pro).toMatchObject({ planCode: 'pro', accessState: 'active' });
      // Bob is unaffected by Alice's subscription.
      const bobs = dataEnvelope(Entitlements).parse(await (await request('/v1/me/entitlements', { headers: auth(bob) })).json()).data;
      expect(bobs.planCode).toBe('free');
    } finally {
      await setFreeLaunch(recordedBy, true);
    }
  });

  it('lists only the caller’s sessions and revoke-all ends them', async () => {
    const res = await request('/v1/me/sessions', { headers: auth(bob) });
    expect(res.status).toBe(200);
    const sessions = z.object({ data: z.array(DeviceSession) }).parse(await res.json()).data;
    expect(sessions.filter((s) => s.current)).toHaveLength(1);
    expect(sessions.map((s) => s.id)).toContain(claimsOf(bob.token).session_id);
    expect(sessions.map((s) => s.id)).not.toContain(claimsOf(alice.token).session_id);

    expect((await request('/v1/me/sessions:revoke-all', { method: 'POST', headers: auth(bob) })).status).toBe(204);
    const afterwards = await request('/v1/me/sessions', { headers: auth(bob) });
    expect(afterwards.status).toBe(401);
    expect(ErrorResponse.parse(await afterwards.json()).error.code).toBe('session_revoked');
    // Alice is still signed in.
    expect((await request('/v1/me/sessions', { headers: auth(alice) })).status).toBe(200);
  });

  it('rejects a banned account with a still-valid token (restored ban_duration state)', async () => {
    // Synthetic user on the disposable stack. Never a real or restored account.
    const banned = await createUser('banned');
    expect((await request('/v1/me', { headers: auth(banned) })).status).toBe(200);
    const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${banned.id}`, {
      method: 'PUT',
      headers: { ...serverHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ban_duration: '876000h' }),
    });
    expect(res.status, 'ban synthetic user').toBe(200);
    // Every authenticated route, the profile read included, must refuse the dead session with 401.
    for (const path of ['/v1/me', '/v1/me/sessions', '/v1/me/entitlements']) {
      const denied = await request(path, { headers: auth(banned) });
      expect(denied.status, path).toBe(401);
      expect(ErrorResponse.parse(await denied.json()).error.code).toBe('session_revoked');
    }
    expect((await request('/v1/me', { headers: auth(alice) })).status).toBe(200);
  });

  it('serves the catalog with the publishable key', async () => {
    const plans = z.object({ data: z.array(Plan) }).parse(await (await request('/v1/catalog/plans')).json()).data;
    expect(plans.map((p) => p.code).sort()).toEqual(['education', 'free', 'pro']);
    const features = z.object({ data: z.array(Feature) }).parse(await (await request('/v1/catalog/features')).json()).data;
    expect(features.length).toBe(101);
    const addons = z.object({ data: z.array(Addon) }).parse(await (await request('/v1/catalog/addons')).json()).data;
    expect(addons.length).toBeGreaterThan(0);
  });

  it('reads the maintenance flag from the DB', async () => {
    const res = await request('/v1/client-compat');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { maintenance: boolean } }).data.maintenance).toBe(false);
  });

  it('keeps the teacher role request disabled', async () => {
    const res = await request('/v1/me/roles:request-teacher', { method: 'POST', headers: auth(alice) });
    expect(res.status).toBe(403);
  });
});


// Backup write freeze at the database (docs/backend/BACKUP_WRITE_FREEZE.md). Clients reach Supabase Auth and
// PostgREST without the Worker, so WRITE_FREEZE alone is not a freeze. Exercised as the non-superuser postgres
// role (database owner, pg_signal_backend), the same rights the hosted project gives the operator.
describe.skipIf(!enabled)('Database write freeze (disposable stack)', () => {
  const containers = () => execFileSync(dockerBin, dockerArgs(['ps', '--filter', 'name=supabase_db_', '--format', '{{.Names}}']), { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean);
  const psql = (sql: string) => {
    const names = containers();
    expect(names).toHaveLength(1);
    return execFileSync(dockerBin, dockerArgs(['exec', '-i', names[0]!, 'psql', '-X', '-At', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1']),
      { input: sql, encoding: 'utf8' }).trim();
  };
  // New sessions pick up the database default; pooled API connections must be replaced.
  const operatorSql = (name: string) => readFileSync(fileURLToPath(import.meta.url + '/../../../../../scripts/backup-write-freeze/' + name), 'utf8');
  const freezeSql = operatorSql('freeze.sql');
  const releaseSql = operatorSql('release.sql');
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  async function until<T>(probe: () => Promise<T | undefined>, label: string): Promise<T> {
    for (let i = 0; i < 40; i++) {
      try { const v = await probe(); if (v !== undefined) return v; } catch { /* reconnecting */ }
      await sleep(250);
    }
    throw Error(label);
  }
  const patchProfile = (user: { id: string; token: string }, name: string) => fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${user.id}`, {
    method: 'PATCH', headers: { apikey: PUBLISHABLE, Authorization: `Bearer ${user.token}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ display_name: name }),
  });
  const pgCode = async (res: Response) => ((await res.json().catch(() => ({}))) as { code?: string }).code;

  it('blocks user, service and Auth writes while reads stay up; release restores writes', async () => {
    expect(SUPABASE_URL).toMatch(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
    const email = `ct-it-freeze-${crypto.randomUUID()}@example.test`;
    const password = `It-${crypto.randomUUID()}`;
    const created = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, { method: 'POST', headers: { ...serverHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, email_confirm: true }) });
    expect(created.status).toBeLessThan(300);
    const login = await (await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, { method: 'POST',
      headers: { apikey: PUBLISHABLE, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })).json() as
      { access_token: string; refresh_token: string; user: { id: string } };
    const user = { id: login.user.id, token: login.access_token };
    expect((await patchProfile(user, 'Before freeze')).status).toBeLessThan(300);

    try {
      // The operator files themselves, so the test proves the documented procedure.
      expect(psql(freezeSql)).toMatch(/\n\d+$/);
      // Reads recover first: proves the API is up, so the write failures below are the freeze, not an outage.
      await until(async () => ((await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${user.id}&select=id`, {
        headers: { apikey: PUBLISHABLE, Authorization: `Bearer ${user.token}` } })).status === 200 ? true : undefined), 'PostgREST read');
      await until(async () => ((await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: { apikey: PUBLISHABLE, Authorization: `Bearer ${user.token}` } })).status === 200 ? true : undefined), 'Auth read');
      expect((await request('/v1/me', { headers: auth(user) })).status).toBe(200); // Worker read path, live session RPC included
      // RPCs to STABLE functions run read-only in PostgREST and stay available (the guard itself is one).
      const stableRpc = await until(async () => { const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/classtime_write_freeze_guard`, { method: 'POST',
        headers: { ...serverHeaders(), 'Content-Type': 'application/json' }, body: '{}' }); return r.status === 404 ? undefined : r; }, 'schema reload');
      expect(stableRpc.status).toBe(204); // void function, read-only transaction passed the guard

      const direct = await patchProfile(user, 'During freeze');
      expect([direct.status, await pgCode(direct)]).toEqual([405, '25006']); // read_only_sql_transaction
      const service = await fetch(`${SUPABASE_URL}/rest/v1/service_feature_flags?code=eq.free_launch_mode`, { method: 'PATCH',
        headers: { ...serverHeaders(), 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ enabled: false }) });
      expect([service.status, await pgCode(service)]).toEqual([405, '25006']);
      // The API surface cannot reach set_config / SET to lift the default.
      const lift = await fetch(`${SUPABASE_URL}/rest/v1/rpc/set_config`, { method: 'POST', headers: { ...serverHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ setting_name: 'default_transaction_read_only', new_value: 'off', is_local: false }) });
      expect(lift.status).toBeGreaterThanOrEqual(400);
      // Supabase Auth writes sessions and refresh tokens: sign-in, refresh, sign-up and admin create all fail.
      const authWrites = [
        fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: PUBLISHABLE, 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }) }),
        fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: { apikey: PUBLISHABLE, 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: login.refresh_token }) }),
        fetch(`${SUPABASE_URL}/auth/v1/admin/users`, { method: 'POST', headers: { ...serverHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: `ct-it-frozen-${crypto.randomUUID()}@example.test`, password, email_confirm: true }) }),
      ];
      for (const res of await Promise.all(authWrites)) expect(res.status).toBeGreaterThanOrEqual(400);
      expect(psql(`select count(*) from auth.users where email like 'ct-it-frozen-%';`)).toBe('0');
      expect(psql('show default_transaction_read_only;')).toBe('on'); // a fresh operator session is read-only as well
      expect(psql(`select display_name from public.profiles where id = '${user.id}';`)).toBe('Before freeze');
    } finally {
      // A new session is read-only too, so the operator must lift it for this session before the reset.
      psql(releaseSql);
    }

    expect(psql('select coalesce((select array_to_string(setconfig, \',\') from pg_db_role_setting where setdatabase = (select oid from pg_database where datname = \'postgres\') and setrole = 0), \'\');'))
      .not.toMatch(/default_transaction_read_only/);
    expect(psql("select count(*) from pg_db_role_setting s join pg_roles r on r.oid = s.setrole where r.rolname = 'authenticator' and array_to_string(s.setconfig, ',') like '%db_pre_request%';")).toBe('0');
    // v3 release keeps the guard as a no-op until PostgREST has reloaded (run-final-backup.ps1 drops it afterwards).
    expect(psql("select to_regprocedure('public.classtime_write_freeze_guard()') is not null;")).toBe('t');
    const recovered = await until(async () => { const r = await patchProfile(user, 'After freeze'); return r.status < 300 ? r : undefined; }, 'write after release');
    expect(recovered.status).toBeLessThan(300);
    const relogin = await until(async () => { const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, { method: 'POST',
      headers: { apikey: PUBLISHABLE, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) }); return r.status === 200 ? r : undefined; }, 'sign-in after release');
    expect(relogin.status).toBe(200);
    // The operator's follow-up step removes the no-op guard; writes keep working afterwards.
    psql('drop function if exists public.classtime_write_freeze_guard();');
    expect(psql("select to_regprocedure('public.classtime_write_freeze_guard()') is null;")).toBe('t');
    const afterDrop = await until(async () => { const r = await patchProfile(user, 'After guard removal'); return r.status < 300 ? r : undefined; }, 'write after guard removal');
    expect(afterDrop.status).toBeLessThan(300);
  });
});
