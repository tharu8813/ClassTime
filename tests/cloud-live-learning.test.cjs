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

test('read state survives an app restart and reconnect (persisted per problem, new grade is unread again)', async () => {
  const store = memoryStore();
  let grades = [
    { problemId: 'p1', gradeId: '4', passed: true, reviewedRevision: 1, currentRevision: 1 },
    { problemId: 'p2', gradeId: '5', passed: false, reviewedRevision: 1, currentRevision: 1 }
  ];
  const client = {
    putPresence: async args => ({ accepted: true, otherSessionActive: false, lastSeenAt: 'x', heartbeatSeconds: 25, latestLiveGradeId: args.closing ? null : String(grades.length + 3) }),
    listLiveGrades: async () => grades
  };
  const run = async () => {
    const events = [];
    const p = createPresenceTracker({ client, store, getAccountId: () => 'acc', emit: e => events.push(e), ...fakeClock(), uuid: () => 'sess' });
    await p.update({ enrollmentId: EN, problemId: 'p1' });
    return { p, latest: () => events.filter(e => e.type === 'live_grades').at(-1).items.map(i => [i.problemId, i.unread]) };
  };
  const first = await run();
  await first.p.acknowledge({ enrollmentId: EN, problemId: 'p1', gradeId: '4' });
  await first.p.stop();
  const second = await run(); // 프로그램 재실행(새 추적기, 같은 저장소)
  assert.deepEqual(second.latest(), [['p1', false], ['p2', true]]);
  await second.p.stop();
  grades = [{ ...grades[0], gradeId: '7', passed: false }, grades[1]]; // 교사가 p1 결과를 수정
  const third = await run();
  assert.deepEqual(third.latest(), [['p1', true], ['p2', true]]);
  await third.p.stop();
});

test('student view: several results at once, current problem card + ack, other problems only highlighted, no focus or navigation', async t => {
  class Node extends EventTarget {
    constructor(tag) { super(); Object.assign(this, { tag, children: [], attributes: {}, dataset: {}, textContent: '', className: '', isConnected: true, focusCalls: 0, clickCalls: 0 }); const c = new Set(); this.classList = { add: (...n) => n.forEach(x => c.add(x)), remove: (...n) => n.forEach(x => c.delete(x)), contains: n => c.has(n) }; }
    append(...nodes) { for (const n of nodes) if (n && typeof n !== 'string') { n.parentElement = this; this.children.push(n); } }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this); }
    querySelector(sel) { return sel === ':scope > .nav-task-live' ? this.children.find(c => String(c.className).split(' ').includes('nav-task-live')) || null : null; }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return this.attributes[k] ?? null; }
    focus() { this.focusCalls++; }
    click() { this.clickCalls++; }
    text() { return [this.textContent, ...this.children.map(c => c.text())].join(' '); }
  }
  const original = { document: global.document, window: global.window };
  t.after(() => Object.assign(global, original));
  global.document = { createElement: tag => new Node(tag), createElementNS: (_n, tag) => new Node(tag) };
  global.window = { addEventListener() {}, removeEventListener() {} };
  const { createLiveGradeView } = await import('../src/shared/live-grade-ui.mjs');
  const nav = { p1: { button: new Node('button'), deferredGrading: true, started: true }, p2: { button: new Node('button'), deferredGrading: true, started: true }, p3: { button: new Node('button'), deferredGrading: true, started: true } };
  Object.values(nav).forEach(n => n.button.setAttribute('aria-label', '문제'));
  const host = new Node('div');
  let selected = 'p2';
  const acks = [];
  const view = createLiveGradeView({ getSelected: () => selected, getNav: id => nav[id], getResultHost: () => host, acknowledge: (id, g) => acks.push([id, g.gradeId]) });
  view.apply([
    { problemId: 'p1', gradeId: '4', passed: true, score: 10, maxPoints: 10, unread: true, reviewedRevision: 1 },
    { problemId: 'p2', gradeId: '5', passed: false, score: 3, maxPoints: 10, unread: true, feedback: '출력 형식', reviewedRevision: 2, currentRevision: 3, changedSinceReview: true },
    { problemId: 'p3', gradeId: '6', passed: true, score: 5, maxPoints: 5, unread: true, reviewedRevision: 1 }
  ]);
  assert.equal(selected, 'p2', 'selected problem never changes');
  assert.deepEqual(acks, [['p2', '5']], 'only the visible problem is marked read');
  assert.ok(host.text().includes('오답') && host.text().includes('출력 형식') && host.text().includes('채점 이후 코드를 고쳤습니다'));
  assert.ok(nav.p1.button.classList.contains('live-unread') && nav.p1.button.text().includes('새 결과') && nav.p1.button.text().includes('정답'));
  assert.ok(nav.p3.button.classList.contains('live-unread'));
  assert.ok(!nav.p2.button.classList.contains('live-unread') && nav.p2.button.classList.contains('live-incorrect'));
  assert.match(nav.p1.button.getAttribute('aria-label'), /새 채점 결과\(정답\)/);
  const touched = [host, ...Object.values(nav).map(n => n.button)];
  assert.ok(touched.every(n => n.focusCalls === 0 && n.clickCalls === 0), 'no focus steal or simulated navigation');
  // 같은 배지를 다시 그려도 중복되지 않는다.
  view.apply([{ problemId: 'p1', gradeId: '4', passed: true, score: 10, maxPoints: 10, unread: true, reviewedRevision: 1 }]);
  assert.equal(nav.p1.button.children.filter(c => String(c.className).includes('nav-task-live')).length, 1);
  // 학생이 p1로 이동하면 그때 읽음 처리된다.
  selected = 'p1'; view.showCurrent();
  assert.deepEqual(acks.at(-1), ['p1', '4']);
  assert.ok(!nav.p1.button.classList.contains('live-unread'));
});

