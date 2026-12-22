'use strict';
// Student app flow fixes found by walking through the app as a student (2026-12-22 audit).
const { test } = require('node:test');
const assert = require('node:assert/strict');

class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.value = ''; this.dataset = {}; this.attributes = {}; this.style = { setProperty() {} }; this.isConnected = true; this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } }; }
  get parentElement() { return this.parent; }
  get childNodes() { return this.children; }
  append(...children) {
    for (const child of children) {
      if (typeof child !== 'object') continue;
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
  get lastChild() { return this.children.at(-1) || null; }
  replaceWith(replacement) { this.parentElement?.insertBefore(replacement, this); this.remove(); }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  contains(node) { for (let current = node; current; current = current.parent) if (current === this) return true; return false; }
  focus() { this.focused = true; global.document.activeElement = this; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.isConnected = false; }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  querySelector() { return null; }
  find(predicate) { if (predicate(this)) return this; for (const child of this.children) { const found = child.find?.(predicate); if (found) return found; } }
  findAll(predicate, out = []) { if (predicate(this)) out.push(this); for (const child of this.children) child.findAll?.(predicate, out); return out; }
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const settle = async (rounds = 8) => { for (let i = 0; i < rounds; i++) await flush(); };
const text = node => node?.textContent ?? '';

test('문제 목록: 이론 문제와 추후 채점·평가 문제는 확인 횟수 제한과 관계없이 "확인 기회 소진"으로 표시하지 않는다', async () => {
  const { problemListStatus } = await import('../src/shared/problem-list-status.mjs');
  const open = { unlocked: true, currentPassed: false, used: 0, everPassed: false, bonusUsed: false, needsCheck: false };
  // A lesson-wide limit of 0 (practice only) used to mark unread theory as spent.
  assert.equal(problemListStatus(open, 0, false), 'spent');
  assert.equal(problemListStatus(open, 0, false, { theory: true }), '');
  assert.equal(problemListStatus(open, 0, true, { theory: true }), 'progress');
  assert.equal(problemListStatus({ ...open, used: 3 }, 3, false, { noCheck: true }), 'progress');
  assert.equal(problemListStatus(open, 0, false, { noCheck: true }), '');
  assert.equal(problemListStatus({ ...open, currentPassed: true }, 0, false, { theory: true }), 'done');
  assert.equal(problemListStatus({ ...open, unlocked: false }, 0, true, { theory: true }), '');
});

test('정답 확인 결과 글: 컴파일러 출력 없이 실패한 빌드끼리 같은 오류로 묶지 않는다', async () => {
  const { describeCheck } = await import('../src/shared/check-result.mjs');
  const shown = describeCheck({ passed: false, score: 0, details: [
    { id: 'a', stage: 'compile', passed: false, error: 'javac를 찾을 수 없습니다.' },
    { id: 'b', stage: 'compile', passed: false, error: '빌드 시간이 초과되었습니다.' },
    { id: 'c', stage: 'compile', passed: false, error: '빌드 시간이 초과되었습니다.' }
  ] }, []);
  assert.match(shown, /javac를 찾을 수 없습니다/);
  assert.match(shown, /빌드 시간이 초과되었습니다/, '두 번째 빌드는 첫 번째와 다른 이유를 그대로 보여 준다');
  assert.equal(shown.match(/\(위와 같은 빌드 오류\)/g)?.length, 1, '정말 같은 오류만 묶는다');
});

test('정답 확인 결과 카드: 실패한 테스트가 여러 개면 첫 실패만 펼친다', async t => {
  const old = global.document;
  t.after(() => { global.document = old; });
  global.document = { createElement: tag => new Element(tag) };
  const { renderStudentCheck } = await import('../src/shared/student-check-view.mjs');
  const host = new Element('div');
  const tests = ['a', 'b', 'c', 'd'].map(id => ({ id, type: 'console', input: '' }));
  renderStudentCheck(host, { tests, result: { passed: false, score: 25, details: [
    { id: 'a', passed: true, stdout: '1\n', expectedOutput: '1\n' },
    { id: 'b', passed: false, stdout: '', expectedOutput: '2\n' },
    { id: 'c', passed: false, stdout: '', expectedOutput: '3\n' },
    { id: 'd', passed: false, stdout: '', expectedOutput: '4\n' }
  ] } });
  const cards = host.findAll(node => node.tag === 'details');
  assert.deepEqual(cards.map(card => !!card.open), [false, true, false, false]);
});

test('답안 비교 창: 문제 행은 버튼으로 남고, 키보드로 고른 행에 포커스가 머문다', async t => {
  const old = global.document;
  t.after(() => { global.document = old; });
  global.document = { body: new Element('body'), createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag), activeElement: null };
  const { openMultiConflictResolveDialog } = await import('../src/shared/cloud-learning-ui.mjs');
  const dialog = openMultiConflictResolveDialog({
    conflicts: [{ problemId: 'p1', problemTitle: '첫 문제' }, { problemId: 'p2', problemTitle: '둘째 문제' }],
    onResolveOne: async () => {}, onClose: () => {}
  });
  const rows = () => dialog.findAll(node => /^cloud-conflict-item( |$)/.test(node.className || ''));
  assert.equal(rows().length, 2);
  for (const row of rows()) assert.equal(row.attributes.role, undefined, '버튼에 listitem 역할을 덮어쓰지 않는다');
  const list = dialog.find(node => node.className === 'cloud-conflict-list');
  assert.equal(list.attributes.role, 'group');
  rows()[1].focus();
  rows()[1].dispatchEvent(new Event('click'));
  const [, second] = rows();
  assert.equal(second.attributes['aria-current'], 'true');
  assert.equal(global.document.activeElement, second, '다시 그린 목록에서도 고른 문제에 포커스가 있다');
});

// ---- the student workspace with an online lecture --------------------------------------------------
function onlineHarness(t, { syncResult = { ok: true, updated: false, currentVersion: 1 }, reopenAfterSync = true, server = {} } = {}) {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const blank = (id, title) => ({ id, title, description: '값을 입력하세요.', points: 10, type: 'blank', files: [], tests: [],
    quiz: { template: 'print({{}})', code: true, blanks: [{ answers: ['1'] }] } });
  const session = { workspace: { id: 'w', title: '수업', settings: { attemptLimit: 3 },
    lessons: [{ id: 'l', title: '1단원', settings: {}, problems: [blank('a', '첫 문제'), blank('b', '다음 문제')] }] },
    progress: { a: { used: 0, unlocked: true }, b: { used: 0, unlocked: true } },
    codes: {}, projects: {}, conflicts: [], selectedProblem: 'a', profile: { id: 's' } };
  const lessonPath = 'C:/수업/online.classtime';
  const fileInfo = { path: lessonPath, title: '수업', profile: { name: '김온라인', className: '-', number: '-' }, remembered: true, canRemember: true };
  const lesson = { path: lessonPath, title: '수업', state: 'locked', remembered: true };
  const calls = [], handlers = {};
  let rememberedOpens = 0;
  const host = new Element('main');
  global.localStorage = { getItem: () => null, setItem() {} };
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag), activeElement: null,
    body: new Element('body'), documentElement: new Element('html'), getElementById: () => host, querySelector: () => null };
  const events = new Map();
  global.window = { addEventListener: (name, callback) => events.set(name, callback), removeEventListener() {}, close() { global.window.closed = true; },
    classTime: {
      onOpenFile: callback => { handlers.openFile = callback; },
      invoke: async (channel, payload) => {
        calls.push([channel, payload]);
        if (server[channel]) return server[channel](payload);
        if (channel === 'app:info') return { packaged: true };
        if (channel === 'cloud:auth-state') return { configured: true, signedIn: true, user: { email: 'student@example.test' } };
        if (channel === 'cloud:enrollment-list') return { ok: true, items: [{ id: 'e1', status: 'active', isLive: true, title: '온라인 강의', lessonTitle: '수업' }] };
        if (channel === 'cloud:enrollment-open') return { ok: true, opened: { lesson }, cloud: { enrollmentId: 'e1', workspaceId: 'cw', versionNumber: 1 } };
        if (channel === 'cloud:enrollment-sync') return typeof syncResult === 'function' ? syncResult() : syncResult;
        if (channel === 'cloud:learning-save-draft') return { ok: true, saved: true };
        if (channel === 'cloud:learning-sync-progress') return { ok: true, items: [] };
        if (channel === 'cloud:learning-live-grades') return { ok: true, items: [] };
        if (channel.startsWith('cloud:learning-')) return { ok: true };
        if (channel === 'student:file') {
          if (['recent', 'legacy-list'].includes(payload.op)) return [];
          if (payload.op === 'launch') return payload.path ? lesson : null;
          if (payload.op === 'info') return fileInfo;
          if (payload.op === 'close') return true;
          if (payload.op === 'remembered') {
            rememberedOpens++;
            if (rememberedOpens > 1 && !reopenAfterSync) return null;
            return { session: structuredClone(session), file: fileInfo };
          }
        }
        if (channel === 'student:save') return { session: { ...structuredClone(session), selectedProblem: payload.selectedProblem } };
        if (channel === 'student:current') return structuredClone(session);
        if (channel === 'student:timeline') return [];
        if (channel === 'student:stop') return true;
        if (channel === 'settings:reset-cancel') return false;
        return null;
      }
    } };
  return { host, calls, handlers, events, lessonPath, opened: () => rememberedOpens };
}
async function openOnlineLecture(t, options) {
  const harness = onlineHarness(t, options);
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(null, harness.host);
  await settle();
  const open = harness.host.find(node => node.tag === 'button' && text(node) === '강의 열기');
  assert.ok(open, '로그인한 학생은 내 강의 목록에서 시작한다');
  open.dispatchEvent(new Event('click'));
  await settle(12);
  assert.ok(harness.host.find(node => node.className === 'student-problem-tab' && text(node) === '첫 문제'), '강의의 첫 문제가 열린다');
  return harness;
}
const presenceStops = calls => calls.filter(([channel, payload]) => channel === 'cloud:learning-presence' && payload?.active === false).length;
const drafts = (calls, reason) => calls.filter(([channel, payload]) => channel === 'cloud:learning-save-draft' && payload.reason === reason);

