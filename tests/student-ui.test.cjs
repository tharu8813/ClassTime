'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.value = ''; this.dataset = {}; this.style = { setProperty() {} }; this.isConnected = true; this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } }; }
  get parentElement() { return this.parent; }
  append(...children) {
    for (const child of children) {
      if (child.parent) child.parent.children = child.parent.children.filter(node => node !== child);
      child.parent = this; this.children.push(child);
    }
  }
  insertBefore(child, before) {
    if (child.parent) child.parent.children = child.parent.children.filter(node => node !== child);
    const index = this.children.indexOf(before);
    this.children.splice(index === -1 ? this.children.length : index, 0, child);
    child.parent = this;
  }
  prepend(...children) { this.append(...children); }
  get localName() { return this.tag; }
  replaceWith(replacement) {
    this.parentElement?.insertBefore(replacement, this);
    this.remove();
  }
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

test('학습 기록은 최근 10개를 표시하고 목록 밖의 같은 파일을 비교 기준으로 쓴다', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { renderStudentTimeline } = await import('../src/shared/student-timeline.mjs');
  const host = new Element('div'), models = [];
  let comparison, updateDiff, disposed = false;
  const monaco = { editor: {
    createDiffEditor: (_host, options) => {
      assert.equal(options.readOnly, true);
      assert.equal(options.renderSideBySide, false);
      return {
        setModel: value => { comparison = value; }, onDidUpdateDiff: callback => { updateDiff = callback; },
        getLineChanges: () => [{ originalStartLineNumber: 1, originalEndLineNumber: 1, modifiedStartLineNumber: 1, modifiedEndLineNumber: 2 }],
        getModifiedEditor: () => ({ revealLineInCenter() {} }), dispose() { disposed = true; }
      };
    },
    createModel: (text, language) => {
      const model = { text, language, dispose() { this.disposed = true; } };
      models.push(model);
      return model;
    }
  } };
  const records = Array.from({ length: 12 }, (_, id) => ({ id, kind: 'run', title: '실행', text: '출력', createdAt: '2026-12-01T00:00:00Z' }));
  Object.assign(records[0], { kind: 'code', title: 'Main.py', text: 'print(0)' });
  Object.assign(records[1], { kind: 'code', title: 'Other.py', text: 'print(1)' });
  Object.assign(records[2], { kind: 'code', title: 'Main.py', text: 'print(2)' });
  Object.assign(records[11], { kind: 'code', title: 'Main.py', beforeText: 'print(10)', text: 'print(11)' });
  const timeline = renderStudentTimeline(host, async () => records, { monaco, language: 'python' });
  await timeline.refresh();
  const list = host.find(node => node.className === 'timeline-list');
  assert.deepEqual(list.children.map(row => row.dataset.entry), ['11', '10', '9', '8', '7', '6', '5', '4', '3', '2']);
  assert.equal(comparison.original.text, 'print(10)');
  assert.equal(comparison.modified.language, 'python');
  updateDiff();
  assert.equal(host.find(node => node.className === 'timeline-added').textContent, '+2');
  assert.equal(host.find(node => node.className === 'timeline-removed').textContent, '−1');
  const compare = comparison;
  const inspector = host.find(node => node.className === 'timeline-inspector');
  const expand = host.find(node => node.title === '기록 크게 보기');
  expand.dispatchEvent(new Event('click'));
  await flush();
  assert.equal(inspector.parentElement.tag, 'dialog');
  assert.equal(inspector.parentElement.open, true);
  host.find(node => node.title === '큰 화면 닫기').dispatchEvent(new Event('click'));
  await flush();
  assert.equal(inspector.parentElement.className, 'timeline-inspector-slot');
  assert.equal(expand.focused, true);
  assert.equal(comparison, compare);
  const filter = label => host.find(node => node.tag === 'button' && node.textContent === label);
  filter('코드').dispatchEvent(new Event('click'));
  await flush();
  assert.deepEqual(list.children.map(row => row.dataset.entry), ['11', '2']);
  list.children.at(-1).dispatchEvent(new Event('click'));
  await flush();
  assert.equal(comparison.original.text, 'print(0)');
  assert.equal(comparison.modified.text, 'print(2)');
  filter('AI').dispatchEvent(new Event('click'));
  await flush();
  assert.equal(list.children.length, 0);
  assert.ok(host.find(node => node.textContent === '이 유형의 기록이 없습니다.'));
  filter('실행·채점').dispatchEvent(new Event('click'));
  await flush();
  assert.equal(host.find(node => node.tag === 'pre').textContent, '출력');
  timeline.dispose();
  assert.ok(disposed);
  assert.ok(models.every(model => model.disposed));
});

