'use strict';
// Phase 2A: cloud:* IPC role boundary, preload exposure and token-free responses.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { guardTeacherIpc, teacherChannel } = require('../electron/ipc-security.cjs');
const { createCloudServices, registerCloudHandlers, CHANNELS, WEB_PAGES } = require('../electron/cloud/ipc.cjs');
const { registerStudentCloudHandlers } = require('../electron/cloud/student-ipc.cjs');
const { ENROLLMENT_CLOUD_CHANNELS } = require('../electron/cloud/enrollment/ipc.cjs');
const { LEARNING_CLOUD_CHANNELS } = require('../electron/cloud/learning/ipc.cjs');
const { startFakeCloud, fakeSafeStorage, PUBLISHABLE_KEY, USER } = require('./helpers/cloud-fake-server.cjs');

function harness(t, { role = 'student', env = {}, safeStorage = fakeSafeStorage(), packaged = false, fetch = globalThis.fetch } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-cloud-ipc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const handlers = new Map(), opened = [], logs = [], notices = [];
  const ipc = { handle: (name, handler) => handlers.set(name, handler) };
  const contents = page => ({ mainFrame: { url: `classtime://app/src/${page}.html` } });
  const main = contents(role), preview = contents('student'), tutor = contents('student');
  const pages = new WeakMap([[main, role], [preview, 'preview']]); // the AI tutor window is not an app page
  const guarded = guardTeacherIpc(ipc, role, new WeakSet(role === 'teacher' ? [main] : []), pages);
  const services = createCloudServices({ role, version: '2.0.1', packaged, userData: dir, safeStorage, fetch, isOnline: () => true, env,
    log: line => logs.push(line), notify: payload => notices.push(payload) });
  registerCloudHandlers(guarded, { services, shell: { openExternal: async url => { opened.push(url); } } });
  const invoke = (name, payload, sender = main) => handlers.get(name)({ sender, senderFrame: sender.mainFrame }, payload);
  return { dir, guarded, handlers, invoke, main, preview, tutor, services, opened, logs, notices };
}

test('only the Student/Editor main window may use cloud:*; preview and the AI tutor window are refused', async t => {
  for (const role of ['student', 'teacher']) {
    const h = harness(t, { role });
    assert.deepEqual([...h.handlers.keys()].sort(), [...CHANNELS].sort());
    const state = await h.invoke('cloud:auth-state');
    assert.equal(state.configured, false);
    for (const channel of CHANNELS) {
      await assert.rejects(async () => h.invoke(channel, {}, h.preview), /미리보기/);
      await assert.rejects(async () => h.invoke(channel, {}, h.tutor), /승인된 최상위/);
      // An iframe of the main page is not the top-level page.
      await assert.rejects(async () => h.handlers.get(channel)({ sender: h.main, senderFrame: { url: h.main.mainFrame.url } }, {}), /최상위/);
    }
  }
  // Future teacher-only cloud channels share the teacher boundary; account channels are for both apps.
  assert.equal(teacherChannel('cloud:workspace-sync', 'student'), true);
  assert.equal(teacherChannel('cloud:publish-create', 'teacher'), true);
  for (const channel of CHANNELS) assert.equal(teacherChannel(channel, 'student'), false);
  const handlers = new Map(), ipc = { handle: (name, handler) => handlers.set(name, handler) };
  const student = { mainFrame: { url: 'classtime://app/src/student.html' } };
  guardTeacherIpc(ipc, 'student', new WeakSet(), new WeakMap([[student, 'student']])).handle('cloud:workspace-sync', () => 'ran');
  assert.throws(() => handlers.get('cloud:workspace-sync')({ sender: student, senderFrame: student.mainFrame }), /교사 프로그램/);
});

