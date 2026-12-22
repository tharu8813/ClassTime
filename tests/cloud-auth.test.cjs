'use strict';
// Phase 2A: online-account sign-in, refresh rotation, expiry, concurrency, offline and safeStorage.
// Everything runs against tests/helpers/cloud-fake-server.cjs on 127.0.0.1 — never a real project.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCloudAuth, mapAuthError, tokenExpiry } = require('../electron/cloud/auth.cjs');
const { createApiClient } = require('../electron/cloud/api-client.cjs');
const { createSessionStore } = require('../electron/cloud/session-store.cjs');
const { createCloudStatus } = require('../electron/cloud/status.cjs');
const { resolveCloudConfig } = require('../electron/cloud/config.cjs');
const { startFakeCloud, fakeSafeStorage, PUBLISHABLE_KEY, USER, fakeJwt } = require('./helpers/cloud-fake-server.cjs');

function setup(t, fake, { safeStorage = fakeSafeStorage(), online = () => true, clock = { now: Date.now() }, userData } = {}) {
  const dir = userData || fs.mkdtempSync(path.join(os.tmpdir(), 'ct-cloud-auth-'));
  if (!userData) t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = resolveCloudConfig({ packaged: false, env: { CLASSTIME_API_URL: fake.base, CLASSTIME_SUPABASE_URL: fake.base, CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY } });
  const logs = [], changes = [];
  const now = () => clock.now;
  const log = line => logs.push(line);
  const store = createSessionStore({ userData: dir, safeStorage, log });
  const status = createCloudStatus({ config, isOnline: online, now });
  const auth = createCloudAuth({ config, fetch: globalThis.fetch, store, status, log, now, onChange: state => changes.push(state) });
  const api = createApiClient({ baseUrl: config.apiBaseUrl, fetch: globalThis.fetch, auth, status, log, now, sleep: () => Promise.resolve() });
  auth.setApi(api);
  return { dir, auth, api, store, status, logs, changes, clock, file: path.join(dir, 'cloud-session.json') };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
async function waitFor(check) { for (let i = 0; i < 100; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 5)); } assert.fail('condition not reached'); }
function assertNoSecrets(text, fake, extra = []) {
  const secrets = [...fake.state.accessTokens.keys(), ...fake.state.refreshTokens, ...fake.state.usedRefreshTokens, USER.password, PUBLISHABLE_KEY, ...extra];
  for (const secret of secrets) assert.ok(!String(text).includes(secret), 'a token, key or password leaked');
}

test('sign-in keeps the access token in memory, stores only the encrypted refresh token and loads the profile', async t => {
  const fake = await startFakeCloud(); t.after(fake.close);
  const ctx = setup(t, fake);
  await assert.rejects(ctx.auth.signIn({ email: USER.email, password: 'wrong password' }), error => error.code === 'invalid_credentials' && error.message === '이메일 또는 비밀번호가 올바르지 않습니다.');
  const state = await ctx.auth.signIn({ email: ` ${USER.email} `, password: USER.password });
  assert.equal(state.signedIn, true);
  assert.equal(state.remembered, true);
  assert.equal(state.verified, true);
  const signIn = fake.state.calls.find(call => call.query === '?grant_type=password' && call.body.includes('correct'));
  assert.equal(signIn.headers.apikey, PUBLISHABLE_KEY, 'publishable key only');
  assert.equal(signIn.headers.authorization, undefined);
  await waitFor(() => ctx.auth.publicState().profileStatus === 'loaded');
  const loaded = ctx.auth.publicState();
  assert.equal(loaded.displayName, '테스트 학생');
  assert.deepEqual(loaded.roles, ['student']);
  assert.deepEqual(Object.keys(loaded).sort(), ['apiConfigured', 'configured', 'displayName', 'email', 'entitlementsSummary', 'loginGeneration', 'profileStatus', 'reason', 'rememberAvailable', 'remembered', 'roles', 'signedIn', 'verified', 'webConfigured']);
  assert.ok(Number.isSafeInteger(loaded.loginGeneration));
  assert.equal(loaded.loginGeneration,state.loginGeneration);
  assert.equal(loaded.loginGeneration,ctx.auth.getLoginGeneration());
  const saved = fs.readFileSync(ctx.file, 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(saved)).sort(), ['format', 'savedAt', 'secret', 'userId', 'version']);
  assertNoSecrets(saved, fake);
  assert.ok(!saved.includes(USER.email), 'e-mail is inside the encrypted part');
  assertNoSecrets(JSON.stringify(ctx.changes), fake);
  assertNoSecrets(ctx.logs.join('\n'), fake, [USER.email]);
});