// A pending app update is cancelled by the main process (electron/main.cjs before-quit). The window used to
// call the removed 'app-update:cancel' here, so a save warning showed '지원하지 않는 동작입니다.' and never closed.
test('창을 닫을 때 학습 파일을 저장하고, 저장 경고가 있으면 대기 중인 초기화만 취소한다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  t.mock.method(global, 'setTimeout', (callback, delay) => {
    const timer = require('node:timers').setTimeout(callback, delay);
    if (delay === 6000) timer.unref();
    return timer;
  });
  const events = new Map(), checkpoints = [];
  const host = new Element('main');
  const session = { workspace: { title: '수업', lessons: [] }, progress: {} };
  let resetPending = true, resetCanceled = false, closed = false;
  const warning = '디스크 오류';
  global.localStorage = { getItem: () => null, setItem() {} };
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag),
    body: new Element('body'), documentElement: new Element('html'), getElementById: () => host, querySelector: () => null };
  global.window = { addEventListener: (name, callback) => events.set(name, callback), removeEventListener() {},
    close: () => { closed = true; }, classTime: { onAppUpdate: () => () => {}, invoke: async (channel, payload) => {
      if (channel === 'app:info') return { packaged: true };
      if (channel === 'student:file' && payload.op === 'launch') return { remembered: true };
      if (channel === 'student:file' && payload.op === 'remembered') return { session, file: { profile: { name: '학생' } } };
      if (channel === 'student:file' && ['recent', 'legacy-list'].includes(payload.op)) return [];
      if (channel === 'app-update:status') return { version: '1.0.1', installing: true };
      if (channel === 'settings:reset-cancel') { const was = resetPending; resetPending = false; resetCanceled ||= was; return was; }
      if (channel === 'student:stop') return true;
      if (channel === 'student:save') { checkpoints.push(payload.checkpoint); return { session, warning }; }
      throw new Error(channel);
    } } };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(null, host);
  events.get('beforeunload')({ preventDefault() {} });
  await flush();
  assert.deepEqual(checkpoints, [true]);
  assert.equal(resetCanceled, true);
  assert.equal(closed, false);
  // No reset pending: the work is in the recovery copy, so the window closes.
  events.get('beforeunload')({ preventDefault() {} });
  await flush();
  assert.deepEqual(checkpoints, [true, true]);
  assert.equal(closed, true);
});