test('온라인 강의: 열려 있는 같은 수업 파일을 다시 열어도 온라인 저장이 끊기지 않는다', async t => {
  const harness = await openOnlineLecture(t);
  const stopsBefore = presenceStops(harness.calls);
  // Double-clicking the same .classtime in Explorer while the lecture is open.
  await harness.handlers.openFile({ path: harness.lessonPath });
  await settle();
  assert.equal(presenceStops(harness.calls), stopsBefore, '접속 상태를 끊지 않는다');
  assert.ok(harness.host.find(node => node.tag === 'button' && text(node) === '제출'), '온라인 제출 버튼이 그대로 있다');
  // ...and closing the window still sends the open problem online.
  harness.events.get('beforeunload')({ preventDefault() {} });
  await settle(12);
  assert.equal(drafts(harness.calls, 'flush').length > 0, true, '창을 닫기 전에 온라인 초안을 한 번 더 저장한다');
  assert.equal(global.window.closed, true);
});

test('온라인 강의: 창을 닫을 때 지금 문제의 코드를 온라인에 저장한 뒤 닫는다', async t => {
  const harness = await openOnlineLecture(t);
  const before = drafts(harness.calls, 'flush').length;
  harness.events.get('beforeunload')({ preventDefault() {} });
  await settle(12);
  const sent = drafts(harness.calls, 'flush').slice(before);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0][1], { enrollmentId: 'e1', problemId: 'a', reason: 'flush', recordVersion: false });
  const saveIndex = harness.calls.findIndex(([channel, payload]) => channel === 'student:save' && payload.checkpoint === true);
  assert.ok(saveIndex >= 0 && saveIndex < harness.calls.indexOf(sent[0]), '이 PC의 학습 파일을 먼저 저장한다');
  assert.equal(global.window.closed, true);
});

