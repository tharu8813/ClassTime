'use strict';
// Account-isolated persistent offline queue and sync state under
// <userData>/cloud-learning/<accountIdHash>/{queue.json, state.json}
// Written atomically with core/atomic-file.cjs; lazy-created on first write.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { writeAtomic } = require('../../../core/atomic-file.cjs');
const { CloudError } = require('../errors.cjs');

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
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  async function writeJson(file, data) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, JSON.stringify(data, null, 2));
  }

  // ---- Offline Queue (queue.json) ---------------------------------------------------------------

  async function readQueue(accountId) {
    const file = queuePath(accountId);
    if (!fsSync.existsSync(file)) return [];
    const data = await readJson(file, { items: [] });
    return Array.isArray(data.items) ? data.items : [];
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
    const file = queuePath(accountId);
    if (!fsSync.existsSync(file)) return 0;
    const items = await readQueue(accountId);
    return items.filter(item => (!enrollmentId || item.enrollmentId === enrollmentId) && item.status !== 'completed').length;
  }

  async function markCompleted(accountId, id) {
    const items = await readQueue(accountId);
    const next = items.filter(item => item.id !== id);
    if (next.length !== items.length) await writeQueue(accountId, next);
    return next.length !== items.length;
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
    if (!fsSync.existsSync(file)) return { enrollments: {} };
    const data = await readJson(file, { enrollments: {} });
    return { enrollments: data.enrollments && typeof data.enrollments === 'object' ? data.enrollments : {} };
  }

  async function getProblemState(accountId, enrollmentId, problemId) {
    const state = await readState(accountId);
    return state.enrollments?.[enrollmentId]?.[problemId] || {
      draftRevision: 0,
      lastContentFingerprint: null,
      fileObjects: {},
      lastSavedAt: null,
      conflict: null
    };
  }

  async function updateProblemState(accountId, enrollmentId, problemId, patch) {
    const state = await readState(accountId);
    if (!state.enrollments[enrollmentId]) state.enrollments[enrollmentId] = {};
    const prev = state.enrollments[enrollmentId][problemId] || {
      draftRevision: 0,
      lastContentFingerprint: null,
      fileObjects: {},
      lastSavedAt: null,
      conflict: null
    };
    state.enrollments[enrollmentId][problemId] = {
      ...prev,
      ...patch
    };
    await writeJson(statePath(accountId), state);
    return state.enrollments[enrollmentId][problemId];
  }

  return {
    accountDir,
    queuePath,
    statePath,
    submissionsDir,
    enqueue,
    listQueue,
    countPending,
    markCompleted,
    markFailed,
    resetForRetry,
    getProblemState,
    updateProblemState
  };
}

module.exports = {
  createLearningStore,
  accountIdHash
};
