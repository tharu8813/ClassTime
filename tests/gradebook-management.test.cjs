'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { registerGradebookHandlers } = require('../electron/gradebook-ipc.cjs');
const { Gradebook } = require('../core/gradebook.cjs');
const { WorkspaceStore } = require('../core/workspace-store.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { newSession } = require('../core/learning.cjs');
const { workspaceBackupDirectory } = require('../core/workspace-files.cjs');
async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-grade-management-')), filename = path.join(root, 'teacher.classworkspace');
  const userData = path.join(root, 'app-data');
  t.after(async () => { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); await fs.rm(root, { recursive: true, force: true }); });
  const w = createWorkspace(), store = new WorkspaceStore(filename, { create: true }); store.save(w, 0); store.close();
  const book = new Gradebook(filename, { shared: true });
  book.add({ session: newSession({ id: 's', name: '=테스트', className: '1', number: '1' }, w, { id: 'd', metadata: {} }), manifest: { id: 'submission', contentHash: 'hash', metadata: { distributionId: 'd', distributionHash: 'a'.repeat(64) } } }, w.id);
  book.recordVerification('submission', { id: 'v', status: 'verified', score: 10 }); book.close();
  const state = { response: 0, saveCanceled: false, target: path.join(root, 'export'), notices: [] }, handlers = new Map();
  registerGradebookHandlers({ handle: (channel, handler) => handlers.set(channel, handler) }, {
    showMessageBox: async options => { state.notices.push(options); return { response: state.response }; },
    showSaveDialog: async () => ({ canceled: state.saveCanceled, filePath: state.target })
  }, { getFilename: () => filename }, () => ({}), null, null, userData);
  return { root, filename, userData, state, invoke: (channel, payload) => handlers.get(channel)({}, payload),
    read(callback) { const current = new Gradebook(filename, { shared: true }); try { return callback(current); } finally { current.close(); } } };
}
test('교사 삭제 IPC는 취소 시 보존하고 삭제 전 전체 DB 백업을 반환한다', async t => {
  const app = await setup(t); app.state.response = 1;
  assert.equal(await app.invoke('teacher:submission-delete', { id: 'submission' }), null);
  assert.equal(app.read(book => book.records().length), 1);
  app.state.response = 0;
  const deleted = await app.invoke('teacher:student-delete', { id: 's' });
  assert.match(app.state.notices.at(-1).detail, /제출 1개/); assert.match(app.state.notices.at(-1).detail, /이전 기록이 남/);
  assert.equal(app.read(book => book.records().length), 0); assert.equal(app.read(book => book.students().length), 0);
  const backup = new Gradebook(deleted.backup, { shared: true });
  try { assert.equal(backup.records().length, 1); assert.equal(backup.history('submission').length, 1); assert.equal(backup.students().length, 1); } finally { backup.close(); }
});
test('교사 삭제 IPC는 백업 실패 시 현재 학생·제출·검증을 삭제하지 않는다', async t => {
  const app = await setup(t), backupDirectory = workspaceBackupDirectory(app.filename, app.userData);
  await fs.mkdir(path.dirname(backupDirectory), { recursive: true });
  await fs.writeFile(backupDirectory, 'not a directory');
  await assert.rejects(app.invoke('teacher:submission-delete', { id: 'submission' }));
  assert.equal(app.read(book => book.records().length), 1); assert.equal(app.read(book => book.history('submission').length), 1);
  assert.equal(app.read(book => book.students().length), 1);
});
test('CSV IPC는 교사 DB로 생성하고 취소·범위·확장자를 처리한다', async t => {
  const app = await setup(t); app.state.saveCanceled = true;
  assert.equal(await app.invoke('teacher:export-csv', { scope: 'latest' }), null);
  app.state.saveCanceled = false;
  const exported = await app.invoke('teacher:export-csv', { scope: 'latest', rows: [['forged', 9999]] });
  assert.equal(exported.path, app.state.target + '.csv'); assert.equal(exported.count, 1);
  const content = await fs.readFile(exported.path, 'utf8');
  assert.ok(content.startsWith('\ufeff'));
  assert.ok(content.includes("'=테스트")); assert.ok(content.includes('"10"')); assert.equal(content.includes('9999'), false);
  await assert.rejects(app.invoke('teacher:export-csv', { scope: 'unknown' }), /범위/);
  app.state.target = path.join(app.root, 'directory.csv'); await fs.mkdir(app.state.target);
  await assert.rejects(app.invoke('teacher:export-csv', { scope: 'all' }));
  assert.equal(app.read(book => book.records().length), 1);
});

test('진행 중인 재채점과 삭제는 겹치지 않는다', async t => {
  const app = await setup(t);
  const grading = app.invoke('teacher:regrade', { id: 'submission' });
  await assert.rejects(app.invoke('teacher:submission-delete', { id: 'submission' }), /재채점이 끝난/);
  await grading;
  assert.equal(app.read(book => book.records().length), 1);
  assert.ok(await app.invoke('teacher:submission-delete', { id: 'submission' }));
  assert.equal(app.read(book => book.records().length), 0);
});
