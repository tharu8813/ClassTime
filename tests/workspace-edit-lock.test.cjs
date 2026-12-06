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
