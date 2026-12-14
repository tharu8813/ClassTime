import assert from 'node:assert/strict';
import test from 'node:test';
import { AUTH_MESSAGES, classifyAuthError, createAdminAuth } from '../assets/admin-auth.mjs';
import { passwordResetUrl } from '../assets/admin.mjs';

const CONFIG = { authBaseUrl: 'https://ubwtikzzocuusknonxwp.supabase.co', publishableKey: 'sb_publishable_testkey123' };
const FAKE_TOKEN = 'synthetic-access-token';

function fakeFetch(responses) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    return new Response(next.body === undefined ? null : JSON.stringify(next.body), { status: next.status ?? 200 });
  };
  return { impl, calls };
}

const ok = (extra = {}) => ({ body: { access_token: FAKE_TOKEN, expires_in: 3600, user: { email: 'op@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' }, ...extra } });

test('auth refuses missing, http or secret-key configuration', () => {
  assert.equal(createAdminAuth({ config: {} }), null);
  assert.equal(createAdminAuth({ config: { ...CONFIG, authBaseUrl: 'http://ubwtikzzocuusknonxwp.supabase.co' } }), null);
  assert.equal(createAdminAuth({ config: { ...CONFIG, publishableKey: ['sb', 'secret', 'abcdefghijk'].join('_') } }), null);
});

test('password sign-in keeps the token in memory and sends only the publishable key', async () => {
  let clock = 1_000_000;
  const { impl, calls } = fakeFetch([ok(), { status: 204 }]);
  const auth = createAdminAuth({ config: CONFIG, fetchImpl: impl, now: () => clock });
  const result = await auth.signIn({ email: ' op@example.test ', password: 'pw' });
  assert.equal(result.ok, true);
  assert.equal(calls[0].url, 'https://ubwtikzzocuusknonxwp.supabase.co/auth/v1/token?grant_type=password');
  assert.equal(calls[0].init.headers.apikey, CONFIG.publishableKey);
  assert.equal(calls[0].init.credentials, 'omit');
  assert.deepEqual(JSON.parse(calls[0].init.body), { email: 'op@example.test', password: 'pw' });
  assert.equal(auth.getToken(), FAKE_TOKEN);
  clock += 3600 * 1000;
  assert.equal(auth.getToken(), null, 'expired session is dropped');
  assert.equal(auth.session(), null);
});

test('unconfirmed email is refused and its session is closed', async () => {
  const { impl, calls } = fakeFetch([ok({ user: { email: 'op@example.test', email_confirmed_at: null } }), { status: 204 }]);
  const auth = createAdminAuth({ config: CONFIG, fetchImpl: impl });
  assert.deepEqual(await auth.signIn({ email: 'op@example.test', password: 'pw' }), { ok: false, code: 'email_not_confirmed' });
  assert.equal(auth.getToken(), null);
  assert.match(calls[1].url, /\/auth\/v1\/logout\?scope=local$/);
});

test('auth errors map to messages without revealing account existence', async () => {
  assert.equal(classifyAuthError(400, { error_code: 'invalid_credentials' }), 'invalid_credentials');
  assert.equal(classifyAuthError(400, { error_code: 'email_not_confirmed' }), 'email_not_confirmed');
  assert.equal(classifyAuthError(429, {}), 'rate_limited');
  assert.equal(classifyAuthError(500, {}), 'unavailable');
  for (const code of ['invalid_credentials', 'email_not_confirmed', 'rate_limited', 'unavailable']) assert.ok(AUTH_MESSAGES[code]);
  const { impl } = fakeFetch([{ status: 400, body: { error_code: 'invalid_credentials' } }]);
  const auth = createAdminAuth({ config: CONFIG, fetchImpl: impl });
  assert.deepEqual(await auth.signIn({ email: 'x@example.test', password: 'bad' }), { ok: false, code: 'invalid_credentials' });
  assert.deepEqual(await auth.signIn({ email: 'no-at-sign', password: 'x' }), { ok: false, code: 'invalid_request' });
});

test('sign-out clears the token before calling the server', async () => {
  const { impl, calls } = fakeFetch([ok(), { status: 204 }]);
  const auth = createAdminAuth({ config: CONFIG, fetchImpl: impl });
  await auth.signIn({ email: 'op@example.test', password: 'pw' });
  const pending = auth.signOut();
  assert.equal(auth.getToken(), null);
  assert.deepEqual(await pending, { ok: true });
  assert.equal(calls[1].init.headers.Authorization, `Bearer ${FAKE_TOKEN}`);
});

test('password reset link accepts https only', () => {
  assert.equal(passwordResetUrl({ passwordResetUrl: 'https://account-dev.class-time.app/recover/' }), 'https://account-dev.class-time.app/recover/');
  assert.equal(passwordResetUrl({ passwordResetUrl: 'javascript:alert(1)' }), '');
  assert.equal(passwordResetUrl({}), '');
});