test('로그인 창에서 초기화를 취소하면 로그인 화면을 유지하고, 확인하면 학생 정보 설정을 띄운다', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), body: new Element('body') };
  const { askLogin } = await import('../src/shared/student-auth.mjs');
  const info = { path: 'C:/수업/lesson.classtime', title: '자료구조', state: 'locked', studentId: 'previous', canRemember: false };
  let confirmed = false;
  const opening = askLogin(info, async (channel, payload) => {
    assert.equal(channel, 'student:file');
    assert.deepEqual(payload, { op: 'reset-progress', path: info.path, studentId: info.studentId });
    return confirmed ? { ...info, state: 'fresh' } : null;
  });
  const button = label => document.body.find(node => node.tag === 'button' && node.textContent === label);
  button('진행 상황 초기화').dispatchEvent(new Event('click'));
  await flush();
  assert.ok(button('열기'));
  confirmed = true;
  button('진행 상황 초기화').dispatchEvent(new Event('click'));
  await flush();
  assert.ok(button('설정하고 시작'));
  button('취소').dispatchEvent(new Event('click'));
  assert.equal(await opening, null);
});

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
      if (payload.password === '999999') throw new Error('일부러 낸 오류');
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
  // The ClassTime account badge reads the main-process snapshot only (no server call, no file sign-in change).
  // The start screen may read the local sign-in snapshot more than once (layout, lecture list, badge).
  assert.deepEqual([...new Set(calls.slice(2))].sort(), ['app:info', 'cloud:auth-state', 'cloud:status', 'student:file:legacy-list', 'student:file:recent']);
  assert.equal(document.body.find(node => node.tag === 'dialog'), undefined, '계정 배지가 로그인 창을 띄우지 않음');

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
  const passwordRow = input('password').parentElement.parentElement;
  const confirmRow = input('confirm').parentElement.parentElement;
  assert.equal(form.children[form.children.indexOf(passwordRow) + 1], confirmRow, '비밀번호 바로 아래에 확인란을 표시');
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.match(error.textContent, /빈 칸/);
  Object.entries({ name: ' 홍길동 ', grade: '2', className: '3', number: '7', password: '123456' }).forEach(([key, value]) => { input(key).value = value; });
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.match(error.textContent, /빈 칸/);
  input('confirm').value = '123457';
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.match(error.textContent, /비밀번호 확인/);
  assert.equal(calls.includes('student:file:setup'), false);
  input('confirm').value = '123456';
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  const result = await pending;
  assert.deepEqual(result.ok, { op: 'setup', path: info.path, identity: { name: '홍길동', grade: '2', className: '3', number: '7' }, password: '123456', remember: false });

  // A failed request keeps the dialog open with the error and clears the password.
  const retry = askSetup(info, window.classTime.invoke);
  const again = document.body.find(node => node.tag === 'form');
  const field = name => again.find(node => node.tag === 'input' && node.name === name);
  Object.entries({ name: '홍길동', grade: '2', className: '3', number: '7', password: '999999', confirm: '999999' }).forEach(([key, value]) => { field(key).value = value; });
  again.dispatchEvent(new Event('submit', { cancelable: true }));
  await flush();
  assert.equal(document.body.find(node => node.tag === 'dialog')?.open, true);
  assert.match(again.find(node => node.className?.includes('auth-error')).textContent, /일부러 낸 오류/);
  assert.equal(field('password').value, '');
  document.body.find(node => node.tag === 'dialog').dispatchEvent(new Event('cancel', { cancelable: true }));
  assert.equal(await retry, null);

  await bootStudentWorkspace(null, host);
  assert.deepEqual(listeners, ['focus', 'classtime:login-screen', 'online', 'beforeunload', 'keydown'], '학습 공간을 다시 그려도 전역 리스너는 한 번만 등록');
});

for (const [attemptLimit, remaining] of [[3, 2], [undefined, 9]]) test(`학생: 일반 문제의 문제 도구에 제한과 실행·정답 확인이 있다(횟수 ${attemptLimit ?? '기본값'})`, async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const calls = [];
  const problem = {
    id: 'p1', title: '합 구하기', description: '두 수를 더하세요.', hint: 'Scanner를 쓰세요.', points: 10, type: 'console', difficulty: 'advanced',
    examples: [{ input: '1 2', output: '3' }, { input: '', output: '' }],
    files: [{ id: 'f1', path: 'Main.java', content: 'class Main {}' }], tests: [{ id: 't1' }, { id: 't2' }],
    settings: { language: 'java', timeLimitMs: 5000, memoryMb: 128, comparison: 'strict', mainClass: 'Main' }
  };
  const session = {
    workspace: { id: 'w', title: '수업', settings: attemptLimit ? { attemptLimit } : {}, lessons: [{ id: 'l', title: '1단원', settings: {}, problems: [problem] }] },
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
  const problemItem = host.find(node => node.title?.startsWith('합 구하기 ·'));
  assert.equal(problemItem.find(node => node.className === 'nav-task-difficulty nav-task-difficulty-advanced').textContent, '고급');
  const tools = host.find(node => node.dataset.view === 'properties');
  for (const text of ['이 문제', 'Java', '10점', '5초', '128MB', '출력 그대로', 'Main', '테스트 2개', 'Scanner를 쓰세요.']) {
    assert.ok(tools.find(node => node.textContent === text), text);
  }
  assert.ok(tools.find(node => node.textContent === `정답 확인 · 남은 ${remaining}회`));
  const examples = host.find(node => node.className === 'statement-examples');
  assert.equal(examples.children.filter(node => node.className === 'statement-example').length, 1, '빈 예제는 숨긴다');
  tools.find(node => node.tag === 'button' && node.textContent === '실행 · 출력 보기').dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.includes('student:run'));
});