test('IPC responses and logs never contain tokens, the password or the user id', async t => {
  const fake = await startFakeCloud(); t.after(fake.close);
  const env = { CLASSTIME_API_URL: fake.base, CLASSTIME_SUPABASE_URL: fake.base, CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY, CLASSTIME_ACCOUNT_WEB_URL: 'https://account.example.test/classtime' };
  const h = harness(t, { role: 'teacher', env });
  const outputs = [];
  const call = async (channel, payload) => { const result = await h.invoke(channel, payload); outputs.push(result); return result; };
  const wrong = await call('cloud:auth-sign-in', { email: USER.email, password: 'wrong secret value' });
  assert.deepEqual(wrong, { ok: false, error: { code: 'invalid_credentials', message: '이메일 또는 비밀번호가 올바르지 않습니다.' } });
  assert.equal((await call('cloud:auth-sign-in', { email: USER.email, password: USER.password, remember: true })).error.code, 'invalid_request', 'unknown fields are refused');
  assert.equal((await call('cloud:auth-sign-in', 'text')).error.code, 'invalid_request');
  const ok = await call('cloud:auth-sign-in', { email: USER.email, password: USER.password });
  assert.equal(ok.ok, true);
  assert.equal(ok.account.signedIn, true);
  await new Promise(resolve => setTimeout(resolve, 30));
  await call('cloud:auth-state');
  const status = await call('cloud:status', { check: true });
  assert.equal(status.connectivity, 'online');
  const compatCalls = fake.state.calls.filter(item => item.path === '/v1/client-compat').length;
  await call('cloud:status'); await call('cloud:status', { check: true });
  assert.equal(fake.state.calls.filter(item => item.path === '/v1/client-compat').length, compatCalls, 'plain status is a snapshot and checks are throttled');
  assert.deepEqual(status.queue, { available: false, pending: 0 });
  assert.equal(fake.state.calls.find(call => call.path === '/v1/client-compat').headers['classtime-client'].startsWith('editor/2.0.1'), true);
  await assert.rejects(async () => h.invoke('cloud:status', ['x']), /잘못된 요청/);
  const out = await call('cloud:auth-sign-out', { scope: 'global' });
  assert.equal(out.ok, true);
  assert.equal(out.account.signedIn, false);
  assert.equal((await call('cloud:auth-sign-out', { scope: 'everything' })).error.code, 'invalid_request');
  const everything = JSON.stringify(outputs) + JSON.stringify(h.notices) + h.logs.join('\n');
  const secrets = [...fake.state.accessTokens.keys(), ...fake.state.refreshTokens, ...fake.state.usedRefreshTokens, USER.password, 'wrong secret value', USER.id, PUBLISHABLE_KEY];
  for (const secret of secrets) assert.ok(!everything.includes(secret), `leaked: ${secret.slice(0, 6)}…`);
  assert.ok(h.notices.length > 0, 'renderer was told about the change');
});

test('cloud:auth-open-web opens only the allowed account pages of the configured site', async t => {
  const h = harness(t, { env: { CLASSTIME_ACCOUNT_WEB_URL: 'https://account.example.test/classtime' } });
  assert.deepEqual(await h.invoke('cloud:auth-open-web', { page: 'signup' }), { ok: true, signedIn: false });
  assert.deepEqual(await h.invoke('cloud:auth-open-web', { page: 'recover' }), { ok: true, signedIn: false });
  assert.deepEqual(await h.invoke('cloud:auth-open-web', { page: 'account' }), { ok: true, signedIn: false });
  assert.deepEqual(h.opened, ['https://account.example.test/classtime/account/signup/', 'https://account.example.test/classtime/account/recover/', 'https://account.example.test/classtime/account/profile/']);
  for (const payload of [{ page: 'https://evil.example.test' }, { page: '../admin' }, { page: 'toString' }, { url: 'https://account.example.test' }, null, 'signup'])
    assert.equal((await h.invoke('cloud:auth-open-web', payload)).error.code, 'invalid_request');
  assert.equal(h.opened.length, 3);
  assert.deepEqual(Object.keys(WEB_PAGES).sort(), ['account', 'recover', 'signup', 'support']);
  const none = harness(t);
  assert.equal((await none.invoke('cloud:auth-open-web', { page: 'signup' })).error.code, 'not_configured');
  assert.equal(none.opened.length, 0);
});