test('the access-token lifetime comes from the server response, not a fixed 3600 seconds', async t => {
  const fake = await startFakeCloud({ expiresIn: 120 }); t.after(fake.close);
  const clock = { now: Date.now() };
  const ctx = setup(t, fake, { clock });
  await ctx.auth.signIn({ email: USER.email, password: USER.password });
  const first = await ctx.auth.getAccessToken();
  clock.now += 59_000; // 61 s left: still outside the 60 s margin
  assert.equal(await ctx.auth.getAccessToken(), first);
  assert.equal(fake.state.refreshCalls, 0);
  clock.now += 2_000; // 59 s left: refresh now
  const second = await ctx.auth.getAccessToken();
  assert.notEqual(second, first);
  assert.equal(fake.state.refreshCalls, 1);
  // expires_at is used when expires_in is missing, then the token's own exp; nothing → refused.
  const start = 1_000_000_000_000;
  assert.equal(tokenExpiry({ expires_at: start / 1000 + 900 }, start, () => start), start + 900_000);
  assert.equal(tokenExpiry({ access_token: fakeJwt({ exp: start / 1000 + 300 }) }, start, () => start), start + 300_000);
  assert.throws(() => tokenExpiry({ access_token: 'opaque' }, start, () => start), error => error.code === 'invalid_response');
  fake.state.omitExpiry = true;
  fake.state.signInResponse = null;
  const other = setup(t, fake);
  // A response without any expiry information is refused instead of guessing a lifetime.
  const realFetch = globalThis.fetch;
  const opaque = createCloudAuth({ config: resolveCloudConfig({ packaged: false, env: { CLASSTIME_SUPABASE_URL: fake.base, CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY } }),
    fetch: async (url, init) => { const response = await realFetch(url, init); const body = await response.json(); body.access_token = 'opaque-token'; return new Response(JSON.stringify(body), { status: response.status }); },
    store: other.store });
  await assert.rejects(opaque.signIn({ email: USER.email, password: USER.password }), error => error.code === 'invalid_response');
  assert.equal(opaque.publicState().signedIn, false);
});

test('refresh tokens rotate: each new token is saved and the old one is never reused', async t => {
  const fake = await startFakeCloud({ expiresIn: 30 }); t.after(fake.close);
  const ctx = setup(t, fake);
  await ctx.auth.signIn({ email: USER.email, password: USER.password });
  const decode = () => JSON.parse(fakeSafeStorage().decryptString(Buffer.from(JSON.parse(fs.readFileSync(ctx.file, 'utf8')).secret, 'base64'))).refreshToken;
  const original = decode();
  await ctx.auth.getAccessToken(); // 30 s lifetime < 60 s margin: refreshes
  const rotated = decode();
  assert.notEqual(rotated, original);
  assert.ok(fake.state.usedRefreshTokens.has(original));
  assert.ok(fake.state.refreshTokens.has(rotated));
  const calls = fake.state.calls.filter(call => call.query === '?grant_type=refresh_token').map(call => JSON.parse(call.body).refresh_token);
  assert.equal(new Set(calls).size, calls.length, 'a refresh token is sent once');
});

