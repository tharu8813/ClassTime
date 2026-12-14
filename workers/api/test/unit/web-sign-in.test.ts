import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { WebSignInLink, dataEnvelope } from '../../../../packages/api-contract/src/index.ts';
import { webSiteOrigin } from '../../src/routes/me.ts';
import { fakeDb } from '../helpers/fake-db.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const serverEnv = (extra: Record<string, string> = {}) => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test', ...extra } as Env);
const HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071829';

function authDb(overrides: Record<string, unknown> = {}) {
  return fakeDb({}, {
    [`GET /auth/v1/admin/users/${TEST_USER_ID}`]: () => Response.json({ id: TEST_USER_ID, email: 'kim@example.test', banned_until: null, ...overrides }),
    'POST /auth/v1/admin/generate_link': () => Response.json({ action_link: 'https://x.supabase.co/auth/v1/verify?token=secret', hashed_token: HASH, verification_type: 'magiclink' }),
  });
}

async function call(body: unknown, db = authDb(), bindings = serverEnv(), rateLimit = async () => true) {
  const { request, signer } = await makeTestApp({ fetch: db.fetch, rateLimit });
  const text = JSON.stringify(body);
  const res = await request('/v1/me/web-sign-in-link', {
    method: 'POST',
    headers: { ...bearer(await signer.sign(validClaims())), 'Content-Type': 'application/json', 'Content-Length': String(text.length) },
    body: text,
  }, bindings);
  return { res, db };
}

describe('POST /v1/me/web-sign-in-link', () => {
  it('returns a one-time link to the account confirm page for the caller only, without sending email', async () => {
    const { res, db } = await call({ page: 'support' });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const { url } = dataEnvelope(WebSignInLink).parse(await res.json()).data;
    const parsed = new URL(url);
    expect(parsed.origin).toBe('https://account-dev.class-time.app');
    expect(parsed.pathname).toBe('/account/auth/confirm/');
    expect(Object.fromEntries(parsed.searchParams)).toEqual({ token_hash: HASH, type: 'magiclink', next: 'support' });
    // Never leaks the email or the Auth action link.
    expect(url).not.toContain('kim@');
    expect(url).not.toContain('supabase');

    const [generate] = db.callsTo('POST', '/auth/v1/admin/generate_link');
    expect(generate?.body).toEqual({ type: 'magiclink', email: 'kim@example.test' });
    expect(generate?.headers.get('apikey')).toBe('sb_secret_test');
  });

  it('rejects unknown pages and extra fields before calling Auth', async () => {
    for (const body of [{ page: 'admin' }, { page: 'profile', email: 'other@example.test' }, {}]) {
      const { res, db } = await call(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(db.callsTo('POST', '/auth/v1/admin/generate_link')).toHaveLength(0);
    }
  });

  it('refuses a suspended account and answers 429 when the per-user limit is reached', async () => {
    const banned = await call({ page: 'profile' }, authDb({ banned_until: '2999-01-01T00:00:00Z' }));
    expect(banned.res.status).toBe(403);
    expect(banned.db.callsTo('POST', '/auth/v1/admin/generate_link')).toHaveLength(0);
    const limited = await call({ page: 'profile' }, authDb(), serverEnv(), async () => false);
    expect(limited.res.status).toBe(429);
  });

  it('fails closed without the server key', async () => {
    const { res, db } = await call({ page: 'profile' }, authDb(), { ...env, SUPABASE_SECRET_KEY: '' } as Env);
    expect(res.status).toBe(503);
    expect(db.callsTo('POST', '/auth/v1/admin/generate_link')).toHaveLength(0);
  });

  it('uses WEB_SITE_URL only when it is a bare https origin', () => {
    expect(webSiteOrigin(undefined)).toBe('https://account-dev.class-time.app');
    expect(webSiteOrigin('https://class-time.app')).toBe('https://class-time.app');
    expect(webSiteOrigin('https://class-time.app/')).toBe('https://class-time.app');
    for (const bad of ['http://class-time.app', 'https://u:p@class-time.app', 'https://class-time.app/x', 'https://class-time.app?a=1', 'nope']) {
      expect(webSiteOrigin(bad), bad).toBe('https://account-dev.class-time.app');
    }
  });
});
