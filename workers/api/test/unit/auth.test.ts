import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorResponse } from '../../../../packages/api-contract/src/index.ts';
import { parseBearer, resetRemoteKeySets, verifyAgainstSupabase } from '../../src/auth/jwt.ts';
import { notConnectedLiveSessionVerifier } from '../../src/auth/live-session.ts';
import { requireAuth } from '../../src/middleware/auth.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import {

  createSigner,
  hs256Token,
  nowSeconds,
  TEST_SUPABASE_URL,
  TEST_USER_ID,
  TEST_SESSION_ID,
  unsignedToken,
  validClaims,
} from '../helpers/tokens.ts';

// GET /v1/me checks the live session (verify_live_session); these cases exercise what comes after it.
const live = { liveSession: { isLive: async () => true } };

async function expect401(res: Response, code = 'unauthorized') {
  expect(res.status).toBe(401);
  const body = ErrorResponse.parse(await res.json());
  expect(body.error.code).toBe(code);
  expect(body.error.requestId).toBe(res.headers.get('X-Request-Id'));
  return body;
}

describe('GET /v1/me authentication failures (TEST_STRATEGY 2.1)', () => {
  it('no token → 401', async () => {
    const { request } = await makeTestApp(live);
    await expect401(await request('/v1/me'));
  });

  it.each([
    ['Basic dXNlcjpwYXNz'],
    ['Bearer'],
    ['Bearer not-a-jwt'],
    ['bearer a.b.c d'],
  ])('malformed Authorization %s → 401', async (header) => {
    const { request } = await makeTestApp(live);
    await expect401(await request('/v1/me', { headers: { Authorization: header } }));
  });

  it('wrong signature (other key, same kid) → 401', async () => {
    const { request } = await makeTestApp(live);
    const attacker = await createSigner('ES256', 'test-key-1');
    await expect401(await request('/v1/me', { headers: bearer(await attacker.sign(validClaims())) }));
  });

  it('unknown kid → 401', async () => {
    const { request } = await makeTestApp(live);
    const other = await createSigner('ES256', 'unknown-kid');
    await expect401(await request('/v1/me', { headers: bearer(await other.sign(validClaims())) }));
  });

  it('wrong iss → 401', async () => {
    const { request, signer } = await makeTestApp(live);
    const token = await signer.sign(validClaims({ iss: 'https://evil.example/auth/v1' }));
    await expect401(await request('/v1/me', { headers: bearer(token) }));
  });

  it('wrong aud → 401', async () => {
    const { request, signer } = await makeTestApp(live);
    const token = await signer.sign(validClaims({ aud: 'anon' }));
    await expect401(await request('/v1/me', { headers: bearer(token) }));
  });

  it('expired → 401 token_expired', async () => {
    const { request, signer } = await makeTestApp(live);
    const token = await signer.sign(validClaims({ iat: nowSeconds() - 7200, exp: nowSeconds() - 60 }));
    await expect401(await request('/v1/me', { headers: bearer(token) }), 'token_expired');
  });

  it('expired within the 30 s clock tolerance → accepted', async () => {
    const { request, signer } = await makeTestApp(live);
    const token = await signer.sign(validClaims({ exp: nowSeconds() - 10 }));
    expect((await request('/v1/me', { headers: bearer(token) })).status).toBe(200);
  });

  it('missing sub → 401', async () => {
    const { request, signer } = await makeTestApp(live);
    await expect401(await request('/v1/me', { headers: bearer(await signer.sign(validClaims({ sub: undefined }))) }));
  });

  it('missing session_id → 401', async () => {
    const { request, signer } = await makeTestApp(live);
    await expect401(await request('/v1/me', { headers: bearer(await signer.sign(validClaims({ session_id: undefined }))) }));
  });

  it('missing exp → 401', async () => {
    const { request, signer } = await makeTestApp(live);
    await expect401(await request('/v1/me', { headers: bearer(await signer.sign(validClaims({ exp: undefined }))) }));
  });

  it.each([
    ['sub', { sub: 'not-a-uuid' }],
    ['session_id', { session_id: '12345' }],
    ['role anon', { role: 'anon' }],
    ['role service_role', { role: 'service_role' }],
  ])('invalid %s → 401', async (_name, claims) => {
    const { request, signer } = await makeTestApp(live);
    await expect401(await request('/v1/me', { headers: bearer(await signer.sign(validClaims(claims))) }));
  });

  it('HS256 token (legacy shared secret) → 401', async () => {
    const { request } = await makeTestApp(live);
    await expect401(await request('/v1/me', { headers: bearer(await hs256Token(validClaims())) }));
  });

  it('alg none → 401', async () => {
    const { request } = await makeTestApp(live);
    await expect401(await request('/v1/me', { headers: bearer(unsignedToken(validClaims())) }));
  });

  it('roles in user_metadata/app_metadata are ignored', async () => {
    const { request, signer } = await makeTestApp(live);
    const token = await signer.sign(validClaims({ user_metadata: { role: 'admin' }, app_metadata: { roles: ['admin'] } }));
    const res = await request('/v1/me', { headers: bearer(token) });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { roles: string[] } }).data.roles).toEqual(['student']);
  });

  it('accepts RS256 keys too', async () => {
    const rsa = await createSigner('RS256', 'rsa-key');
    const { request } = await makeTestApp(live, rsa);
    expect((await request('/v1/me', { headers: bearer(await rsa.sign(validClaims())) })).status).toBe(200);
  });

  it('failed auth counts against the public IP limit → 429', async () => {
    const { request } = await makeTestApp({ ...live, rateLimit: async (_env, scope) => scope !== 'public' });
    const res = await request('/v1/me', { headers: { Authorization: 'Bearer a.b.c', 'CF-Connecting-IP': '192.0.2.1' } });
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
  });
});