test('concurrent requests share one refresh, and concurrent 401 responses refresh only once', async t => {
  const fake = await startFakeCloud({ expiresIn: 3600, delayMs: 15 }); t.after(fake.close);
  const clock = { now: Date.now() };
  const ctx = setup(t, fake, { clock });
  await ctx.auth.signIn({ email: USER.email, password: USER.password });
  await waitFor(() => ctx.auth.publicState().profileStatus === 'loaded');
  clock.now += 3_590_000; // near expiry: every caller needs a refresh
  const tokens = await Promise.all(Array.from({ length: 8 }, () => ctx.auth.getAccessToken()));
  assert.equal(new Set(tokens).size, 1);
  assert.equal(fake.state.refreshCalls, 1);
  // The server says the token expired (e.g. clock skew): 6 parallel API calls, one refresh, all succeed.
  fake.expireAll();
  fake.state.meCalls = 0;
  const results = await Promise.all(Array.from({ length: 6 }, () => ctx.api.request('GET', '/v1/me')));
  assert.equal(results.every(result => result.data.displayName === '테스트 학생'), true);
  assert.equal(fake.state.refreshCalls, 2);
  assert.equal(fake.state.meCalls, 12, 'each call: one 401 and one retry');
});

test('a rejected or reused refresh token signs this PC out and asks to sign in again; local data stays', async t => {
  const fake = await startFakeCloud({ expiresIn: 3600 }); t.after(fake.close);
  const ctx = setup(t, fake);
  await ctx.auth.signIn({ email: USER.email, password: USER.password });
  fake.state.refreshResponse = { status: 400, body: { code: 400, error_code: 'refresh_token_already_used', msg: 'Invalid Refresh Token: Already Used' } };
  fake.expireAll();
  await assert.rejects(ctx.api.request('GET', '/v1/me'), error => error.code === 'session_expired');
  const state = ctx.auth.publicState();
  assert.equal(state.signedIn, false);
  assert.equal(state.reason.code, 'session_expired');
  assert.equal(fs.existsSync(ctx.file), false);
  // session_revoked from the Worker also ends the local session at once.
  fake.state.refreshResponse = null;
  await ctx.auth.signIn({ email: USER.email, password: USER.password });
  fake.state.meResponse = { status: 401, body: { error: { code: 'session_revoked' } } };
  await assert.rejects(ctx.api.request('GET', '/v1/me'), error => error.code === 'session_revoked');
  assert.equal(ctx.auth.publicState().signedIn, false);
  assert.equal(ctx.auth.publicState().reason.code, 'session_revoked');
});

test('offline: no request with an expired token, the session is kept and verified later', async t => {
  const fake = await startFakeCloud({ expiresIn: 120 }); t.after(fake.close);
  const clock = { now: Date.now() };
  let online = true;
  const ctx = setup(t, fake, { clock, online: () => online });
  await ctx.auth.signIn({ email: USER.email, password: USER.password });
  await waitFor(() => ctx.auth.publicState().profileStatus === 'loaded');
  online = false; clock.now += 600_000;
  const before = fake.state.calls.length;
  await assert.rejects(ctx.api.request('GET', '/v1/me'), error => error.code === 'network_unavailable');
  assert.equal(fake.state.calls.length, before, 'nothing was sent while offline');
  assert.equal(ctx.auth.publicState().signedIn, true);
  assert.equal(ctx.status.snapshot().connectivity, 'offline');
  // The server is unreachable (OS says online): the refresh fails as a network error and the session stays.
  online = true;
  await fake.close();
  await assert.rejects(ctx.auth.getAccessToken(), error => error.code === 'network_unavailable');
  assert.equal(ctx.auth.publicState().signedIn, true);
  assert.equal(fs.existsSync(ctx.file), true);
});

test('safeStorage unavailable: sign-in works for this run only, nothing is written in plain text', async t => {
  const fake = await startFakeCloud(); t.after(fake.close);
  const safeStorage = fakeSafeStorage({ available: false });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-cloud-nosafe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'cloud-session.json'), '{"format":"classtime-cloud-session","version":1}');
  const ctx = setup(t, fake, { safeStorage, userData: dir });
  assert.equal(ctx.auth.publicState().rememberAvailable, false);
  const state = await ctx.auth.signIn({ email: USER.email, password: USER.password });
  assert.equal(state.signedIn, true);
  assert.equal(state.remembered, false);
  assert.equal(fs.existsSync(ctx.file), false, 'no session file, and an old one is removed');
  assert.equal(safeStorage.encrypt, 0);
  assert.deepEqual(fs.readdirSync(dir), []);
  // A restart cannot restore it.
  const restarted = setup(t, fake, { safeStorage, userData: dir });
  assert.equal((await restarted.auth.restore()).signedIn, false);
});