test('학생: 퀴즈 설명과 답안은 중앙, 공통 오른쪽 패널에는 문제 안내가 표시된다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const problem = { id: 'q', title: '빈칸 예제', description: '값을 입력하세요.', points: 10, type: 'blank', files: [], tests: [],
    quiz: { template: 'print({{}})', code: true, blanks: [{ answers: ['1'] }] } };
  const session = {
    workspace: { id: 'w', title: '수업', lessons: [{ id: 'l', title: '1단원', settings: {}, problems: [problem] }] },
    progress: { q: { used: 0, unlocked: true } }, codes: { 'answer.q': '{"values":["1"]}' }, projects: {}, conflicts: [],
    selectedProblem: 'q', profile: { id: 's' }
  };
  const host = new Element('main');
  global.localStorage = { getItem: () => null, setItem() {} };
  global.window = { addEventListener() {}, removeEventListener() {}, classTime: { invoke: async channel => {
    if (channel === 'app:info') return { preview: true };
    if (channel === 'student:current') return session;
    throw new Error(channel);
  } } };
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag),
    body: new Element('body'), documentElement: new Element('html'), getElementById: () => host, querySelector: () => null };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(null, host);
  const pane = host.find(node => node.className === 'quiz-workbench');
  assert.equal(pane.parentElement.className, 'ide-editor-area');
  assert.deepEqual(pane.children.map(node => node.className), ['workbench-description quiz-statement', 'quiz-answer-pane']);
  assert.equal(pane.children[1].find(node => node.className === 'quiz-blank').value, '1');
  assert.ok(pane.children[1].find(node => node.tag === 'button' && node.textContent?.startsWith('정답 확인')));
  const right = host.find(node => node.className?.split(/\s+/).includes('student-right-pane'));
  assert.ok(right, '공통 오른쪽 패널이 표시된다');
  assert.equal(host.find(node => node.dataset.panel === 'console').hidden, true);
  assert.equal(host.find(node => node.dataset.panel === 'diagnostics').hidden, true);
  assert.equal(host.find(node => node.dataset.view === 'project').hidden, true);
  assert.ok(!host.find(node => node.className === 'ide-menu-label' && node.textContent === '코드 실행'));
  const dock = right.find(node => node.className === 'student-statement-content');
  assert.ok(dock);
  assert.ok(dock.find(node => node.textContent === '중앙의 문제 설명을 읽고 아래 답안에 입력하세요.'));
  assert.equal(dock.find(node => node.className === 'workbench-description quiz-statement'), undefined);
  assert.equal(right.parentElement, pane.parentElement.parentElement);
  assert.equal(right.parentElement.parentElement.find(node => node.className === 'ide-panel').parentElement, right.parentElement.parentElement);
});

