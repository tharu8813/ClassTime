'use strict';
// Account-isolated local cache & crash recovery journal for cloud workspace sync.
// Stored under <userData>/cloud-cache/<accountIdHash>/ — never mixes accounts.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { writeAtomic } = require('../../../core/atomic-file.cjs');
const { serializeFile } = require('../file-queue.cjs');

const SHA256 = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OP_ID = /^[A-Za-z0-9_-]{1,100}$/;

function accountIdHash(accountId) {
  if (typeof accountId !== 'string' || !accountId) throw new Error('계정 식별자가 필요합니다.');
  return createHash('sha256').update(accountId).digest('hex');
}

function createCloudCache({ userData } = {}) {
  if (!userData) throw new TypeError('userData directory is required');
  const root = path.join(userData, 'cloud-cache');

  function accountDir(accountId) {
    return path.join(root, accountIdHash(accountId));
  }

  function snapshotPath(accountId, cloudWorkspaceId) {
    if (!UUID.test(String(cloudWorkspaceId || ''))) throw new Error('클라우드 워크스페이스 ID 오류');
    return path.join(accountDir(accountId), 'snapshots', `${cloudWorkspaceId}.json`);
  }

  function blobPath(accountId, sha256) {
    if (!SHA256.test(String(sha256 || ''))) throw new Error('블롭 해시 오류');
    return path.join(accountDir(accountId), 'blobs', sha256);
  }

  function journalDir(accountId) {
    return path.join(accountDir(accountId), 'journals');
  }

  function journalPath(accountId, opId) {
    if (!OP_ID.test(String(opId || ''))) throw new Error('저널 ID 오류');
    return path.join(journalDir(accountId), `${opId}.json`);
  }

  async function saveBaseSnapshot(accountId, cloudWorkspaceId, snapshot) {
    const file = snapshotPath(accountId, cloudWorkspaceId);
    await writeAtomic(file, JSON.stringify(snapshot));
    return file;
  }

  function loadBaseSnapshot(accountId, cloudWorkspaceId) {
    const file = snapshotPath(accountId, cloudWorkspaceId);
    if (!fs.existsSync(file)) return null;
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  }

  async function putBlob(accountId, sha256, buffer) {
    const payload = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    const actual = createHash('sha256').update(payload).digest('hex');
    if (actual !== sha256) throw new Error('캐시 블롭 해시 불일치');
    const file = blobPath(accountId, sha256);
    await writeAtomic(file, payload);
    return file;
  }

  function getBlob(accountId, sha256) {
    const file = blobPath(accountId, sha256);
    if (!fs.existsSync(file)) return null;
    try {
      const buf = fs.readFileSync(file);
      const actual = createHash('sha256').update(buf).digest('hex');
      if (actual !== sha256) return null;
      return buf;
    } catch { return null; }
  }

  async function saveWorkspaceList(accountId, list) {
    const file = path.join(accountDir(accountId), 'workspaces.json');
    await serializeFile(file, () => writeAtomic(file, JSON.stringify({ updatedAt: new Date().toISOString(), items: list })));
    return file;
  }

  function loadWorkspaceList(accountId) {
    const file = path.join(accountDir(accountId), 'workspaces.json');
    if (!fs.existsSync(file)) return null;
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  }

  async function writeJournal(accountId, opId, record) {
    const file = journalPath(accountId, opId);
    await writeAtomic(file, JSON.stringify({ ...record, opId, updatedAt: new Date().toISOString() }));
    return file;
  }

  async function clearJournal(accountId, opId) {
    const file = journalPath(accountId, opId);
    await fs.promises.unlink(file).catch(err => { if (err.code !== 'ENOENT') throw err; });
  }

  function listJournals(accountId) {
    const dir = journalDir(accountId);
    if (!fs.existsSync(dir)) return [];
    const entries = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      try { entries.push(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))); } catch { /* ignore corrupt */ }
    }
    return entries;
  }

  function clearAccountCache(accountId) {
    fs.rmSync(accountDir(accountId), { recursive: true, force: true });
  }

  return {
    accountIdHash,
    saveBaseSnapshot, loadBaseSnapshot,
    putBlob, getBlob,
    saveWorkspaceList, loadWorkspaceList,
    writeJournal, clearJournal, listJournals,
    clearAccountCache
  };
}

module.exports = { createCloudCache, accountIdHash };