test('restore reads disk only; background verification refreshes; a damaged or foreign file is discarded', async t => {
  const fake = await startFakeCloud(); t.after(fake.close);
  const first = setup(t, fake);
  await first.auth.signIn({ email: USER.email, password: USER.password });
  await waitFor(() => first.auth.publicState().profileStatus === 'loaded');
  const calls = fake.state.calls.length;
  const second = setup(t, fake, { userData: first.dir });
  const restored = await second.auth.restore();
  assert.equal(restored.signedIn, true);
  assert.equal(restored.verified, false);
  assert.equal(restored.email, USER.email);
  assert.equal(fake.state.calls.length, calls, 'start-up makes no network call');
  const verified = await second.auth.verifyInBackground();
  assert.equal(verified.verified, true);
  assert.equal(verified.profileStatus, 'loaded');
  // Copied from another Windows account / damaged: decrypt fails → removed, signed out.
  const record = JSON.parse(fs.readFileSync(first.file, 'utf8'));
  fs.writeFileSync(first.file, JSON.stringify({ ...record, secret: Buffer.from('not-encrypted').toString('base64') }));
  const third = setup(t, fake, { userData: first.dir });
  assert.equal((await third.auth.restore()).signedIn, false);
  assert.equal(fs.existsSync(first.file), false);
});

test('sign-out is local first; global sign-out revokes other devices; a late refresh cannot bring the session back', async t => {
  const fake = await startFakeCloud(); t.after(fake.close);
  const ctx = setup(t, fake);
  await ctx.auth.signIn({ email: USER.email, password: USER.password });
  const local = await ctx.auth.signOut({ scope: 'local' });
  assert.deepEqual(local, { ok: true, remote: 'done' });
  assert.deepEqual(fake.state.logouts, ['local']);
  assert.equal(fs.existsSync(ctx.file), false);
  assert.equal(ctx.auth.publicState().signedIn, false);
  await ctx.auth.signIn({ email: USER.email, password: USER.password });
  assert.deepEqual(await ctx.auth.signOut({ scope: 'global' }), { ok: true, remote: 'done' });
  assert.deepEqual(fake.state.logouts, ['local', 'global']);
  // Server unreachable: still signed out locally, the caller learns the remote step failed.
  await ctx.auth.signIn({ email: USER.email, password: USER.password });
  fake.state.hang = true;
  const quick = createCloudAuth({ config: resolveCloudConfig({ packaged: false, env: { CLASSTIME_SUPABASE_URL: fake.base, CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY } }), fetch: globalThis.fetch, store: ctx.store, timeoutMs: 50 });
  fake.state.hang = false;
  await quick.signIn({ email: USER.email, password: USER.password });
  fake.state.hang = true;
  assert.deepEqual(await quick.signOut({ scope: 'global' }), { ok: true, remote: 'failed' });
  assert.equal(quick.publicState().signedIn, false);
  fake.state.hang = false;
  // Sign-out while a refresh is in flight.
  fake.state.delayMs = 40;
  const racer = setup(t, fake);
  fake.state.delayMs = 0;
  await racer.auth.signIn({ email: USER.email, password: USER.password });
  fake.state.delayMs = 40;
  const pending = racer.auth.refresh().catch(error => error);
  await racer.auth.signOut({ scope: 'local' });
  const outcome = await pending;
  assert.equal(outcome.code, 'session_expired');
  await settle();
  assert.equal(racer.auth.publicState().signedIn, false);
  assert.equal(fs.existsSync(racer.file), false, 'the rotated token from the late refresh was not saved');
});

