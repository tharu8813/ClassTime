'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace } = require('../core/workspace.cjs');
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.dataset = {}; this.style = { setProperty() {} }; this.classList = { add() {}, toggle() {} }; this.isConnected = true; this.value = ''; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren() { this.children = []; }
  setAttribute(key, value) { (this.attributes ||= {})[key] = value; }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this); }
  all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all(predicate))]; }
  find(predicate) { return this.all(predicate)[0]; }
}
const disposable = () => ({ dispose() {} });
const monaco = {
  KeyMod: { CtrlCmd: 1, Shift: 2, Alt: 4 }, KeyCode: new Proxy({}, { get: () => 1 }),
  editor: {
    create: () => ({ updateOptions() {}, setModel() {}, saveViewState() {}, restoreViewState() {}, onDidChangeCursorPosition: disposable, addAction: disposable, addCommand() {}, dispose() {} }),
    createModel: () => ({ onDidChangeContent: disposable, dispose() {} }), setModelMarkers() {}, setTheme() {}
  }
};
test('새 워크스페이스와 수업 설정 팝업은 선택한 설정만 확인 후 반영한다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, confirm: global.confirm };
  t.after(() => Object.assign(global, original));
  const w = createWorkspace(); w.lessons.push({ id: 'l', title: '1교시', settings: {}, problems: [] });
  let saved, created;
  global.window = { addEventListener() {}, classTime: { invoke: async (channel, payload) => {
    if (channel === 'workspace:recent') return [];
    if (channel === 'workspace:create-path') return 'C:/수업/기초.classworkspace';
    if (channel === 'workspace:create') { created = structuredClone(payload); return { workspace: { ...structuredClone(w), title: payload.title, settings: payload.settings }, revision: 1 }; }
    if (channel === 'workspace:save') { saved = structuredClone(payload.workspace); return { revision: payload.revision + 1 }; }
    throw new Error(channel);
  } } };
  const host = new Element('main'); global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), getElementById: () => host, body: host };
  global.localStorage = { getItem: () => null, setItem() {} }; global.confirm = () => true;
  const { renderTeacherWorkspace, flushWorkspace, disposeWorkspaceEditor } = await import('../src/teacher-workspace.mjs');
  t.after(disposeWorkspaceEditor);
  renderTeacherWorkspace(host, monaco);
  const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)); };
  const click = async node => { node.dispatchEvent(new Event('click')); await settle(); };
  const field = (dialog, label) => dialog.find(node => node.tag === 'label' && node.children.some(child => child.textContent === label)).children.find(child => ['input', 'select'].includes(child.tag));
  const create = () => host.find(node => node.tag === 'button' && node.textContent === '새 워크스페이스');
  await click(create());
  let setup = host.find(node => node.tag === 'dialog' && node.open);
  assert.ok(setup, '워크스페이스 생성 팝업');
  setup.find(node => node.tag === 'form').dispatchEvent(new Event('submit', { cancelable: true })); await settle();
  assert.equal(created, undefined);
  await click(setup.find(node => node.tag === 'button' && node.textContent === '찾아보기'));
  await click(setup.find(node => node.tag === 'button' && node.textContent === '취소'));
  assert.equal(created, undefined, '저장 경로를 골라도 취소하면 만들지 않음');
  await click(create());
  setup = host.find(node => node.tag === 'dialog' && node.open);
  field(setup, '워크스페이스 이름').value = '프로그래밍 기초';
  const language = field(setup, '기본 언어'); language.value = 'python'; language.dispatchEvent(new Event('change'));
  const attempts = field(setup, '정답 확인 횟수'); attempts.value = '0'; attempts.dispatchEvent(new Event('input'));
  await click(setup.find(node => node.tag === 'button' && node.textContent === '찾아보기'));
  assert.equal(field(setup, '저장 경로').value, 'C:/수업/기초.classworkspace');
  setup.find(node => node.tag === 'form').dispatchEvent(new Event('submit', { cancelable: true })); await settle();
  assert.deepEqual(created, { title: '프로그래밍 기초', settings: { language: 'python', attemptLimit: 0 }, path: 'C:/수업/기초.classworkspace' });
  assert.equal(host.find(node => node.tag === 'dialog'), undefined);
  const initial = created;
  await click(create());
  setup = host.find(node => node.tag === 'dialog' && node.open);
  await click(setup.find(node => node.tag === 'button' && node.textContent === '열린 작업 설정 가져오기'));
  assert.equal(field(setup, '기본 언어').value, 'python');
  assert.equal(String(field(setup, '정답 확인 횟수').value), '0');
  assert.equal(field(setup, '워크스페이스 이름').value, '새 워크스페이스');
  await click(setup.find(node => node.tag === 'button' && node.textContent === '취소'));
  assert.equal(created, initial);
  assert.equal(host.find(node => node.tag === 'details' && node.children.some(child => child.textContent === '수업 설정')), undefined, '탐색기에 펼침 항목이 없음');
  const openSettings = async () => {
    await click(host.find(node => node.tag === 'button' && node.attributes?.['aria-label'] === '수업 설정'));
    const dialog = host.find(node => node.tag === 'dialog' && node.open); assert.ok(dialog, '수업 설정 팝업');
    return dialog;
  };

  let dialog = await openSettings();
  const name = field(dialog, '수업 이름'); name.value = '바뀌면 안 됨'; name.dispatchEvent(new Event('input'));
  await click(dialog.find(node => node.textContent === '취소'));
  assert.equal(host.find(node => node.tag === 'dialog'), undefined);
  assert.ok(host.find(node => node.tag === 'h3' && node.textContent === '1교시'), '취소하면 그대로');

  dialog = await openSettings();
  const title = field(dialog, '수업 이름'); title.value = '  '; title.dispatchEvent(new Event('input'));
  dialog.find(node => node.tag === 'form').dispatchEvent(new Event('submit', { cancelable: true })); await settle();
  assert.equal(dialog.open, true, '빈 이름은 저장하지 않음');
  title.value = '2교시 · 반복문'; title.dispatchEvent(new Event('input'));
  const progression = field(dialog, '문제 진행 방식'); progression.value = 'sequential'; progression.dispatchEvent(new Event('change'));
  dialog.find(node => node.tag === 'form').dispatchEvent(new Event('submit', { cancelable: true })); await settle();
  assert.equal(host.find(node => node.tag === 'dialog'), undefined);
  await flushWorkspace();
  assert.equal(saved.lessons[0].title, '2교시 · 반복문');
  assert.equal(saved.lessons[0].settings.progression, 'sequential');

  // [수업 추가] opens the same popup; nothing is added until [추가].
  const addButton = () => host.find(node => node.tag === 'button' && node.textContent === '수업 추가');
  await click(addButton());
  dialog = host.find(node => node.tag === 'dialog' && node.open); assert.ok(dialog, '수업 추가 팝업');
  assert.equal(field(dialog, '수업 이름').value, '2교시', '다음 차시 이름을 제안');
  const optionalPolicy = dialog.find(node => node.tag === 'details' && node.children.some(child => child.textContent === '채점·실행 정책 (선택)'));
  assert.ok(optionalPolicy && !optionalPolicy.open, '새 수업은 선택 정책을 기본적으로 접어 표시');
  await click(dialog.find(node => node.textContent === '취소'));
  await flushWorkspace(); assert.equal(saved.lessons.length, 1, '취소하면 추가하지 않음');
  await click(addButton());
  dialog = host.find(node => node.tag === 'dialog' && node.open);
  const added = field(dialog, '수업 이름'); added.value = '3교시 · 배열'; added.dispatchEvent(new Event('input'));
  const mode = field(dialog, '문제 진행 방식'); mode.value = 'free'; mode.dispatchEvent(new Event('change'));
  assert.equal(dialog.find(node => node.tag === 'button' && node.textContent === '추가').type, 'submit');
  dialog.find(node => node.tag === 'form').dispatchEvent(new Event('submit', { cancelable: true })); await settle();
  await flushWorkspace();
  assert.equal(saved.lessons.length, 2);
  assert.deepEqual([saved.lessons[1].title, saved.lessons[1].settings.progression, saved.lessons[1].problems], ['3교시 · 배열', 'free', []]);
});