describe('parseBearer', () => {
  it('rejects oversized tokens', () => {
    expect(parseBearer(`Bearer ${'a'.repeat(5000)}.${'b'.repeat(5000)}.c`)).toBeNull();
  });
});

describe('verify_live_session interface', () => {
  it('fails closed with 503 when no verifier is connected', async () => {
    const { app, request, signer } = await makeTestApp({ ...live, liveSession: notConnectedLiveSessionVerifier });
    app.get('/v1/test-live', requireAuth({ liveSession: true }), (c) => c.json({ data: {} }));
    const res = await request('/v1/test-live', { headers: bearer(await signer.sign(validClaims())) });
    expect(res.status).toBe(503);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('upstream_unavailable');
  });

  it('answers 401 session_revoked when the verifier says the session is gone', async () => {
    const seen: unknown[] = [];
    const { app, request, signer } = await makeTestApp({ ...live,
      liveSession: { isLive: async (input) => { seen.push(input); return false; } },
    });
    app.get('/v1/test-live', requireAuth({ liveSession: true }), (c) => c.json({ data: {} }));
    const res = await request('/v1/test-live', { headers: bearer(await signer.sign(validClaims())) });
    await expect401(res, 'session_revoked');
    expect(seen).toEqual([expect.objectContaining({ actorId: TEST_USER_ID })]);
  });
});