test('Supabase Auth errors map to the documented codes without revealing whether an account exists', () => {
  assert.equal(mapAuthError(400, { error_code: 'invalid_credentials', msg: 'Invalid login credentials' }).code, 'invalid_credentials');
  assert.equal(mapAuthError(400, { error: 'invalid_grant', error_description: 'Invalid login credentials' }).code, 'invalid_credentials');
  assert.equal(mapAuthError(400, { error_code: 'user_not_found' }).code, 'invalid_credentials');
  assert.equal(mapAuthError(400, { error_code: 'email_not_confirmed', msg: 'Email not confirmed' }).code, 'email_not_confirmed');
  assert.equal(mapAuthError(429, { error_code: 'over_request_rate_limit' }).code, 'rate_limited');
  assert.equal(mapAuthError(400, { error_code: 'user_banned' }).code, 'account_unavailable');
  assert.equal(mapAuthError(503, {}).code, 'upstream_unavailable');
  assert.equal(mapAuthError(400, { error_code: 'refresh_token_not_found' }, { refreshing: true }).code, 'session_expired');
  assert.equal(mapAuthError(500, {}, { refreshing: true }).code, 'upstream_unavailable', 'a server failure keeps the session');
});

test('input is validated before any request; nothing is sent when the account is not configured', async () => {
  const calls = [];
  const fetch = async (...args) => { calls.push(args); throw new Error('must not be called'); };
  const store = { canPersist: () => true, load: async () => null, save: async () => true, clear: async () => {} };
  const unconfigured = createCloudAuth({ config: resolveCloudConfig({ packaged: true }), fetch, store });
  await assert.rejects(unconfigured.signIn({ email: USER.email, password: 'x' }), error => error.code === 'not_configured');
  const configured = createCloudAuth({ config: resolveCloudConfig({ packaged: false, env: { CLASSTIME_SUPABASE_URL: 'https://auth.example.test', CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY } }), fetch, store });
  for (const payload of [null, [], {}, { email: 'no-at-sign', password: 'x' }, { email: USER.email, password: '' }, { email: USER.email, password: 'x'.repeat(1025) }, { email: 1, password: 2 }])
    await assert.rejects(configured.signIn(payload), error => error.code === 'invalid_request');
  assert.equal(calls.length, 0);
  assert.equal(await configured.getAccessToken(), null);
});


test('review session binding never refreshes or adopts the next login token', async t => {
  const fake=await startFakeCloud();t.after(fake.close);
  const ctx=setup(t,fake);
  assert.equal(ctx.auth.captureReviewSession(),null);
  await ctx.auth.signIn({email:USER.email,password:USER.password});
  await waitFor(()=>ctx.auth.publicState().profileStatus==='loaded');
  const binding=ctx.auth.captureReviewSession();
  assert.ok(binding?.isCurrent());
  const token=await binding.getAccessToken();
  assert.equal(await binding.handleUnauthorized(token,'token_expired'),null);
  assert.equal(fake.state.refreshCalls,0);
  await ctx.auth.signIn({email:USER.email,password:USER.password});
  assert.equal(binding.isCurrent(),false,'even same-account re-login invalidates previous operations');
  await assert.rejects(binding.getAccessToken(),{code:'sync_cancelled'});
  await waitFor(()=>ctx.auth.publicState().profileStatus==='loaded');
  const next=ctx.auth.captureReviewSession();
  assert.ok(next.isCurrent());
  await ctx.auth.signOut();
  assert.equal(next.isCurrent(),false);
  await assert.rejects(next.getAccessToken(),{code:'sync_cancelled'});
  assert.equal(ctx.auth.captureReviewSession(),null);
});