test('온라인 강의: [최신 내용 받기] 뒤 학습 파일을 다시 열지 못하면 저장되지 않는 화면을 남기지 않고 강의 목록으로 돌아간다', async t => {
  const harness = await openOnlineLecture(t, { reopenAfterSync: false });
  const sync = harness.host.find(node => node.tag === 'button' && text(node) === '최신 내용 받기');
  assert.ok(sync);
  sync.dispatchEvent(new Event('click'));
  await settle(12);
  assert.equal(harness.opened(), 2, '동기화 뒤 학습 파일을 다시 열어 본다');
  assert.equal(harness.host.find(node => node.className === 'student-problem-tab'), undefined, '닫힌 학습 파일의 문제 화면이 남지 않는다');
  assert.ok(harness.host.find(node => node.tag === 'h2' && text(node) === '내 강의'), '강의 목록으로 돌아간다');
  const saves = harness.calls.filter(([channel]) => channel === 'student:save').length;
  await settle(4);
  assert.equal(harness.calls.filter(([channel]) => channel === 'student:save').length, saves, '닫힌 파일에 저장을 시도하지 않는다');
});

test('온라인 강의: 동기화 요청 자체가 실패해도 학습 파일을 다시 연다', async t => {
  const harness = await openOnlineLecture(t, { syncResult: () => { throw new Error('IPC 연결 끊김'); } });
  harness.calls.length = 0;
  harness.host.find(node => node.tag === 'button' && text(node) === '최신 내용 받기').dispatchEvent(new Event('click'));
  await settle(12);
  const closeIndex = harness.calls.findIndex(([channel, payload]) => channel === 'student:file' && payload.op === 'close');
  const reopenIndex = harness.calls.findIndex(([channel, payload]) => channel === 'student:file' && payload.op === 'remembered');
  assert.ok(closeIndex >= 0 && reopenIndex > closeIndex, '닫았던 학습 파일을 다시 연다');
  assert.ok(harness.host.find(node => node.className === 'student-problem-tab' && text(node) === '첫 문제'), '풀던 문제 화면을 유지한다');
});

