'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.value = ''; this.dataset = {}; this.style = { setProperty() {} }; this.isConnected = true; this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } }; }
  get parentElement() { return this.parent; }
  append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
  insertBefore(child, before) {
    if (child.parent) child.parent.children = child.parent.children.filter(node => node !== child);
    const index = this.children.indexOf(before);
    this.children.splice(index === -1 ? this.children.length : index, 0, child);
    child.parent = this;
  }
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

test('문제 목록 색은 완료, 진행 중, 확인 기회 소진만 구분한다', async () => {
  const { problemListStatus } = await import('../src/shared/problem-list-status.mjs');
  const open = { unlocked: true, currentPassed: false, used: 0, everPassed: false, bonusUsed: false, needsCheck: false };
  assert.equal(problemListStatus(open, 3, false), '');
  assert.equal(problemListStatus({ ...open, unlocked: false }, 3, true), '');
  assert.equal(problemListStatus(open, 3, true), 'progress');
  assert.equal(problemListStatus({ ...open, used: 1 }, 3, false), 'progress');
  assert.equal(problemListStatus({ ...open, currentPassed: true, everPassed: true, used: 1 }, 3, false), 'done');
  assert.equal(problemListStatus({ ...open, used: 3 }, 3, true), 'spent');
  assert.equal(problemListStatus({ ...open, used: 3, everPassed: true, needsCheck: true }, 3, false), 'progress');
  assert.equal(problemListStatus({ ...open, used: 3, everPassed: true, bonusUsed: true, needsCheck: true }, 3, false), 'spent');
  assert.equal(problemListStatus(open, 0, false), 'spent');
});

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

test('학생: 일반 문제의 문제 도구에 제한과 실행·정답 확인이 있다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const calls = [];
  const problem = {
    id: 'p1', title: '합 구하기', description: '두 수를 더하세요.', hint: 'Scanner를 쓰세요.', points: 10, type: 'console',
    files: [{ id: 'f1', path: 'Main.java', content: 'class Main {}' }], tests: [{ id: 't1' }, { id: 't2' }],
    settings: { language: 'java', timeLimitMs: 5000, memoryMb: 128, comparison: 'strict', mainClass: 'Main' }
  };
  const session = {
    workspace: { id: 'w', title: '수업', settings: { attemptLimit: 3 }, lessons: [{ id: 'l', title: '1단원', settings: {}, problems: [problem] }] },
    progress: { p1: { used: 1, bonusUsed: false, everPassed: false, currentPassed: false, unlocked: true, needsCheck: false } },
    codes: { f1: 'class Main {}' }, projects: {}, conflicts: [], selectedProblem: 'p1', profile: { id: 's', name: '홍', className: '1', number: '1' }
  };
  global.localStorage = { getItem: () => null, setItem() {} };
  global.window = { addEventListener() {}, removeEventListener() {}, classTime: { invoke: async channel => {
    calls.push(channel);
    if (channel === 'app:info') return { preview: true };
    if (channel === 'student:current') return session;
    if (channel === 'student:run') return { result: { stdout: '3', exitCode: 0 } };
    throw new Error(channel);
  } } };
  const host = new Element('main');
  global.document = {
    createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag),
    body: new Element('body'), documentElement: new Element('html'), getElementById: () => host, querySelector: () => null
  };
  const disposable = () => ({ dispose() {} });
  const monaco = {
    KeyMod: { CtrlCmd: 1, Shift: 2, Alt: 4 }, KeyCode: new Proxy({}, { get: () => 1 }), MarkerSeverity: { Warning: 4 },
    editor: {
      create: () => ({ updateOptions() {}, setModel() {}, saveViewState() {}, restoreViewState() {}, onDidChangeCursorPosition: disposable, addAction: disposable, addCommand() {}, dispose() {} }),
      createModel: () => ({ getValue: () => '', onDidChangeContent: disposable, dispose() {} }), setModelMarkers() {}, setTheme() {}
    }
  };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(monaco, host);
  const tools = host.find(node => node.dataset.view === 'properties');
  for (const text of ['이 문제', 'Java', '10점', '5초', '128MB', '출력 그대로', 'Main', '테스트 2개', 'Scanner를 쓰세요.']) {
    assert.ok(tools.find(node => node.textContent === text), text);
  }
  tools.find(node => node.tag === 'button' && node.textContent === '실행').dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.includes('student:run'));
});

test('다른 문제를 고르면 창틀은 그대로 두고 내용만 바꾼다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const second = {
    id: 'p2', title: '차 구하기', description: '빼기', points: 5, type: 'short',
    files: [], tests: [], settings: {}, quiz: { answers: ['2'] }
  };
  const first = {
    id: 'p1', title: '합 구하기', description: '더하기', points: 10, type: 'console',
    files: [{ id: 'f1', path: 'Main.java', content: 'class Main {}' }], tests: [], settings: { language: 'java' }
  };
  const session = {
    workspace: { id: 'w', title: '수업', settings: { attemptLimit: 3 }, lessons: [{ id: 'l', title: '1단원', settings: {}, problems: [first, second] }] },
    progress: {
      p1: { used: 0, bonusUsed: false, everPassed: false, currentPassed: false, unlocked: true, needsCheck: false },
      p2: { used: 0, bonusUsed: false, everPassed: false, currentPassed: false, unlocked: true, needsCheck: false }
    },
    codes: {}, projects: {}, conflicts: [], selectedProblem: 'p1', profile: { id: 's', name: '홍', className: '1', number: '1' }
  };
  global.localStorage = { getItem: () => null, setItem() {} };
  global.window = { addEventListener() {}, removeEventListener() {}, classTime: { invoke: async channel => {
    if (channel === 'app:info') return { preview: true };
    if (channel === 'student:current') return session;
    if (channel === 'student:save') return { session: { ...session, selectedProblem: 'p2' } };
    throw new Error(channel);
  } } };
  const host = new Element('main');
  global.document = {
    createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag),
    body: new Element('body'), documentElement: new Element('html'), getElementById: () => host, querySelector: () => null
  };
  const disposable = () => ({ dispose() {} });
  const monaco = {
    KeyMod: { CtrlCmd: 1, Shift: 2, Alt: 4 }, KeyCode: new Proxy({}, { get: () => 1 }), MarkerSeverity: { Warning: 4 },
    editor: {
      create: () => ({ updateOptions() {}, setModel() {}, saveViewState() {}, restoreViewState() {}, getPosition: () => ({ lineNumber: 1, column: 1 }), onDidChangeCursorPosition: disposable, addAction: disposable, addCommand() {}, dispose() {} }),
      createModel: () => ({ getValue: () => '', onDidChangeContent: disposable, dispose() {} }), setModelMarkers() {}, setTheme() {}
    }
  };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(monaco, host);
  const frame = host.children.find(node => String(node.className).includes('ide'));
  const next = host.find(node => node.title === '차 구하기 · 풀이 가능');
  next.dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.children.find(node => String(node.className).includes('ide')), frame);
  assert.equal(host.find(node => node.dataset.view === 'properties').find(node => node.tag === 'h3').textContent, '차 구하기');
  const quiz = host.find(node => node.className === 'quiz-workbench');
  assert.ok(quiz?.find(node => node.className === 'ide-splitter ide-splitter-vertical'));
});
