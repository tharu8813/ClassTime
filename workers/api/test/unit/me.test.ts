import { describe, expect, it } from 'vitest';
import { ErrorResponse, Me, dataEnvelope } from '../../../../packages/api-contract/src/index.ts';
import { profileRevision } from '../../src/db/profiles.ts';
import { bearer, fakeSupabase, makeTestApp } from '../helpers/app.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

// GET /v1/me checks the live session (verify_live_session); these cases exercise what comes after it.
const live = { liveSession: { isLive: async () => true } };

describe('GET /v1/me', () => {
  it('returns the profile and roles read with the caller token (RLS path)', async () => {
    const supabase = fakeSupabase({ roles: ['teacher', 'student'] });
    const { request, signer } = await makeTestApp({ ...live, fetch: supabase.fetch });
    const token = await signer.sign(validClaims());
    const res = await request('/v1/me', { headers: { ...bearer(token), 'ClassTime-Client': 'editor/2.0.1 (win32-x64)' } });
    expect(res.status).toBe(200);
    const body = dataEnvelope(Me).parse(await res.json());
    expect(body.data).toEqual({
      id: TEST_USER_ID,
      displayName: '테스트 사용자',
      avatarUrl: null,
      locale: 'ko-KR',
      roles: ['student', 'teacher'],
      revision: body.data.revision,
    });
    expect(res.headers.get('ETag')).toBe(`"${body.data.revision}"`);
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    expect(supabase.calls.map((call) => call.url.pathname).sort()).toEqual(['/rest/v1/profiles', '/rest/v1/user_roles']);
    for (const call of supabase.calls) {
      expect(call.url.origin).toBe('http://supabase.test');
      // User token + publishable key only. No secret / service_role key exists in Phase 1.
      expect(call.headers.get('Authorization')).toBe(`Bearer ${token}`);
      expect(call.headers.get('apikey')).toBe('sb_publishable_test_only');
    }
    const profileCall = supabase.calls.find((call) => call.url.pathname === '/rest/v1/profiles');
    expect(profileCall?.url.searchParams.get('id')).toBe(`eq.${TEST_USER_ID}`);
    const rolesCall = supabase.calls.find((call) => call.url.pathname === '/rest/v1/user_roles');
    expect(rolesCall?.url.searchParams.get('user_id')).toBe(`eq.${TEST_USER_ID}`);
  });

  it('drops unknown role values', async () => {
    const { request, signer } = await makeTestApp({ ...live, fetch: fakeSupabase({ roles: ['student', 'superuser'] }).fetch });
    const res = await request('/v1/me', { headers: bearer(await signer.sign(validClaims())) });
    expect(dataEnvelope(Me).parse(await res.json()).data.roles).toEqual(['student']);
  });

  it('answers 404 when RLS hides the profile', async () => {
    const { request, signer } = await makeTestApp({ ...live, fetch: fakeSupabase({ profile: null }).fetch });
    const res = await request('/v1/me', { headers: bearer(await signer.sign(validClaims())) });
    expect(res.status).toBe(404);
  });

  it('retries a Supabase 5xx once, then answers 502 without upstream text', async () => {
    const supabase = fakeSupabase({ status: 500 });
    const { request, signer } = await makeTestApp({ ...live, fetch: supabase.fetch });
    const res = await request('/v1/me', { headers: bearer(await signer.sign(validClaims())) });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(ErrorResponse.parse(JSON.parse(text)).error.code).toBe('upstream_unavailable');
    expect(text).not.toMatch(/secret_table|42P01|relation/);
    expect(supabase.calls).toHaveLength(4); // 2 tables × (1 try + 1 retry)
  });

  it('answers 503 when Supabase is unreachable', async () => {
    const { request, signer } = await makeTestApp({ ...live, fetch: fakeSupabase({ networkError: true }).fetch });
    const res = await request('/v1/me', { headers: bearer(await signer.sign(validClaims())) });
    expect(res.status).toBe(503);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('upstream_unavailable');
  });

  it('answers 401 when Supabase rejects the token', async () => {
    const { request, signer } = await makeTestApp({ ...live, fetch: fakeSupabase({ status: 401 }).fetch });
    const res = await request('/v1/me', { headers: bearer(await signer.sign(validClaims())) });
    expect(res.status).toBe(401);
  });

  it('is rate limited per user, not per IP', async () => {
    const keys: string[] = [];
    const { request, signer } = await makeTestApp({ ...live,
      rateLimit: async (_env, scope, key) => {
        keys.push(`${scope}:${key}`);
        return scope !== 'user';
      },
    });
    const res = await request('/v1/me', { headers: { ...bearer(await signer.sign(validClaims())), 'CF-Connecting-IP': '192.0.2.9' } });
    expect(res.status).toBe(429);
    expect(keys).toEqual([`user:user:${TEST_USER_ID}`]);
  });
});

describe('profileRevision', () => {
  it('is stable for equal state and changes with editable columns', () => {
    const base = { display_name: 'A', avatar_url: null, locale: 'ko-KR' };
    expect(profileRevision(base)).toBe(profileRevision({ ...base }));
    expect(profileRevision(base)).not.toBe(profileRevision({ ...base, display_name: 'B' }));
    expect(profileRevision(base)).not.toBe(profileRevision({ ...base, locale: 'en-US' }));
    expect(Number.isInteger(profileRevision(base))).toBe(true);
    expect(profileRevision(base)).toBeGreaterThanOrEqual(0);
  });
});