test('signed in: 계정 관리·고객지원 open the website already signed in with a one-time link to the same site only', async t => {
  const fake = await startFakeCloud();
  t.after(() => fake.close());
  const h = harness(t, { env: { CLASSTIME_API_URL: fake.base, CLASSTIME_SUPABASE_URL: fake.base, CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY, CLASSTIME_ACCOUNT_WEB_URL: 'https://account.example.test' } });
  await h.services.start();
  assert.equal((await h.invoke('cloud:auth-sign-in', { email: USER.email, password: USER.password })).ok, true);
  assert.deepEqual(await h.invoke('cloud:auth-open-web', { page: 'account' }), { ok: true, signedIn: true });
  assert.deepEqual(await h.invoke('cloud:auth-open-web', { page: 'support' }), { ok: true, signedIn: true });
  assert.match(h.opened[0], /^https:\/\/account\.example\.test\/account\/auth\/confirm\/\?token_hash=fakehash1abcdef&type=magiclink&next=profile$/);
  assert.match(h.opened[1], /next=support$/);
  // Sign-up and password reset never ask for a link.
  await h.invoke('cloud:auth-open-web', { page: 'signup' });
  assert.equal(fake.state.webLinks, 2);
  assert.equal(h.opened[2], 'https://account.example.test/account/signup/');
  // A link to any other site (or page) is not opened: the plain page is, without the token.
  for (const bad of ['https://evil.example.test/account/auth/confirm/?token_hash=x&type=magiclink&next=profile',
    'https://account.example.test/account/profile/?token_hash=x&type=magiclink&next=profile',
    'https://account.example.test/account/auth/confirm/?token_hash=x&type=signup&next=profile']) {
    fake.state.webLinkResponse = bad;
    assert.deepEqual(await h.invoke('cloud:auth-open-web', { page: 'account' }), { ok: true, signedIn: false });
    assert.equal(h.opened.at(-1), 'https://account.example.test/account/profile/');
  }
  assert.ok(!h.logs.join('\n').includes('fakehash'), 'the one-time token is never logged');
});

test('without a configured account nothing touches the network, at start-up or from the panel', async t => {
  const calls = [];
  const h = harness(t, { packaged: true, env: { CLASSTIME_API_URL: 'http://127.0.0.1:9' }, fetch: async (...args) => { calls.push(args); throw new Error('network'); } });
  const state = await h.services.start();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(state.configured, false);
  assert.equal(state.signedIn, false);
  assert.equal((await h.invoke('cloud:status', { check: true })).connectivity, 'not_configured');
  assert.equal((await h.invoke('cloud:auth-sign-in', { email: USER.email, password: USER.password })).error.code, 'not_configured');
  assert.equal(calls.length, 0);
  assert.deepEqual(fs.readdirSync(h.dir), []);
});

test('Student cloud IPC reports unconfigured with no service initialization, including invalid API config', async t => {
  for (const env of [{}, { CLASSTIME_API_URL: 'invalid' }]) {
    const h = harness(t, { env, fetch: () => assert.fail('unexpected network access') });
    const registered = registerStudentCloudHandlers(h.guarded, { services: h.services });
    assert.deepEqual(registered, { cloudEnrollment: null, cloudLearning: null });
    for (const channel of [...ENROLLMENT_CLOUD_CHANNELS, ...LEARNING_CLOUD_CHANNELS]) {
      const response = await h.invoke(channel);
      assert.equal(response.ok, false);
      assert.equal(response.error.code, 'not_configured');
      await assert.rejects(async () => h.invoke(channel, undefined, h.preview), /미리보기/);
    }
    assert.deepEqual(fs.readdirSync(h.dir), []);
    assert.equal(h.logs.length, env.CLASSTIME_API_URL ? 1 : 0);
  }
});

test('configured Student registers real services, keeps auth checks and surfaces initialization errors', async t => {
  const h = harness(t, { env: { CLASSTIME_API_URL: 'http://127.0.0.1:9' }, fetch: () => assert.fail('unexpected network access') });
  assert.throws(() => registerStudentCloudHandlers(h.guarded, { services: h.services }), /userData|learning/);
  const registered = registerStudentCloudHandlers(h.guarded, { services: h.services, userData: h.dir, learning: {} });
  assert.ok(registered.cloudEnrollment.service);
  assert.ok(registered.cloudLearning.service);
  assert.equal((await h.invoke('cloud:enrollment-list')).error.code, 'unauthorized');
  const response = await h.invoke('cloud:learning-list-announcements', { cloudWorkspaceId: '00000000-0000-4000-8000-000000000001' });
  assert.equal(response.error.code, 'unauthorized');
});

