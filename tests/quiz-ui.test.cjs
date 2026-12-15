'use strict';
// 객관식 · 빈칸 채우기 · 단답형: the teacher's [문제 추가] format step and answer editor, and the student's
// answer form (src/shared/quiz.mjs, src/teacher-workspace.mjs, src/student-workspace.mjs).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.dataset = {}; this.style = { setProperty() {} }; this.isConnected = true; this.value = '';
    const classes = new Set(); this.classList = { add: c => classes.add(c), remove: c => classes.delete(c), toggle: (c, on) => (on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c), contains: c => classes.has(c) }; }
  append(...nodes) { for (const node of nodes) { if (typeof node === 'string') continue; node.parentElement = this; this.children.push(node); } }
  prepend(...nodes) { this.children.unshift(...nodes); }
  insertBefore(node, next) {
    node.remove(); node.parentElement = this;
    const index = this.children.indexOf(next);
    this.children.splice(index < 0 ? this.children.length : index, 0, node);
  }
  get localName() { return this.tag; }
  replaceWith(replacement) {
    this.parentElement?.insertBefore(replacement, this);
    this.remove();
  }
  replaceChildren() { this.children = []; }
  setAttribute(name, value) { this[`attr:${name}`] = value; }
  getAttribute(name) { return this[`attr:${name}`]; }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this); }
  all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all ? node.all(predicate) : [])]; }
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
const tick = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };
const hasText = (node, text) => node.textContent === text || node.children.some(child => child.textContent === text);

