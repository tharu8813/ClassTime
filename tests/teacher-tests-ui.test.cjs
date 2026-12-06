'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace } = require('../core/workspace.cjs');
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.dataset = {}; this.style = { setProperty() {} }; this.classList = { add() {}, toggle() {} }; this.isConnected = true; this.value = ''; }
  append(...nodes) { for (const item of nodes) { const node = typeof item === 'string' ? Object.assign(new Element('#text'), { textContent: item }) : item; node.parentElement = this; this.children.push(node); } }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren() { this.children = []; }
  setAttribute() {}
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this); }
  all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all(predicate))]; }
  find(predicate) { return this.all(predicate)[0]; }
}
const disposable = () => ({ dispose() {} });
const models = [];
const monaco = {
  KeyMod: { CtrlCmd: 1, Shift: 2, Alt: 4 }, KeyCode: new Proxy({}, { get: () => 1 }),
  editor: {
    create: () => ({ updateOptions() {}, setModel() {}, saveViewState() {}, restoreViewState() {}, getPosition: () => ({ lineNumber: 1, column: 1 }), onDidChangeCursorPosition: disposable, addAction: disposable, addCommand() {}, dispose() {} }),
    createModel(value) {
      let current = value, handler;
      const model = { getValue: () => current, setValue(next) { current = next; handler?.(); }, onDidChangeContent(fn) { handler = fn; return disposable(); }, validatePosition: position => position, dispose() {} };
      models.push(model);
      return model;
    }, setModelMarkers() {}, setTheme() {}
  }
};
for (const [language, external] of [['java', false], ['csharp', false], ['java', true], ['csharp', true]]) {
  test(`교사는 ${language} (외부 IDE: ${external}) 완성 코드로 예상 출력을 채운다`, async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, confirm: global.confirm, setTimeout: global.setTimeout };
  t.after(() => Object.assign(global, original));
  global.setTimeout = (fn, ms) => { const timer = original.setTimeout(fn, ms); timer.unref(); return timer; };
  const sourcePath = language === 'csharp' ? 'Program.cs' : 'Main.java';
  const starterCode = language === 'csharp' ? 'class Program {}' : 'class Main {}';
  const w = createWorkspace(); w.lessons.push({ id: 'l', title: '수업', settings: {}, problems: [{ id: 'p', title: '두 배', description: '', points: 10, type: 'console', settings: { language },
    ...(external ? { externalIde: { enabled: true, database: { engine: 'none' } } } : {}),
    files: [{ id: 'f', path: sourcePath, content: starterCode, readOnly: false }], tests: [
      { id: 't1', type: 'console', input: '3', expectedOutput: '', weight: 2, required: true },
      { id: 't2', type: 'console', input: '5', expectedOutput: '10\n', weight: 3, required: false }] }] });
  let saved; const runs = [];
  global.window = { addEventListener() {}, classTime: { invoke: async (channel, payload) => {
    if (channel === 'workspace:recent') return [];
    if (channel === 'workspace:open') return { workspace: structuredClone(w), revision: 1 };
    if (channel === 'workspace:save') { saved = structuredClone(payload.workspace); return { revision: payload.revision + 1 }; }
    if (channel === 'workspace:execute') { runs.push(payload); return { stage: 'run', stdout: String(Number(payload.input) * 2) + '\n', stderr: '', exitCode: 0 }; }
    throw new Error(channel);
  } } };
  const host = new Element('main'); global.document = { createElement: tag => new Element(tag), createTextNode: text => Object.assign(new Element('#text'), { textContent: String(text) }), createElementNS: (_namespace, tag) => new Element(tag), getElementById: () => host, body: host };
  global.localStorage = { getItem: () => null, setItem() {} }; global.confirm = () => true;
  const { renderTeacherWorkspace, flushWorkspace, disposeWorkspaceEditor } = await import('../src/teacher-workspace.mjs');
  t.after(disposeWorkspaceEditor);
  renderTeacherWorkspace(host, monaco);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const click = async node => { node.dispatchEvent(new Event('click')); for (let i = 0; i < 5; i++) await settle(); };
  await click(host.find(node => node.textContent === '워크스페이스 열기'));
  const summary = host.find(node => node.className === 'test-summary');
  const value = label => summary.children.find(item => item.children?.some(child => child.textContent === label))?.children[0].textContent;
  assert.equal(value('테스트'), '2'); assert.equal(value('테스트 배점 합계'), '5');
  assert.equal(host.find(node => node.textContent === '학생 공개' || node.textContent === '비공개'), undefined, '공개 여부 선택이 없음'); assert.equal(value('필수'), '1');
  const card = host.find(node => node.tag === 'details' && node.children[0]?.textContent?.startsWith('1. 콘솔'));
  assert.match(card.children[0].textContent, /^1\. 콘솔 · 2점 · 필수 · 입력 「3」 → 출력 미입력/);
  const weight = card.find(node => node.tag === 'label' && node.children[0]?.textContent === '배점').children[1];
  const required = card.find(node => node.tag === 'label' && node.children[0]?.textContent === '필수 테스트').children[1];
  weight.value = '4'; weight.dispatchEvent(new Event('change')); assert.equal(value('테스트 배점 합계'), '7');
  required.checked = false; required.dispatchEvent(new Event('change')); assert.equal(value('필수'), '0');
  weight.value = '0'; weight.dispatchEvent(new Event('change')); assert.equal(weight.value, '4'); assert.equal(value('테스트 배점 합계'), '7');
  weight.value = '2'; weight.dispatchEvent(new Event('change'));
  required.checked = true; required.dispatchEvent(new Event('change')); assert.equal(value('필수'), '1');
  const fold = host.find(node => node.textContent === '모두 접기');
  assert.ok(fold); await click(fold); assert.equal(card.open, false);
  await click(fold); assert.equal(card.open, true);
  const fill = card.find(node => node.textContent === '완성 코드로 실행해 예상 출력 채우기');
  assert.ok(fill);
  const solution = models.at(-1);
  assert.equal(solution?.getValue(), starterCode, '완성 코드 편집기는 시작 코드로 시작');
  assert.match(host.find(node => String(node.className).includes('reference-note')).textContent, /시작 코드가 채워져/);
  solution.setValue(starterCode.replace('{}', '{ /* solution */ }'));
  const preview = card.find(node => node.textContent === '완성 코드 실행 · 출력 확인');
  const apply = card.find(node => node.textContent === '실제 출력을 예상 출력으로 반영');
  await click(preview);
  assert.equal(card.find(node => node.textContent === '6\n' && node.tag === 'pre')?.textContent, '6\n');
  assert.equal(apply.disabled, false);
  await flushWorkspace(); assert.equal(saved.lessons[0].problems[0].tests[0].expectedOutput, '', '미리보기는 예상 출력을 변경하지 않음');
  const input = card.find(node => node.tag === 'label' && node.children[0]?.textContent === '입력').children[1];
  input.value = '4'; input.dispatchEvent(new Event('input'));
  await click(apply);
  await flushWorkspace(); assert.equal(saved.lessons[0].problems[0].tests[0].expectedOutput, '', '오래된 실행 결과를 반영하지 않음');
  input.value = '3'; input.dispatchEvent(new Event('input'));
  await click(fill);
  assert.deepEqual(runs.map(r => [r.problemId, r.mode, r.input]), [['p', 'run-reference', '3'], ['p', 'run-reference', '3']]);
  await flushWorkspace();
  assert.equal(saved.lessons[0].problems[0].referenceCode.f, solution.getValue());
  assert.equal(saved.lessons[0].problems[0].files[0].content, starterCode);
  assert.equal(saved.lessons[0].problems[0].tests[0].expectedOutput, '6\n');
  assert.equal(saved.lessons[0].problems[0].tests[1].expectedOutput, '10\n', '다른 테스트는 그대로');
});

}
