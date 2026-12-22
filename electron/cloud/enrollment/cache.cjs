'use strict';
// Account-isolated local cache for online enrollments and assembled .classtime files
// (docs/backend/CLOUD_PUBLICATION_ENROLLMENT_IPC.md 4).
// Cache path: <userData>/cloud-lessons/<accountIdHash>/<enrollmentId>.classtime
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { writeAtomic } = require('../../../core/atomic-file.cjs');
const { CloudError } = require('../errors.cjs');
const { serializeFile } = require('../file-queue.cjs');
const { normalizeLanguages } = require('../../../core/lecture-languages.cjs');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function accountIdHash(accountId) {
  if (typeof accountId !== 'string' || !accountId.trim()) throw new CloudError('unauthorized');
  return createHash('sha256').update(accountId).digest('hex').slice(0, 16);
}

function assertEnrollmentId(enrollmentId) {
  if (typeof enrollmentId !== 'string' || !UUID_RE.test(enrollmentId)) {
    throw new CloudError('invalid_request', { message: '수강 ID 형식이 올바르지 않습니다.' });
  }
  return enrollmentId;
}

function sanitizeCachedEnrollment(item) {
  if (!item || typeof item !== 'object') return null;
  if (!UUID_RE.test(String(item.id || '')) || !UUID_RE.test(String(item.workspaceId || ''))) return null;
  return {
    id: item.id,
    workspaceId: item.workspaceId,
    lessonTitle: typeof item.lessonTitle === 'string' ? item.lessonTitle.slice(0, 200) : '온라인 수업',
    status: typeof item.status === 'string' ? item.status : 'pending',
    isLive: item.isLive === true,
    approvalRequired: item.approvalRequired === true,
    snapshotId: typeof item.snapshotId === 'string' && UUID_RE.test(item.snapshotId) ? item.snapshotId : null,
    versionNumber: Number.isSafeInteger(item.versionNumber) && item.versionNumber > 0 ? item.versionNumber : null,
    requestedAt: typeof item.requestedAt === 'string' ? item.requestedAt : null,
    approvedAt: typeof item.approvedAt === 'string' ? item.approvedAt : null,
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : null,
    languages: normalizeLanguages(item.languages)
  };
}

function createEnrollmentCache({ userData } = {}) {
  if (!userData) throw new TypeError('userData is required');
  const baseRoot = path.resolve(userData, 'cloud-lessons');

  function accountDir(accountId) {
    const dir = path.resolve(baseRoot, accountIdHash(accountId));
    if (!dir.startsWith(baseRoot + path.sep)) throw new CloudError('invalid_request');
    return dir;
  }

  function lessonPath(accountId, enrollmentId) {
    const dir = accountDir(accountId);
    const id = assertEnrollmentId(enrollmentId);
    const target = path.resolve(dir, `${id}.classtime`);
    if (!target.startsWith(dir + path.sep)) throw new CloudError('invalid_request');
    return target;
  }

  function stagedLessonPath(accountId, enrollmentId) {
    const dir = accountDir(accountId);
    const id = assertEnrollmentId(enrollmentId);
    const target = path.resolve(dir, `${id}.incoming.classtime`);
    if (!target.startsWith(dir + path.sep)) throw new CloudError('invalid_request');
    return target;
  }

  function indexPath(accountId) {
    return path.join(accountDir(accountId), 'enrollments-index.json');
  }

  function hasLessonFile(accountId, enrollmentId) {
    return fsSync.existsSync(lessonPath(accountId, enrollmentId));
  }

  const queued = operation => async (accountId, ...args) => serializeFile(indexPath(accountId), () => operation(accountId, ...args));

  async function readIndex(accountId) {
    const file = indexPath(accountId);
    try {
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed?.items) ? parsed.items.map(sanitizeCachedEnrollment).filter(Boolean) : [];
      const syncMeta = parsed?.syncMeta && typeof parsed.syncMeta === 'object' && !Array.isArray(parsed.syncMeta)
        ? parsed.syncMeta
        : {};
      return {
        updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
        items,
        syncMeta
      };
    } catch {
      return { updatedAt: null, items: [], syncMeta: {} };
    }
  }

  async function writeIndex(accountId, next) {
    const file = indexPath(accountId);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, JSON.stringify(next));
  }

  async function writeEnrollmentList(accountId, items, updatedAt = new Date().toISOString()) {
    const current = await readIndex(accountId);
    const clean = (Array.isArray(items) ? items : []).map(sanitizeCachedEnrollment).filter(Boolean);
    await writeIndex(accountId, {
      updatedAt,
      items: clean,
      syncMeta: current.syncMeta
    });
  }

  async function upsertEnrollmentItem(accountId, item, updatedAt = new Date().toISOString()) {
    const clean = sanitizeCachedEnrollment(item);
    if (!clean) return;
    const current = await readIndex(accountId);
    const items = current.items.filter(entry => entry.id !== clean.id);
    items.unshift(clean);
    await writeIndex(accountId, {
      updatedAt: current.updatedAt || updatedAt,
      items,
      syncMeta: current.syncMeta
    });
  }

  async function getSyncMeta(accountId, enrollmentId) {
    const id = assertEnrollmentId(enrollmentId);
    const current = await readIndex(accountId);
    return current.syncMeta[id] || null;
  }

  async function setSyncMeta(accountId, enrollmentId, patch) {
    const id = assertEnrollmentId(enrollmentId);
    const current = await readIndex(accountId);
    const prev = current.syncMeta[id] || {};
    current.syncMeta[id] = {
      ...prev,
      ...patch
    };
    await writeIndex(accountId, current);
    return current.syncMeta[id];
  }

  async function writeFreshLesson(accountId, enrollmentId, buffer) {
    const target = lessonPath(accountId, enrollmentId);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await writeAtomic(target, buffer);
    return target;
  }

  async function writeStagedLesson(accountId, enrollmentId, buffer) {
    const target = stagedLessonPath(accountId, enrollmentId);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await writeAtomic(target, buffer);
    return target;
  }

  /** Keep a lesson file that is replaced by a fresh start: renamed next to it, never deleted. */
  async function setAsideLesson(accountId, enrollmentId) {
    const target = lessonPath(accountId, enrollmentId);
    const kept = target.replace(/\.classtime$/, `.previous-${Date.now()}.classtime`);
    await fs.rename(target, kept);
    return kept;
  }

  async function removeStagedLesson(accountId, enrollmentId) {
    const target = stagedLessonPath(accountId, enrollmentId);
    await fs.rm(target, { force: true }).catch(() => {});
  }

  return {
    accountDir,
    lessonPath,
    stagedLessonPath,
    hasLessonFile,
    // Joining a lecture refreshes the list twice at once (the join itself and its change event).
    readIndex: queued(readIndex),
    writeEnrollmentList: queued(writeEnrollmentList),
    upsertEnrollmentItem: queued(upsertEnrollmentItem),
    getSyncMeta: queued(getSyncMeta),
    setSyncMeta: queued(setSyncMeta),
    writeFreshLesson,
    writeStagedLesson,
    setAsideLesson,
    removeStagedLesson
  };
}

module.exports = {
  createEnrollmentCache,
  accountIdHash,
  sanitizeCachedEnrollment
};
