'use strict';
// Offline verification primitives and a synthetic file-copy rehearsal only.
// No network, external CLI, credentials, production export, or restore endpoint.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

const DB_FILES = ['roles.sql', 'schema.sql', 'data.sql', 'migrations.sql'];
const HASH = /^[a-f0-9]{64}$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const objectFile = key => 'objects/' + hash(key);
const fail = reason => { throw new Error(reason); };

function verifyBundle(root, manifest) {
  return verifyFiles(root, manifest, DB_FILES);
}

function verifyCustomBundle(root, manifest) {
  return verifyFiles(root, manifest, ['roles.sql', 'fixture.dump']);
}

function verifyFiles(root, manifest, required) {
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.files)
      || !Array.isArray(manifest.objects) || !Array.isArray(manifest.registry)) {
    fail('Invalid backup manifest');
  }
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) fail('Unsafe backup directory');
  const expected = new Set();
  const objectKeys = new Set();
  const registry = new Map();
  const validDigest = entry => entry && Number.isSafeInteger(entry.sizeBytes)
    && entry.sizeBytes >= 0 && typeof entry.sha256 === 'string' && HASH.test(entry.sha256);
  for (const row of manifest.registry) {
    if (!validDigest(row) || typeof row.key !== 'string' || !row.key || registry.has(row.key)) {
      fail('Invalid or duplicate registry entry');
    }
    registry.set(row.key, row);
  }
  let bytes = 0;
  function verifyFile(relative, entry) {
    if (!validDigest(entry) || expected.has(relative)) fail('Invalid or duplicate backup file');
    expected.add(relative);
    const target = path.join(root, ...relative.split('/'));
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.isSymbolicLink()) fail('Missing or unsafe backup file');
    if (stat.size !== entry.sizeBytes) fail('Backup file size mismatch');
    if (hash(fs.readFileSync(target)) !== entry.sha256) fail('Backup file digest mismatch');
    bytes += stat.size;
  }
  for (const entry of manifest.files) {
    if (!entry || !required.includes(entry.name)) fail('Unexpected database file name');
    verifyFile(entry.name, entry);
  }
  if (manifest.files.length !== required.length) fail('Incomplete database file set');

  const objectDir = path.join(root, 'objects');
  const objectDirStat = fs.lstatSync(objectDir, { throwIfNoEntry: false });
  if (!objectDirStat || !objectDirStat.isDirectory() || objectDirStat.isSymbolicLink()) {
    fail('Missing or unsafe object directory');
  }
  for (const entry of manifest.objects) {
    if (!entry || typeof entry.key !== 'string' || !entry.key || objectKeys.has(entry.key)) {
      fail('Invalid or duplicate object key');
    }
    objectKeys.add(entry.key);
    const row = registry.get(entry.key);
    if (!row || !validDigest(entry) || row.sizeBytes !== entry.sizeBytes || row.sha256 !== entry.sha256) {
      fail('Object and database registry mismatch');
    }
    // Never use remote object keys as local paths (including Windows reserved names).
    verifyFile(objectFile(entry.key), entry);
  }
  if (objectKeys.size !== registry.size) fail('Missing registry object');
  const actual = fs.readdirSync(root).filter(name => name !== 'objects')
    .concat(fs.readdirSync(objectDir).map(name => 'objects/' + name));
  if (actual.length !== expected.size || actual.some(name => !expected.has(name))) {
    fail('Unexpected backup file');
  }
  return { databaseFiles: required.length, objects: objectKeys.size, bytes };
}

// Only creates controlled synthetic data under an exclusive temporary directory.
function runSyntheticRehearsal() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'classtime-backup-fixture-'));
  try {
    const source = path.join(temp, 'source');
    const backup = path.join(temp, 'backup');
    const restored = path.join(temp, 'restored');
    fs.mkdirSync(path.join(source, 'objects'), { recursive: true });
    const files = DB_FILES.map(name => {
      const contents = Buffer.from('-- synthetic fixture ' + name + '\n');
      fs.writeFileSync(path.join(source, name), contents);
      return { name, sizeBytes: contents.length, sha256: hash(contents) };
    });
    const objects = ['fixture/lesson', 'fixture/submission'].map(key => {
      const contents = Buffer.from('synthetic ' + key);
      fs.writeFileSync(path.join(source, objectFile(key)), contents);
      return { key, sizeBytes: contents.length, sha256: hash(contents) };
    });
    const manifest = { version: 1, files, objects, registry: objects.map(row => ({ ...row })) };
    fs.cpSync(source, backup, { recursive: true, errorOnExist: true, force: false });
    const copied = verifyBundle(backup, manifest);
    fs.cpSync(backup, restored, { recursive: true, errorOnExist: true, force: false });
    const recovered = verifyBundle(restored, manifest);
    if (JSON.stringify(copied) !== JSON.stringify(recovered)) fail('Rehearsal mismatch');
    return { syntheticOnly: true, ...recovered };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  if (process.argv.length !== 2) {
    console.error('Synthetic rehearsal only; no arguments are supported.');
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(runSyntheticRehearsal()));
  }
}

module.exports = { verifyBundle, verifyCustomBundle, runSyntheticRehearsal, objectFile };
