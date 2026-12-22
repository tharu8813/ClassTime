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

test('sign-in screen: keeps typing across status events, clears the password, resolves online', async t => {
  const requests = [];
  let account = { configured: true, apiConfigured: true, webConfigured: false, signedIn: false, rememberAvailable: false, reason: { code: 'session_expired', message: '로그인이 만료되었습니다. 다시 로그인하세요.' } };
  const dom = installDom(t, async (channel, payload) => {
    requests.push([channel, payload && { ...payload }]);
    if (channel === 'cloud:auth-state') return account;
    if (channel === 'cloud:auth-sign-in') {
      if (payload.password !== 'right') return { ok: false, error: { code: 'invalid_credentials', message: '이메일 또는 비밀번호가 올바르지 않습니다.' } };
      account = { ...account, signedIn: true, email: payload.email, roles: ['teacher'], reason: null };
      return { ok: true, account };
    }
    throw new Error(channel);
  });
  const app = new Element('div');
  document.getElementById = id => (id === 'app' ? app : null);
  const { openLoginScreen } = await import('../src/shared/login-screen.mjs');
  const pending = openLoginScreen({ role: 'teacher' });
  await tick(); await tick();
  const screen = document.body.find(node => node.className?.startsWith?.('login-screen'));
  assert.ok(screen, 'a full-window screen, not a settings section');
  assert.equal(app.inert, true, 'the app behind it is not reachable');
  assert.ok(screen.text().includes('ClassTime Editor'));
  assert.ok(screen.text().includes('로그인이 만료되었습니다'));
  assert.ok(visible(screen.find(node => node.className?.includes?.('login-remember'))));
  const email = screen.find(node => node.attributes['aria-label'] === 'ClassTime 계정 이메일');
  const password = screen.find(node => node.attributes['aria-label'] === 'ClassTime 계정 비밀번호');
  assert.equal(password.type, 'password');
  assert.equal(password.autocomplete, 'current-password');
  const reveal = () => screen.find(node => node.tag === 'button' && /^(표시|숨기기)$/.test(node.textContent));
  reveal().dispatchEvent(new Event('click'));
  await tick();
  assert.equal(password.type, 'text', 'the typed password can be shown on request');
  assert.equal(screen.find(node => node.tag === 'button' && node.textContent === '계정 만들기').disabled, true, 'web pages are not ready yet');
  email.value = 'teacher@example.test';
  dom.emit({ status: { connectivity: 'offline' } });
  assert.equal(email.value, 'teacher@example.test', 'a status event does not clear the form');
  const form = screen.find(node => node.tag === 'form');
  password.value = 'wrong';
  form.dispatchEvent(new Event('submit'));
  await tick(); await tick();
  assert.equal(password.value, '');
  assert.equal(password.type, 'password', 'an attempt hides the password again');
  assert.equal(screen.find(node => node.attributes.role === 'alert').textContent, '이메일 또는 비밀번호가 올바르지 않습니다.');
  password.value = 'right';
  form.dispatchEvent(new Event('submit'));
  assert.equal(await pending, 'online');
  assert.equal(password.value, '');
  assert.equal(screen.isConnected, false);
  assert.equal(app.inert, false);
  assert.deepEqual(requests.filter(([channel]) => channel === 'cloud:auth-sign-in').map(([, payload]) => payload), [
    { email: 'teacher@example.test', password: 'wrong' }, { email: 'teacher@example.test', password: 'right' }]);
});

test('sign-in screen: offline use is a secondary choice', async t => {
  installDom(t, async channel => (channel === 'cloud:auth-state' ? { configured: true, signedIn: false } : null));
  document.getElementById = () => null;
  const { openLoginScreen } = await import('../src/shared/login-screen.mjs');
  const pending = openLoginScreen({ role: 'student' });
  await tick(); await tick();
  const screen = document.body.find(node => node.className?.startsWith?.('login-screen'));
  assert.ok(screen.text().includes('.classtime 수업 파일'));
  screen.find(node => node.tag === 'button' && node.textContent === '오프라인으로 계속').dispatchEvent(new Event('click'));
  assert.equal(await pending, 'offline');
});

