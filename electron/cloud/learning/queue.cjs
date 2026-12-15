'use strict';
// Account-isolated persistent offline queue and sync state under
// <userData>/cloud-learning/<accountIdHash>/{queue.json, state.json}
// Written atomically with core/atomic-file.cjs; lazy-created on first write.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { writeAtomic } = require('../../../core/atomic-file.cjs');
const { CloudError } = require('../errors.cjs');

// Shared across store instances in this main process. Atomic rename alone does not
// make a read-modify-write transaction atomic; serialize the complete transaction.
const fileTails = new Map();
function serialize(file, operation) {
  const previous = fileTails.get(file) || Promise.resolve();
  const run = previous.catch(() => {}).then(operation);
  fileTails.set(file, run);
  return run.finally(() => {
    if (fileTails.get(file) === run) fileTails.delete(file);
  });
}
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (obj, key) => Object.hasOwn(obj, key) ? obj[key] : undefined;
const setOwn = (obj, key, value) => Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
function damagedStore() {
  return new CloudError('integrity_mismatch', { message: '로컬 동기화 기록을 읽을 수 없습니다. 기존 기록을 덮어쓰지 않았습니다.' });
}

function accountIdHash(accountId) {
  if (typeof accountId !== 'string' || !accountId.trim()) throw new CloudError('unauthorized');
  return createHash('sha256').update(accountId).digest('hex').slice(0, 16);
}

