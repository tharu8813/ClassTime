'use strict';
// Per-problem debounced & rate-limited autosave scheduler.
// Defaults: 20s typing idle debounce + 60s minimum interval per problem;
// flush() cancels debounce and executes immediately (problem switch, check, submit, quit).
// maxWaitMs bounds the debounce: while a student keeps typing, the latest code is still saved at most
// maxWaitMs after the first unsaved edit (the 60s minimum interval still applies), so the teacher's live
// view never falls behind indefinitely. Unchanged content is skipped by fingerprint upstream.

const DEFAULT_IDLE_DEBOUNCE_MS = 20_000;
const DEFAULT_MIN_INTERVAL_MS = 60_000;
const DEFAULT_MAX_WAIT_MS = 90_000;

function createAutosaveScheduler({
  onSave,
  idleDebounceMs = DEFAULT_IDLE_DEBOUNCE_MS,
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout
} = {}) {
  if (typeof onSave !== 'function') throw new TypeError('onSave callback is required');
  const entries = new Map();

  function keyOf(enrollmentId, problemId) {
    return `${enrollmentId}:${problemId}`;
  }

  function ensureEntry(enrollmentId, problemId) {
    const key = keyOf(enrollmentId, problemId);
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        enrollmentId,
        problemId,
        timer: null,
        lastSavedAt: null,
        inFlight: null,
        dirty: false,
        dirtySince: null,
        generation: 0
      };
      entries.set(key, entry);
    }
    return entry;
  }

  async function runSave(entry, reason) {
    if (entry.timer) {
      clearTimer(entry.timer);
      entry.timer = null;
    }
    const previous = entry.inFlight || Promise.resolve();
    // Register the next operation before awaiting, so several waiting flushes cannot run together.
    const exec = previous.catch(() => {}).then(async () => {
      if (entries.get(keyOf(entry.enrollmentId, entry.problemId)) !== entry) return { saved: false, cancelled: true };
      const generation = entry.generation;
      const result = await onSave({ enrollmentId: entry.enrollmentId, problemId: entry.problemId, reason });
      if (entries.get(keyOf(entry.enrollmentId, entry.problemId)) !== entry) return result;
      if (result?.saved === true) entry.lastSavedAt = now();
      if ((result?.saved === true || (result?.skipped && !result.retryAfterMs)) && entry.generation === generation) { entry.dirty = false; entry.dirtySince = null; }
      if (result?.retryAfterMs && entry.dirty && !entry.timer) arm(entry, result.retryAfterMs);
      return result;
    });
    entry.inFlight = exec;
    try { return await exec; }
    finally { if (entry.inFlight === exec) entry.inFlight = null; }
  }

  function arm(entry, minimumWait = 0) {
    if (entry.timer) {
      clearTimer(entry.timer);
      entry.timer = null;
    }
    const maxWaitRemaining = entry.dirtySince == null || !(maxWaitMs > 0) ? idleDebounceMs : Math.max(0, maxWaitMs - (now() - entry.dirtySince));
    const waitMs = Math.max(Math.min(idleDebounceMs, maxWaitRemaining), cooldownRemaining(entry.enrollmentId, entry.problemId), minimumWait);
    entry.timer = setTimer(() => {
      entry.timer = null;
      if (!entry.dirty || entries.get(keyOf(entry.enrollmentId, entry.problemId)) !== entry) return;
      const remaining = cooldownRemaining(entry.enrollmentId, entry.problemId);
      if (remaining > 0) { arm(entry, remaining); return; }
      void runSave(entry, 'autosave').catch(() => {});
    }, waitMs);
    entry.timer?.unref?.();
    return { scheduledInMs: waitMs };
  }

  function schedule(enrollmentId, problemId) {
    const entry = ensureEntry(enrollmentId, problemId);
    entry.generation++;
    if (!entry.dirty || entry.dirtySince == null) entry.dirtySince = now();
    entry.dirty = true;
    return arm(entry);
  }

  async function flush(enrollmentId, problemId, { reason = 'flush' } = {}) {
    const entry = ensureEntry(enrollmentId, problemId);
    if (entry.timer) {
      clearTimer(entry.timer);
      entry.timer = null;
    }
    return runSave(entry, reason);
  }

  async function flushAll({ reason = 'flush' } = {}) {
    const results = [];
    for (const entry of entries.values()) {
      if (entry.timer || entry.dirty || entry.inFlight) {
        results.push(await flush(entry.enrollmentId, entry.problemId, { reason }).catch(error => ({ error })));
      }
    }
    return results;
  }

  function cooldownRemaining(enrollmentId, problemId) {
    const entry = entries.get(keyOf(enrollmentId, problemId));
    return entry?.lastSavedAt == null ? 0 : Math.max(0, minIntervalMs - (now() - entry.lastSavedAt));
  }
  function canAutosaveNow(enrollmentId, problemId) {
    return cooldownRemaining(enrollmentId, problemId) === 0;
  }

  function markSaved(enrollmentId, problemId) {
    const entry = ensureEntry(enrollmentId, problemId);
    entry.lastSavedAt = now();
    // External saves have no captured scheduler generation: do not discard pending edits.
  }

  function dispose() {
    for (const entry of entries.values()) {
      if (entry.timer) clearTimer(entry.timer);
      entry.timer = null;
    }
    entries.clear();
  }

  return {
    schedule,
    flush,
    flushAll,
    canAutosaveNow,
    cooldownRemaining,
    markSaved,
    dispose
  };
}

module.exports = {
  createAutosaveScheduler,
  DEFAULT_IDLE_DEBOUNCE_MS,
  DEFAULT_MIN_INTERVAL_MS,
  DEFAULT_MAX_WAIT_MS
};