test('여러 파일 강조는 애니메이션 후에도 유지되고 관련 클릭이나 문제 선택으로 해제된다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const second = {
    id: 'p2', title: '차 구하기', description: '빼기', points: 5, type: 'console',
    files: [{ id: 'f2', path: 'Sub.java', content: 'class Sub {}' }, { id: 'f3', path: 'Helper.java', content: 'class Helper {}' }],
    tests: [], settings: { language: 'java' }
  };
  const first = {
    id: 'p1', title: '합 구하기', description: '더하기', points: 10, type: 'console', difficulty: 'beginner',
    files: [{ id: 'f1', path: 'Main.java', content: 'class Main {}' }], tests: [], settings: { language: 'java' }
  };
  const session = {
    workspace: { id: 'w', title: '수업', settings: { attemptLimit: 3 }, lessons: [{ id: 'l', title: '1단원', settings: {}, problems: [first, second] }] },
    progress: {
      p1: { used: 0, bonusUsed: false, everPassed: false, currentPassed: false, unlocked: true, needsCheck: false },
      p2: { used: 3, bonusUsed: false, everPassed: false, currentPassed: false, unlocked: true, needsCheck: false }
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
  const highlighted = new Set();
  global.document = {
    createElement: tag => {
      const node = new Element(tag);
      node.classList.add = token => { if (token === 'multi-file-highlight') highlighted.add(node); };
      node.classList.remove = token => { if (token === 'multi-file-highlight') highlighted.delete(node); };
      return node;
    },
    createElementNS: (_namespace, tag) => new Element(tag),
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
  assert.equal(highlighted.size, 0);
  const notice = () => host.find(node => node.className === 'student-multi-file-notice');
  assert.equal(notice(), undefined, '단일 파일 문제는 안내하지 않음');
  const frame = host.children.find(node => String(node.className).includes('ide'));
  const next = host.find(node => node.title?.startsWith('차 구하기 · '));
  assert.equal(next.find(node => String(node.className || '').includes('nav-task-difficulty')), undefined, '난이도를 정하지 않은 문제는 칩을 붙이지 않는다');
  assert.match(next.title, /난이도 미지정/);
  const firstItem = host.find(node => node.title?.startsWith('합 구하기 · '));
  assert.equal(firstItem.find(node => node.className === 'nav-task-difficulty nav-task-difficulty-beginner').textContent, '기초');
  assert.ok(next.find(node => node.className?.split(' ').includes('nav-task-format-code')));
  next.dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.children.find(node => String(node.className).includes('ide')), frame);
  assert.equal(host.find(node => node.dataset.view === 'properties').find(node => node.tag === 'h3').textContent, '차 구하기');
  assert.ok(host.find(node => node.textContent === '연습 확인'));
  assert.ok(host.find(node => node.textContent?.endsWith('점수·진도에 반영되지 않습니다.') && !node.textContent.includes(' · ')));
  assert.equal(highlighted.size, 2);
  assert.ok(notice(), '여러 파일 문제 진입 시 중앙 안내 표시');
  assert.equal(notice().parentElement.className, 'workbench-editor');
  assert.ok(notice().find(node => node.textContent?.includes('소스 파일이 2개')));
  assert.ok(highlighted.has(host.find(node => node.className === 'ide-tabstrip')));
  assert.ok(highlighted.has(host.find(node => node.title === '프로젝트 탐색기')));
  await new Promise(resolve => setTimeout(resolve, 3300));
  assert.equal(highlighted.size, 2, '애니메이션이 끝나도 하이라이트를 유지');
  host.find(node => node.title === '프로젝트 탐색기').dispatchEvent(new Event('click'));
  assert.equal(highlighted.size, 0, '프로젝트 탐색기를 클릭하면 하이라이트 해제');
  assert.equal(notice(), undefined, '프로젝트 탐색기 클릭으로 안내 제거');
  host.find(node => node.title?.startsWith('차 구하기 · ')).dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(highlighted.size, 2);
  assert.equal(notice(), undefined, '같은 문제를 다시 클릭하면 중앙 안내를 중복 표시하지 않음');
  host.find(node => node.className === 'ide-tabstrip').dispatchEvent(new Event('click'));
  assert.equal(highlighted.size, 0, '파일 탭을 클릭하면 하이라이트 해제');
  host.find(node => node.title?.startsWith('합 구하기 · ')).dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(highlighted.size, 0);
  assert.equal(notice(), undefined);
  host.find(node => node.title?.startsWith('차 구하기 · ')).dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(notice(), '다른 문제에서 다시 진입하면 재안내');
  notice().find(node => node.tag === 'button' && node.textContent === '확인').dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.equal(notice(), undefined);
  assert.equal(highlighted.size, 0);
});

