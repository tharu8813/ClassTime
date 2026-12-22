'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { guardTeacherIpc } = require('../electron/ipc-security.cjs');
const { createCloudServices, registerCloudHandlers } = require('../electron/cloud/ipc.cjs');
const { createCloudWorkspaceSyncEngine } = require('../electron/cloud/sync/engine.cjs');
const { registerCloudWorkspaceHandlers, WORKSPACE_CLOUD_CHANNELS } = require('../electron/cloud/sync/ipc.cjs');
const { WorkspaceStore } = require('../core/workspace-store.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { startFakeWorkspaceCloud, TEACHER_USER, PUBLISHABLE_KEY } = require('./helpers/cloud-workspace-fake-server.cjs');
const { fakeSafeStorage } = require('./helpers/cloud-fake-server.cjs');

async function harness(t, { role = 'teacher', fakeServer = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-cloud-ws-ipc-'));
  const fake = fakeServer || await startFakeWorkspaceCloud();

  const env = {
    CLASSTIME_API_URL: fake.base,
    CLASSTIME_SUPABASE_URL: fake.base,
    CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY
  };

  const handlers = new Map();
  const events = [];
  const logs = [];
  const ipc = { handle: (name, handler) => handlers.set(name, handler) };
  const contents = page => ({ mainFrame: { url: `classtime://app/src/${page}.html` } });
  const main = contents(role), preview = contents('student'), tutor = contents('student');
  const pages = new WeakMap([[main, role], [preview, 'preview']]);
  const guarded = guardTeacherIpc(ipc, role, new WeakSet(role === 'teacher' ? [main] : []), pages);

  const services = createCloudServices({
    role, version: '2.0.1', packaged: false, userData: dir, safeStorage: fakeSafeStorage(),
    fetch: globalThis.fetch, isOnline: () => true, env, log: line => logs.push(line)
  });
  registerCloudHandlers(guarded, { services, shell: { openExternal: async () => {} } });

  let openFile = null;
  const workspaceApi = {
    hasOpenWorkspace: () => Boolean(openFile),
    getFilename: () => { if (!openFile) throw new Error('워크스페이스를 먼저 열어 주세요.'); return openFile; }
  };
  const engine = createCloudWorkspaceSyncEngine({
    auth: services.auth,
    api: services.api,
    status: services.status,
    userData: dir,
    log: line => logs.push(line),
    onEvent: ev => events.push(ev)
  });
  t.after(async () => {
    engine.close();
    if (!fakeServer) await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  registerCloudWorkspaceHandlers(guarded, { engine, workspaceApi });

  const invoke = (name, payload, sender = main) => handlers.get(name)({ sender, senderFrame: sender.mainFrame }, payload);
  return { dir, fake, handlers, invoke, main, preview, tutor, services, engine, events, logs, setOpenFile: f => { openFile = f; } };
}

test('cloud:workspace-* IPC는 교사 메인 창에서만 허용되고 학생·미리보기·튜터 창에서는 거부된다', async t => {
  const teacher = await harness(t, { role: 'teacher' });
  for (const ch of WORKSPACE_CLOUD_CHANNELS) {
    assert.ok(teacher.handlers.has(ch), `missing handler for ${ch}`);
    await assert.rejects(async () => teacher.invoke(ch, {}, teacher.preview), /미리보기/);
    await assert.rejects(async () => teacher.invoke(ch, {}, teacher.tutor), /승인된 최상위/);
  }

  const student = await harness(t, { role: 'student', fakeServer: teacher.fake });
  for (const ch of WORKSPACE_CLOUD_CHANNELS) {
    await assert.rejects(async () => student.invoke(ch, {}, student.main), /교사 프로그램/);
  }
});

test('IPC 입력 검증, 업로드/목록/상태 응답 및 토큰·비밀값 비노출', async t => {
  const h = await harness(t, { role: 'teacher' });
  const signInRes = await h.invoke('cloud:auth-sign-in', { email: TEACHER_USER.email, password: TEACHER_USER.password });
  assert.equal(signInRes.ok, true);

  const file = path.join(h.dir, 'ipc-ws.classworkspace');
  const store = new WorkspaceStore(file, { create: true });
  store.save(createWorkspace('IPC 수업'), 0, 'create');
  store.close();
  h.setOpenFile(file);

  // Unknown fields rejected
  const bad = await h.invoke('cloud:workspace-upload', { evil: 1 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'invalid_request');

  const up = await h.invoke('cloud:workspace-upload', { title: 'IPC 수업' });
  assert.equal(up.ok, true);
  assert.equal(up.status, 'synced');

  const statusRes = await h.invoke('cloud:workspace-status');
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.status.linked, true);

  const listRes = await h.invoke('cloud:workspace-list');
  assert.equal(listRes.ok, true);
  assert.equal(listRes.items.length, 1);

  const everything = JSON.stringify([up, statusRes, listRes, h.events]) + h.logs.join('\n');
  const secrets = [...h.fake.state.accessTokens.keys(), ...h.fake.state.refreshTokens.keys(), TEACHER_USER.password, TEACHER_USER.id, PUBLISHABLE_KEY];
  for (const secret of secrets) {
    assert.ok(!everything.includes(secret), `leaked secret in IPC/events/logs: ${secret.slice(0, 6)}`);
  }
});

test('preload는 cloud:workspace-* 채널과 onCloudWorkspaceEvent를 노출하고 미리보기 창에서는 차단한다', async () => {
  const run = argv => {
    let bridge;
    const requests = [];
    const listeners = new Map();
    vm.runInNewContext(fs.readFileSync(require.resolve('../electron/preload.cjs'), 'utf8'), {
      require: () => ({
        contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
        ipcRenderer: {
          invoke: async (...args) => { requests.push(args); return {}; },
          on: (name, fn) => listeners.set(name, fn),
          removeListener: name => listeners.delete(name)
        },
        webUtils: {}
      }),
      process: { argv },
      window: { addEventListener() {} }
    });
    return { bridge, requests, listeners };
  };

  const teacher = run([]);
  assert.equal(typeof teacher.bridge.onCloudWorkspaceEvent, 'function');
  const off = teacher.bridge.onCloudWorkspaceEvent(() => {});
  assert.equal(teacher.listeners.has('cloud:workspace-event'), true);
  off();
  assert.equal(teacher.listeners.has('cloud:workspace-event'), false);

  for (const ch of WORKSPACE_CLOUD_CHANNELS) {
    await teacher.bridge.invoke(ch, {});
  }
  assert.equal(teacher.requests.length, WORKSPACE_CLOUD_CHANNELS.length);

  const preview = run(['--classtime-preview']);
  for (const ch of WORKSPACE_CLOUD_CHANNELS) {
    await assert.rejects(() => preview.bridge.invoke(ch, {}), /미리보기/);
  }
});

// A lock left by another window or an abnormal exit used to read '서버에서 문제가 생겼습니다'
// although the server had answered: the lock message names the file path and was too long to pass through.
test('cloud:workspace-open reports an edit lock as a lock, not as a server problem', async t => {
  const { WorkspaceEditLocks } = require('../core/workspace-edit-lock.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-cloud-ws-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, 'a'.repeat(120) + '.classworkspace');
  fs.writeFileSync(target, 'x');
  const otherWindow = new WorkspaceEditLocks(), thisWindow = new WorkspaceEditLocks();
  otherWindow.acquire(target);
  t.after(() => otherWindow.close());
  const handlers = new Map();
  registerCloudWorkspaceHandlers({ handle: (name, handler) => handlers.set(name, handler) }, {
    engine: { openCloudWorkspace: async () => ({ targetPath: target, draftRevision: 1 }) },
    workspaceApi: { hasOpenWorkspace: () => false, getFilename: () => null, openPath: async file => { thisWindow.acquire(file); return {}; } }
  });
  const res = await handlers.get('cloud:workspace-open')({}, { workspaceId: '00254788-73b4-4e25-abf6-a23116684ab6' });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'workspace_locked');
  assert.match(res.error.message, /편집 잠금/);
  assert.doesNotMatch(res.error.message, /서버/);
});

test('saving never swaps the open file for a newer server copy, and choosing the server copy hands it to the editor', async () => {
  const { registerCloudWorkspaceHandlers: register } = require('../electron/cloud/sync/ipc.cjs');
  const workspace = { title: '온라인 내용' }, seen = [];
  const run = async (channel, payload, openPath) => {
    const handlers = new Map();
    register({ handle: (name, handler) => handlers.set(name, handler) }, {
      engine: {
        syncWorkspace: async options => { seen.push(options); return { status: 'remote_newer', draftRevision: 1 }; },
        resolveConflict: async ({ strategy }) => (strategy === 'force_push_local_over_remote'
          ? { status: 'resolved', cloudWorkspaceId: 'c1', draftRevision: 9 }
          : { status: 'resolved', cloudWorkspaceId: 'c1', localChanged: true, saved: { workspace, revision: 8 } })
      },
      workspaceApi: { hasOpenWorkspace: () => true, getFilename: () => path.resolve('open.classworkspace'), openPath }
    });
    return handlers.get(channel)({}, payload);
  };
  assert.equal((await run('cloud:workspace-sync', {})).status, 'remote_newer');
  assert.equal(seen[0].background, true);

  const opened = [];
  const openPath = async file => { opened.push(file); return { workspace, revision: 8 }; };
  const used = await run('cloud:workspace-conflict-resolve', { strategy: 'use_cloud' }, openPath);
  assert.equal(used.ok, true);
  assert.deepEqual([used.workspace, used.revision, used.cloud], [workspace, 8, { workspaceId: 'c1' }]);
  assert.deepEqual(opened, [path.resolve('open.classworkspace')]);
  const withoutOpen = await run('cloud:workspace-conflict-resolve', { strategy: 'use_cloud' });
  assert.deepEqual([withoutOpen.workspace, withoutOpen.revision], [workspace, 8]);
  const kept = await run('cloud:workspace-conflict-resolve', { strategy: 'force_push_local_over_remote' }, openPath);
  assert.equal(kept.workspace, undefined, 'keeping this PC\'s content does not reload the editor');
  assert.equal(opened.length, 1);
});