test('확인 기회를 다 써서 다음 문제로 자동 이동하면 이유와 결과 위치를 알려 준다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const blank = (id, title) => ({ id, title, description: '값을 입력하세요.', points: 10, type: 'blank', files: [], tests: [],
    quiz: { template: 'print({{}})', code: true, blanks: [{ answers: ['1'] }] } });
  const session = { workspace: { id: 'auto-w', title: '수업', settings: { attemptLimit: 1, exhaustionAction: 'auto' },
    lessons: [{ id: 'l', title: '1단원', settings: {}, problems: [blank('a', '첫 문제'), blank('b', '다음 문제')] }] },
    progress: { a: { used: 0, unlocked: true }, b: { used: 0, unlocked: true } },
    codes: { 'answer.a': '{"values":["2"]}' }, projects: {}, conflicts: [], selectedProblem: 'a', profile: { id: 's' } };
  const host = new Element('main');
  global.localStorage = { getItem: () => null, setItem() {} };
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag),
    body: new Element('body'), documentElement: new Element('html'), getElementById: () => host, querySelector: () => null };
  global.window = { addEventListener() {}, removeEventListener() {}, classTime: { invoke: async (channel, payload) => {
    if (channel === 'app:info') return { preview: true };
    if (channel === 'student:current') return structuredClone(session);
    if (channel === 'student:save') return { session: { ...structuredClone(session), selectedProblem: payload.selectedProblem } };
    if (channel === 'student:check') {
      const next = structuredClone(session);
      next.progress.a = { used: 1, unlocked: true, currentPassed: false, everPassed: false };
      return { result: { passed: false, score: 0, details: [] }, session: next, availability: { remaining: 0 } };
    }
    throw new Error(channel);
  } } };
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(null, host);
  host.find(node => node.className?.includes?.('quiz-check')).dispatchEvent(new Event('click'));
  await new Promise(resolve => setTimeout(resolve, 600));
  await settle();
  assert.equal(text(host.find(node => node.className === 'student-problem-tab')), '다음 문제');
  const notice = host.find(node => node.className?.startsWith?.('toast') && node.findAll(child => /다음 문제로 이동했습니다/.test(text(child))).length);
  assert.ok(notice, '자동 이동 이유를 알린다');
});

test('제출 파일 기본 이름: 온라인 강의 학생은 "-학년 -반 -번" 없이 이름만 쓴다', () => {
  const { submissionTitle } = require('../electron/learning-ipc.cjs');
  assert.equal(submissionTitle({ name: '홍길동', grade: '1', className: '2', number: '3' }, '자료구조'), '1학년 2반 3번 홍길동_자료구조');
  assert.equal(submissionTitle({ name: '홍길동', className: '2', number: '3' }, '자료구조'), '2반 3번 홍길동_자료구조');
  assert.equal(submissionTitle({ name: '김온라인', grade: '-', className: '-', number: '-' }, '자료구조'), '김온라인_자료구조');
  assert.equal(submissionTitle({ name: '이름', className: '1/2', number: '3' }, 'A:B'), '1_2반 3번 이름_A_B', '파일 이름에 쓸 수 없는 문자는 바꾼다');
});