test('학생: 문제 이동 시 답안 스크롤을 복원하고 평가 전용 퀴즈의 채점 명령을 숨긴다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const blank = (id, title, extra = {}) => ({ id, title, description: '값을 입력하세요.', points: 10, type: 'blank', files: [], tests: [],
    quiz: { template: 'print({{}})', code: true, blanks: [{ answers: ['1'] }] }, ...extra });
  const problems = [blank('a', '연습'), blank('b', '평가', { assessmentMode: 'assessment' }), blank('c', '잠긴 문제')];
  const session = { workspace: { id: 'nav-w', title: '수업', lessons: [{ id: 'l', title: '1단원', settings: {}, problems }] },
    progress: { a: { used: 0, unlocked: true }, b: { used: 0, unlocked: true }, c: { used: 0, unlocked: false } },
    codes: { 'answer.a': '{"values":["1"]}' }, projects: {}, conflicts: [], selectedProblem: 'a', profile: { id: 's' } };
  const host = new Element('main'), calls = [];
  let rejectSave, holdSave = true;
  t.mock.method(global, 'setTimeout', (callback, delay) => {
    const timer = require('node:timers').setTimeout(callback, delay);
    if (delay === 6000) timer.unref();
    return timer;
  });
  global.localStorage = { getItem: () => null, setItem() {} };
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag),
    body: new Element('body'), documentElement: new Element('html'), getElementById: () => host, querySelector: () => null };
  global.window = { addEventListener() {}, removeEventListener() {}, classTime: { invoke: async (channel, payload) => {
    calls.push(channel);
    if (channel === 'app:info') return { preview: true };
    if (channel === 'student:current') return session;
    if (channel === 'student:save') {
      if (holdSave) { holdSave = false; await new Promise((_resolve, reject) => { rejectSave = reject; }); }
      session.selectedProblem = payload.selectedProblem; return { session };
    }
    throw new Error(channel);
  } } };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(null, host);
  const pane = () => host.find(node => node.className === 'quiz-workbench');
  const nav = () => host.find(node => node.className === 'student-problem-navigation');
  const button = label => nav().find(node => node.tag === 'button' && node.textContent === label);
  assert.equal(button('이전').disabled, true);
  assert.equal(button('다음').disabled, false);
  const toolbar = host.find(node => node.className?.includes('student-learning-actions'));
  assert.equal(toolbar.children.at(-1), nav(), '문제 이동은 상단 도구 모음의 마지막 그룹');
  for (const label of ['집중 모드 전환', '설명 / AI 패널 전환', '문제 설명 팝업']) {
    const control = toolbar.find(node => node.tag === 'button' && node.textContent === label);
    assert.ok(control.children.some(node => node.tag === 'svg'), label + ' 아이콘');
  }
  pane().scrollTop = 137;
  const input = pane().find(node => node.className === 'quiz-blank');
  input.value = '2'; input.dispatchEvent(new Event('input'));
  button('다음').dispatchEvent(new Event('click'));
  await flush();
  assert.equal(pane().find(node => node.className === 'quiz-answer-pane').inert, true, '저장 중 답안 입력 제한');
  assert.equal(button('다음').disabled, true);
  assert.equal(typeof rejectSave, 'function');
  rejectSave(new Error('저장 실패 테스트'));
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(pane().find(node => node.className === 'quiz-blank').value, '2', '저장 실패 시 기존 문제/답안 유지');
  assert.equal(pane().find(node => node.className === 'quiz-answer-pane').inert, false);
  assert.equal(button('다음').disabled, false);
  const retry = host.find(node => node.className?.includes('student-save-retry'));
  assert.equal(retry.hidden, false);
  retry.dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(retry.hidden, true, '체크포인트 저장 성공 후 경고 해제');
  button('다음').dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await flush();
  assert.ok(host.find(node => node.textContent === '평가 · 교사 공식 채점'));
  assert.equal(button('다음').disabled, true);
  assert.equal(host.find(node => node.dataset.panel === 'tests').hidden, true);
  assert.ok(!pane().find(node => node.className?.includes('quiz-check')));
  button('이전').dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(pane().scrollTop, 137);
  assert.equal(pane().find(node => node.className === 'quiz-blank').value, '2');
  assert.equal(pane().find(node => node.className === 'quiz-answer-pane').inert, false);
  assert.ok(pane().find(node => node.className?.includes('quiz-check')));
  assert.ok(!calls.includes('student:check'));
});

