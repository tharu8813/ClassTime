'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { inventory } = require('../scripts/offline-backup-inventory.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'ct-inventory-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const key of [
    'database/postgres.dump', 'database/archive-toc.txt', 'database/roles-no-passwords.sql',
    'summary.json', 'sha256-manifest.json', 'r2-inventory-before.json', 'r2-inventory-after.json',
    'r2/nested/private-key', 'r2/.hidden', 'rclone-before.log', 'rclone-after.log',
    'rclone-size-before.log', 'rclone-size-after.log', 'rclone-check.log', 'rclone-copy.log',
  ]) {
    const file = path.join(root, key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, key.endsWith('.log') ? '' : 'abc');
  }
  return root;
}

test('counts metadata without parsing contents or granting approval', t => {
  const root = fixture(t);
  t.mock.method(fs, 'readFileSync', () => assert.fail('Unexpected content read'));
  assert.deepEqual(inventory(root), {
    metadataOnly: true, objects: 2, bytes: 6, unexpectedFiles: 0, emptyLogs: 6,
    writeFreezeVerified: false, restoreVerified: false, canRestore: false,
    deploymentAuthorized: false, backupStatus: 'PRELIMINARY_ONLY',
  });
});

test('rejects incomplete layouts and linked entries', t => {
  const root = fixture(t);
  fs.symlinkSync(path.join(root, 'database'), path.join(root, 'link'), 'junction');
  assert.throws(() => inventory(root), /Unsafe/);
  fs.unlinkSync(path.join(root, 'link'));
  fs.truncateSync(path.join(root, 'summary.json'));
  assert.throws(() => inventory(root), /Incomplete/);
});

test('CLI fails without printing file names or system paths', t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'private-key'), '');
  const run = () => spawnSync(process.execPath,
    [require.resolve('../scripts/offline-backup-inventory.cjs'), root], { encoding: 'utf8' });
  const extra = run();
  assert.equal(extra.status, 1);
  assert.equal(JSON.parse(extra.stdout).unexpectedFiles, 1);
  assert.doesNotMatch(extra.stdout, /private-key/);
  fs.unlinkSync(path.join(root, 'rclone-check.log'));
  const missing = run();
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, '');
  assert.ok(!missing.stderr.includes(root));
});
