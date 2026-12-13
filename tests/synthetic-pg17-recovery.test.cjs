'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { digest, registry, compare, checkArchive } = require('../scripts/synthetic-recovery-checks.cjs');
const { verifyCustomBundle } = require('../scripts/backup-rehearsal.cjs');

test('inventory compares complete key, length and SHA-256 tuples', () => {
  const rows = ['a', 'b'].map(key => ({ key, ...digest(key) }));
  compare(rows, [...rows].reverse());
  for (const invalid of [[], rows.slice(1), [...rows, rows[0]], [rows[0], rows[0]],
    [rows[0], { ...rows[1], key: 'c' }], [rows[0], { ...rows[1], sizeBytes: 2 }],
    [rows[0], { key: 'b', ...digest('c') }]]) {
    assert.throws(() => compare(rows, invalid));
  }
});

test('rejects missing, orphaned and duplicate database object records', () => {
  const row = { id: 1, bytes: 1, sha256: digest('a').sha256 };
  const submissions = [{ object_id: 1 }];
  compare(registry({ objects: [row], submissions }), [{ key: 'fixture/1', ...digest('a') }]);
  for (const objects of [[], [{ ...row, id: 2 }], [row, row], [row, { ...row, id: 2 }]]) {
    assert.throws(() => registry({ objects, submissions }));
  }
});

test('custom bundle rejects extras, missing files and same-size corruption', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-custom-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'objects'));
  const files = ['fixture.dump', 'roles.sql'].map(name => {
    fs.writeFileSync(path.join(root, name), 'abc');
    return { name, ...digest('abc') };
  });
  const check = () => verifyCustomBundle(root, { version: 1, files, registry: [], objects: [] });
  assert.equal(check().bytes, 6);
  const extra = path.join(root, 'objects', 'extra');
  fs.writeFileSync(extra, '');
  assert.throws(check, /Unexpected/);
  fs.unlinkSync(extra);
  const dump = path.join(root, 'fixture.dump');
  fs.writeFileSync(dump, 'abd');
  assert.throws(check, /digest/);
  fs.unlinkSync(dump);
  assert.throws(check, /Missing/);
});

test('archive requires PG17 CUSTOM, expected tables, grants, RLS and FK', () => {
  const toc = ['Format: CUSTOM', 'Dumped from database version: 17.12',
    ...['objects','submissions','enrollments','private_materials','fixture_ledger']
      .map(name => ' TABLE DATA rehearsal ' + name + ' admin'),
    ' ACL rehearsal ', ' POLICY rehearsal ', ' FK CONSTRAINT rehearsal '];
  checkArchive(toc.join('\n'));
  for (const entry of toc) assert.throws(() => checkArchive(toc.filter(line => line !== entry).join('\n')));
});

test('synthetic CLI refuses input before initializing a server and redacts errors', () => {
  const result = spawnSync(process.execPath, [require.resolve('../scripts/synthetic-pg17-recovery.cjs'), 'private-marker'],
    { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  assert.doesNotMatch(result.stdout, /private-marker/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.stage, 'arguments');
  for (const key of ['completed', 'writeFreezeVerified', 'restoreVerified', 'canRestore', 'deploymentAuthorized']) {
    assert.equal(report[key], false);
  }
});

test('Supabase rehearsal refuses additional inputs without contacting Docker', () => {
  const result = spawnSync(process.execPath,
    [require.resolve('../scripts/synthetic-pg17-recovery.cjs'), '--supabase', 'private-marker'],
    { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  assert.doesNotMatch(result.stdout, /private-marker/);
  assert.equal(JSON.parse(result.stdout).stage, 'arguments');
});
