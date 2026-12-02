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