test('preload exposes the five cloud channels and a change listener, and refuses them in the preview window', async () => {
  const run = argv => {
    let bridge; const requests = [], listeners = new Map();
    vm.runInNewContext(fs.readFileSync(require.resolve('../electron/preload.cjs'), 'utf8'), {
      require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
        ipcRenderer: { invoke: async (...args) => { requests.push(args); return {}; }, on: (name, fn) => listeners.set(name, fn), removeListener: name => listeners.delete(name) },
        webUtils: {} }),
      process: { argv }, window: { addEventListener() {} }
    });
    return { bridge, requests, listeners };
  };
  const app = run([]);
  for (const channel of CHANNELS) await app.bridge.invoke(channel, {});
  assert.deepEqual(app.requests.map(([channel]) => channel), [...CHANNELS]);
  await assert.rejects(app.bridge.invoke('cloud:token', {}), /지원하지 않는/);
  const seen = [];
  const stop = app.bridge.onCloudChange(payload => seen.push(payload));
  app.listeners.get('cloud:changed')({}, { account: { signedIn: false } });
  assert.deepEqual(seen, [{ account: { signedIn: false } }]);
  stop();
  assert.equal(app.listeners.has('cloud:changed'), false);
  const preview = run(['--classtime-preview']);
  await assert.rejects(preview.bridge.invoke('cloud:auth-state'), /미리보기/);
  await assert.rejects(preview.bridge.invoke('cloud:entitlements'), /미리보기/);
  await assert.rejects(preview.bridge.invoke('cloud:workspace-list'), /미리보기/);
  assert.equal(preview.requests.length, 0);

  // Phase 4C preload channels and workspace change listener.
  const wsChannels = [
    'cloud:workspace-list', 'cloud:workspace-trash', 'cloud:workspace-create', 'cloud:workspace-open',
    'cloud:workspace-rename', 'cloud:workspace-duplicate', 'cloud:workspace-delete', 'cloud:workspace-restore', 'cloud:workspace-purge',
    'cloud:workspace-import-local', 'cloud:workspace-export-local', 'cloud:workspace-sync',
    'cloud:workspace-sync-status', 'cloud:workspace-conflict-detail', 'cloud:workspace-conflict-resolve',
    'cloud:workspace-quota'
  ];
  const prevLen = app.requests.length;
  for (const ch of wsChannels) await app.bridge.invoke(ch, {});
  assert.deepEqual(app.requests.slice(prevLen).map(([ch]) => ch), wsChannels);
  const wsSeen = [];
  const stopWs = app.bridge.onCloudWorkspaceChange(payload => wsSeen.push(payload));
  app.listeners.get('cloud:workspace-changed')({}, { workspaceId: 'ws-1', syncState: 'saved' });
  assert.deepEqual(wsSeen, [{ workspaceId: 'ws-1', syncState: 'saved' }]);
  stopWs();
  assert.equal(app.listeners.has('cloud:workspace-changed'), false);
});

test('cloud:entitlements requires configuration and sign-in, and never leaks tokens', async t => {
  const unconfigured = harness(t, { role: 'teacher' });
  assert.equal((await unconfigured.invoke('cloud:entitlements')).error.code, 'not_configured');

  const fake = await startFakeCloud(); t.after(fake.close);
  const env = { CLASSTIME_API_URL: fake.base, CLASSTIME_SUPABASE_URL: fake.base, CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY };
  const h = harness(t, { role: 'teacher', env });
  assert.equal((await h.invoke('cloud:entitlements')).error.code, 'unauthorized');
  await h.invoke('cloud:auth-sign-in', { email: USER.email, password: USER.password });
  const res = await h.invoke('cloud:entitlements');
  assert.equal(res.ok, true);
  assert.equal(res.entitlements.planCode, 'free');
});
