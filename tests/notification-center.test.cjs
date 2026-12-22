'use strict';
// 알림 센터 (src/shared/notification-center.mjs): server, account and lecture notices gathered in one list.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../src/shared/notification-center.mjs');
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const WS = '33333333-3333-4333-8333-333333333333';
const NOW = Date.parse('2026-12-22T00:00:00Z');

function memoryStorage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
}

test('server notices become items; one confirmed on the old card stays read', async () => {
  const { serverItems } = await load();
  const items = serverItems([{ id: A, title: '점검 안내', body: '오늘 밤', kind: 'maintenance', startsAt: '2026-12-21T00:00:00Z' }, { id: B, title: '새 기능', kind: 'release' }], new Set([B]));
  assert.deepEqual(items.map(i => [i.id, i.source, i.kind, i.tone, i.read]), [[`server:${A}`, 'server', '점검', 'warn', false], [`server:${B}`, 'server', '업데이트', 'info', true]]);
});

test('merge reports only new unread items, keeps read state and drops notices the server ended', async () => {
  const { createNotificationState, mergeNotifications, markRead, unreadCount, serverItems } = await load();
  const state = createNotificationState();
  const first = mergeNotifications(state, 'server', serverItems([{ id: A, title: 'A' }, { id: B, title: 'B' }]));
  assert.equal(first.length, 2);
  assert.equal(unreadCount(state, null), 2);
  markRead(state, [`server:${A}`]);
  const again = mergeNotifications(state, 'server', serverItems([{ id: A, title: 'A (고침)' }, { id: B, title: 'B' }]));
  assert.equal(again.length, 0, 'nothing new the second time');
  assert.equal(state.items.find(i => i.id === `server:${A}`).title, 'A (고침)');
  assert.equal(state.items.find(i => i.id === `server:${A}`).read, true);
  mergeNotifications(state, 'server', serverItems([{ id: B, title: 'B' }]));
  assert.deepEqual(state.items.map(i => i.id), [`server:${B}`]);
});

test('lecture notices belong to the signed-in account and old ones are filed as read on the first look', async () => {
  const { createNotificationState, mergeNotifications, announcementItems, visibleNotifications } = await load();
  const state = createNotificationState();
  const enrollment = { workspaceId: WS, lessonTitle: '자바 기초' };
  const items = announcementItems(enrollment, [
    { id: A, title: '과제 안내', body: '금요일까지', createdAt: '2026-12-21T00:00:00Z' },
    { id: B, title: '지난 공지', createdAt: '2026-10-01T00:00:00Z' },
    { id: 'gone', title: '내림', withdrawnAt: '2026-12-01T00:00:00Z' }
  ], { owner: 'kim@example.test', firstLook: true, now: NOW });
  assert.deepEqual(items.map(i => [i.title, i.context, i.read]), [['과제 안내', '자바 기초', false], ['지난 공지', '자바 기초', true]]);
  mergeNotifications(state, `lecture:${WS}`, items);
  assert.equal(visibleNotifications(state, 'kim@example.test').length, 2);
  assert.equal(visibleNotifications(state, 'lee@example.test').length, 0, 'another account on this PC sees none of them');
  assert.equal(visibleNotifications(state, null).length, 0);
});

test('approval changes are reported after the first look only', async () => {
  const { createNotificationState, enrollmentEvents } = await load();
  const state = createNotificationState();
  const owner = 'kim@example.test';
  assert.deepEqual(enrollmentEvents(state, [{ id: A, status: 'pending', lessonTitle: '자바 기초' }], { owner, now: NOW }), []);
  const events = enrollmentEvents(state, [{ id: A, status: 'active', lessonTitle: '자바 기초', updatedAt: '2026-12-22T01:00:00Z' }, { id: B, status: 'pending' }], { owner, now: NOW });
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, '참여 승인');
  assert.match(events[0].title, /자바 기초/);
  assert.deepEqual(enrollmentEvents(state, [{ id: A, status: 'active' }, { id: B, status: 'rejected' }], { owner, now: NOW }).map(e => e.kind), ['참여 거절']);
});

