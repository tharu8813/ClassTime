'use strict';
// Per-problem debounced & rate-limited autosave scheduler.
// Defaults: 20s typing idle debounce + 60s minimum interval per problem;
// flush() cancels debounce and executes immediately (problem switch, check, submit, quit).

const DEFAULT_IDLE_DEBOUNCE_MS = 20_000;
const DEFAULT_MIN_INTERVAL_MS = 60_000;

function createAutosaveScheduler({
  onSave,
  idleDebounceMs = DEFAULT_IDLE_DEBOUNCE_MS,
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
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
        lastSavedAt: 0,
        inFlight: null,
        dirty: false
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
    if (entry.inFlight) {
      await entry.inFlight.catch(() => {});
    }
    const exec = Promise.resolve().then(() => onSave({
      enrollmentId: entry.enrollmentId,
      problemId: entry.problemId,
      reason
    }));
    entry.inFlight = exec;
    try {
      const result = await exec;
      if (result && result.saved !== false && !result.skipped) {
        entry.lastSavedAt = now();
        entry.dirty = false;
      } else if (result?.skipped) {
        entry.dirty = false;
      }
      return result;
    } finally {
      if (entry.inFlight === exec) entry.inFlight = null;
    }
  }

  function schedule(enrollmentId, problemId) {
    const entry = ensureEntry(enrollmentId, problemId);
    entry.dirty = true;
    if (entry.timer) {
      clearTimer(entry.timer);
      entry.timer = null;
    }
    const elapsed = entry.lastSavedAt ? now() - entry.lastSavedAt : minIntervalMs;
    const waitMs = Math.max(idleDebounceMs, Math.max(0, minIntervalMs - elapsed));
    entry.timer = setTimer(() => {
      entry.timer = null;
      if (!entry.dirty) return;
      void runSave(entry, 'autosave').catch(() => {});
    }, waitMs);
    entry.timer?.unref?.();
    return { scheduledInMs: waitMs };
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
      if (entry.timer || entry.dirty) {
        results.push(await flush(entry.enrollmentId, entry.problemId, { reason }).catch(error => ({ error })));
      }
    }
    return results;
  }

  function canAutosaveNow(enrollmentId, problemId) {
    const entry = entries.get(keyOf(enrollmentId, problemId));
    if (!entry || !entry.lastSavedAt) return true;
    return (now() - entry.lastSavedAt) >= minIntervalMs;
  }

  function markSaved(enrollmentId, problemId) {
    const entry = ensureEntry(enrollmentId, problemId);
    entry.lastSavedAt = now();
    entry.dirty = false;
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
    markSaved,
    dispose
  };
}

module.exports = {
  createAutosaveScheduler,
  DEFAULT_IDLE_DEBOUNCE_MS,
  DEFAULT_MIN_INTERVAL_MS
};
