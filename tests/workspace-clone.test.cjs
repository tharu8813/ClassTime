'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { WorkspaceStore } = require('../core/workspace-store.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { cloneWorkspace } = require('../core/workspace-clone.cjs');
test('수업만 복제하면 새 ID와 새 이력을 사용하고 학생·제출·배포·복구 키를 제외한다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-clone-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source.classworkspace'), target = path.join(root, 'clone.classworkspace');
  const workspace = createWorkspace('원본 수업');
  workspace.lessons = [{ id: 'l1', title: '1교시', settings: {}, problems: [{ id: 'p1', title: '연습', description: '설명', type: 'console', points: 10, settings: { language: 'python' },
    files: [{ id: 'f1', path: 'main.py', readOnly: false, content: 'print(1)' }], tests: [{ id: 't1', type: 'console', input: '', expectedOutput: '1', weight: 1, required: true }] }] }];
  const original = new WorkspaceStore(source, { create: true });
  const first = original.save(workspace, 0);
  const saved = original.save({ ...first.workspace, title: '수정 수업' }, first.revision);
  const pair = original.recoveryKey();
  original.db.prepare("INSERT INTO students VALUES(?, ?, ?)").run('student', '{"name":"개인정보"}', 'active');
  original.db.prepare("INSERT INTO submissions VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)").run('sub', 'profile', 'student', workspace.id, '{}', '{}', '2026-12-06', 10, 'verified');
  original.db.prepare("INSERT INTO verifications VALUES(?, ?, ?, ?)").run('verify', 'sub', '{}', '2026-12-06');
  original.db.prepare("INSERT INTO approvals VALUES(?, ?, ?, ?, ?)").run('approve', 'profile', 'sub', 'test', '2026-12-06');
  original.db.prepare("INSERT INTO imports VALUES(?)").run('legacy');
  original.recordDeployment({ id: 'dist', kind: 'classtime.distribution', contentHash: 'a'.repeat(64), metadata: { workspaceId: workspace.id }, createdAt: '2026-12-06' });
  original.close();
  const options = { workspaceId: workspace.id, revision: saved.revision };
  const before = await fs.readFile(source);
  await assert.rejects(cloneWorkspace(source, target, { ...options, revision: first.revision }), /변경/);
  await assert.rejects(fs.stat(target), { code: 'ENOENT' });
  await cloneWorkspace(source, target, options);
  const copy = new WorkspaceStore(target);
  try {
    const cloned = copy.load();
    assert.notEqual(cloned.workspace.id, workspace.id);
    assert.equal(cloned.workspace.title, '수정 수업 (복제)');
    assert.deepEqual(cloned.workspace.lessons, saved.workspace.lessons);
    assert.deepEqual(cloned.workspace.settings, saved.workspace.settings);
    assert.equal(cloned.revision, 1); assert.equal(copy.history().length, 1);
    for (const table of ['students', 'submissions', 'verifications', 'approvals', 'deployments', 'imports']) {
      assert.equal(copy.db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
    }
    assert.equal(copy.existingRecoveryKey(), null);
    assert.equal(copy.validateIntegrity(), true);
  } finally { copy.close(); }
  const copied = await fs.readFile(target);
  assert.equal(copied.includes(Buffer.from('개인정보')), false);
  assert.equal(copied.includes(Buffer.from(pair.privateKey)), false);
  await assert.rejects(cloneWorkspace(source, target, options), { code: 'EEXIST' });
  await assert.rejects(cloneWorkspace(source, source, options), { code: 'EEXIST' });
  assert.deepEqual(await fs.readFile(source), before);
  assert.deepEqual(await fs.readFile(target), copied);
  assert.ok((await fs.readdir(root)).every(name => !name.startsWith('.classtime-clone-')));
});