test('a server without the live learning routes is reported as unavailable, not as lost access', async () => {
  const clock = fakeClock(); const events = []; let sent = 0;
  const client = { putPresence: async () => { sent++; throw new CloudError('not_found'); }, listLiveGrades: async () => [] };
  const p = createPresenceTracker({ client, store: memoryStore(), getAccountId: () => 'acc', emit: e => events.push(e), ...clock });
  await p.update({ enrollmentId: EN, problemId: 'p1' });
  assert.equal(events.at(-1).connection, 'unavailable');
  const before = sent;
  await clock.advance(100_000);
  assert.equal(sent, before, 'stops sending heartbeats');
});

test('not_found after a successful heartbeat still means the enrollment access changed', async () => {
  const clock = fakeClock(); const events = []; let fail = false;
  const client = {
    putPresence: async () => { if (fail) throw new CloudError('not_found'); return { accepted: true, otherSessionActive: false, lastSeenAt: 'x', heartbeatSeconds: 25, latestLiveGradeId: null }; },
    listLiveGrades: async () => []
  };
  const p = createPresenceTracker({ client, store: memoryStore(), getAccountId: () => 'acc', emit: e => events.push(e), ...clock });
  await p.update({ enrollmentId: EN, problemId: 'p1' });
  assert.equal(events.at(-1).connection, 'online');
  fail = true;
  await clock.advance(25_000);
  assert.equal(events.at(-1).connection, 'access_changed');
});

test('student status text hides the live indicator when the server lacks the feature', async () => {
  const { liveStatusText } = await import('../src/shared/live-grade-ui.mjs');
  assert.equal(liveStatusText({ connection: 'unavailable' }), '');
});

test('teacher live tab shows one notice and stops polling when the server lacks the feature', async () => {
  const { createLiveLearningTab, LIVE_UNAVAILABLE_TEXT } = await import('../src/shared/live-learning-ui.mjs');
  let calls = 0, errors = 0, renders = 0;
  const tab = createLiveLearningTab({
    client: { getLiveOverview: async () => { calls++; return { ok: false, error: { code: 'not_found' } }; } },
    cloudWorkspaceId: 'w', rerender: () => { renders++; }, isActive: () => true, showError: () => { errors++; }
  });
  tab.start();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setTimeout(r, 20));
  assert.equal(calls, 1);
  assert.equal(errors, 0, 'no error toast');
  assert.ok(renders >= 1);
  assert.ok(LIVE_UNAVAILABLE_TEXT.includes('아직 적용되지 않았습니다'));
  tab.stop();
});