test('교사: [문제 추가]에서 객관식·빈칸·단답형을 고르고 정답을 편집하며 미리 채점한다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, confirm: global.confirm };
  t.after(() => Object.assign(global, original));
  const w = createWorkspace(); w.lessons.push({ id: 'l', title: '수업', settings: {}, problems: [] });
  let saved; const executed = [];
  global.window = { addEventListener() {}, classTime: { invoke: async (channel, payload) => {
    if (channel === 'workspace:recent') return [];
    if (channel === 'workspace:open') return { workspace: structuredClone(w), revision: 1 };
    if (channel === 'workspace:save') { saved = normalizeWorkspace(structuredClone(payload.workspace)); return { revision: payload.revision + 1 }; }
    if (channel === 'workspace:execute') { executed.push(payload); return { passed: true, score: 10, available: true, details: [{ stage: 'answer', label: '선택한 답', passed: true }] }; }
    throw new Error(channel);
  } } };
  const host = new Element('main'); global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), getElementById: () => host, body: host };
  global.localStorage = { getItem: () => null, setItem() {} }; global.confirm = () => true;
  const { renderTeacherWorkspace, flushWorkspace, disposeWorkspaceEditor } = await import('../src/teacher-workspace.mjs');
  t.after(disposeWorkspaceEditor);
  renderTeacherWorkspace(host, monaco);
  const click = async node => { node.dispatchEvent(new Event('click')); await tick(1); };
  await click(host.find(node => node.textContent === '워크스페이스 열기'));
  const addProblem = async format => {
    await click(host.find(node => node.tag === 'button' && node.textContent === '문제 추가'));
    const dialog = host.find(node => node.tag === 'dialog' && node.open);
    const submit = dialog.find(node => node.tag === 'button' && node.type === 'submit' && node.dataset.action === 'create-problem');
    assert.ok(submit, '새 문제 만들기 버튼이 존재함');
    const languages = dialog.find(node => node.className === 'add-problem-languages');
    // Code problems start from the lesson's language (Java here), so [추가] is ready right away.
    assert.equal(dialog.find(node => node.tag === 'button' && node.dataset.language === 'java').getAttribute('aria-checked'), 'true', '수업 언어를 미리 고름');
    assert.equal(submit.disabled, false, '언어가 미리 골라져 있어 바로 추가할 수 있음');
    assert.equal(languages.hidden, false);
    const frameworkField = dialog.find(node => node.tag === 'label' && hasText(node, '.NET Framework 버전'));
    assert.ok(frameworkField);
    assert.equal(frameworkField.hidden, true, 'Java에는 .NET Framework 버전이 표시되지 않음');
    if (format === '객관식') {
      const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/styles/components.css'), 'utf8');
      assert.match(css, /\.project-create-settings\s*>\s*\.field\[hidden\]\s*\{\s*display:\s*none\s*;/, '숨긴 필드가 display:flex로 다시 표시되지 않도록 CSS에서 보장');
      const pickLanguage = key => click(dialog.find(node => node.dataset.language === key));
      const pickTemplate = key => click(dialog.find(node => node.dataset.projectType === key));
      await pickTemplate('swing');
      assert.equal(frameworkField.hidden, true);
      await pickLanguage('csharp');
      assert.equal(frameworkField.hidden, true, '.NET SDK 콘솔에서는 숨김');
      await pickTemplate('framework-console');
      assert.equal(frameworkField.hidden, false);
      await pickTemplate('windows-forms');
      assert.equal(frameworkField.hidden, false);
      await pickTemplate('console');
      assert.equal(frameworkField.hidden, true);
      await pickTemplate('framework-console');
      await pickLanguage('python');
      assert.equal(frameworkField.hidden, true);
      await pickLanguage('csharp');
      await pickTemplate('windows-forms');
      await pickLanguage('java');
      assert.equal(frameworkField.hidden, true, 'C#에서 Java로 전환해도 숨김');
    }
    const key = { '객관식': 'choice', '빈칸 채우기': 'blank', '단답형': 'short', '이론': 'theory' }[format];
    const choice = dialog.find(node => node.tag === 'button' && node.dataset.format === key);
    assert.ok(choice, `${format} 선택 카드가 존재함`);
    await click(choice);
    assert.equal(choice.getAttribute('aria-checked'), 'true');
    assert.equal(submit.disabled, false, `${format}은 언어 없이 추가`);
    assert.equal(languages.hidden, true, '코드가 없는 형식은 언어 선택을 숨김');
    dialog.find(node => node.tag === 'form').dispatchEvent(new Event('submit', { cancelable: true }));
    await tick();
  };

  await addProblem('객관식');
  // No start code tab and no test cards for a quiz; the answer editor replaces them.
  assert.ok(!host.find(node => node.textContent === '콘솔 테스트 추가'));
  assert.ok(!host.find(node => node.textContent === '파일 추가'));
  const rows = () => host.all(node => node.className === 'quiz-option-row');
  assert.equal(rows().length, 4);
  // A new 객관식 has no answer yet, so it cannot be published untouched.
  const { newQuiz, quizIssue } = await import('../src/shared/quiz.mjs');
  assert.ok(quizIssue({ type: 'choice', quiz: newQuiz('choice') }));
  for (const [index, value] of [[0, 'String'], [1, 'int'], [2, 'char']]) {
    const text = rows()[index].find(node => node.tag === 'input' && node.className?.includes('quiz-option-text-input'));
    assert.equal(text.value, '');
    text.value = value; text.dispatchEvent(new Event('input'));
  }
  const correct = rows()[1].find(node => node.className === 'quiz-correct');
  correct.checked = true; correct.dispatchEvent(new Event('change'));
  await click(rows()[3].find(node => node.textContent === '보기 삭제'));
  assert.equal(rows().length, 3);
  // The preview grades through the main process with the values the teacher picked.
  const preview = host.find(node => node.className === 'authoring-card quiz-preview');
  const option = preview.all(node => node.tag === 'input' && node.className === 'quiz-option-input')[0];
  option.checked = true; option.dispatchEvent(new Event('change'));
  await click(preview.find(node => node.tag === 'button' && node.textContent === '미리 정답 확인'));
  await tick();
  assert.equal(executed.at(-1).mode, 'check');
  assert.equal(executed.at(-1).values.length, 1);
  assert.match(preview.find(node => node.className === 'terminal quiz-result').textContent, /정답입니다/);

  await addProblem('빈칸 채우기');
  const source = host.find(node => node.tag === 'label' && hasText(node, '본문 ({{정답}} = 빈칸)')).children.find(node => node.tag === 'textarea');
  source.value = 'print({{"안녕"|\'안녕\'}})\nx = {{}}'; source.dispatchEvent(new Event('input'));
  assert.match(host.find(node => node.className === 'warning-note quiz-issue').textContent, /2번 빈칸의 정답/);
  source.value = 'print({{"안녕"}})\nx = {{10}}'; source.dispatchEvent(new Event('input'));
  assert.equal(host.find(node => node.className === 'warning-note quiz-issue').hidden, true);

  await addProblem('단답형');
  const answers = host.find(node => node.tag === 'label' && hasText(node, '정답 (한 줄에 하나)')).children.find(node => node.tag === 'textarea');
  answers.value = '서울\n 서울특별시 \n'; answers.dispatchEvent(new Event('input'));
  await flushWorkspace();

  await addProblem('이론');
  assert.ok(!host.find(node => node.textContent === '정답 설정' || node.textContent === '시작 코드'));
  await flushWorkspace();
  const [choice, blank, short, theory] = saved.lessons[0].problems;
  assert.deepEqual([choice.type, blank.type, short.type], ['choice', 'blank', 'short']);
  assert.deepEqual([choice.files, choice.tests, choice.settings], [[], [], {}]);
  assert.deepEqual(choice.quiz.options.map(o => [o.text, o.correct]), [['String', false], ['int', true], ['char', false]]);
  assert.equal(blank.quiz.template, 'print({{}})\nx = {{}}');
  assert.deepEqual(blank.quiz.blanks, [{ answers: ['"안녕"'] }, { answers: ['10'] }]);
  assert.deepEqual(short.quiz.answers, ['서울', '서울특별시']);
  assert.equal(theory.type, 'theory');
  assert.deepEqual([theory.files, theory.tests], [[], []]);
  assert.ok(choice.gradingVersion > 1, '정답을 바꾸면 채점 버전이 올라감');
  // The preview redraws 300ms after the last edit.
  await new Promise(resolve => setTimeout(resolve, 400));
});

