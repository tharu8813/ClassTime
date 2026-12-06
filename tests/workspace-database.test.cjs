'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { WorkspaceStore, openWorkspace } = require('../core/workspace-store.cjs');
const { Gradebook } = require('../core/gradebook.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { openWorkspaceDatabase, openGradebookDatabase, snapshotWorkspaceDatabase } = require('../core/workspace-database.cjs');
test('기존 DB 읽기/쓰기 연결은 없는 파일을 만들거나 암호화·미지원 파일을 수정하지 않는다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-db-provider-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const missing = path.join(dir, 'missing.classworkspace');
  assert.throws(() => new WorkspaceStore(missing, { readOnly: false }), { code: 'ENOENT' });
  assert.throws(() => new Gradebook(missing, { shared: true }), { code: 'ENOENT' });
  assert.throws(() => openGradebookDatabase(missing, { readOnly: true }), { code: 'ENOENT' });
  assert.equal(fs.existsSync(missing), false);
  const unsupported = path.join(dir, 'unknown.classworkspace');
  const bytes = Buffer.from('not a plaintext SQLite database');
  fs.writeFileSync(unsupported, bytes);
  assert.throws(() => openWorkspace(unsupported), /형식/);
  assert.throws(() => new Gradebook(unsupported, { shared: true }), /형식/);
  assert.throws(() => new WorkspaceStore(unsupported, { create: true }), /형식/);
  assert.deepEqual(fs.readFileSync(unsupported), bytes);
});
test('공통 공급자에서 읽기 전용 연결과 백업 역할을 분리하고 기존 파일을 보존한다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-db-snapshot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'source.classworkspace'), target = path.join(dir, 'target.classworkspace');
  const store = new WorkspaceStore(filename, { create: true });
  const saved = store.save(createWorkspace('original'), 0);
  store.close();
  const read = openWorkspaceDatabase(filename);
  try {
    assert.throws(() => read.exec('DELETE FROM revisions'), /readonly|read.only/i);
    fs.writeFileSync(target, '');
    assert.throws(() => snapshotWorkspaceDatabase(read, target), /존재/);
    assert.equal(fs.statSync(target).size, 0);
    fs.unlinkSync(target);
    snapshotWorkspaceDatabase(read, target);
    assert.deepEqual(openWorkspace(target), saved);
  } finally { read.close(); }
  const grade = openGradebookDatabase(filename, { shared: true });
  try { assert.throws(() => snapshotWorkspaceDatabase(grade, path.join(dir, 'wrong')), /연결/); }
  finally { grade.close(); }
  const legacy = path.join(dir, 'legacy.db');
  const book = new Gradebook(legacy); book.close();
  const legacyRead = openGradebookDatabase(legacy, { readOnly: true });
  try { assert.throws(() => legacyRead.exec('DELETE FROM students'), /readonly|read.only/i); }
  finally { legacyRead.close(); }
});
