'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { WorkspaceEditLocks } = require('../core/workspace-edit-lock.cjs');
test('다른 Node 프로세스도 편집 잠금을 우회하지 못하고 비정상 종료 잠금은 자동 삭제하지 않는다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-lock-process-'));
  const filename = path.join(dir, 'teacher.classworkspace');
  fs.writeFileSync(filename, 'fixture');
  const manager = new WorkspaceEditLocks();
  t.after(() => { manager.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const modulePath = require.resolve('../core/workspace-edit-lock.cjs');
  const run = code => spawnSync(process.execPath, ['-e', code, modulePath, filename], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', windowsHide: true
  });
  manager.acquire(filename);
  const blocked = run("try { new (require(process.argv[1]).WorkspaceEditLocks)().acquire(process.argv[2]); } catch(e) { if(e.code === 'CLASSTIME_WORKSPACE_LOCKED') process.exit(23); throw e; }");
  assert.equal(blocked.status, 23, blocked.stderr);
  manager.close();
  const abandoned = run("new (require(process.argv[1]).WorkspaceEditLocks)().acquire(process.argv[2]); process.exit(24);");
  assert.equal(abandoned.status, 24, abandoned.stderr);
  assert.throws(() => manager.acquire(filename), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
  assert.ok(fs.existsSync(filename + '.ct-edit-lock'));
});

test('같은 경로의 원본 파일을 다른 파일로 교체하면 기존 잠금으로 저장할 수 없다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-lock-identity-'));
  const filename = path.join(dir, 'teacher.classworkspace'), old = path.join(dir, 'old.classworkspace');
  fs.writeFileSync(filename, 'old');
  const manager = new WorkspaceEditLocks();
  t.after(() => { manager.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  manager.acquire(filename);
  fs.renameSync(filename, old); fs.writeFileSync(filename, 'new');
  assert.throws(() => manager.assertOwned(filename), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
  assert.throws(() => manager.acquire(filename), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
  assert.equal(fs.readFileSync(filename, 'utf8'), 'new');
  manager.close();
  manager.acquire(filename);
  assert.ok(manager.assertOwned(filename));
});

test('새 파일 생성 전에 편집 잠금을 확보하고 실패 시 자신이 만든 파일만 정리한다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-lock-create-'));
  const filename = path.join(dir, 'teacher.classworkspace'), lock = filename + '.ct-edit-lock';
  const manager = new WorkspaceEditLocks(), other = new WorkspaceEditLocks();
  t.after(() => { manager.close(); other.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.writeFileSync(lock, 'abandoned');
  assert.throws(() => manager.create(filename, () => assert.fail('must not initialize')), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
  assert.equal(fs.existsSync(filename), false);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'abandoned');
  fs.unlinkSync(lock);
  assert.throws(() => manager.create(filename, target => {
    fs.writeFileSync(target, 'partial');
    assert.throws(() => other.acquire(target), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
    throw new Error('initialization failed');
  }), /initialization failed/);
  assert.equal(fs.existsSync(filename), false);
  assert.equal(fs.existsSync(lock), false);
  const created = manager.create(filename, target => { fs.writeFileSync(target, 'complete'); return 1; });
  assert.equal(created.value, 1);
  assert.equal(fs.readFileSync(filename, 'utf8'), 'complete');
  assert.throws(() => other.create(filename, () => assert.fail('must not initialize')), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(filename, 'utf8'), 'complete');
  manager.close();
});