test('학생: 채점 환경 오류는 자동 이동하지 않고 공식 결과는 반환된 진도로 즉시 반영한다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const blank = (id, title) => ({ id, title, description: '값을 입력하세요.', points: 10, type: 'blank', files: [], tests: [],
    quiz: { template: 'print({{}})', code: true, blanks: [{ answers: ['1'] }] } });
  const session = { workspace: { id: 'check-w', title: '수업', settings: { attemptLimit: 1, exhaustionAction: 'auto' },
    lessons: [{ id: 'l', title: '1단원', settings: {}, problems: [blank('a', '첫 문제'), blank('b', '다음 문제')] }] },
    progress: { a: { used: 0, unlocked: true }, b: { used: 0, unlocked: true } },
    codes: { 'answer.a': '{"values":["1"]}' }, projects: {}, conflicts: [], selectedProblem: 'a', profile: { id: 's' } };
  const host = new Element('main');
  let reads = 0, checks = 0;
  global.localStorage = { getItem: () => null, setItem() {} };
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag),
    body: new Element('body'), documentElement: new Element('html'), getElementById: () => host, querySelector: () => null };
  global.window = { addEventListener() {}, removeEventListener() {}, classTime: { invoke: async (channel, payload) => {
    if (channel === 'app:info') return { preview: true };
    if (channel === 'student:current') {
      if (++reads > 1) throw new Error('채점 이후 별도 조회 실패');
      return structuredClone(session);
    }
    if (channel === 'student:save') return { session: { ...structuredClone(session), selectedProblem: payload.selectedProblem } };
    if (channel === 'student:check') {
      assert.equal(payload.problemId, 'a');
      checks++;
      const next = structuredClone(session);
      if (checks === 1) return { result: { passed: false, infrastructure: true, score: null, details: [], error: '실행 환경 없음' }, session: next, availability: { remaining: 0 } };
      next.progress.a = { used: 1, unlocked: true, currentPassed: true, everPassed: true };
      return { result: { passed: true, score: 10, details: [] }, session: next, availability: { remaining: 0 } };
    }
    throw new Error(channel);
  } } };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(null, host);
  const check = () => host.find(node => node.className?.includes('quiz-check'));
  check().dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(checks, 1);
  assert.equal(reads, 1);
  assert.equal(check().disabled, false);
  assert.ok(host.find(node => node.className === 'student-check-outcome' && node.textContent === '채점 환경 오류'));
  assert.equal(host.find(node => node.className === 'student-problem-tab').textContent, '첫 문제');
  check().dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(checks, 2);
  assert.equal(reads, 1, '공식 채점 이후 재조회에 의존하지 않는다');
  assert.ok(host.find(node => node.className === 'student-passed-banner'));
  assert.equal(check().disabled, true);
});

test('an online lesson shows only the account name, not placeholder grade/class/number', async () => {
  const { studentLabel } = await import('../src/shared/student-auth.mjs');
  assert.equal(studentLabel({ name: '홍길동', grade: '1', className: '2', number: '3' }), '1학년 2반 3번 홍길동');
  assert.equal(studentLabel({ name: '홍길동', className: '2', number: '3' }, { nameFirst: true }), '홍길동 · 2반 3번');
  assert.equal(studentLabel({ name: '김온라인', grade: '-', className: '-', number: '-' }), '김온라인');
  assert.equal(studentLabel(null), '');
});

