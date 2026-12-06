'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WorkspaceStore, openWorkspace } = require('../core/workspace-store.cjs');
const { workspaceBackupDirectory } = require('../core/workspace-files.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { listLocalBackups, restoreLocalBackup, inspectLockedWorkspace } = require('../core/workspace-recovery.cjs');
const { registerWorkspaceHandlers } = require('../electron/workspace-ipc.cjs');
test('원본과 최근 기록이 없어도 로컬 백업을 찾고 검증된 새 파일로 복원한다', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-local-recovery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'original.classworkspace'), data = path.join(root, 'app');
  const store = new WorkspaceStore(source, { create: true });
  const saved = store.save(createWorkspace('복구할 수업'), 0);
  const folder = workspaceBackupDirectory(source, data);
  const backup = store.backup(folder, { automatic: true }); store.close();
  const originalBytes = fs.readFileSync(backup);
  fs.unlinkSync(source);
  fs.writeFileSync(path.join(folder, 'b-abc-deadbeef.classworkspace'), 'broken');
  const listing = listLocalBackups(data);
  assert.equal(listing.entries.length, 2);
  assert.equal(listing.entries.filter(e => e.valid).length, 1);
  const entry = listing.entries.find(e => e.valid);
  assert.equal(entry.title, '복구할 수업');
  const target = path.join(root, 'restored.classworkspace');
  restoreLocalBackup(entry, target);
  assert.deepEqual(openWorkspace(target), saved);
  assert.throws(() => restoreLocalBackup(entry, target), /존재/);
  assert.deepEqual(fs.readFileSync(backup), originalBytes);
  const handlers = new Map(), sender = {};
  let chosen = path.join(root, 'ipc-restored.classworkspace');
  const api = registerWorkspaceHandlers({ handle: (key, fn) => handlers.set(key, fn) }, {
    showSaveDialog: async () => ({ canceled: false, filePath: chosen })
  }, undefined, data);
  t.after(() => api.close());
  const list = await handlers.get('workspace:recovery-list')({ sender });
  const id = list.entries.find(e => e.valid).id;
  assert.equal(list.entries.find(e => e.valid).source, undefined);
  await assert.rejects(handlers.get('workspace:recovery-restore')({ sender: {} }, { token: list.token, id }), /다시/);
  const restored = await handlers.get('workspace:recovery-restore')({ sender }, { token: list.token, id });
  assert.deepEqual(restored.workspace, saved);
  assert.equal(restored.path, chosen);
  await assert.rejects(handlers.get('workspace:recovery-restore')({ sender }, { token: list.token, id }), /다시/);
  api.close();
  fs.appendFileSync(backup, 'changed');
  assert.throws(() => restoreLocalBackup(entry, path.join(root, 'changed.classworkspace')), /변경/);
});
test('목록에서 읽을 수 있는 백업도 과거 이력 손상이 있으면 실제 복원하지 않는다', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-local-corrupt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'original.classworkspace'), data = path.join(root, 'app');
  const store = new WorkspaceStore(source, { create: true });
  const saved = store.save(createWorkspace(), 0);
  store.save({ ...saved.workspace, title: 'new' }, saved.revision);
  const backup = store.backup(workspaceBackupDirectory(source, data)); store.close();
  const raw = new (require('node:sqlite').DatabaseSync)(backup);
  raw.exec("UPDATE revisions SET digest = 'broken' WHERE revision = 1"); raw.close();
  const entry = listLocalBackups(data).entries[0];
  assert.equal(entry.valid, true);
  const target = path.join(root, 'restored.classworkspace');
  assert.throws(() => restoreLocalBackup(entry, target), /손상/);
  assert.equal(fs.existsSync(target), false);
});

test('남은 편집 잠금을 지우지 않고 검증된 새 사본으로 원본의 최근 저장본을 복구한다', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-locked-recovery-'));
  const source = path.join(root, 'source.classworkspace'), target = path.join(root, 'recovered.classworkspace');
  const store = new WorkspaceStore(source, { create: true });
  const saved = store.save(createWorkspace('잠금 복구 수업'), 0);
  store.close();
  const lock = source + '.ct-edit-lock';
  assert.throws(() => inspectLockedWorkspace(source), /잠금이 없습니다/);
  fs.writeFileSync(lock, 'abandoned');
  const original = fs.readFileSync(source);
  const entry = inspectLockedWorkspace(source);
  assert.equal(entry.revision, saved.revision);
  assert.throws(() => restoreLocalBackup(entry, source), /존재/);
  const handlers = new Map();
  const api = registerWorkspaceHandlers({ handle: (key, fn) => handlers.set(key, fn) }, {
    showOpenDialog: async () => ({ canceled: false, filePaths: [source] }),
    showMessageBox: async () => ({ response: 0 }),
    showSaveDialog: async () => ({ canceled: false, filePath: target })
  });
  t.after(() => { api.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const recovered = await handlers.get('workspace:recover-locked')();
  assert.deepEqual(recovered.workspace, saved);
  assert.deepEqual(fs.readFileSync(source), original);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'abandoned');
  assert.deepEqual(openWorkspace(target), saved);
  await assert.rejects(handlers.get('workspace:recover-locked')(), /존재/);
  api.close();
  fs.appendFileSync(source, 'changed');
  assert.throws(() => restoreLocalBackup(entry, path.join(root, 'other.classworkspace')), /변경/);
});