test('settings account card: no sign-in form; shows the account and signs out', async t => {
  let account = { configured: true, apiConfigured: true, webConfigured: false, signedIn: false, reason: { code: 'session_expired', message: '로그인이 만료되었습니다. 다시 로그인하세요.' } };
  const requests = [];
  installDom(t, async (channel, payload) => {
    requests.push(channel);
    if (channel === 'cloud:auth-state') return account;
    if (channel === 'cloud:status') return { connectivity: payload?.check ? 'online' : 'unknown' };
    if (channel === 'cloud:auth-sign-out') { account = { ...account, signedIn: false, reason: null }; return { ok: true, remote: 'done', account }; }
    if (channel === 'cloud:entitlements' || channel === 'cloud:workspace-quota') return { ok: false };
    throw new Error(channel);
  });
  document.getElementById = () => null;
  const { renderCloudAccount } = await import('../src/shared/cloud-account.mjs');
  const host = new Element('section');
  renderCloudAccount(host, { role: 'teacher' });
  await tick();
  assert.ok(host.text().includes('로그인이 만료되었습니다'));
  assert.equal(host.find(node => node.tag === 'input'), undefined, 'signing in happens on the sign-in screen');
  assert.ok(host.find(node => node.tag === 'button' && node.textContent === '로그인'));

  account = { configured: true, signedIn: true, email: 'teacher@example.test', displayName: '김교사', roles: ['teacher'], verified: true, profileStatus: 'loaded', remembered: true };
  const host2 = new Element('section');
  renderCloudAccount(host2, { role: 'teacher' });
  await tick(); await tick();
  const text = host2.text();
  assert.ok(text.includes('김교사') && text.includes('교사') && text.includes('teacher@example.test'));
  assert.ok(text.includes('이 PC에 안전하게 기억합니다'));
  host2.find(node => node.tag === 'button' && node.textContent === '로그아웃').dispatchEvent(new Event('click'));
  await tick(); await tick();
  assert.ok(host2.text().includes('이 PC에서 로그아웃했습니다'));
  assert.ok(requests.includes('cloud:auth-sign-out'));
  host2.find(node => node.tag === 'button' && node.textContent === '연결 확인').dispatchEvent(new Event('click'));
  await tick(); await tick();
  assert.ok(document.body.find(node => node.className?.startsWith?.('login-screen')), 'signing out returns to the sign-in screen');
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

test('settings account card: repaints on cloud events reuse usage and entitlements instead of new requests', async t => {
  const account = { configured: true, apiConfigured: true, signedIn: true, email: 'teacher@example.test', displayName: '김교사', roles: ['teacher'], verified: true, profileStatus: 'loaded', remembered: true };
  const counts = {};
  const dom = installDom(t, async channel => {
    counts[channel] = (counts[channel] || 0) + 1;
    if (channel === 'cloud:auth-state') return account;
    if (channel === 'cloud:status') return { connectivity: 'online' };
    if (channel === 'cloud:entitlements') return { ok: true, entitlements: { serviceMode: 'free_open_launch' } };
    if (channel === 'cloud:workspace-quota') return { ok: true, usage: { usedBytes: 0 } };
    throw new Error(channel);
  });
  const { renderCloudAccount } = await import('../src/shared/cloud-account.mjs');
  renderCloudAccount(new Element('section'), { role: 'teacher' });
  await tick(); await tick();
  for (let i = 0; i < 8; i++) { dom.emit({ account, status: { connectivity: i % 2 ? 'online' : 'unknown' } }); await tick(); }
  assert.equal(counts['cloud:entitlements'], 1);
  assert.equal(counts['cloud:workspace-quota'], 1);
  // Another account reads its own values.
  dom.emit({ account: { ...account, email: 'other@example.test' }, status: { connectivity: 'online' } });
  await tick(); await tick();
  assert.equal(counts['cloud:entitlements'], 2);
});

// The full-window sign-in screen hid the title bar, so neither program's window could be moved.
test('sign-in screen keeps a drag strip so the frameless window can be moved', () => {
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'styles', 'pages-and-layout.css'), 'utf8');
  const strip = css.match(/\.login-screen::before\s*\{([^}]*)\}/);
  assert.ok(strip, 'login screen has a drag strip');
  assert.match(strip[1], /-webkit-app-region:\s*drag/);
  assert.match(strip[1], /position:\s*fixed/);
  assert.match(css, /\.login-panel\s*\{[^}]*-webkit-app-region:\s*no-drag/);
});

test('ClassTime 계정 opens as its own popup (one at a time), not as a tab of 앱 설정', async t => {
  installDom(t, async channel => (channel === 'cloud:status' ? { connectivity: 'online' } : { configured: true, signedIn: false }));
  const { openCloudAccountDialog } = await import('../src/shared/cloud-account.mjs');
  const first = openCloudAccountDialog({ role: 'teacher' });
  await tick();
  assert.equal(first.attributes['aria-labelledby'], 'cloud-account-dialog-title');
  assert.ok(first.text().includes('ClassTime 계정'));
  assert.ok(first.find(node => node.tag === 'button' && node.textContent === '로그인'), 'the account card is inside the popup');
  assert.equal(openCloudAccountDialog({ role: 'teacher' }), first, 'opening again reuses the open popup');
  assert.equal(global.document.body.children.filter(node => node.tag === 'dialog').length, 1);
  first.find(node => node.tag === 'button' && node.textContent === '닫기').dispatchEvent(new Event('click'));
  await tick();
  assert.equal(first.isConnected, false);
  const second = openCloudAccountDialog({ role: 'student' });
  assert.notEqual(second, first, 'a closed popup is not reused');
  second.dispatchEvent(new Event('close'));
  assert.equal(second.isConnected, false);
});

test('앱 설정 has no account tab; asking it for the account opens the account popup', async () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'shared', 'app-settings.mjs'), 'utf8');
  assert.ok(!/section\('account'/.test(source), 'no 계정 section inside 앱 설정');
  assert.match(source, /if \(focus === 'account'\) return openCloudAccountDialog\(\{ role \}\);/);
  for (const file of ['src/shared/ide-shell.mjs', 'src/student-workspace.mjs', 'src/teacher-workspace.mjs']) {
    const text = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', file), 'utf8');
    assert.ok(!text.includes("focus: 'account'"), `${file} opens the popup directly`);
  }
});
