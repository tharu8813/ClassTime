'use strict';
// Phase 2A: shared account panel and title-bar badge (src/shared/cloud-account.mjs) with a minimal DOM.
const { test } = require('node:test');
const assert = require('node:assert/strict');

class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.attributes = {}; this.dataset = {}; this.style = {}; this.isConnected = true; this.value = ''; this.textContent = ''; this.hidden = false; this.disabled = false; this.classList = { add: () => {}, toggle: () => {} }; }
  append(...nodes) { for (const node of nodes) { if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(child => child !== node); node.parentElement = this; this.children.push(node); } }
  replaceChildren(...nodes) { for (const child of this.children) child.parentElement = null; this.children = []; this.append(...nodes); }
  get firstChild() { return this.children[0] || null; }
  setAttribute(key, value) { this.attributes[key] = value; }
  removeAttribute(key) { delete this.attributes[key]; }
  remove() { this.isConnected = false; if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this); }
  all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all(predicate))]; }
  find(predicate) { return this.all(predicate)[0]; }
  text() { return [this.textContent, ...this.children.map(child => child.text())].join(' '); }
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const visible = node => { for (let n = node; n; n = n.parentElement) if (n.hidden) return false; return true; };

function installDom(t, invoke) {
  const original = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, original));
  const listeners = [];
  global.window = new EventTarget();
  global.window.classTime = { invoke, onCloudChange: callback => { listeners.push(callback); return () => listeners.splice(listeners.indexOf(callback), 1); } };
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag), body: new Element('body'), documentElement: new Element('html') };
  return { emit: payload => listeners.forEach(listener => listener(payload)), listeners };
}

test('describe helpers: badge text, connection labels and role names', async () => {
  const { describeAccount, describeConnection, roleLabels } = await import('../src/shared/cloud-account.mjs');
  assert.deepEqual(describeAccount({ configured: false }, null), { visible: false, label: '', title: '' });
  assert.equal(describeAccount({ configured: true, signedIn: false }, { connectivity: 'offline' }).label, '로그인');
  assert.match(describeAccount({ configured: true, signedIn: false }, { connectivity: 'offline' }).title, /오프라인/);
  const signedIn = describeAccount({ configured: true, signedIn: true, email: 'teacher@example.test', displayName: '', verified: false }, { connectivity: 'online' });
  assert.equal(signedIn.label, 'teacher');
  assert.match(signedIn.title, /서버 확인 대기/);
  assert.equal(describeConnection({ connectivity: 'maintenance' }).label, '점검 중');
  assert.equal(describeConnection(undefined).label, '확인 전');
  assert.deepEqual(roleLabels(['student', 'teacher', 'root']), ['학생', '교사']);
});

test('not configured: the panel explains that offline features are unaffected and offers no sign-in', async t => {
  const calls = [];
  installDom(t, async channel => { calls.push(channel); return channel === 'cloud:status' ? { connectivity: 'not_configured' } : { configured: false, signedIn: false }; });
  const { renderCloudAccount, mountCloudAccountButton, OFFLINE_NOTICE } = await import('../src/shared/cloud-account.mjs');
  const host = new Element('section');
  const dispose = renderCloudAccount(host, { role: 'student' });
  await tick();
  const text = host.text();
  assert.ok(text.includes(OFFLINE_NOTICE));
  assert.ok(text.includes('아직 온라인 계정을 사용할 수 없습니다'));
  assert.ok(text.includes('사용 안 함'));
  assert.equal(host.find(node => node.tag === 'input'), undefined);
  assert.equal(host.find(node => node.textContent === '연결 확인'), undefined);
  const bar = new Element('div');
  mountCloudAccountButton(bar, { onOpen: () => {} });
  await tick();
  assert.equal(bar.children[0].hidden, true, 'no badge for a feature that is not available');
  dispose();
  assert.deepEqual([...new Set(calls)].sort(), ['cloud:auth-state', 'cloud:status']);
});

