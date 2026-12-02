'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.value = ''; this.dataset = {}; this.isConnected = true; }
  append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
  replaceChildren() { this.children = []; }
  focus() { this.focused = true; }
  setAttribute() {}
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.isConnected = false; }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  find(predicate) { if (predicate(this)) return this; for (const child of this.children) { const found = child.find?.(predicate); if (found) return found; } }
}
test('학생 앱은 로그인 없이 시작하고 제출자 확인은 저장 단계에서 취소할 수 있다', async t => {
  const original = { window: global.window, document: global.document, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const listeners = [], calls = [];
  const host = new Element('main');
  global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), body: new Element('body'), getElementById: () => host };
  global.window = { addEventListener(name) { listeners.push(name); }, classTime: { invoke: async channel => {
    calls.push(channel);
    if (channel === 'app:info') return {};
    if (channel === 'student:workspaces') return [];
    throw new Error(channel);
  } } };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  const { askSubmissionIdentity } = await import('../src/shared/submission-identity.mjs');
  await bootStudentWorkspace(null, host);
  assert.ok(host.find(node => node.textContent === '수업 가져오기'));
  assert.equal(host.find(node => node.tag === 'form'), undefined);
  assert.equal(document.body.find(node => node.tag === 'dialog'), undefined);
  assert.deepEqual(calls, ['app:info', 'student:workspaces']);
  const cancelled = askSubmissionIdentity();
  document.body.find(node => node.textContent === '취소').dispatchEvent(new Event('click'));
  assert.equal(await cancelled, null);
  assert.equal(document.body.find(node => node.tag === 'dialog'), undefined);
  const saved = askSubmissionIdentity();
  const form = document.body.find(node => node.tag === 'form');
  const inputs = form.children.filter(node => node.tag === 'label').map(node => node.children.find(child => child.tag === 'input'));
  assert.equal(inputs.length, 3);
  assert.equal(inputs[0].focused, true);
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.equal(document.body.find(node => node.tag === 'dialog').open, true);
  inputs.forEach((input, index) => { input.value = [' 테스트 ', '1', '1'][index]; });
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.deepEqual(await saved, { name: '테스트', className: '1', number: '1' });
  assert.ok(host.find(node => node.textContent === '내 학습 공간'));
  await bootStudentWorkspace(null, host);
  assert.deepEqual(listeners, ['beforeunload', 'keydown'], '학습 공간을 다시 그려도 전역 리스너는 한 번만 등록');
});
