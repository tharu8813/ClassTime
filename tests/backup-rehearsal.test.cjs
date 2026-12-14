'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { verifyBundle, runSyntheticRehearsal, objectFile } = require('../scripts/backup-rehearsal.cjs');

const digest = bytes => ({ sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'classtime-backup-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'objects'));
  const files = ['roles.sql', 'schema.sql', 'data.sql', 'migrations.sql'].map(name => {
    const bytes = Buffer.from(name);
    fs.writeFileSync(path.join(root, name), bytes);
    return { name, ...digest(bytes) };
  });
  const key = '../CON/lesson';
  const bytes = Buffer.from('synthetic');
  const object = { key, ...digest(bytes) };
  const file = path.join(root, objectFile(key));
  fs.writeFileSync(file, bytes);
  return { root, file, manifest: { version: 1, files, objects: [object], registry: [{ ...object }] } };
}

test('synthetic file backup and restoration rehearsal', () => {
  assert.deepEqual(Object.keys(runSyntheticRehearsal()).sort(), ['bytes', 'databaseFiles', 'objects', 'syntheticOnly']);
  const result = runSyntheticRehearsal();
  assert.equal(result.databaseFiles, 4);
  assert.equal(result.objects, 2);
  assert.equal(result.syntheticOnly, true);
});
test('valid bundle uses a safe hashed filename even for unusual keys', t => {
  const { root, manifest } = fixture(t);
  assert.equal(verifyBundle(root, manifest).objects, 1);
  assert.match(objectFile('../CON/lesson'), /^objects\/[a-f0-9]{64}$/);
});
test('missing database file fails closed', t => {
  const { root, manifest } = fixture(t);
  fs.unlinkSync(path.join(root, 'data.sql'));
  assert.throws(() => verifyBundle(root, manifest), /Missing/);
});
test('corrupted object with unchanged size fails digest verification', t => {
  const { root, file, manifest } = fixture(t);
  fs.writeFileSync(file, 'corrupted');
  assert.throws(() => verifyBundle(root, manifest), /digest mismatch/);
});
test('registry mismatch and missing registry object fail closed', t => {
  const { root, manifest } = fixture(t);
  manifest.registry[0].sizeBytes++;
  assert.throws(() => verifyBundle(root, manifest), /registry mismatch/);
  manifest.registry[0].sizeBytes--;
  manifest.objects = [];
  assert.throws(() => verifyBundle(root, manifest), /Missing registry object/);
});
test('duplicate, unexpected and traversal database names are rejected', t => {
  const { root, manifest } = fixture(t);
  const original = [...manifest.files];
  manifest.files.push(manifest.files[0]);
  assert.throws(() => verifyBundle(root, manifest), /duplicate/);
  manifest.files = original;
  manifest.files[0].name = '../roles.sql';
  assert.throws(() => verifyBundle(root, manifest), /Unexpected database file name/);
});
test('unexpected bundle contents are rejected', t => {
  const { root, manifest } = fixture(t);
  fs.writeFileSync(path.join(root, 'extra.sql'), 'synthetic');
  assert.throws(() => verifyBundle(root, manifest), /Unexpected backup file/);
});
test('symlinked object directory is rejected', t => {
  const { root, manifest } = fixture(t);
  fs.renameSync(path.join(root, 'objects'), path.join(root, 'other'));
  fs.symlinkSync(path.join(root, 'other'), path.join(root, 'objects'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => verifyBundle(root, manifest), /unsafe object directory/);
});
