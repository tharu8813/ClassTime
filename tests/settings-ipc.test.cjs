'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { registerSettingsHandlers } = require('../electron/settings-ipc.cjs');
const { WorkspaceStore } = require('../core/workspace-store.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
async function setup(t, role = 'teacher') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-settings-'));
  t.after(async () => { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); await fs.rm(root, { recursive: true, force: true }); });
  const handlers = new Map(), state = { canceled: false, folder: root, saved: null, workspace: null };
  const bind = () => registerSettingsHandlers({ handle: (key, handler) => handlers.set(key, handler) }, {
    showOpenDialog: async () => ({ canceled: state.canceled, filePaths: [state.folder] }),
    showSaveDialog: async options => { state.saved = options; return { canceled: true }; }, showMessageBox: async () => ({ response: 1 })
  }, { userData: root, role, version: 'test', getWorkspaceFilename: () => state.workspace, toolchainStatus: () => ({ java: { available: true } }) });
  return { root, state, bind, invoke: (key, payload) => handlers.get(key)({}, payload) };
}
test('시작 마법사 완료 상태는 다시 실행하거나 내보내기 폴더를 바꿔도 유지된다', async t => {
  const app = await setup(t);
  app.bind();
  assert.equal(await app.invoke('settings:wizard-needed'), true);
  await app.invoke('settings:save-folder');
  await app.invoke('settings:wizard-complete');
  app.bind();
  assert.equal(await app.invoke('settings:wizard-needed'), false);
  assert.equal(app.invoke('settings:storage').saveDirectory, app.root);
  await app.invoke('settings:save-folder', { reset: true });
  app.bind();
  assert.equal(await app.invoke('settings:wizard-needed'), false);
});
test('기본 내보내기 폴더는 재실행 후 유지되며 취소·초기화·없는 폴더를 처리한다', async t => {
  const app = await setup(t); let settings = app.bind();
  app.state.canceled = true; assert.equal(await app.invoke('settings:save-folder'), null);
  assert.equal(app.invoke('settings:storage').saveDirectory, null);
  app.state.canceled = false; const directory = path.join(app.root, 'exports'); await fs.mkdir(directory); app.state.folder = directory;
  await app.invoke('settings:save-folder'); settings = app.bind();
  assert.equal(app.invoke('settings:storage').saveDirectory, directory);
  await settings.dialogs.showSaveDialog({ defaultPath: 'result.csv' }); assert.equal(app.state.saved.defaultPath, path.join(directory, 'result.csv'));
  const absolute = path.join(app.root, 'explicit.csv'); await settings.dialogs.showSaveDialog({ defaultPath: absolute }); assert.equal(app.state.saved.defaultPath, absolute);
  await fs.rmdir(directory); await assert.rejects(settings.dialogs.showSaveDialog({ defaultPath: 'result.csv' }), /접근/);
  await app.invoke('settings:save-folder', { reset: true }); await settings.dialogs.showSaveDialog({ defaultPath: 'result.csv' }); assert.equal(app.state.saved.defaultPath, 'result.csv');
});
test('진단 로그는 최근 50개·크기를 제한하고 손상된 설정 파일을 안전하게 처리한다', async t => {
  const app = await setup(t); await fs.writeFile(path.join(app.root, 'app-settings.json'), '{broken'); const settings = app.bind();
  assert.match(app.invoke('settings:storage').configWarning, /읽지 못/);
  for (let index = 0; index < 60; index++) settings.log('오류 ' + index);
  let result = await app.invoke('settings:diagnostics'); assert.equal(result.log.split('\n').length, 50); assert.ok(result.log.includes('오류 59')); assert.equal(result.version, 'test');
  await fs.writeFile(path.join(app.root, 'logs/diagnostics.log'), 'x'.repeat(256001)); settings.log('new error');
  result = await app.invoke('settings:diagnostics'); assert.ok(result.log.includes('new error')); assert.ok(result.log.length < 2200);
});
test('데이터 검사는 교사 DB를 변경하지 않고 손상과 미선택을 구분한다', async t => {
  const app = await setup(t); app.bind(); assert.equal(app.invoke('settings:check-data').ok, false);
  app.state.workspace = path.join(app.root, 'teacher.classworkspace'); const store = new WorkspaceStore(app.state.workspace, { create: true }); store.save(createWorkspace(), 0); store.close();
  const before = await fs.readFile(app.state.workspace); assert.equal(app.invoke('settings:check-data').ok, true); assert.deepEqual(await fs.readFile(app.state.workspace), before);
  await fs.writeFile(app.state.workspace, 'broken'); assert.equal(app.invoke('settings:check-data').ok, false);
});

test('학생 데이터 검사: 학습 파일 안내, 이전 버전 DB는 변경하지 않고 검사', async t => {
  const app = await setup(t, 'student'); app.bind();
  const message = app.invoke('settings:check-data'); assert.equal(message.ok, true); assert.match(message.message, /\.classtime/);
  const { LearningStore } = require('../core/learning-store.cjs'), filename = path.join(app.root, 'learning.sqlite');
  const store = new LearningStore(filename); store.addProfile({ name: '학생', className: '1', number: '1' }); store.close();
  const before = await fs.readFile(filename); assert.equal(app.invoke('settings:check-data').ok, true); assert.deepEqual(await fs.readFile(filename), before);
});

test('앱 초기화는 선택한 로컬 데이터만 지우고 완전 초기화로 저장한 문서를 지우지 않는다', async t => {
  const { root } = await setup(t);
  const { applyReset, resetSelection } = require('../electron/app-reset.cjs');
  for (const filename of ['java-runtime.json', 'app-settings.json', 'login-keys.json', 'recent-lessons.json', 'learning.sqlite-wal', 'saved.classtime', 'teacher.classworkspace']) {
    await fs.writeFile(path.join(root, filename), 'original');
  }
  let profiles = 0, runtimes = 0, cache = 0;
  const services = { userData: root, clearProfiles: () => { profiles++; }, clearRuntimes: () => { runtimes++; }, clearCache: () => { cache++; } };
  assert.throws(() => resetSelection('../saved.classtime'));
  assert.deepEqual(await applyReset(resetSelection('history'), services), []);
  assert.equal(await fs.stat(path.join(root, 'login-keys.json')).then(() => true), true);
  await assert.rejects(fs.stat(path.join(root, 'recent-lessons.json')), { code: 'ENOENT' });
  assert.equal(profiles + runtimes + cache, 0);
  assert.deepEqual(await applyReset(resetSelection('all'), services), []);
  assert.deepEqual([profiles, runtimes, cache], [1, 1, 1]);
  assert.deepEqual((await fs.readdir(root)).sort(), ['saved.classtime', 'teacher.classworkspace']);
});

test('Windows 확인 창은 호출한 창에 연결하고 취소를 기본 선택으로 둔다', async () => {
  const { createNativeDialogs } = require('../electron/native-dialogs.cjs');
  const owner = {}, icon = {}, calls = [];
  const dialogs = createNativeDialogs({ showMessageBox: async (...args) => { calls.push(args); return { response: 1 }; } },
    { title: 'ClassTime Editor', icon, getFocusedWindow: () => ({}) });
  assert.equal(await dialogs.confirm(owner, { message: '변경할까요?', detail: '변경 범위', action: '변경' }), false);
  const [window, options] = calls[0];
  assert.equal(window, owner);
  assert.deepEqual(options, { title: 'ClassTime Editor', icon, noLink: true, type: 'question', message: '변경할까요?', detail: '변경 범위', buttons: ['변경', '취소'], defaultId: 1, cancelId: 1 });
});