test('학생: 이론 본문 끝이 다 보일 때만 한 번 자동으로 정답 처리한다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage,
    IntersectionObserver: global.IntersectionObserver, __classtimeFlush: global.__classtimeFlush, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const { newSession, updateCodes, sources, beginAttempt, finishAttempt } = require('../core/learning.cjs');
  const { gradeQuiz } = require('../core/quiz.cjs');
  const w = createWorkspace();
  w.lessons.push({ id: 'l', title: '수업', settings: {}, problems: [{ id: 'theory', type: 'theory', title: '변수',
    description: '변수는 값을 담습니다.', points: 10, settings: {}, files: [], tests: [] }] });
  const workspace = normalizeWorkspace(w), problem = workspace.lessons[0].problems[0];
  const session = newSession({ id: 'preview', name: '학생', className: '1', number: '1' }, workspace, { metadata: { workspaceId: workspace.id } });
  session.selectedProblem = problem.id;
  const host = new Element('main'); host.querySelector = () => null;
  global.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag), getElementById: () => host, body: host };
  global.localStorage = { getItem: () => null, setItem() {} };
  let intersect, disconnected = false, checks = 0;
  global.IntersectionObserver = class {
    constructor(callback, { root, threshold }) {
      assert.equal(root.className, 'quiz-workbench theory-workbench');
      assert.equal(threshold, 1);
      intersect = intersectionRatio => callback([{ intersectionRatio }]);
    }
    observe(node) { assert.equal(node.className, 'theory-end'); }
    disconnect() { disconnected = true; }
  };
  global.window = { addEventListener() {}, classTime: { invoke: async (channel, payload) => {
    if (channel === 'app:info') return { preview: true };
    if (channel === 'student:current') return structuredClone(session);
    if (channel === 'student:save') { updateCodes(session, payload.codes); return { session: structuredClone(session) }; }
    if (channel === 'student:check') {
      checks++;
      const attempt = beginAttempt(session, problem.id), result = gradeQuiz(problem, sources(session, problem)[0].content, { passPercent: 100 });
      finishAttempt(session, problem.id, attempt.id, result);
      return { result, availability: { remaining: 0 } };
    }
    throw new Error(channel);
  } } };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(monaco, host);
  assert.ok(!host.find(node => node.tag === 'button' && node.textContent === '정답 확인'));
  intersect(0); intersect(0.5);
  await tick();
  assert.equal(checks, 0);
  intersect(1); intersect(1);
  await tick();
  assert.equal(checks, 1);
  assert.equal(session.progress[problem.id].currentPassed, true);
  assert.equal(disconnected, true);
  assert.ok(host.find(node => node.textContent === '읽기 완료 · 정답 처리되었습니다.'));
});

test('학생: 정답 이후 비코딩 문제와 답안을 가리지 않고 읽기 전용으로 복습한다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage,
    classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const { newSession } = require('../core/learning.cjs');
  const w = createWorkspace();
  w.lessons.push({ id: 'l', title: '수업', settings: {}, problems: [{ id: 'short', type: 'short', title: '변수',
    description: '변수의 자료형을 입력하세요.', points: 10, settings: {}, files: [], tests: [],
    quiz: { answers: ['int'] } }] });
  const workspace = normalizeWorkspace(w), problem = workspace.lessons[0].problems[0];
  const session = newSession({ id: 'preview', name: '학생', className: '1', number: '1' }, workspace, { metadata: { workspaceId: workspace.id } });
  session.selectedProblem = problem.id;
  // Passed with the last check: nothing is left to check, but it is not practice either.
  Object.assign(session.progress[problem.id], { currentPassed: true, used: 1000 });
  const host = new Element('main'); host.querySelector = () => null;
  global.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag), getElementById: () => host, body: host };
  global.localStorage = { getItem: () => null, setItem() {} };
  global.window = { addEventListener() {}, classTime: { invoke: async channel => {
    if (channel === 'app:info') return { preview: true };
    if (channel === 'student:current') return structuredClone(session);
    throw new Error(channel);
  } } };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(monaco, host);
  const center = host.find(node => node.className === 'ide-editor-area');
  const pane = center.children.find(node => node.className === 'quiz-workbench');
  assert.ok(pane.children[0].className.includes('quiz-statement'));
  assert.ok(pane.children[1].className.includes('quiz-answer-pane'));
  assert.ok(center.children.some(node => node.className === 'student-passed-banner'));
  assert.ok(!host.find(node => /연습 확인은/.test(node.textContent || '')), '통과한 문제에는 연습 확인 안내를 띄우지 않는다');
  assert.ok(!center.children.some(node => node.className === 'student-feedback-overlay passed'));
  assert.notEqual(pane.inert, true);
  assert.equal(pane.find(node => node.tag === 'input').disabled, true);
  assert.ok(!host.find(node => node.className === 'student-statement-content').find(node => node.className?.includes('quiz-statement')));
});