test('sign-in form: separate from the file password, keeps typing across status events, clears the password', async t => {
  const requests = [];
  let account = { configured: true, apiConfigured: true, webConfigured: false, signedIn: false, rememberAvailable: false, reason: { code: 'session_expired', message: '로그인이 만료되었습니다. 다시 로그인하세요.' } };
  const dom = installDom(t, async (channel, payload) => {
    requests.push([channel, payload && { ...payload }]);
    if (channel === 'cloud:auth-state') return account;
    if (channel === 'cloud:status') return { connectivity: payload?.check ? 'online' : 'unknown' };
    if (channel === 'cloud:auth-sign-in') {
      if (payload.password !== 'right') return { ok: false, error: { code: 'invalid_credentials', message: '이메일 또는 비밀번호가 올바르지 않습니다.' } };
      account = { ...account, signedIn: true, email: payload.email, displayName: '김교사', roles: ['teacher'], verified: true, profileStatus: 'loaded', remembered: true, rememberAvailable: true, reason: null };
      return { ok: true, account };
    }
    if (channel === 'cloud:auth-sign-out') { account = { ...account, signedIn: false, reason: null }; return { ok: true, remote: 'done', account }; }
    throw new Error(channel);
  });
  const { renderCloudAccount, FILE_PASSWORD_NOTICE } = await import('../src/shared/cloud-account.mjs');
  const host = new Element('section');
  renderCloudAccount(host, { role: 'teacher' });
  await tick();
  assert.ok(host.text().includes(FILE_PASSWORD_NOTICE));
  assert.ok(host.text().includes('로그인이 만료되었습니다'));
  assert.ok(host.text().includes('로그인 상태를 기억할 수 없습니다'));
  const email = host.find(node => node.attributes['aria-label'] === 'ClassTime 계정 이메일');
  const password = host.find(node => node.attributes['aria-label'] === 'ClassTime 계정 비밀번호');
  assert.equal(password.type, 'password');
  assert.equal(password.autocomplete, 'current-password');
  const signup = host.find(node => node.tag === 'button' && node.textContent === '계정 만들기');
  assert.equal(signup.disabled, true, 'web pages are not ready yet');
  email.value = 'teacher@example.test';
  dom.emit({ status: { connectivity: 'offline' } });
  assert.equal(host.find(node => node.attributes['aria-label'] === 'ClassTime 계정 이메일'), email);
  assert.equal(email.value, 'teacher@example.test', 'a status event does not clear the form');
  assert.ok(host.text().includes('오프라인'));
  password.value = 'wrong';
  host.find(node => node.textContent === '로그인' && node.tag === 'button').dispatchEvent(new Event('click'));
  await tick(); await tick();
  assert.equal(password.value, '');
  const feedback = host.find(node => node.attributes.role === 'alert');
  assert.equal(feedback.textContent, '이메일 또는 비밀번호가 올바르지 않습니다.');
  password.value = 'right';
  host.find(node => node.tag === 'form').dispatchEvent(new Event('submit'));
  await tick(); await tick();
  assert.deepEqual(requests.filter(([channel]) => channel === 'cloud:auth-sign-in').map(([, payload]) => payload), [
    { email: 'teacher@example.test', password: 'wrong' }, { email: 'teacher@example.test', password: 'right' }]);
  assert.equal(password.value, '');
  const text = host.text();
  assert.ok(text.includes('김교사') && text.includes('교사') && text.includes('teacher@example.test'));
  assert.ok(text.includes('이 PC에 안전하게 기억합니다'));
  assert.ok(!text.includes('right'), 'the password is not shown anywhere');
  host.find(node => node.tag === 'button' && node.textContent === '로그아웃').dispatchEvent(new Event('click'));
  await tick(); await tick();
  assert.ok(host.text().includes('이 PC에서 로그아웃했습니다'));
  assert.ok(visible(host.find(node => node.attributes['aria-label'] === 'ClassTime 계정 이메일')));
  host.find(node => node.tag === 'button' && node.textContent === '연결 확인').dispatchEvent(new Event('click'));
  await tick(); await tick();
  assert.deepEqual(requests.find(([channel, payload]) => channel === 'cloud:status' && payload?.check), ['cloud:status', { check: true }]);
});

test('title-bar badge follows account changes and opens the account settings', async t => {
  const dom = installDom(t, async channel => channel === 'cloud:status' ? { connectivity: 'online' } : { configured: true, signedIn: false });
  const { mountCloudAccountButton } = await import('../src/shared/cloud-account.mjs');
  const bar = new Element('div');
  let opened = 0;
  const stop = mountCloudAccountButton(bar, { onOpen: () => { opened++; } });
  await tick();
  const button = bar.children[0];
  assert.equal(button.hidden, false);
  assert.equal(button.find(node => node.className === 'cloud-account-label').textContent, '로그인');
  assert.equal(button.find(node => node.className === 'cloud-status-dot').dataset.connectivity, 'online');
  dom.emit({ account: { configured: true, signedIn: true, email: 'student@example.test', displayName: '학생 하나', verified: true }, status: { connectivity: 'offline' } });
  assert.equal(button.find(node => node.className === 'cloud-account-label').textContent, '학생 하나');
  assert.equal(button.find(node => node.className === 'cloud-status-dot').dataset.connectivity, 'offline');
  button.dispatchEvent(new Event('click'));
  await tick();
  assert.equal(opened, 1);
  stop();
  assert.equal(dom.listeners.length, 0);
  assert.equal(bar.children.length, 0);
});