test('시작 화면은 제목 아래 탭으로 온라인 강의와 이 PC의 수업 파일을 나눈다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  t.mock.method(global, 'setTimeout', (callback, delay) => {
    const timer = require('node:timers').setTimeout(callback, delay);
    if (delay > 0) timer.unref();
    return timer;
  });
  const host = new Element('main');
  global.localStorage = { getItem: () => null, setItem() {} };
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag),
    body: new Element('body'), documentElement: new Element('html'), getElementById: () => host, querySelector: () => null };
  global.window = { addEventListener() {}, removeEventListener() {}, close() {}, classTime: {
    onAppUpdate: () => () => {}, onCloudChange: () => () => {}, onCloudEnrollmentEvent: () => () => {}, onCloudLearningEvent: () => () => {},
    invoke: async (channel, payload) => {
      if (channel === 'app:info') return { packaged: true };
      if (channel === 'student:file' && payload.op === 'launch') return null;
      if (channel === 'student:file' && ['recent', 'legacy-list'].includes(payload.op)) return [];
      if (channel === 'cloud:auth-state') return { configured: true, signedIn: true, email: 's@example.test' };
      if (channel === 'cloud:enrollment-list') return { ok: true, items: [] };
      return { ok: true };
    } } };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(null, host);
  for (let i = 0; i < 5; i++) await flush();
  const tab = mode => host.find(node => node.tag === 'button' && node.dataset.mode === mode);
  const has = className => Boolean(host.find(node => String(node.className || '').split(' ').includes(className)));
  // Signed in: starts on the online tab with the lecture list, without the .classtime file tiles.
  assert.ok(tab('online') && tab('offline'));
  assert.ok(has('student-online-primary'));
  assert.equal(has('student-start-primary'), false);
  // The offline tab has the file tiles and recent files, not the lecture list.
  tab('offline').dispatchEvent(new Event('click'));
  for (let i = 0; i < 5; i++) await flush();
  assert.ok(has('student-start-primary'));
  assert.equal(has('student-online-primary'), false);
});

test('최근 수업 파일: 온라인 강의는 내부 파일명 대신 "온라인 강의"로 보이고, 일반 파일은 파일명이 보인다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage };
  t.after(() => Object.assign(global, original));
  const id = '3f0c2a52-7d1e-4a55-9a0b-0c8f3f3f2b11', openedAt = new Date().toISOString();
  const recent = [
    { path: `C:\\앱\\cloud-lessons\\0123\\${id}.classtime`, title: '자바 기초', openedAt, exists: true, online: true },
    { path: `C:\\앱\\cloud-lessons\\0123\\gone-${id}.classtime`, title: '지난 강의', openedAt, exists: false, online: true },
    { path: 'C:\\수업\\파이썬 1반.classtime', title: '파이썬 기초', openedAt, exists: true, online: false }
  ];
  const host = new Element('main');
  global.localStorage = { getItem: () => null, setItem() {} };
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag),
    body: new Element('body'), documentElement: new Element('html'), getElementById: () => host, querySelector: () => null };
  global.window = { addEventListener() {}, removeEventListener() {}, close() {}, classTime: { invoke: async (channel, payload) => {
    if (channel === 'app:info') return {};
    if (channel === 'student:file' && payload.op === 'launch') return null;
    if (channel === 'student:file' && payload.op === 'recent') return recent;
    if (channel === 'student:file' && payload.op === 'legacy-list') return [];
    throw new Error(channel);
  } } };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(null, host);
  for (let i = 0; i < 5; i++) await flush();
  const metas = [], titles = [];
  (function walk(node) {
    if (String(node.className || '').includes('start-recent-meta')) metas.push(node.textContent);
    if (typeof node.title === 'string') titles.push(node.title);
    for (const child of node.children || []) walk(child);
  })(host);
  assert.equal(metas.length, 3);
  assert.match(metas[0], /^온라인 강의 · /);
  assert.equal(metas[1], '온라인 강의 · 파일을 찾을 수 없음');
  assert.match(metas[2], /^파이썬 1반\.classtime · /);
  assert.ok(![...metas, ...titles].some(value => value.includes(id)), '내부 파일명은 어디에도 보이지 않음');
  assert.ok(titles.includes('온라인 강의 · 자바 기초') && titles.includes(recent[2].path));
});