test('only a sign-out the server caused becomes an account alert', async () => {
  const { accountEvent } = await load();
  const before = { configured: true, signedIn: true, email: 'kim@example.test' };
  assert.equal(accountEvent(before, { configured: true, signedIn: false, reason: null }, { now: NOW }), null, 'the user pressed 로그아웃');
  const event = accountEvent(before, { configured: true, signedIn: false, reason: { code: 'session_revoked', message: '다른 기기에서 로그아웃했습니다.' } }, { now: NOW });
  assert.equal(event.source, 'account');
  assert.equal(event.owner, undefined, 'visible while signed out');
  assert.match(event.body, /다른 기기에서 로그아웃했습니다/);
});

test('teacher invitations and the stored list survive a restart', async () => {
  const { createNotificationState, mergeNotifications, invitationItems, readStore, writeStore } = await load();
  const storage = memoryStorage();
  const state = createNotificationState();
  mergeNotifications(state, 'invite', invitationItems([{ id: A, title: '파이썬 반', expiresAt: '2026-12-29T00:00:00Z' }], { owner: 'park@example.test' }));
  writeStore(state, storage);
  const restored = readStore(storage);
  assert.equal(restored.items.length, 1);
  assert.equal(restored.items[0].kind, '공동 관리 초대');
  assert.match(restored.items[0].title, /파이썬 반/);
  assert.deepEqual(readStore(memoryStorage()).items, []);
});

// The inbox channel answers only inside the lecture list's bound co-manage session, so the bell must not
// call it on its own (it always failed with invalid_request) and must not bind a second session.
test('teacher bell reads invitations only through the session the lecture list shares, and focus refresh is throttled', async t => {
  const saved = { window: global.window, document: global.document };
  t.after(() => { global.window = saved.window; global.document = saved.document; });
  const calls = [];
  let focus = null;
  global.document = undefined;
  global.window = {
    addEventListener: (type, fn) => { if (type === 'focus') focus = fn; },
    classTime: {
      invoke: async channel => {
        calls.push(channel);
        if (channel === 'cloud:auth-state') return { configured: true, signedIn: true, email: 'park@example.test' };
        if (channel === 'cloud:service-notices') return { notices: [] };
        return { ok: false, error: { code: 'invalid_request' } };
      }
    }
  };
  const { createNotificationCenter, setTeacherInboxSource, focusRefreshDue, FOCUS_REFRESH_MS } = await load();
  let clock = NOW;
  const center = createNotificationCenter('teacher', { now: () => clock });
  await center.start();
  assert.ok(!calls.includes('cloud:workspace-collaboration-inbox'), 'no inbox request without a shared session');
  assert.equal(center.unread(), 0);

  let inboxCalls = 0;
  const withdraw = setTeacherInboxSource(async () => { inboxCalls++; return { ok: true, items: [{ id: A, title: '파이썬 반', expiresAt: '2026-12-29T00:00:00Z' }] }; });
  await center.refresh();
  assert.equal(inboxCalls, 1);
  assert.equal(center.unread(), 1, 'the invitation reaches the bell');

  // Coming back to the window right away does not ask again; after the interval it does.
  const before = calls.length;
  focus(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, before, 'focus within the interval is ignored');
  clock += FOCUS_REFRESH_MS;
  focus(); await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.length > before, 'focus after the interval refreshes');
  assert.equal(focusRefreshDue(NaN, NOW), true);

  withdraw();
  inboxCalls = 0;
  await center.refresh(true);
  assert.equal(inboxCalls, 0, 'a withdrawn source is not used');
  // A stale withdraw does not remove a newer source.
  let secondCalls = 0;
  setTeacherInboxSource(async () => { secondCalls++; return { ok: true, items: [] }; });
  withdraw();
  await center.refresh(true);
  assert.equal(secondCalls, 1);
  setTeacherInboxSource(null);
});
