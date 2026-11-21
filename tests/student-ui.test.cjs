'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.value = ''; this.dataset = {}; this.isConnected = true; }
  append(...children) { this.children.push(...children); }
  replaceChildren() { this.children = []; }
  focus() { this.focused = true; }
  setAttribute() {}
  remove() {}
  find(predicate) { if (predicate(this)) return this; for (const child of this.children) { const found = child.find?.(predicate); if (found) return found; } }
}
test('첫 학생 프로필은 닫을 수 있는 모달 없이 입력 가능하고 중복 제출을 막는다', async t => {
  const original = { window: global.window, document: global.document, confirm: global.confirm };
  t.after(() => Object.assign(global, original));
  let creates = 0, resolveCreate;
  const listeners = [];
  const host = new Element('main');
  global.document = { createElement: tag => new Element(tag), body: new Element('body'), getElementById: () => host };
  global.confirm = () => true;
  global.window = { addEventListener(name) { listeners.push(name); }, classTime: { invoke: async channel => {
    if (channel === 'app:info') return {};
    if (channel === 'student:profiles') return [];
    if (channel === 'student:profile:create') { creates++; return new Promise(resolve => { resolveCreate = resolve; }); }
    if (channel === 'student:profile:select') return { id: 'test', name: '테스트', className: '1', number: '1' };
    if (channel === 'student:workspaces') return [];
    throw new Error(channel);
  } } };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(null, host, () => {});
  assert.equal(host.find(node => node.tag === 'dialog'), undefined);
  const form = host.find(node => node.tag === 'form');
  const inputs = form.children.filter(node => node.tag === 'label').map(node => node.children.find(child => child.tag === 'input'));
  assert.equal(inputs.length, 3);
  assert.equal(inputs[0].focused, true);
  inputs.forEach((input, index) => { input.value = ['테스트', '1', '1'][index]; });
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.equal(creates, 1);
  resolveCreate({ id: 'test' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(host.find(node => node.textContent === '내 학습 공간'));
  await bootStudentWorkspace(null, host, () => {});
  assert.deepEqual(listeners, ['beforeunload', 'keydown'], '이전 실습 화면에서 돌아와도 전역 리스너는 한 번만 등록');
});
