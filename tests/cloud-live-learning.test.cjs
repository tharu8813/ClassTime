'use strict';
// 실시간 학습 현황(docs/backend/LIVE_LEARNING_MONITOR.md): 자동 저장 최대 대기, 접속 heartbeat, 채점 결과 읽음 상태.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAutosaveScheduler } = require('../electron/cloud/learning/autosave.cjs');
const { createPresenceTracker } = require('../electron/cloud/learning/presence.cjs');
const { CloudError } = require('../electron/cloud/errors.cjs');

const EN = '11111111-1111-4111-8111-111111111111';

function fakeClock() {
  let t = 0; const timers = [];
  return {
    now: () => t,
    setTimer: (fn, ms) => { const h = { at: t + ms, fn }; timers.push(h); return h; },
    clearTimer: h => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift(); t = next.at; next.fn(); await new Promise(r => setImmediate(r));
      }
      t = end;
    }
  };
}

test('autosave saves continuous typing within maxWait instead of waiting for idle', async () => {
  const clock = fakeClock(); const saves = [];
  const s = createAutosaveScheduler({ idleDebounceMs: 20_000, minIntervalMs: 60_000, maxWaitMs: 90_000, ...clock,
    onSave: async () => { saves.push(clock.now()); return { saved: true }; } });
  for (let i = 0; i < 20; i++) { s.schedule(EN, 'p1'); await clock.advance(5_000); } // 100초 동안 5초마다 입력
  assert.equal(saves.length, 1);
  assert.ok(saves[0] <= 90_000, `saved at ${saves[0]}`);
  s.dispose();
});

function memoryStore() {
  const map = new Map();
  return {
    getProblemState: async (_a, e, p) => map.get(`${e}:${p}`) || {},
    updateProblemState: async (_a, e, p, patch) => map.set(`${e}:${p}`, { ...(map.get(`${e}:${p}`) || {}), ...patch })
  };
}

test('presence heartbeat fetches grades only when the marker changes and tracks unread per problem', async () => {
  const clock = fakeClock(); const events = []; const calls = [];
  let marker = '5';
  let grades = [
    { problemId: 'p1', gradeId: '4', passed: true, reviewedRevision: 1, currentRevision: 1 },
    { problemId: 'p2', gradeId: '5', passed: false, reviewedRevision: 1, currentRevision: 3 }
  ];
  const client = {
    putPresence: async args => { calls.push(args); return { accepted: true, otherSessionActive: false, lastSeenAt: 'x', heartbeatSeconds: 25, latestLiveGradeId: args.closing ? null : marker }; },
    listLiveGrades: async () => { calls.push('list'); return grades; }
  };
  const store = memoryStore();
  const p = createPresenceTracker({ client, store, getAccountId: () => 'acc', emit: e => events.push(e), ...clock, uuid: () => 'sess' });
  await p.update({ enrollmentId: EN, problemId: 'p1' });
  const first = events.filter(e => e.type === 'live_grades').at(-1);
  assert.deepEqual(first.items.map(i => [i.problemId, i.unread, i.changedSinceReview]), [['p1', true, false], ['p2', true, true]]);
  await p.acknowledge({ enrollmentId: EN, problemId: 'p1', gradeId: '4' });
  await clock.advance(25_000); // 같은 marker: 목록을 다시 받지 않음
  assert.equal(calls.filter(c => c === 'list').length, 1);
  marker = '6'; grades = [...grades, { problemId: 'p3', gradeId: '6', passed: true, reviewedRevision: 2, currentRevision: 2 }];
  await clock.advance(25_000);
  const latest = events.filter(e => e.type === 'live_grades').at(-1);
  assert.deepEqual(latest.items.map(i => [i.problemId, i.unread]), [['p1', false], ['p2', true], ['p3', true]]);
  await p.stop();
  assert.deepEqual(calls.at(-1), { enrollmentId: EN, sessionId: 'sess', problemId: null, closing: true });
});

test('presence stops on revoked enrollment and keeps retrying while offline', async () => {
  const clock = fakeClock(); const events = []; let mode = 'offline'; let sent = 0;
  const client = {
    putPresence: async () => { sent++; throw new CloudError(mode === 'offline' ? 'network_unavailable' : 'forbidden'); },
    listLiveGrades: async () => []
  };
  const p = createPresenceTracker({ client, store: memoryStore(), getAccountId: () => 'acc', emit: e => events.push(e), ...clock });
  await p.update({ enrollmentId: EN, problemId: null });
  assert.equal(events.at(-1).connection, 'offline');
  mode = 'forbidden';
  await clock.advance(25_000);
  assert.equal(events.at(-1).connection, 'access_changed');
  const before = sent;
  await clock.advance(100_000);
  assert.equal(sent, before);
});
