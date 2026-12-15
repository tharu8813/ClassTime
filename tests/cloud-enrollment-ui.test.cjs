'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function loadClientModule() {
  return import(pathToFileURL(path.resolve(__dirname, '../src/shared/cloud-enrollment-client.mjs')).href);
}

describe('cloud enrollment renderer helpers', () => {
  it('normalizes 6-digit join codes and rejects invalid inputs', async () => {
    const { normalizeJoinCode } = await loadClientModule();
    assert.equal(normalizeJoinCode('123456'), '123456');
    assert.equal(normalizeJoinCode(' 004 219 '), '004219');
    assert.equal(normalizeJoinCode('12345'), null);
    assert.equal(normalizeJoinCode('12ab56'), null);
  });

  it('describes enrollment statuses and offline cache availability', async () => {
    const { describeEnrollmentStatus } = await loadClientModule();
    assert.deepEqual(describeEnrollmentStatus({ status: 'active', isLive: true }), {
      label: '참여 중', tone: 'success', canOpen: true, canWithdraw: true
    });
    assert.deepEqual(describeEnrollmentStatus({ status: 'pending', isLive: true }), {
      label: '승인 대기', tone: 'warn', canOpen: false, canWithdraw: true
    });
    assert.deepEqual(describeEnrollmentStatus({ status: 'rejected' }), {
      label: '거절됨', tone: 'err', canOpen: false, canWithdraw: false
    });
    assert.deepEqual(describeEnrollmentStatus({ status: 'blocked' }), {
      label: '차단됨', tone: 'err', canOpen: false, canWithdraw: false
    });
    assert.deepEqual(describeEnrollmentStatus({ status: 'active', isLive: false, offlineCached: true }), {
      label: '게시 중지 · 받아 둔 내용으로 학습', tone: 'warn', canOpen: true, canWithdraw: true
    });
  });

  it('formats server issues and sorts active enrollments first', async () => {
    const { formatEnrollmentError, sortEnrollments } = await loadClientModule();
    assert.ok(formatEnrollmentError({ code: 'not_found', issue: 'join_code_not_found' }).includes('입장 코드'));
    assert.ok(formatEnrollmentError({ code: 'rate_limited', issue: 'join_code_locked' }).includes('시도'));
    assert.ok(formatEnrollmentError({ code: 'forbidden', issue: 'enrollment_blocked' }).includes('차단'));

    const sorted = sortEnrollments([
      { id: '1', status: 'withdrawn' },
      { id: '2', status: 'pending', requestedAt: '2026-12-09T01:00:00Z' },
      { id: '3', status: 'active', lastOpenedAt: '2026-12-09T02:00:00Z' },
      { id: '4', status: 'rejected' }
    ]);
    assert.deepEqual(sorted.map(x => x.id), ['3', '2', '4']);
  });
});

// Start-screen section (src/shared/cloud-enrollment-ui.mjs) with a minimal DOM.
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.attributes = {}; this.dataset = {}; this.style = {}; this.isConnected = true; this.value = ''; this.textContent = ''; this.hidden = false; this.disabled = false; this.classList = { add: () => {}, toggle: () => {} }; }
  append(...nodes) { for (const node of nodes) { if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(child => child !== node); node.parentElement = this; this.children.push(node); } }
  replaceChildren(...nodes) { for (const child of this.children) child.parentElement = null; this.children = []; this.append(...nodes); }
  setAttribute(key, value) { this.attributes[key] = value; }
  all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all(predicate))]; }
  find(predicate) { return this.all(predicate)[0]; }
}
const visible = node => { for (let n = node; n; n = n.parentElement) if (n.hidden) return false; return true; };
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

describe('online enrollment start-screen section', () => {
  it('reads the sign-in state itself when no account event arrives (reload while signed in)', async t => {
    const original = { window: global.window, document: global.document };
    t.after(() => Object.assign(global, original));
    const calls = [];
    global.window = new EventTarget();
    global.window.classTime = { invoke: async channel => {
      calls.push(channel);
      if (channel === 'cloud:auth-state') return { configured: true, signedIn: true, roles: ['student'] };
      throw new Error(channel);
    } };
    global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag), body: new Element('body') };
    const { renderOnlineEnrollmentSection } = await import(pathToFileURL(path.resolve(__dirname, '../src/shared/cloud-enrollment-ui.mjs')).href);
    const client = { list: async () => ({ ok: true, items: [{ id: 'e1', status: 'active', isLive: true, lessonTitle: '시험 수업' }] }), onEvent: () => () => {}, onCloudChange: () => () => {} };
    const host = new Element('div');
    const section = renderOnlineEnrollmentSection(host, { client, initialAccount: null, deferInitialAccountFetch: true });
    const loginCard = () => host.find(node => node.textContent === '로그인하고 온라인 강의에 참여하세요')?.parentElement;
    assert.equal(visible(loginCard()), false, 'unknown state never shows the sign-in card');
    await settle();
    assert.deepEqual(calls, ['cloud:auth-state']);
    assert.equal(visible(loginCard()), false, 'signed-in student does not see the sign-in card');
    assert.ok(host.find(node => node.textContent === '시험 수업'), 'the lesson list is shown');
    section.dispose();
  });
});