function createLearningStore({ userData, now = Date.now, uuid = randomUUID } = {}) {
  if (!userData) throw new TypeError('userData is required');
  const baseRoot = path.resolve(userData, 'cloud-learning');

  function accountDir(accountId) {
    const dir = path.resolve(baseRoot, accountIdHash(accountId));
    if (!dir.startsWith(baseRoot + path.sep)) throw new CloudError('invalid_request');
    return dir;
  }

  function queuePath(accountId) {
    return path.join(accountDir(accountId), 'queue.json');
  }

  function statePath(accountId) {
    return path.join(accountDir(accountId), 'state.json');
  }

  function submissionsDir(accountId) {
    return path.join(accountDir(accountId), 'submissions');
  }

  async function readJson(file, fallback) {
    try {
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (!record(parsed)) throw damagedStore();
      return parsed;
    } catch (error) {
      if (error.code === 'ENOENT') return fallback;
      throw damagedStore();
    }
  }

  async function writeJson(file, data) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, JSON.stringify(data, null, 2));
  }

  // ---- Offline Queue (queue.json) ---------------------------------------------------------------

  async function readQueue(accountId) {
    const file = queuePath(accountId);
    const data = await readJson(file, { version: 1, items: [] });
    if (data.version !== 1 || !Array.isArray(data.items)
      || data.items.some(item => !record(item) || typeof item.id !== 'string' || typeof item.idempotencyKey !== 'string')) throw damagedStore();
    return data.items;
  }

  async function writeQueue(accountId, items) {
    await writeJson(queuePath(accountId), { version: 1, items });
  }

  async function enqueue(accountId, {
    kind,
    enrollmentId,
    problemId,
    idempotencyKey = uuid(),
    payload = {},
    localResultPath = null
  }) {
    if (!['attempt', 'submission'].includes(kind)) throw new CloudError('invalid_request');
    const items = await readQueue(accountId);
    const existing = items.find(item => item.idempotencyKey === idempotencyKey);
    if (existing) return existing;
    const ts = new Date(now()).toISOString();
    const item = {
      id: uuid(),
      kind,
      enrollmentId,
      problemId,
      idempotencyKey,
      payload,
      localResultPath,
      status: 'pending',
      attempts: 0,
      lastErrorCode: null,
      lastErrorMessage: null,
      createdAt: ts,
      updatedAt: ts
    };
    items.push(item);
    await writeQueue(accountId, items);
    return item;
  }

  async function listQueue(accountId, { enrollmentId = null, status = null } = {}) {
    const items = await readQueue(accountId);
    return items.filter(item => {
      if (enrollmentId && item.enrollmentId !== enrollmentId) return false;
      if (status && item.status !== status) return false;
      return true;
    });
  }

  async function countPending(accountId, { enrollmentId = null } = {}) {
    if (!accountId) return 0;
    const items = await readQueue(accountId);
    return items.filter(item => (!enrollmentId || item.enrollmentId === enrollmentId) && item.status !== 'completed').length;
  }

  async function markCompleted(accountId, id) {
    const items = await readQueue(accountId);
    const next = items.filter(item => item.id !== id);
    if (next.length !== items.length) await writeQueue(accountId, next);
    return next.length !== items.length;
  }

  async function updateQueuedPayload(accountId, id, patch) {
    const items = await readQueue(accountId);
    const index = items.findIndex(item => item.id === id);
    if (index < 0) throw new CloudError('state_conflict', { message: '대기 중인 제출 기록을 찾을 수 없습니다.' });
    const item = items[index];
    items[index] = { ...item, payload: { ...item.payload, ...patch }, updatedAt: new Date(now()).toISOString() };
    await writeQueue(accountId, items);
    return items[index];
  }

  async function markFailed(accountId, id, { status = 'failed', errorCode = 'network_unavailable', errorMessage = '', payloadPatch = null } = {}) {
    const items = await readQueue(accountId);
    const ts = new Date(now()).toISOString();
    let updated = null;
    const next = items.map(item => {
      if (item.id !== id) return item;
      updated = {
        ...item,
        ...(payloadPatch ? { payload: { ...item.payload, ...payloadPatch } } : {}),
        status,
        attempts: (item.attempts || 0) + 1,
        lastErrorCode: errorCode,
        lastErrorMessage: String(errorMessage || '').slice(0, 300),
        updatedAt: ts
      };
      return updated;
    });
    if (updated) await writeQueue(accountId, next);
    return updated;
  }

  async function resetForRetry(accountId, { enrollmentId = null } = {}) {
    const items = await readQueue(accountId);
    const ts = new Date(now()).toISOString();
    let changed = 0;
    const next = items.map(item => {
      if (enrollmentId && item.enrollmentId !== enrollmentId) return item;
      if (item.status === 'pending') return item;
      changed++;
      return { ...item, status: 'pending', updatedAt: ts };
    });
    if (changed > 0) await writeQueue(accountId, next);
    return changed;
  }

  // ---- Per-problem Sync State (state.json) ------------------------------------------------------

  async function readState(accountId) {
    const file = statePath(accountId);
    const data = await readJson(file, { enrollments: {} });
    if (!record(data.enrollments) || Object.values(data.enrollments).some(problems =>
      !record(problems) || Object.values(problems).some(item => !record(item)))) throw damagedStore();
    return { enrollments: data.enrollments };
  }

  async function getProblemState(accountId, enrollmentId, problemId) {
    const state = await readState(accountId);
    return own(own(state.enrollments, enrollmentId) || {}, problemId) || {
      draftRevision: 0,
      lastContentFingerprint: null,
      fileObjects: {},
      lastSavedAt: null,
      conflict: null
    };
  }

  async function updateProblemState(accountId, enrollmentId, problemId, patch) {
    const state = await readState(accountId);
    if (!Object.hasOwn(state.enrollments, enrollmentId)) setOwn(state.enrollments, enrollmentId, {});
    const problems = state.enrollments[enrollmentId];
    const prev = own(problems, problemId) || {
      draftRevision: 0,
      lastContentFingerprint: null,
      fileObjects: {},
      lastSavedAt: null,
      conflict: null
    };
    const next = { ...prev, ...patch };
    setOwn(problems, problemId, next);
    await writeJson(statePath(accountId), state);
    return next;
  }

  /** The lesson file of this enrollment was replaced: what was synced before says nothing about the new one. */
  async function resetEnrollmentState(accountId, enrollmentId) {
    const state = await readState(accountId);
    const problems = own(state.enrollments, enrollmentId);
    if (!problems) return;
    const next = {};
    for (const [id, item] of Object.entries(problems)) if (item.liveGradeSeenId) setOwn(next, id, { draftRevision: 0, lastContentFingerprint: null, fileObjects: {}, lastSavedAt: null, conflict: null, liveGradeSeenId: item.liveGradeSeenId });
    setOwn(state.enrollments, enrollmentId, next);
    await writeJson(statePath(accountId), state);
  }

  return {
    accountDir,
    queuePath,
    statePath,
    submissionsDir,
    enqueue: (accountId, ...args) => serialize(queuePath(accountId), () => enqueue(accountId, ...args)),
    listQueue: (accountId, ...args) => serialize(queuePath(accountId), () => listQueue(accountId, ...args)),
    countPending: (accountId, ...args) => !accountId ? Promise.resolve(0) : serialize(queuePath(accountId), () => countPending(accountId, ...args)),
    markCompleted: (accountId, ...args) => serialize(queuePath(accountId), () => markCompleted(accountId, ...args)),
    updateQueuedPayload: (accountId, ...args) => serialize(queuePath(accountId), () => updateQueuedPayload(accountId, ...args)),
    markFailed: (accountId, ...args) => serialize(queuePath(accountId), () => markFailed(accountId, ...args)),
    resetForRetry: (accountId, ...args) => serialize(queuePath(accountId), () => resetForRetry(accountId, ...args)),
    getProblemState: (accountId, ...args) => serialize(statePath(accountId), () => getProblemState(accountId, ...args)),
    updateProblemState: (accountId, ...args) => serialize(statePath(accountId), () => updateProblemState(accountId, ...args)),
    resetEnrollmentState: (accountId, ...args) => serialize(statePath(accountId), () => resetEnrollmentState(accountId, ...args))
  };
}

module.exports = {
  createLearningStore,
  accountIdHash
};
