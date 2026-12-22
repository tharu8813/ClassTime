'use strict';
// Shared online-session watch (src/shared/cloud-session-guard.mjs): remote sign-out, password change and
// account switches while Student or Editor has an online lecture open.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const tick = () => new Promise(resolve => setImmediate(resolve));
const signedIn = (email, loginGeneration = 1) => ({ configured: true, signedIn: true, email, loginGeneration });
const signedOut = (code = null, loginGeneration = 2) => ({ configured: true, signedIn: false, email: '', loginGeneration,
  reason: code ? { code, message: `${code} message` } : null });

test('classifyAccountChange tells a remote sign-out, a local sign-out, a switch and a resume apart', async () => {
  const { classifyAccountChange } = await import('../src/shared/cloud-session-guard.mjs');
  const a = signedIn('a@example.test', 3);
  assert.equal(classifyAccountChange(a, signedOut('session_revoked', 4)), 'revoked');
  assert.equal(classifyAccountChange(a, signedOut('session_expired', 4)), 'revoked');
  assert.equal(classifyAccountChange(a, signedOut(null, 4)), 'signedOut');
  // Token refresh or profile load: same login, nothing to do (even if the address changed on the web).
  assert.equal(classifyAccountChange(a, { ...a, displayName: '새 이름' }), null);
  assert.equal(classifyAccountChange(a, { ...a, email: 'renamed@example.test' }), null);
  // Signed in again directly as someone else, or after signing out.
  assert.equal(classifyAccountChange(a, signedIn('b@example.test', 5)), 'switched');
  assert.equal(classifyAccountChange(signedOut(null, 4), signedIn('b@example.test', 5), { lastSignedInKey: 'a@example.test' }), 'switched');
  assert.equal(classifyAccountChange(signedOut('session_revoked', 4), signedIn('A@example.test', 5), { lastSignedInKey: 'a@example.test' }), 'resumed');
  // First sign-in of this run, or not configured: no reaction.
  assert.equal(classifyAccountChange(null, a), null);
  assert.equal(classifyAccountChange(signedOut(), a), null);
  assert.equal(classifyAccountChange(a, { configured: false, signedIn: false }), null);
});

function harness({ working = true, initial = signedIn('a@example.test', 1), confirmResult = true } = {}) {
  const listeners = [], focus = [], calls = [], events = [];
  let checkResult = null;
  const target = { addEventListener: (type, fn) => { if (type === 'focus') focus.push(fn); }, removeEventListener: (type, fn) => { const i = focus.indexOf(fn); if (i >= 0) focus.splice(i, 1); } };
  const clock = { now: 1_000_000 };
  const options = {
    role: 'teacher',
    initialAccount: initial,
    isWorking: () => working,
    onRevoked: reason => events.push(['revoked', reason?.code]),
    onSwitched: account => events.push(['switched', account.email]),
    onResumed: account => events.push(['resumed', account.email]),
    onSignedOut: () => events.push(['signedOut']),
    subscribe: fn => { listeners.push(fn); return () => listeners.splice(listeners.indexOf(fn), 1); },
    invoke: async channel => { calls.push(channel); return channel === 'cloud:auth-check' ? checkResult : null; },
    confirm: async (message, label, opts) => { calls.push(['confirm', message, label, opts?.detail]); return confirmResult; },
    openLogin: async ({ role }) => { calls.push(['login', role]); },
    target, now: () => clock.now
  };
  return { options, listeners, focus, calls, events, clock, emit: account => listeners.forEach(fn => fn({ account })), setCheck: value => { checkResult = value; } };
}

test('a remote sign-out while working shows one notice that offers to sign in again', async () => {
  const { watchCloudSession, REVOKED_NOTICE } = await import('../src/shared/cloud-session-guard.mjs');
  const h = harness();
  const stop = watchCloudSession(h.options);
  await tick();
  h.emit(signedOut('session_revoked'));
  h.emit(signedOut('session_revoked')); // repeated broadcast: no second notice
  await tick(); await tick();
  assert.deepEqual(h.events, [['revoked', 'session_revoked']]);
  const notices = h.calls.filter(call => call[0] === 'confirm');
  assert.equal(notices.length, 1);
  assert.equal(notices[0][1], 'session_revoked message');
  assert.equal(notices[0][2], '다시 로그인');
  assert.equal(notices[0][3], REVOKED_NOTICE);
  assert.deepEqual(h.calls.find(call => call[0] === 'login'), ['login', 'teacher']);
  // Same account back: resumed. Another account: switched.
  h.emit(signedIn('a@example.test', 3));
  h.emit(signedOut(null, 4));
  h.emit(signedIn('b@example.test', 5));
  assert.deepEqual(h.events.slice(1), [['resumed', 'a@example.test'], ['signedOut'], ['switched', 'b@example.test']]);
  stop();
  h.emit(signedOut('session_revoked', 6));
  assert.equal(h.events.length, 4, 'nothing after dispose');
});

test('no notice when nothing online is open, and the user signing out here is not a revocation', async () => {
  const { watchCloudSession } = await import('../src/shared/cloud-session-guard.mjs');
  const h = harness({ working: false });
  watchCloudSession(h.options);
  await tick();
  h.emit(signedOut('session_expired'));
  await tick();
  assert.deepEqual(h.events, [['revoked', 'session_expired']]);
  assert.equal(h.calls.filter(call => call[0] === 'confirm').length, 0);
  const local = harness();
  watchCloudSession(local.options);
  await tick();
  local.emit(signedOut(null));
  await tick();
  assert.deepEqual(local.events, [['signedOut']]);
  assert.equal(local.calls.filter(call => call[0] === 'confirm').length, 0);
});

test('no start-up request; focusing the window re-checks the session at most once a minute and applies the answer', async () => {
  const { watchCloudSession, FOCUS_CHECK_INTERVAL_MS } = await import('../src/shared/cloud-session-guard.mjs');
  const h = harness({ confirmResult: false });
  watchCloudSession(h.options);
  await tick();
  assert.ok(!h.calls.includes('cloud:auth-state'), 'no extra request at start-up');
  h.setCheck(signedIn('a@example.test', 1));
  h.focus.forEach(fn => fn());
  h.focus.forEach(fn => fn());
  await tick();
  assert.equal(h.calls.filter(call => call === 'cloud:auth-check').length, 1);
  h.clock.now += FOCUS_CHECK_INTERVAL_MS + 1;
  h.setCheck(signedOut('session_revoked'));
  h.focus.forEach(fn => fn());
  await tick(); await tick();
  assert.equal(h.calls.filter(call => call === 'cloud:auth-check').length, 2);
  assert.deepEqual(h.events, [['revoked', 'session_revoked']]);
  assert.equal(h.calls.filter(call => call[0] === 'login').length, 0, 'declined: no sign-in screen');
  // Signed out: focusing does not ask the server.
  h.clock.now += FOCUS_CHECK_INTERVAL_MS + 1;
  h.focus.forEach(fn => fn());
  await tick();
  assert.equal(h.calls.filter(call => call === 'cloud:auth-check').length, 2);
});
