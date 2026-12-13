'use strict';
// Synthetic records only. Inventories come from independent file scans and DB snapshots.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { objectFile } = require('./backup-rehearsal.cjs');

function digest(bytes) {
  return { sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function scan(root, keys) {
  return keys.map(key => ({ key, ...digest(fs.readFileSync(path.join(root, objectFile(key)))) }));
}

function registry(snapshot) {
  const ids = new Set(snapshot.objects.map(row => row.id));
  const refs = new Set(snapshot.submissions.map(row => row.object_id));
  if (!ids.size || ids.size !== snapshot.objects.length || ids.size !== refs.size ||
      [...refs].some(id => !ids.has(id))) throw Error('Broken object references');
  return snapshot.objects.map(row => ({
    key: 'fixture/' + row.id, sizeBytes: row.bytes, sha256: row.sha256,
  }));
}

function compare(before, after) {
  function index(rows) {
    const result = new Map();
    for (const row of rows) {
      if (!row || typeof row.key !== 'string' || !row.key || result.has(row.key) ||
          !Number.isSafeInteger(row.sizeBytes) || row.sizeBytes < 0 ||
          typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256)) throw Error('Invalid inventory');
      result.set(row.key, row);
    }
    return result;
  }
  const a = index(before);
  const b = index(after);
  if (!a.size || a.size !== b.size) throw Error('Inventory count mismatch');
  for (const [key, row] of a) {
    const other = b.get(key);
    if (!other || row.sizeBytes !== other.sizeBytes || row.sha256 !== other.sha256) throw Error('Inventory mismatch');
  }
}

function checkArchive(toc) {
  if (!/Format: CUSTOM/.test(toc) || !/Dumped from database version: 17\./.test(toc)) throw Error('Archive version');
  for (const table of ['objects', 'submissions', 'enrollments', 'private_materials', 'fixture_ledger']) {
    if (!toc.includes(' TABLE DATA rehearsal ' + table + ' ')) throw Error('Missing table data');
  }
  for (const item of [' ACL rehearsal ', ' POLICY rehearsal ', ' FK CONSTRAINT rehearsal ']) {
    if (!toc.includes(item)) throw Error('Missing archive entry');
  }
}

module.exports = { digest, scan, registry, compare, checkArchive };