test('학생: 보기 선택·빈칸 입력·단답 입력이 답안 값으로 바뀌고 [정답 확인]을 부른다', async t => {
  const original = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, original));
  global.window = { addEventListener() {}, classTime: { invoke: async () => { throw new Error('unused'); } } };
  global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), body: new Element('body') };
  const { renderQuizSolver, renderQuizStatement, describeQuiz } = await import('../src/shared/quiz.mjs');

  const choice = { id: 'c', type: 'choice', title: '고르기', description: '정수형은?', quiz: { multiple: false, sealed: true, key: 'x'.repeat(64),
    options: [{ id: 'a', text: 'int' }, { id: 'b', text: 'String' }] } };
  let values = null, checked = 0;
  const host = new Element('main');
  renderQuizStatement(host, choice);
  assert.ok(host.find(node => node.textContent === '고르기'));
  renderQuizSolver(host, choice, { values: ['b'], onChange: v => { values = v; }, onCheck: () => { checked++; } });
  const radios = host.all(node => node.tag === 'input' && node.className === 'quiz-option-input');
  assert.deepEqual(radios.map(r => [r.type, r.checked]), [['radio', false], ['radio', true]], '저장된 답을 다시 보여 줌');
  assert.ok(!host.find(node => node.textContent === 'correct'), '정답 표시 없음');
  radios[0].checked = true; radios[0].dispatchEvent(new Event('change'));
  assert.deepEqual(values, ['a']); assert.equal(radios[1].checked, false, '하나만 선택');
  host.find(node => node.tag === 'button' && node.textContent === '정답 확인').dispatchEvent(new Event('click'));
  await tick();
  assert.equal(checked, 1);

  const multi = { ...choice, id: 'm', quiz: { ...choice.quiz, multiple: true, shuffle: true, options: [{ id: 'a', text: '1' }, { id: 'b', text: '2' }, { id: 'c', text: '3' }] } };
  const box = new Element('div');
  renderQuizSolver(box, multi, { onChange: v => { values = v; }, seed: 'student-1' });
  const boxes = box.all(node => node.tag === 'input');
  assert.ok(boxes.every(b => b.type === 'checkbox'));
  assert.deepEqual([...boxes.map(b => b.value)].sort(), ['a', 'b', 'c']);
  const again = new Element('div'); renderQuizSolver(again, multi, { seed: 'student-1' });
  assert.deepEqual(again.all(node => node.tag === 'input').map(b => b.value), boxes.map(b => b.value), '같은 학생에게는 같은 순서');
  for (const b of boxes.filter(b => b.value !== 'b')) { b.checked = true; b.dispatchEvent(new Event('change')); }
  assert.deepEqual([...values].sort(), ['a', 'c']);

  const blank = { id: 'b', type: 'blank', title: '빈칸', quiz: { template: 'for (int i = {{}}; i {{}} n; i++)', code: true, sealed: true, blanks: [{ keys: [] }, { keys: [] }] } };
  const area = new Element('div');
  renderQuizSolver(area, blank, { values: ['0'], onChange: v => { values = v; } });
  const pre = area.find(node => node.tag === 'pre');
  assert.deepEqual(pre.children.map(node => node.tag), ['span', 'input', 'span', 'input', 'span']);
  const inputs = pre.all(node => node.tag === 'input');
  assert.equal(inputs[0].value, '0');
  inputs[1].value = '<'; inputs[1].dispatchEvent(new Event('input'));
  assert.deepEqual(values, ['0', '<']);

  const short = { id: 's', type: 'short', title: '단답', quiz: { sealed: true, keys: [] } };
  const line = new Element('div');
  renderQuizSolver(line, short, { onChange: v => { values = v; } });
  const input = line.find(node => node.tag === 'input');
  input.value = '서울'; input.dispatchEvent(new Event('input'));
  assert.deepEqual(values, ['서울']);

  assert.match(describeQuiz({ passed: false, score: 10, quiz: { correct: 1, total: 2 }, details: [{ stage: 'answer', label: '1번 빈칸', passed: true }, { stage: 'answer', label: '2번 빈칸', passed: false }] }),
    /아직 정답이 아닙니다[\s\S]*1 \/ 2[\s\S]*✘ 2번 빈칸/);
});
