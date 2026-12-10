'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAutosaveScheduler } = require('../electron/cloud/learning/autosave.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function harness(onSave) {
  let clock = 0, sequence = 0;
  const timers = new Map();
  const scheduler = createAutosaveScheduler({ onSave, idleDebounceMs: 20, minIntervalMs: 60, now: () => clock,
    setTimer: (fn, delay) => { const id = ++sequence; timers.set(id, { fn, at: clock + delay }); return id; },
    clearTimer: id => timers.delete(id)
  });
  return { scheduler, async advance(ms) {
    clock += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= clock && timers.delete(id)) timer.fn();
    await tick();
  }};
}
test('an edit during a save remains dirty and is saved after cooldown', async () => {
  const first = deferred();
  let calls = 0;
  const { scheduler, advance } = harness(async () => { calls++; if (calls === 1) await first.promise; return { saved: true }; });
  scheduler.schedule('e', 'p');
  await advance(20);
  assert.equal(calls, 1);
  scheduler.schedule('e', 'p');
  first.resolve(); await tick();
  await advance(20);
  assert.equal(calls, 1);
  await advance(40);
  assert.equal(calls, 2);
  scheduler.dispose();
});
test('multiple flushes queued behind a save never overlap', async () => {
  let active = 0, peak = 0, calls = 0;
  const first = deferred();
  const { scheduler } = harness(async () => {
    active++; peak = Math.max(active, peak); calls++;
    if (calls === 1) await first.promise;
    await tick(); active--; return { saved: true };
  });
  const a = scheduler.flush('e', 'p');
  await tick();
  const b = scheduler.flush('e', 'p'), c = scheduler.flush('e', 'p');
  first.resolve(); await Promise.all([a,b,c]);
  assert.equal(calls, 3);
  assert.equal(peak, 1);
  scheduler.dispose();
});
test('cooldown skips are retried, and disposal cancels waiting flushes', async () => {
  let calls = 0;
  const { scheduler, advance } = harness(async () => ++calls === 1 ? { saved: false, skipped: true, retryAfterMs: 60 } : { saved: true });
  scheduler.schedule('e','p');
  await advance(20);
  assert.equal(calls, 1);
  await advance(59);
  assert.equal(calls, 1);
  await advance(1);
  assert.equal(calls, 2);
  scheduler.dispose();
  const first = deferred();
  let started = 0;
  const other = harness(async () => { started++; await first.promise; return { saved: true }; }).scheduler;
  const a = other.flush('e','p'); await tick();
  const b = other.flush('e','p'); other.dispose();
  first.resolve(); await a;
  assert.equal((await b).cancelled, true);
  assert.equal(started, 1);
});