test('review collaboration port rejects stale login response and disables 401 refresh and network retry',async t=>{
  const {createCollaborationReviewSessionPort}=require('../electron/cloud/sync/collaboration-review-session.cjs');
  const fake=await startFakeCloud();t.after(fake.close);
  const ctx=setup(t,fake);
  const config={source:'development',apiBaseUrl:fake.base,supabaseUrl:fake.base};
  let calls=0,mode='401',release,entered;
  const started=new Promise(r=>{entered=r;});
  const pending=new Promise(r=>{release=r;});
  const fetch=async(url,init)=>{
    calls++;
    assert.equal(url,fake.base+'/v1/multi-teacher/invitations');
    assert.ok(init.headers.Authorization.startsWith('Bearer '));
    if(mode==='network')throw new Error('synthetic offline');
    if(mode==='401')return new Response(JSON.stringify({error:{code:'token_expired'}}),{status:401});
    entered();await pending;
    return new Response(JSON.stringify({data:{status:'ok',items:[]}}),{status:200});
  };
  const options={config,auth:ctx.auth,fetch,now:()=>ctx.clock.now};
  assert.equal(createCollaborationReviewSessionPort(options),null);
  assert.equal(createCollaborationReviewSessionPort({...options,review:true,config:{...config,source:'installed'}}),null);
  assert.equal(createCollaborationReviewSessionPort({...options,review:true,config:{...config,supabaseUrl:'https://example.invalid'}}),null);
  const port=createCollaborationReviewSessionPort({...options,review:true});
  assert.equal(port.capture(),null);
  await ctx.auth.signIn({email:USER.email,password:USER.password});
  await waitFor(()=>ctx.auth.publicState().profileStatus==='loaded');
  const session=port.capture();assert.ok(port.isCurrent(session));
  await assert.rejects(session.client.inbox(),{code:'session_expired'});
  assert.equal(calls,1);assert.equal(fake.state.refreshCalls,0);
  mode='network';
  await assert.rejects(session.client.inbox(),{code:'network_unavailable'});
  assert.equal(calls,2);
  mode='pending';
  const task=session.client.inbox();
  await started;
  await ctx.auth.signOut();
  release();
  await assert.rejects(task,{code:'sync_cancelled'});
  assert.equal(port.isCurrent(session),false);
  await assert.rejects(session.client.inbox(),{code:'sync_cancelled'});
  assert.equal(calls,3);
});

test('checkSession: a session ended on another device (all-device sign-out, password change) signs this PC out on the next focus check', async t => {
  const fake = await startFakeCloud({ expiresIn: 3600 }); t.after(fake.close);
  const clock = { now: Date.now() };
  const ctx = setup(t, fake, { clock });
  await ctx.auth.signIn({ email: USER.email, password: USER.password });
  await waitFor(() => ctx.auth.publicState().profileStatus === 'loaded');
  const before = fake.state.meCalls;
  // Still alive: a quiet check keeps the shown profile (no "loading" flash) and stays signed in.
  const changesBefore = ctx.changes.length;
  assert.equal((await ctx.auth.checkSession()).signedIn, true);
  assert.equal(fake.state.meCalls, before + 1);
  assert.ok(ctx.changes.slice(changesBefore).every(state => state.profileStatus !== 'loading'), 'no loading flash on a background check');
  // Throttled: a second focus within a minute sends nothing.
  await ctx.auth.checkSession();
  assert.equal(fake.state.meCalls, before + 1);
  // Ended elsewhere: the Worker's live-session check answers 401 session_revoked.
  fake.state.meResponse = { status: 401, body: { error: { code: 'session_revoked' } } };
  clock.now += 61_000;
  const state = await ctx.auth.checkSession();
  assert.equal(state.signedIn, false);
  assert.equal(state.reason.code, 'session_revoked');
  assert.match(state.reason.message, /비밀번호/);
  assert.equal(fs.existsSync(ctx.file), false);
  // Signed out: nothing more is sent.
  clock.now += 61_000;
  const calls = fake.state.meCalls;
  await ctx.auth.checkSession();
  assert.equal(fake.state.meCalls, calls);
});

test('checkSession sends nothing while offline and keeps the session', async t => {
  const fake = await startFakeCloud({ expiresIn: 3600 }); t.after(fake.close);
  let online = true;
  const ctx = setup(t, fake, { online: () => online });
  await ctx.auth.signIn({ email: USER.email, password: USER.password });
  await waitFor(() => ctx.auth.publicState().profileStatus === 'loaded');
  online = false;
  await new Promise(resolve => setTimeout(resolve, 0));
  const calls = fake.state.meCalls;
  ctx.status.reportOffline('network_unavailable');
  assert.equal((await ctx.auth.checkSession({ minIntervalMs: 0 })).signedIn, true);
  assert.equal(fake.state.meCalls, calls);
});