// ---- a slow server must not hold the screen (2026-12-22) -------------------------------------------
const isSkeleton = shape => node => String(node.className || '').split(' ').includes(`skeleton-${shape}`);
const problemTab = harness => text(harness.host.find(node => node.className === 'student-problem-tab'));
const goNext = harness => {
  const next = harness.host.find(node => node.tag === 'button' && (node.title || '').includes('다음 문제') && !node.disabled)
    || harness.host.find(node => node.tag === 'button' && /다음/.test(text(node)) && !node.disabled)
    || harness.host.findAll(node => node.tag === 'button').find(node => node.find(child => text(child) === '다음 문제'));
  assert.ok(next, '다음 문제로 가는 버튼이 있다');
  next.dispatchEvent(new Event('click'));
};

test('느린 서버: 코드 업로드가 끝나지 않아도 다음 문제가 바로 열리고, 떠난 문제의 충돌은 나중에 알린다', async t => {
  const upload = Promise.withResolvers();
  const harness = await openOnlineLecture(t, { server: { 'cloud:learning-save-draft': payload => payload.problemId === 'a' ? upload.promise : { ok: true, saved: true } } });
  goNext(harness);
  await settle(12);
  assert.equal(problemTab(harness), '다음 문제', '서버 응답을 기다리지 않는다');
  assert.ok(drafts(harness.calls, 'flush').some(([, payload]) => payload.problemId === 'a'), '떠난 문제의 코드를 보낸다');
  upload.resolve({ ok: true, saved: false, conflict: { serverRevision: 3, serverUpdatedAt: null } });
  await settle(12);
  const nodes = [...harness.host.findAll(() => true), ...global.document.body.findAll(() => true)];
  assert.ok(nodes.some(node => /충돌|다른 PC|코드가 다릅/.test(text(node))), '늦게 온 충돌을 버리지 않는다');
});

test('느린 서버: 정답 확인은 업로드를 기다리지 않고, 시도 기록은 코드가 올라간 뒤에 보낸다', async t => {
  const upload = Promise.withResolvers();
  let checked = 0;
  const harness = await openOnlineLecture(t, { server: {
    'cloud:learning-save-draft': () => upload.promise,
    'student:check': () => { checked++; return { result: { passed: false, score: 0, details: [] }, availability: { remaining: 2 } }; }
  } });
  harness.host.find(node => node.className?.includes('quiz-check')).dispatchEvent(new Event('click'));
  await settle(12);
  assert.equal(checked, 1, '이 PC에서 하는 확인은 바로 시작한다');
  const attempts = () => harness.calls.filter(([channel]) => channel === 'cloud:learning-record-attempt').length;
  assert.equal(attempts(), 0);
  upload.resolve({ ok: true, saved: true });
  await settle(12);
  assert.equal(attempts(), 1);
});

test('느린 서버: [제출] 창은 바로 열려 스켈레톤을 보이고, 코드를 보낸 뒤 문제 목록을 확인한다', async t => {
  const upload = Promise.withResolvers();
  const harness = await openOnlineLecture(t, { server: { 'cloud:learning-save-draft': () => upload.promise,
    'cloud:learning-prepare-submit': () => ({ ok: true, problems: [{ problemId: 'a', title: '첫 문제', canSubmit: true }] }) } });
  harness.host.find(node => node.tag === 'button' && text(node) === '제출').dispatchEvent(new Event('click'));
  await settle();
  const body = global.document.body, prepared = () => harness.calls.some(([channel]) => channel === 'cloud:learning-prepare-submit');
  assert.ok(body.find(isSkeleton('list')), '창이 바로 열리고 불러오는 모양을 보여 준다');
  assert.equal(prepared(), false);
  upload.resolve({ ok: true, saved: true });
  await settle(12);
  assert.equal(prepared(), true);
  assert.equal(body.find(isSkeleton('list')), undefined);
});

test('느린 서버: 강의를 여는 동안 학습 화면 모양을 보이고, 실패하면 목록으로 돌아온다', async t => {
  const opening = Promise.withResolvers();
  const harness = onlineHarness(t, { server: { 'cloud:enrollment-open': () => opening.promise } });
  const { bootStudentWorkspace } = await import('../src/student-workspace.mjs');
  await bootStudentWorkspace(null, harness.host);
  await settle();
  const button = () => harness.host.find(node => node.tag === 'button' && text(node) === '강의 열기');
  button().dispatchEvent(new Event('click'));
  await settle(2);
  assert.ok(harness.host.find(isSkeleton('workspace')));
  opening.resolve({ ok: false, error: { code: 'timeout' } });
  await settle();
  assert.equal(harness.host.find(isSkeleton('workspace')), undefined);
  assert.ok(button(), '다시 열 수 있다');
});
