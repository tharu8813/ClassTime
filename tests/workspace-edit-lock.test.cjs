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

test('남은 편집 잠금은 이 PC에서 만든 프로그램이 확실히 종료된 경우에만 풀 수 있다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-lock-abandoned-'));
  const recordDir = path.join(dir, 'app', 'workspace-edit-locks');
  const filename = path.join(dir, 'teacher.classworkspace'), copy = path.join(dir, 'copy.classworkspace');
  fs.writeFileSync(filename, 'fixture'); fs.writeFileSync(copy, 'fixture');
  const lock = fs.realpathSync.native(filename) + '.ct-edit-lock';
  const manager = new WorkspaceEditLocks({ recordDir });
  t.after(() => { manager.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const child = spawnSync(process.execPath, ['-e',
    "new (require(process.argv[1]).WorkspaceEditLocks)({ recordDir: process.argv[3] }).acquire(process.argv[2]); process.exit(24);",
    require.resolve('../core/workspace-edit-lock.cjs'), filename, recordDir],
  { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', windowsHide: true });
  assert.equal(child.status, 24, child.stderr);
  const token = JSON.parse(fs.readFileSync(lock, 'utf8')).token, recordFile = path.join(recordDir, token + '.json');
  const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
  assert.doesNotMatch(JSON.stringify(record), /teacher\.classworkspace/);
  assert.equal(fs.readFileSync(lock, 'utf8').includes(os.hostname()), false);
  const withRecord = changes => { fs.writeFileSync(recordFile, JSON.stringify({ ...record, ...changes })); return manager.findAbandoned(filename); };

  // Opening never releases it by itself, and every doubt keeps the lock.
  assert.throws(() => manager.acquire(filename), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
  assert.equal(new WorkspaceEditLocks().findAbandoned(filename), null);
  assert.equal(new WorkspaceEditLocks({ recordDir: path.join(dir, 'other-pc') }).findAbandoned(filename), null);
  assert.equal(withRecord({ host: os.hostname() + '-other' }), null);
  assert.equal(withRecord({ pid: process.pid, uptime: 0 }), null);
  for (const pid of [0, -1, 'x', null]) assert.equal(withRecord({ pid, uptime: 0 }), null);
  assert.equal(withRecord({ uptime: null }), null);
  fs.copyFileSync(lock, fs.realpathSync.native(copy) + '.ct-edit-lock');
  withRecord({});
  assert.equal(manager.findAbandoned(copy), null);
  // Restarting Windows proves it even when the old process number is in use again.
  assert.ok(withRecord({ pid: process.pid, uptime: os.uptime() + 1e6 }));

  const found = withRecord({});
  assert.ok(found);
  assert.ok(fs.existsSync(lock));
  // Another window took the file while the question was open.
  const original = fs.readFileSync(lock, 'utf8');
  fs.writeFileSync(lock, JSON.stringify({ token: 'replacement' }));
  assert.throws(() => manager.releaseAbandoned(found), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
  assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).token, 'replacement');
  fs.writeFileSync(lock, original);

  manager.releaseAbandoned(found);
  assert.equal(fs.existsSync(lock), false);
  assert.equal(fs.existsSync(recordFile), false);
  manager.acquire(filename);
  assert.equal(manager.findAbandoned(filename), null);
  const running = new WorkspaceEditLocks({ recordDir });
  assert.equal(running.findAbandoned(filename), null);
  manager.close();
  assert.deepEqual(fs.readdirSync(recordDir), []);
  assert.deepEqual(fs.readdirSync(dir).filter(name => name.startsWith('teacher.')), ['teacher.classworkspace']);
});
