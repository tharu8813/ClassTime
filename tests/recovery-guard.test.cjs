'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { registerLearningHandlers } = require('../electron/learning-ipc.cjs');
const { registerGradebookHandlers } = require('../electron/gradebook-ipc.cjs');
const { LearningStore } = require('../core/learning-store.cjs');
const { WorkspaceStore } = require('../core/workspace-store.cjs');
const { Gradebook } = require('../core/gradebook.cjs');
const { createWorkspace } = require('../core/workspace.cjs');

test('프로필 삭제 전에 학생 데이터베이스의 복구용 사본을 만든다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-profile-guard-'));
  const handlers = new Map();
  const ipc = { handle: (channel, handler) => handlers.set(channel, handler) };
  const dialog = { showMessageBox: async () => ({ response: 0 }) };
  const learning = registerLearningHandlers(ipc, dialog, root);
  t.after(async () => { learning.close(); await fs.rm(root, { recursive: true, force: true }); });
  const invoke = (channel, data) => handlers.get(channel)({}, data);
  const student = invoke('student:profile:create', { name: '학생', className: '1', number: '2' });
  invoke('student:profile:select', { id: student.id });
  assert.equal(await invoke('student:profile:delete', { id: student.id }), true);
  assert.deepEqual(invoke('student:profiles'), []);
  const backupRoot = path.join(root, 'learning.sqlite.backups');
  const backups = (await fs.readdir(backupRoot)).filter(name => name.endsWith('.classworkspace'));
  assert.equal(backups.length, 1);
  const previous = new LearningStore(path.join(backupRoot, backups[0]));
  try { assert.equal(previous.profiles()[0].id, student.id); } finally { previous.close(); }
});

test('교사 학생 정보 변경 전에 워크스페이스 DB의 이전 상태를 백업한다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-grade-guard-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const filename = path.join(root, 'editor.classworkspace');
  const workspace = new WorkspaceStore(filename, { create: true });
  workspace.save(createWorkspace(), 0); workspace.close();
  const handlers = new Map();
  registerGradebookHandlers({ handle: (channel, handler) => handlers.set(channel, handler) },
    {}, { getFilename: () => filename }, () => ({}));
  const registered = handlers.get('teacher:student-save')({}, { name: '학생', className: '1', number: '2' });
  const live = new Gradebook(filename, { shared: true });
  try { assert.equal(live.students()[0].id, registered.id); } finally { live.close(); }
  const names = (await fs.readdir(filename + '.backups')).filter(name => name.endsWith('.classworkspace'));
  assert.equal(names.length, 1);
  const backup = new Gradebook(path.join(filename + '.backups', names[0]), { shared: true });
  try { assert.equal(backup.students().length, 0, '변경 직전 데이터를 백업해야 함'); } finally { backup.close(); }
});