describe('remote JWKS (Supabase /auth/v1/.well-known/jwks.json)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetRemoteKeySets();
  });

  const noWait = () => undefined;

  it('fetches the JWKS once and reuses it', async () => {
    const signer = await createSigner();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      expect(url).toBe(`${TEST_SUPABASE_URL}/auth/v1/.well-known/jwks.json`);
      return Response.json({ keys: [signer.jwk] });
    });
    const token = await signer.sign(validClaims());
    await expect(verifyAgainstSupabase(token, TEST_SUPABASE_URL, noWait)).resolves.toMatchObject({ sub: TEST_USER_ID });
    await expect(verifyAgainstSupabase(token, TEST_SUPABASE_URL, noWait)).resolves.toMatchObject({ sub: TEST_USER_ID });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('picks up a rotated key (new kid) after the cooldown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const oldKey = await createSigner('ES256', 'old');
      const newKey = await createSigner('ES256', 'new');
      let published = [oldKey.jwk];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ keys: published }));
      await verifyAgainstSupabase(await oldKey.sign(validClaims()), TEST_SUPABASE_URL, noWait);
      published = [oldKey.jwk, newKey.jwk];
      vi.setSystemTime(Date.now() + 31_000);
      const result = await verifyAgainstSupabase(await newKey.sign(validClaims()), TEST_SUPABASE_URL, noWait);
      expect(result.sub).toBe(TEST_USER_ID);
    } finally {
      vi.useRealTimers();
    }
  });

  it('maps a JWKS outage to 503 upstream_unavailable, not 401', async () => {
    const signer = await createSigner();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('boom', { status: 500 }));
    await expect(verifyAgainstSupabase(await signer.sign(validClaims()), TEST_SUPABASE_URL, noWait))
      .rejects.toMatchObject({ code: 'upstream_unavailable' });
  });

  it('maps a network failure to 503 upstream_unavailable', async () => {
    const signer = await createSigner();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    await expect(verifyAgainstSupabase(await signer.sign(validClaims()), TEST_SUPABASE_URL, noWait))
      .rejects.toMatchObject({ code: 'upstream_unavailable' });
  });
});


describe('verified password AMR for future admin challenge service', () => {
  it('propagates signed password AMR after normal token/session verification', async () => {
    const sessionCalls: unknown[] = [];
    let live = true;
    const { app, request, signer } = await makeTestApp({
      fetch: async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        expect(url.origin).toBe(TEST_SUPABASE_URL);
        expect(url.pathname).toBe('/rest/v1/rpc/verify_live_session');
        expect(init?.method).toBe('POST');
        sessionCalls.push(JSON.parse(String(init?.body)));
        return Response.json(live);
      },
    });
    app.get('/v1/test-admin-amr', requireAuth({ liveSession: true }), c =>
      c.json({ passwordAuthenticatedAt: c.get('auth').passwordAuthenticatedAt ?? null }));
    const now = nowSeconds();
    for (const [claims, expected] of [
      [{ is_anonymous: false, iat: now, amr: [{ method: 'password', timestamp: now-1 }] }, now-1],
      [{ is_anonymous: false, iat: now, amr: [{ method: 'otp', timestamp: now-1 }] }, null],
      [{ is_anonymous: false, iat: now, user_metadata: { amr: [{ method: 'password', timestamp: now-1 }] } }, null],
      [{ is_anonymous: true, iat: now, amr: [{ method: 'password', timestamp: now-1 }] }, null],
      [{ is_anonymous: false, iat: now, client_id: 'oauth-client', amr: [{ method: 'password', timestamp: now-1 }] }, null],
      [{ is_anonymous: false, iat: now, amr: [{ method: 'password', timestamp: now+1 }] }, null],
      [{ is_anonymous: false, iat: now, amr: [{ method: 'password', timestamp: String(now-1) }] }, null],
    ] as const) {
      const token = await signer.sign(validClaims(claims));
      const res = await request('/v1/test-admin-amr', { headers: bearer(token) });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ passwordAuthenticatedAt: expected });
    }
    expect(sessionCalls).toHaveLength(7);
    for (const call of sessionCalls) expect(call).toEqual({ p_user_id: TEST_USER_ID, p_session_id: TEST_SESSION_ID });
    live = false;
    const token = await signer.sign(validClaims({
      is_anonymous: false, iat: now, amr: [{ method: 'password', timestamp: now-1 }],
    }));
    await expect401(await request('/v1/test-admin-amr', { headers: bearer(token) }), 'session_revoked');
    expect(sessionCalls).toHaveLength(8);
  });
});
