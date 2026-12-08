'use strict';
// Phase 2A: desktop API client and endpoint configuration against a fake 127.0.0.1 server.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApiClient, clientHeader, redactText, redactHeaders } = require('../electron/cloud/api-client.cjs');
const { resolveCloudConfig, safeResolveCloudConfig } = require('../electron/cloud/config.cjs');
const { MESSAGES } = require('../electron/cloud/errors.cjs');
const { startFakeCloud, PUBLISHABLE_KEY, fakeJwt } = require('./helpers/cloud-fake-server.cjs');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const noSleep = sleeps => ms => { sleeps.push(ms); return Promise.resolve(); };

test('installed apps use only the fixed endpoints; development builds may override them safely', () => {
  const env = { CLASSTIME_API_URL: 'http://127.0.0.1:8787/', CLASSTIME_SUPABASE_URL: 'http://localhost:54321', CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY, CLASSTIME_ACCOUNT_WEB_URL: 'https://account.example.test/app' };
  const installed = resolveCloudConfig({ packaged: true, env });
  assert.equal(installed.source, 'installed');
  assert.equal(installed.apiBaseUrl, '');
  assert.equal(installed.authConfigured, false, 'the production endpoints are not decided yet, so an installed app is not configured');
  const dev = resolveCloudConfig({ packaged: false, env });
  assert.equal(dev.apiBaseUrl, 'http://127.0.0.1:8787');
  assert.equal(dev.supabaseUrl, 'http://localhost:54321');
  assert.equal(dev.webAccountUrl, 'https://account.example.test/app');
  assert.equal(dev.authConfigured, true);
  // A packaged default can never be plain http, even on loopback.
  assert.throws(() => resolveCloudConfig({ packaged: true, defaults: { apiBaseUrl: 'http://127.0.0.1:1', supabaseUrl: '', publishableKey: '', webAccountUrl: '' } }), /https/);
  assert.throws(() => resolveCloudConfig({ packaged: false, env: { CLASSTIME_API_URL: 'http://evil.example.test' } }), /https/);
  assert.throws(() => resolveCloudConfig({ packaged: false, env: { CLASSTIME_API_URL: 'https://user:pw@api.example.test' } }), /계정/);
  // Secret keys are refused outright.
  assert.throws(() => resolveCloudConfig({ packaged: false, env: { CLASSTIME_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_abcdefghijkl' } }), /비밀 키/);
  assert.throws(() => resolveCloudConfig({ packaged: false, env: { CLASSTIME_SUPABASE_PUBLISHABLE_KEY: fakeJwt({ role: 'service_role' }) } }), /anon/);
  assert.equal(resolveCloudConfig({ packaged: false, env: { CLASSTIME_SUPABASE_PUBLISHABLE_KEY: fakeJwt({ role: 'anon' }), CLASSTIME_SUPABASE_URL: 'https://x.example.test' } }).authConfigured, true);
  // A broken override does not stop the app: it falls back to "not configured".
  const logs = [];
  const fallback = safeResolveCloudConfig({ packaged: false, env: { CLASSTIME_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_abcdefghijkl' } }, message => logs.push(message));
  assert.equal(fallback.authConfigured, false);
  assert.equal(fallback.source, 'development');
  assert.ok(!logs.join('\n').includes('sb_secret_abcdefghijkl'.slice(10)));
});

test('ClassTime-Client header matches the Worker parser and every contract error code has a desktop message', () => {
  // workers/api/src/version.ts CLIENT_HEADER
  const workerPattern = /^(student|editor|web)\/(\d{1,4}\.\d{1,4}\.\d{1,4})(?: \([A-Za-z0-9_.-]{1,40}\))?$/;
  assert.match(clientHeader('student', '2.0.1'), workerPattern);
  assert.match(clientHeader('teacher', '2.0.1-beta.3', 'win32-x64'), workerPattern);
  assert.equal(clientHeader('teacher', '2.0.1', 'win32-x64'), 'editor/2.0.1 (win32-x64)');
  assert.equal(clientHeader('student', 'garbage', 'a b/c'), 'student/0.0.0 (abc)');
  const source = fs.readFileSync(path.join(__dirname, '..', 'packages', 'api-contract', 'src', 'errors.ts'), 'utf8');
  const block = source.slice(source.indexOf('ERROR_HTTP_STATUS'), source.indexOf('ERROR_MESSAGES_KO'));
  const codes = [...block.matchAll(/^\s{2}([a-z_]+):\s*\d{3},/gm)].map(match => match[1]);
  assert.ok(codes.length >= 20, 'contract error codes were found');
  for (const code of codes) assert.ok(MESSAGES[code], `desktop message for ${code}`);
});

test('requests carry request id, client header and token; errors follow the contract; logs never contain tokens', async t => {
  const fake = await startFakeCloud(); t.after(fake.close);
  const token = fakeJwt({ sub: 'x', role: 'authenticated' });
  fake.state.accessTokens.set(token, { expired: false, userId: '11111111-2222-4333-8444-555555555555' });
  const logs = [];
  const client = createApiClient({ baseUrl: fake.base, fetch: globalThis.fetch, role: 'teacher', version: '2.0.1', platform: 'win32-x64',
    auth: { getAccessToken: async () => token, handleUnauthorized: async () => null }, log: line => logs.push(line) });
  const me = await client.request('GET', '/v1/me');
  assert.equal(me.data.displayName, '테스트 학생');
  const call = fake.state.calls.at(-1);
  assert.match(call.headers['x-request-id'], UUID);
  assert.equal(call.headers['classtime-client'], 'editor/2.0.1 (win32-x64)');
  assert.equal(call.headers.authorization, `Bearer ${token}`);
  assert.equal(me.requestId, call.headers['x-request-id']);
  await assert.rejects(client.request('GET', '/v1/nothing-here'), error => error.code === 'not_found' && error.status === 404 && UUID.test(error.requestId));
  // Public calls send no Authorization header.
  await client.request('GET', '/v1/client-compat', { auth: false });
  assert.equal(fake.state.calls.at(-1).headers.authorization, undefined);
  // Only relative /v1 paths: an absolute URL could carry the token to another host.
  for (const bad of ['https://evil.example.test/v1/me', '//evil.example.test/v1/me', '/v1/../auth', '/health', 'v1/me']) await assert.rejects(client.request('GET', bad), TypeError);
  // Redirects are refused, never followed with the token.
  const before = fake.state.calls.length;
  await assert.rejects(client.request('GET', '/v1/redirect', { retry: false }), error => error.code === 'network_unavailable');
  assert.equal(fake.state.calls.length, before + 1);
  const text = logs.join('\n');
  assert.ok(logs.some(line => line.includes('GET /v1/me 200')));
  assert.ok(!text.includes(token) && !text.toLowerCase().includes('authorization'), 'no token or header in logs');
  assert.deepEqual(redactHeaders({ Authorization: `Bearer ${token}`, apikey: PUBLISHABLE_KEY, Accept: 'application/json' }), { Authorization: '[REDACTED]', apikey: '[REDACTED]', Accept: 'application/json' });
  assert.ok(!redactText(`failed Authorization: Bearer ${token} {"refresh_token":"rt_abc123"} ${token}`).match(/rt_abc123|eyJ/));
});

test('retries only network errors, 429 and 5xx, with backoff; POST only with an Idempotency-Key', async t => {
  const fake = await startFakeCloud(); t.after(fake.close);
  const sleeps = [];
  const client = createApiClient({ baseUrl: fake.base, fetch: globalThis.fetch, sleep: noSleep(sleeps), random: () => 0 });
  fake.state.meResponse = { status: 503, body: { error: { code: 'upstream_unavailable', message: '잠시 후' } } };
  await assert.rejects(client.request('GET', '/v1/me', { auth: false }), error => error.code === 'upstream_unavailable');
  assert.equal(fake.state.meCalls, 4, 'one attempt plus three retries');
  assert.deepEqual(sleeps, [1000, 2000, 4000]);
  const ids = fake.state.calls.slice(-4).map(call => call.headers['x-request-id']);
  assert.equal(new Set(ids).size, 1, 'retries keep the request id');
  // Not retried: 4xx and POST without a key.
  fake.state.meCalls = 0; fake.state.meResponse = { status: 409, body: { error: { code: 'revision_conflict' } } };
  await assert.rejects(client.request('GET', '/v1/me', { auth: false }), error => error.code === 'revision_conflict');
  assert.equal(fake.state.meCalls, 1);
  fake.state.meCalls = 0; fake.state.meResponse = { status: 502, body: {} };
  await assert.rejects(client.request('POST', '/v1/me', { auth: false, body: {} }), error => error.code === 'upstream_unavailable');
  assert.equal(fake.state.meCalls, 1);
  fake.state.meCalls = 0;
  const key = '6f1e3c2a-1b2c-4d5e-8f90-123456789abc';
  await assert.rejects(client.request('POST', '/v1/me', { auth: false, body: {}, idempotencyKey: key }));
  assert.equal(fake.state.meCalls, 4);
  assert.equal(fake.state.calls.at(-1).headers['idempotency-key'], key);
  // Retry-After is honoured; one that is too long is returned to the caller at once.
  sleeps.length = 0; fake.state.meCalls = 0;
  fake.state.meResponse = { status: 429, body: { error: { code: 'rate_limited' } }, headers: { 'Retry-After': '2' } };
  await assert.rejects(client.request('GET', '/v1/me', { auth: false }));
  assert.deepEqual(sleeps, [2000, 2000, 2000]);
  sleeps.length = 0; fake.state.meCalls = 0;
  fake.state.meResponse = { status: 429, body: { error: { code: 'rate_limited' } }, headers: { 'Retry-After': '3600' } };
  await assert.rejects(client.request('GET', '/v1/me', { auth: false }), error => error.code === 'rate_limited' && error.retryAfterMs === 3_600_000);
  assert.equal(fake.state.meCalls, 1);
  // Unknown codes fall back to the HTTP status; long or markup messages are not shown.
  fake.state.meResponse = { status: 418, body: { error: { message: '<script>x</script>' } } };
  await assert.rejects(client.request('GET', '/v1/me', { auth: false, retry: false }), error => error.code === 'invalid_request' && !error.message.includes('<'));
});

test('network failure and timeouts become local codes and mark the connection offline', async t => {
  const fake = await startFakeCloud(); t.after(fake.close);
  const reports = [];
  const status = { reportOffline: code => reports.push(code), reportOnline: () => reports.push('online') };
  const sleeps = [];
  const timed = createApiClient({ baseUrl: fake.base, fetch: globalThis.fetch, status, sleep: noSleep(sleeps), timeouts: { connectMs: 80, totalMs: 200 } });
  fake.state.hang = true;
  await assert.rejects(timed.request('GET', '/v1/client-compat', { auth: false, retry: false }), error => error.code === 'network_timeout');
  fake.state.hang = false;
  const port = new URL(fake.base).port;
  await fake.close();
  const down = createApiClient({ baseUrl: `http://127.0.0.1:${port}`, fetch: globalThis.fetch, status, sleep: noSleep(sleeps) });
  await assert.rejects(down.request('GET', '/v1/client-compat', { auth: false }), error => error.code === 'network_unavailable');
  assert.deepEqual(reports.slice(0, 1), ['network_timeout']);
  assert.ok(reports.filter(code => code === 'network_unavailable').length === 4, 'GET retried three times while offline');
  // Not configured: no request at all.
  const fetchCalls = [];
  const none = createApiClient({ baseUrl: '', fetch: (...args) => { fetchCalls.push(args); } });
  await assert.rejects(none.request('GET', '/v1/me'), error => error.code === 'not_configured');
  assert.equal(fetchCalls.length, 0);
});
