'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');

const folder = path.join(__dirname, '..', 'scripts', 'offline-restore');
const python = process.platform === 'win32' ? 'py.exe' : 'python3';
const run = (args, cwd) => spawnSync(python, ['-I', '-B', ...args], { cwd, encoding: 'utf8' });

test('launcher refuses implicit real mode and never echoes the input', () => {
  const result = run([path.join(folder, 'host.py'), 'private-marker'], folder);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), {
    WriteFreezeVerified: false, RestoreVerified: false, CanRestore: false,
    DeploymentAuthorized: false, BackupStatus: 'PRELIMINARY_ONLY', result: 'BLOCKED',
  });
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-proof-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (key, data) => fs.writeFileSync(path.join(root, key), data);
  const payload = 'safe';
  const key = 'private-marker';
  const hash = data => createHash('sha256').update(data).digest('hex');
  const listing = [{ Path: key, Size: 4, IsDir: false, Hashes: { sha256: hash(payload) } }];
  fs.mkdirSync(path.join(root, 'database'));
  fs.mkdirSync(path.join(root, 'r2'));
  const files = {
    ['r2/' + key]: payload, 'database/roles-no-passwords.sql': '-- fixture',
    'r2-inventory-before.json': JSON.stringify(listing), 'r2-inventory-after.json': JSON.stringify(listing),
  };
  for (const [k, v] of Object.entries(files)) write(k, v);
  const seal = () => write('sha256-manifest.json', JSON.stringify(Object.entries(files)
    .map(([Path, data]) => ({ Path, Bytes: Buffer.byteLength(data), SHA256: hash(data) }))));
  seal();
  write('summary.json', JSON.stringify({ R2DownloadCheck: 'PASS', R2ListingStable: true, R2Objects: 1, R2Bytes: 4 }));
  const check = () => {
    const result = run(['-c', 'import runpy,sys; runpy.run_path(sys.argv[1])["verify_files"]()',
      path.join(folder, 'guest.py')], root);
    assert.doesNotMatch(result.stdout, /private-marker/);
    return result.status;
  };
  return { root, write, files, seal, check, listing };
}

test('manifest rejects same-size damage, missing files and extra files', t => {
  const { root, write, check } = fixture(t);
  assert.equal(check(), 0);
  write('r2/private-marker', 'bad!');
  assert.equal(check(), 1);
  write('r2/private-marker', 'safe');
  write('extra', 'x');
  assert.equal(check(), 1);
  fs.unlinkSync(path.join(root, 'extra'));
  fs.unlinkSync(path.join(root, 'r2/private-marker'));
  assert.equal(check(), 1);
});

test('R2 changes fail even with recomputed manifest hashes', t => {
  const { files, write, listing, seal, check } = fixture(t);
  assert.equal(check(), 0);
  listing[0].Hashes.sha256 = '0'.repeat(64);
  for (const phase of ['after', 'before']) {
    const key = 'r2-inventory-' + phase + '.json';
    files[key] = JSON.stringify(listing);
    write(key, files[key]);
    seal();
    assert.equal(check(), 1);
  }
});
