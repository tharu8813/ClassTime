'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.value = ''; this.dataset = {}; this.isConnected = true; this.classList = { add() {}, remove() {} }; }
  append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
  prepend(...children) { this.append(...children); }
  replaceChildren() { this.children = []; }
  focus() { this.focused = true; }
  setAttribute() {}
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.isConnected = false; }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  find(predicate) { if (predicate(this)) return this; for (const child of this.children) { const found = child.find?.(predicate); if (found) return found; } }
  findAll(predicate, out = []) { if (predicate(this)) out.push(this); for (const child of this.children) child.findAll?.(predicate, out); return out; }
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test('학생 앱은 수업 파일 열기 화면으로 시작하고, 처음 연 파일은 학생 정보·비밀번호 설정 창을 띄운다', async t => {
  const original = { window: global.window, document: global.document, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const listeners = [], calls = [];
  const host = new Element('main');
  global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), body: new Element('body'), getElementById: () => host, querySelector: () => null };
  global.window = { addEventListener(name) { listeners.push(name); }, classTime: { invoke: async (channel, payload) => {
    calls.push(payload?.op ? `${channel}:${payload.op}` : channel);
    if (channel === 'app:info') return {};
    if (channel === 'student:file' && payload.op === 'launch') return null;
    if (channel === 'student:file' && ['recent', 'legacy-list'].includes(payload.op)) return [];
    if (channel === 'student:file' && payload.op === 'setup') {
      if (payload.password === 'wrong-for-test') throw new Error('일부러 낸 오류');
      return { ok: payload };
    }
    throw new Error(channel);
  } } };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  const { askSetup } = await import('../src/shared/student-auth.mjs');
  await bootStudentWorkspace(null, host);
  await flush();
  assert.ok(host.find(node => node.textContent === '수업 파일 열기'));
  assert.ok(host.find(node => node.textContent === '내 학습 공간'));
  assert.equal(document.body.find(node => node.tag === 'dialog'), undefined, '시작할 때 로그인 창을 띄우지 않음');
  assert.deepEqual(calls.slice(0, 2), ['app:info', 'student:file:launch']);
  assert.deepEqual(calls.slice(2).sort(), ['student:file:legacy-list', 'student:file:recent']);

  const info = { path: 'C:/수업/lesson.classtime', title: '자료구조', state: 'fresh', canRemember: true };
  const cancelled = askSetup(info, window.classTime.invoke);
  document.body.find(node => node.textContent === '취소').dispatchEvent(new Event('click'));
  assert.equal(await cancelled, null);
  assert.equal(document.body.find(node => node.tag === 'dialog'), undefined);

  const pending = askSetup(info, window.classTime.invoke);
  const form = document.body.find(node => node.tag === 'form');
  const input = name => form.find(node => node.tag === 'input' && node.name === name);
  const error = form.find(node => node.className?.includes('auth-error'));
  assert.equal(input('name').focused, true);
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.match(error.textContent, /빈 칸/);
  Object.entries({ name: ' 홍길동 ', grade: '2', className: '3', number: '7', password: 'pw-1234', confirm: 'pw-12345' }).forEach(([key, value]) => { input(key).value = value; });
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.match(error.textContent, /비밀번호 확인/);
  input('confirm').value = 'pw-1234'; input('password').value = 'pw-1234';
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  const result = await pending;
  assert.deepEqual(result.ok, { op: 'setup', path: info.path, identity: { name: '홍길동', grade: '2', className: '3', number: '7' }, password: 'pw-1234', remember: false });

  // A failed request keeps the dialog open with the error and clears the password.
  const retry = askSetup(info, window.classTime.invoke);
  const again = document.body.find(node => node.tag === 'form');
  const field = name => again.find(node => node.tag === 'input' && node.name === name);
  Object.entries({ name: '홍길동', grade: '2', className: '3', number: '7', password: 'wrong-for-test', confirm: 'wrong-for-test' }).forEach(([key, value]) => { field(key).value = value; });
  again.dispatchEvent(new Event('submit', { cancelable: true }));
  await flush();
  assert.equal(document.body.find(node => node.tag === 'dialog')?.open, true);
  assert.match(again.find(node => node.className?.includes('auth-error')).textContent, /일부러 낸 오류/);
  assert.equal(field('password').value, '');
  document.body.find(node => node.tag === 'dialog').dispatchEvent(new Event('cancel', { cancelable: true }));
  assert.equal(await retry, null);

  await bootStudentWorkspace(null, host);
  assert.deepEqual(listeners, ['beforeunload', 'keydown'], '학습 공간을 다시 그려도 전역 리스너는 한 번만 등록');
});
