'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace } = require('../core/workspace.cjs');
class Element extends EventTarget {
  constructor(tag) {
    super(); this.tag = tag; this.children = []; this.dataset = {}; this.style = { setProperty() {} }; this.isConnected = true; this.value = '';
    const classes = this.classes = new Set();
    this.classList = { add: (...names) => names.forEach(name => classes.add(name)), remove: (...names) => names.forEach(name => classes.delete(name)),
      toggle: (name, force) => (force ?? !classes.has(name)) ? classes.add(name) : classes.delete(name), contains: name => classes.has(name) };
  }
  append(...nodes) { for (const item of nodes) { const node = typeof item === 'string' ? Object.assign(new Element('#text'), { textContent: item }) : item; node.parentElement = this; this.children.push(node); } }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren() { this.children = []; }
  setAttribute() {}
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
    createModel: value => ({ getValue: () => value, onDidChangeContent: disposable, dispose() {} }), setModelMarkers() {}, setTheme() {}
  }
};
test('교사 작업 화면 상단에 현재 수업과 문제 이름을 표시한다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage };
  t.after(() => Object.assign(global, original));
  const workspace = createWorkspace();
  workspace.title = '프로그래밍';
  workspace.lessons = ['입문', '실습'].map((title, index) => ({
    id: `lesson-${index}`, title, settings: {},
    problems: [{ id: `problem-${index}`, title: `퀴즈 ${index + 1}`, type: 'short', quiz: { answers: ['답'] }, files: [], tests: [], settings: {} }]
  }));
  const root = new Element('main');
  global.document = { createElement: tag => new Element(tag), createTextNode: text => Object.assign(new Element('#text'), { textContent: String(text) }), createElementNS: (_, tag) => new Element(tag), getElementById: () => root, body: root };
  const stored = new Map();
  global.localStorage = { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) };
  let revision = 1;
  global.window = { addEventListener() {}, classTime: { invoke: async (channel, payload) => {
    if (channel === 'workspace:open') return { workspace, revision };
    if (channel === 'workspace:save') return { revision: ++revision };
    if (channel === 'workspace:publish-check') return { revision, issues: [{ lessonId: 'lesson-1', problemId: 'problem-1', section: 'tests', message: '정답 설정 필요' }] };
    return [];
  } } };
  const explorer = new Element('aside'), editorArea = new Element('section'), distribute = new Element('aside');
  root.append(explorer, editorArea, distribute);
  let menus;
  const ide = { element: root, editorArea, tabStrip: {}, breadcrumb: {},
    view() {}, clearView(name) { if (name === 'explorer') { explorer.replaceChildren(); return explorer; } if (name === 'distribute') { distribute.replaceChildren(); return distribute; } },
    setMenus(value) { menus = value; }, setStatus() {}, setSubtitle() {}, sidebarHeading() {}, clearPanel: () => new Element('section') };
  const { renderTeacherWorkspace, flushWorkspace, disposeWorkspaceEditor, revealAiWorkspaceTarget, setOpenedWorkspace, readAuthoringResume } = await import('../src/teacher-workspace.mjs?heading-test');
  t.after(disposeWorkspaceEditor);
  renderTeacherWorkspace(ide, monaco);
  const click = async node => { node.dispatchEvent(new Event('click')); await new Promise(resolve => setImmediate(resolve)); };
  await click(editorArea.find(node => node.textContent === '워크스페이스 열기'));
  assert.equal(editorArea.find(node => node.textContent === '워크스페이스 개요'), undefined);
  // Readiness lives in the 배포 side view now, not above the editor.
  assert.ok(distribute.find(node => node.textContent === '배포 준비 1/2개 · 수정 항목 1개'));
  assert.equal(editorArea.find(node => node.textContent === '배포 준비 1/2개 · 수정 항목 1개'), undefined);
  assert.equal(explorer.find(node => node.title === '퀴즈 2').find(node => node.className?.includes('phase3-problem-warning')).hidden, false);
  assert.equal(explorer.find(node => node.title === '퀴즈 1').find(node => node.className?.includes('phase3-problem-warning')).hidden, true);
  assert.equal(explorer.find(node => node.textContent === '배포 준비 완료'), undefined);
  const viewLabels = () => menus.find(menu => menu.label === '보기').items.map(item => item.label);
  assert.ok(viewLabels().includes('정답 설정'));
  assert.ok(!viewLabels().includes('시작 코드'));
  assert.ok(!viewLabels().includes('콘솔'));
  assert.ok(!viewLabels().includes('워크스페이스 개요'));
  const heading = () => editorArea.find(node => node.className === 'workspace-heading');
  assert.deepEqual(heading().children.map(node => node.textContent), ['퀴즈 1', '입문']);
  const row = explorer.find(node => node.tag === 'button' && node.title === '퀴즈 1');
  assert.equal(row.find(node => node.className === 'nav-task-kind'), undefined);
  assert.ok(row.find(node => node.className?.split(' ').includes('nav-task-format-short')));
  const lessonBody = id => explorer.find(node => node.id === `lesson-problems-${id}`);
  const lessonToggle = title => explorer.find(node => node.className?.includes('phase3-lesson-toggle') && node.title?.startsWith(title));
  await click(lessonToggle('실습')); assert.equal(lessonBody('lesson-1').hidden, true);
  assert.equal(lessonBody('lesson-0').hidden, false);
  assert.deepEqual(heading().children.map(node => node.textContent), ['퀴즈 1', '입문']);
  const category = id => editorArea.find(node => node.dataset.category === id);
  const tab = text => editorArea.find(node => node.tag === 'button' && node.textContent === text);
  assert.equal(category('basic').hidden, false);
  const workflow = editorArea.find(node => node.className === 'authoring-nav phase3-authoring-workflow');
  assert.deepEqual(workflow.children.map(node => node.textContent), ['문제 속성', '정답 설정']);
  const settingsNav = editorArea.find(node => node.className?.includes('teacher-properties-nav'));
  assert.deepEqual(settingsNav.children.map(node => node.textContent), ['기본 정보', '채점 설정', '학습 지원']);
  const dock = editorArea.find(node => node.className?.includes('teacher-settings-dock'));
  assert.equal(dock, undefined, '코드 프로젝트가 없는 퀴즈에는 오른쪽 설정 패널을 표시하지 않음');
  const properties = editorArea.find(node => node.id === 'authoring-category-details');
  assert.ok(properties.find(node => node.dataset.category === 'grading'));
  assert.ok(properties.find(node => node.dataset.category === 'ai'));
  assert.ok(workflow.children.every(node => node.children.length > 0), '각 탭에 아이콘 표시');
  const bar = editorArea.find(node => node.className === 'teacher-authoring-bar');
  assert.equal(bar.children[0], workflow);
  assert.ok(bar.children[1].find(node => node.textContent === '문제 삭제'));
  await click(tab('정답 설정'));
  assert.equal(category('basic').hidden, true);
  assert.ok(editorArea.find(node => node.id === 'authoring-category-tests' && !node.hidden));
  await click(tab('문제 속성'));
  assert.equal(category('basic').hidden, false);
  assert.ok(category('basic').find(node => node.textContent === '문제 설명 (Markdown)'));
  assert.ok(category('basic').find(node => node.tag === 'button' && node.textContent === '미리보기'));
  assert.deepEqual(editorArea.all(node => node.dataset.category).map(node => node.dataset.category), ['basic', 'grading', 'ai']);
  assert.equal(category('project'), undefined, '퀴즈에는 프로젝트 설정이 필요하지 않음');
  assert.equal(category('basic').find(node => node.textContent === '예제 입출력'), undefined);
  assert.ok(category('basic').find(node => node.textContent === '학생 힌트'));
  assert.ok(category('grading').find(node => node.textContent === '문제 배점'));
  // Regression: an emptied score field stored 0, which the workspace refuses, so every later autosave failed.
  const pointsInput = category('grading').find(node => node.tag === 'label' && node.children[0]?.textContent === '문제 배점').children[1];
  const scoreBefore = workspace.lessons[0].problems[0].points;
  pointsInput.value = ''; pointsInput.dispatchEvent(new Event('change'));
  assert.equal(workspace.lessons[0].problems[0].points, scoreBefore);
  assert.equal(pointsInput.value, String(scoreBefore));
  pointsInput.value = '25'; pointsInput.dispatchEvent(new Event('change'));
  assert.equal(workspace.lessons[0].problems[0].points, 25);
  // Same for an emptied problem name: not applied while typing, the old name comes back when left empty.
  const nameInput = category('basic').find(node => node.tag === 'label' && node.children[0]?.textContent === '문제 이름').children[1];
  const nameBefore = workspace.lessons[0].problems[0].title;
  nameInput.value = '  '; nameInput.dispatchEvent(new Event('input'));
  assert.equal(workspace.lessons[0].problems[0].title, nameBefore);
  nameInput.dispatchEvent(new Event('change'));
  assert.equal(nameInput.value, nameBefore);
  nameInput.value = '새 이름'; nameInput.dispatchEvent(new Event('input'));
  assert.equal(workspace.lessons[0].problems[0].title, '새 이름');
  nameInput.value = nameBefore; nameInput.dispatchEvent(new Event('input'));
  assert.ok(category('grading').find(node => node.textContent === '정답 확인 횟수'));
  const propertyScroll = () => editorArea.find(node => node.className === 'workspace-authoring');
  await click(tab('채점 설정'));
  propertyScroll().scrollTop = 155;
  await click(tab('학습 지원'));
  assert.equal(propertyScroll().scrollTop, 0, '새 속성 탭의 스크롤은 독립적');
  propertyScroll().scrollTop = 87;
  await click(tab('채점 설정'));
  assert.equal(propertyScroll().scrollTop, 155);
  await click(tab('학습 지원'));
  assert.equal(propertyScroll().scrollTop, 87);
  assert.equal(category('ai').hidden, false);
  assert.ok(category('ai').find(node => node.textContent === '학생 AI 질문 허용 (교사 승인)'));
  assert.equal(category('ai').find(node => node.className === 'ai-quick-asks'), undefined);
  const guidance = category('ai').find(node => node.tag === 'label' && node.children[0]?.textContent === '추가 요청').children[1];
  guidance.value = '개념부터 설명하세요.'; guidance.dispatchEvent(new Event('input'));
  assert.equal(workspace.lessons[0].problems[0].aiTutorGuidance, '개념부터 설명하세요.');
  assert.ok(category('ai').find(node => node.textContent === '교사 전용 메모'));
  assert.equal(category('basic').hidden, true, '다른 속성 탭을 선택하면 기본 정보는 숨김');
  assert.deepEqual(readAuthoringResume(workspace), { problemId: 'problem-0', section: 'details', category: 'ai' });
  await click(tab('정답 설정'));
  const quizScroll = () => editorArea.find(node => node.id === 'authoring-category-tests');
  quizScroll().scrollTop = 120;
  const mode = quizScroll().find(node => node.tag === 'select');
  mode.value = 'assessment'; mode.dispatchEvent(new Event('change'));
  assert.equal(quizScroll().scrollTop, 120, '평가 설정 변경으로 화면을 다시 그려도 스크롤 유지');
  await click(tab('문제 속성'));
  assert.equal(propertyScroll().scrollTop, 87);

  await flushWorkspace();
  setOpenedWorkspace({ workspace, revision });
  // A cancelled open (password or leftover edit lock) must keep the open workspace.
  for (const cancelled of [null, { ok: true, cloud: { workspaceId: 'w', draftRevision: 1 } }]) assert.equal(setOpenedWorkspace(cancelled), false);
  renderTeacherWorkspace(ide, monaco);
  assert.equal(editorArea.find(node => node.textContent === '이어서 작업하기'), undefined);
  assert.equal(category('ai').hidden, false);
  assert.equal(lessonBody('lesson-1').hidden, true, '접기 상태는 다시 열어도 유지');
  assert.equal(revealAiWorkspaceTarget({ workspaceId: workspace.id, kind: 'lesson', id: 'lesson-1' }), true);
  assert.equal(lessonBody('lesson-1').hidden, false, '대상 수업으로 이동 시 펼침');
  assert.equal(readAuthoringResume({ ...workspace, lessons: [] }), null);
  const theory = { ...workspace.lessons[0].problems[0], type: 'theory' };
  const changedType = { ...workspace, lessons: [{ ...workspace.lessons[0], problems: [theory] }] };
  stored.set('classtime.teacher.resume.' + workspace.id, JSON.stringify({ problemId: theory.id, section: 'code', category: 'project' }));
  assert.deepEqual(readAuthoringResume(changedType), { problemId: theory.id, section: 'details', category: 'basic' });
  await click(explorer.find(node => node.tag === 'button' && node.title === '퀴즈 2'));
  assert.deepEqual(heading().children.map(node => node.textContent), ['퀴즈 2', '실습']);
  assert.equal(category('basic').hidden, false, '다른 문제는 기본 설정부터 표시');
  const name = editorArea.find(node => node.tag === 'label' && node.children[0]?.textContent === '문제 이름').children[1];
  name.value = '새 퀴즈'; name.dispatchEvent(new Event('input'));
  await flushWorkspace();
  assert.deepEqual(heading().children.map(node => node.textContent), ['새 퀴즈', '실습']);
  assert.equal(revealAiWorkspaceTarget({ workspaceId: 'another-workspace', kind: 'problem', id: 'problem-0' }), false);
  assert.equal(revealAiWorkspaceTarget({ workspaceId: workspace.id, kind: 'lesson', id: 'lesson-1' }), true);
  assert.equal(revealAiWorkspaceTarget({ workspaceId: workspace.id, kind: 'problem', id: 'problem-0' }), true);
  assert.deepEqual(heading().children.map(node => node.textContent), ['퀴즈 1', '입문']);
});

test('문제 작성 하위 탭은 문제 유형에 맞는 설정만 표시한다', async t => {
  const original = global.window;
  t.after(() => { global.window = original; });
  global.window = { addEventListener() {} };
  const { problemAuthoringCategories, problemAuthoringSections } = await import('../src/teacher-workspace.mjs?categories-test');
  assert.deepEqual(problemAuthoringSections(null), []);
  assert.deepEqual(problemAuthoringSections({ type: 'theory' }).map(([id]) => id), ['details']);
  for (const type of ['choice', 'blank', 'short']) assert.deepEqual(problemAuthoringSections({ type }).map(([id, label]) => [id, label]), [['details', '문제 속성'], ['tests', '정답 설정']]);
  assert.deepEqual(problemAuthoringSections({ type: 'console' }).map(([id]) => id), ['details', 'code', 'tests']);
  assert.deepEqual(problemAuthoringCategories({ type: 'console' }), [
    ['basic', '기본 정보'], ['project', '코드·프로젝트'], ['grading', '채점 설정'], ['ai', '학습 지원'], ['advanced', '고급 설정']
  ]);
  for (const type of ['choice', 'blank', 'short']) {
    assert.deepEqual(problemAuthoringCategories({ type }), [
      ['basic', '기본 정보'], ['grading', '채점 설정'], ['ai', '학습 지원']
    ]);
  }
  assert.deepEqual(problemAuthoringCategories({ type: 'theory' }), [
    ['basic', '기본 정보'], ['grading', '완료·배점'], ['ai', '학습 지원']
  ]);
});

test('AI가 만든 수업·문제는 탐색기에 표시되고 선택하면 표시가 꺼지며 다시 열어도 유지된다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage };
  t.after(() => Object.assign(global, original));
  const workspace = createWorkspace();
  workspace.lessons = [{ id: 'lesson-0', title: '입문', settings: {},
    problems: [{ id: 'problem-0', title: '기존 퀴즈', type: 'short', quiz: { answers: ['답'] }, files: [], tests: [], settings: {} }] }];
  const root = new Element('main'), store = new Map();
  global.document = { createElement: tag => new Element(tag), createTextNode: text => Object.assign(new Element('#text'), { textContent: String(text) }), createElementNS: (_, tag) => new Element(tag), getElementById: () => root, body: root };
  global.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) };
  global.window = { addEventListener() {}, classTime: { invoke: async (channel, payload) => {
    if (channel === 'workspace:open') return { workspace, revision: 1 };
    if (channel === 'workspace:save') return { revision: payload.revision + 1 };
    return [];
  } } };
  const explorer = new Element('aside'), editorArea = new Element('section');
  root.append(explorer, editorArea);
  const ide = { element: root, editorArea, tabStrip: {}, breadcrumb: {},
    view() {}, clearView(name) { if (name === 'explorer') { explorer.replaceChildren(); return explorer; } },
    setMenus() {}, setStatus() {}, setSubtitle() {}, sidebarHeading() {}, clearPanel: () => new Element('section') };
  const module = await import('../src/teacher-workspace.mjs?ai-marks-test');
  t.after(module.disposeWorkspaceEditor);
  module.renderTeacherWorkspace(ide, monaco);
  const click = async node => { node.dispatchEvent(new Event('click')); await new Promise(resolve => setImmediate(resolve)); };
  await click(editorArea.find(node => node.textContent === '워크스페이스 열기'));
  const problemRow = title => explorer.find(node => node.tag === 'button' && node.title === title);
  const lessonHead = title => explorer.find(node => node.className === 'workspace-lesson-head' && node.children.some(child => child.tag === 'h3' && child.textContent === title));
  const marked = node => node.classes.has('is-ai-created') && !!node.find(child => child.className === 'ai-created-badge');

  const changed = structuredClone(module.aiWorkspaceContext().workspace);
  changed.lessons[0].problems[0].title = '고친 퀴즈';
  changed.lessons.push({ id: 'lesson-ai', title: 'AI 수업', settings: {},
    problems: [{ id: 'problem-ai', title: 'AI 퀴즈', type: 'short', quiz: { answers: ['답'] }, files: [], tests: [], settings: {} }] });
  assert.equal(module.applyAiWorkspace(changed), true);
  assert.equal(marked(lessonHead('AI 수업')), true);
  assert.equal(marked(problemRow('AI 퀴즈')), true);
  for (const row of [lessonHead('AI 수업'), problemRow('AI 퀴즈')]) {
    const grip = row.find(child => child.className === 'reorder-grip');
    assert.ok(grip, 'AI 생성 표시와 순서 이동 핸들이 함께 존재해야 한다');
    assert.equal(grip.draggable, true);
    assert.equal(marked(row), true);
  }
  assert.equal(problemRow('AI 퀴즈').classes.has('ai-arrive-new'), true);
  assert.equal(marked(problemRow('고친 퀴즈')), false, '고친 문제는 잠깐만 반짝인다');
  assert.equal(problemRow('고친 퀴즈').classes.has('ai-arrive-edited'), true);
  assert.deepEqual(JSON.parse(store.get(`classtime.workspace.aiCreated.${workspace.id}`)), { lessons: ['lesson-ai'], problems: ['problem-ai'] });

  await click(problemRow('고친 퀴즈'));
  assert.equal(problemRow('고친 퀴즈').classes.has('ai-arrive-edited'), false, '도착 효과는 한 번만 재생한다');
  assert.equal(marked(problemRow('AI 퀴즈')), true, '다른 문제를 선택해도 표시는 남는다');

  await click(problemRow('AI 퀴즈'));
  assert.equal(marked(problemRow('AI 퀴즈')), false);
  assert.equal(marked(lessonHead('AI 수업')), false, '안의 문제를 열면 수업 표시도 꺼진다');
  assert.equal(store.has(`classtime.workspace.aiCreated.${workspace.id}`), false);

  const again = structuredClone(module.aiWorkspaceContext().workspace);
  again.lessons.push({ id: 'lesson-ai-2', title: 'AI 수업 2', settings: {}, problems: [] });
  module.applyAiWorkspace(again);
  const head = lessonHead('AI 수업 2');
  assert.equal(marked(head), true);
  await click(head);
  assert.equal(marked(head), false, '수업 머리글을 누르면 표시가 꺼진다');
  await module.flushWorkspace();
});

test('교사는 문제 메타데이터·예제를 저장하고 세 종류 테스트를 독립된 ID로 복제한다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, confirm: global.confirm };
  t.after(() => Object.assign(global, original));
  const w = createWorkspace(); w.lessons.push({ id: 'l', title: '수업', settings: {}, problems: [{ id: 'p', title: '문제', description: '', points: 10, type: 'console', settings: {},
    files: [{ id: 'f', path: 'Main.java', content: '', readOnly: false }], tests: [
      { id: 'tc', type: 'console', input: '', expectedOutput: '', weight: 1, required: true },
      { id: 'tm', type: 'method', className: 'Main', methodName: 'solve', arguments: [1], expected: 2, isStatic: true, weight: 1, required: true },
      { id: 'tj', type: 'junit', className: 'Test', source: 'class Test {}', weight: 1, required: true }
    ] }] });
  let saved;
  global.window = { addEventListener() {}, classTime: { invoke: async (channel, payload) => {
    if (channel === 'workspace:recent') return [];
    if (channel === 'workspace:open') return { workspace: structuredClone(w), revision: 1 };
    if (channel === 'workspace:save') { saved = structuredClone(payload.workspace); return { revision: payload.revision + 1 }; }
    throw new Error(channel);
  } } };
  const host = new Element('main'); global.document = { createElement: tag => new Element(tag), createTextNode: text => Object.assign(new Element('#text'), { textContent: String(text) }), createElementNS: (_namespace, tag) => new Element(tag), getElementById: () => host, body: host };
  global.localStorage = { getItem: () => null, setItem() {} }; global.confirm = () => true;
  const { renderTeacherWorkspace, flushWorkspace, disposeWorkspaceEditor } = await import('../src/teacher-workspace.mjs');
  t.after(disposeWorkspaceEditor);
  renderTeacherWorkspace(host, monaco);
  const click = async node => { node.dispatchEvent(new Event('click')); await new Promise(resolve => setImmediate(resolve)); };
  await click(host.find(node => node.textContent === '워크스페이스 열기'));
  const createError = host.find(node => node.className === 'toast error');
  assert.equal(createError?.children.at(-1).textContent, undefined);
  const edit = (label, value, event = 'input') => {
    const wrap = host.find(node => node.tag === 'label' && node.children.some(child => child.textContent === label));
    const input = wrap.children.find(child => ['input', 'textarea', 'select'].includes(child.tag));
    input.value = value; input.dispatchEvent(new Event(event));
  };
  edit('학습 목표', '입출력을 이해한다.'); edit('난이도', 'beginner', 'change');
  assert.ok(host.find(node => node.textContent === '입출력을 이해한다.'));
  await click(host.find(node => node.textContent === '예제 추가'));
  edit('예제 입력', '한글'); edit('예제 출력', '<script>표시만</script>');
  for (const type of ['console', 'method', 'junit']) {
    // Test cards hold their fields in a body and the duplicate/delete buttons in a footer.
    const label = type === 'console' ? '입력' : type === 'method' ? '대상 클래스' : '테스트 클래스';
    const card = host.find(node => node.tag === 'details' && node.find(child => child.textContent === '테스트 복제')
      && node.find(child => child.tag === 'label' && child.children.some(part => part.textContent === label)));
    await click(card.find(child => child.textContent === '테스트 복제'));
  }
  await flushWorkspace();
  const p = saved.lessons[0].problems[0];
  assert.equal(p.learningObjectives, '입출력을 이해한다.'); assert.equal(p.difficulty, 'beginner');
  assert.deepEqual(p.examples, [{ input: '한글', output: '<script>표시만</script>' }]);
  assert.equal(p.tests.length, 6); assert.equal(new Set(p.tests.map(item => item.id)).size, 6);
  for (let i = 0; i < 6; i += 2) { const { id: a, ...before } = p.tests[i], { id: b, ...after } = p.tests[i + 1]; assert.deepEqual(after, before); }

  // [문제 추가] opens a popup with the lesson's language picked; pick another language, then [추가].
  const addProblem = async label => {
    await click(host.find(node => node.tag === 'button' && node.textContent === '문제 추가'));
    const dialog = host.find(node => node.tag === 'dialog' && node.open);
    assert.ok(dialog, '문제 추가 팝업이 열림');
    const submit = dialog.find(node => node.tag === 'button' && node.type === 'submit' && node.dataset.action === 'create-problem');
    assert.ok(submit, '새 문제 만들기 버튼이 존재함');
    // The lesson's language (Java for a new workspace) is picked already; choosing another one keeps [추가] ready.
    assert.equal(submit.disabled, false, '수업 언어가 미리 골라져 있음');
    const language = { Python: 'python', 'C#': 'csharp', Java: 'java' }[label];
    const choice = dialog.find(node => node.tag === 'button' && node.dataset.language === language);
    assert.ok(choice, `${label} 언어 카드가 존재함`);
    await click(choice);
    assert.equal(submit.disabled, false);
    dialog.find(node => node.tag === 'form').dispatchEvent(new Event('submit', { cancelable: true }));
    for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(host.find(node => node.tag === 'dialog'), undefined, '추가 후 팝업이 닫힘');
  };
  await addProblem('Python');
  await click(host.find(node => node.textContent === '함수 테스트 추가'));
  await click(host.find(node => node.textContent === 'unittest 테스트 추가'));
  assert.ok(!host.find(node => node.textContent === '클래스/JUnit 테스트 추가'));
  await addProblem('C#');
  await click(host.find(node => node.textContent === '메서드 테스트 추가'));
  assert.ok(!host.find(node => node.textContent === 'unittest 테스트 추가'));
  await flushWorkspace();
  const [, python, csharp] = saved.lessons[0].problems;
  assert.equal(python.settings.language, 'python');
  assert.equal(python.files[0].path, 'main.py');
  assert.deepEqual(python.tests.map(test => [test.type, 'visibility' in test]), [['method', false], ['unittest', false]]);
  assert.equal(csharp.settings.language, 'csharp');
  assert.equal(csharp.files[0].path, 'Program.cs');
  assert.deepEqual(csharp.tests.map(test => test.type), ['method']);
  await click(host.find(node => node.textContent === '파일 추가'));
  const fileDialog = host.find(node => node.tag === 'dialog' && node.open);
  assert.ok(fileDialog, '파일 경로는 앱 대화상자로 묻는다');
  const pathInput = fileDialog.find(node => node.tag === 'input');
  pathInput.value = '../비밀';
  fileDialog.find(node => node.tag === 'form').dispatchEvent(new Event('submit', { cancelable: true }));
  assert.equal(fileDialog.open, true);
  pathInput.value = 'Util.cs';
  fileDialog.find(node => node.tag === 'form').dispatchEvent(new Event('submit', { cancelable: true }));
  for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
  await flushWorkspace();
  assert.ok(saved.lessons[0].problems[2].files.some(file => file.path === 'Util.cs'));
});

test('새 문제 만들기에서 프로젝트 선택과 기본 파일 미리보기, Framework 버전이 함께 반영된다', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  const host = new Element('main');
  global.document = { createElement: tag => new Element(tag), createTextNode: text => Object.assign(new Element('#text'), { textContent: String(text) }), createElementNS: (_ns, tag) => new Element(tag), body: host };
  const { chooseNewProblem } = await import('../src/teacher-workspace.mjs');
  const pending = chooseNewProblem('프로젝트 실습', 'java');
  const dialog = host.find(node => node.tag === 'dialog' && node.open);
  assert.ok(dialog);
  const click = node => { assert.ok(node); node.dispatchEvent(new Event('click')); };
  const files = () => dialog.all(node => node.className === 'project-preview-file').map(row => row.children.at(-1).textContent);
  const framework = dialog.find(node => node.tag === 'label' && node.children.some(child => child.textContent === '.NET Framework 버전'));
  assert.deepEqual(files(), ['src/Main.java']);
  assert.equal(framework.hidden, true);
  click(dialog.find(node => node.dataset.projectType === 'swing'));
  assert.deepEqual(files(), ['src/app/Main.java', 'src/ui/MainFrame.java']);
  click(dialog.find(node => node.dataset.language === 'csharp'));
  assert.deepEqual(files(), ['Program.cs']);
  click(dialog.find(node => node.dataset.projectType === 'windows-forms'));
  assert.equal(framework.hidden, false);
  assert.ok(files().includes('Form1.Designer.cs'));
  assert.ok(files().includes('Form1.resx'));
  const select = framework.find(node => node.tag === 'select');
  select.value = 'v4.8'; select.dispatchEvent(new Event('change'));
  assert.match(dialog.find(node => node.className === 'project-create-summary').textContent, /4\.8/);
  const name = dialog.find(node => node.tag === 'input');
  name.value = '화면 실습';
  dialog.find(node => node.tag === 'form').dispatchEvent(new Event('submit', { cancelable: true }));
  assert.deepEqual(await pending, { format: 'code', language: 'csharp', projectType: 'windows-forms', framework: 'v4.8', title: '화면 실습' });
  assert.equal(host.find(node => node.tag === 'dialog'), undefined);
});


test('배포 검토는 권장 사항과 예정된 검증을 구분하며 취소 또는 확인만 반환한다', async t => {
  const original = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, original));
  const root = new Element('main');
  global.window = { addEventListener() {}, classTime: { invoke: async () => { throw new Error('검토 화면에서 IPC를 호출하면 안 됨'); } } };
  global.document = { createElement: tag => new Element(tag), body: root };
  const { reviewPublication } = await import('../src/teacher-workspace.mjs?publish-review-test');
  const workspace = { title: '수업', lessons: [{ problems: [{ description: '', deferredGrading: true }, { title: '빈 출력', description: '설명', assessmentMode: 'assessment', tests: [{ type: 'console', expectedOutput: '' }] }] }] };
  const check = { revision: 7, lessonCount: 1, problemCount: 2, referenceCheck: { automatic: 0, databaseChecks: 0, skipped: [{ label: '문제 1', reason: '별도 확인' }] } };
  const before = JSON.stringify(workspace);
  let pending = reviewPublication(workspace, check);
  let dialog = root.find(node => node.tag === 'dialog' && node.open);
  assert.ok(dialog.find(node => node.className === 'warning-note' && node.textContent.startsWith('예상 출력이 빈 콘솔 테스트가 있습니다: 빈 출력.')));
  assert.ok(dialog.find(node => node.textContent === '배포 시 검증 예정'));
  assert.ok(dialog.find(node => node.textContent === '문제 1 · 별도 확인'));
  assert.ok(dialog.find(node => node.textContent === '권장 사항: 문제 설명 미작성 1개 (배포를 막지 않습니다.)'));
  dialog.find(node => node.textContent === '취소').dispatchEvent(new Event('click'));
  assert.equal(await pending, false);
  pending = reviewPublication(workspace, check);
  dialog = root.find(node => node.tag === 'dialog' && node.open);
  dialog.find(node => node.textContent === '저장 위치 선택').dispatchEvent(new Event('click'));
  assert.equal(await pending, true);
  assert.equal(JSON.stringify(workspace), before);
  // 순서대로 푸는 수업: 기회를 모두 쓰면 막히는 설정만 알린다.
  const warned = settings => {
    const lesson = { title: '관문', settings, problems: [{ title: '1', description: '설명', type: 'choice' }, { title: '2', description: '설명', type: 'choice' }] };
    const answer = reviewPublication({ title: '수업', settings: {}, lessons: [lesson] }, { revision: 1, lessonCount: 1, problemCount: 2 });
    const shown = root.find(node => node.tag === 'dialog' && node.open), note = shown.find(node => node.className === 'warning-note');
    shown.find(node => node.textContent === '취소').dispatchEvent(new Event('click'));
    return answer.then(() => note?.textContent || '');
  };
  assert.match(await warned({ progression: 'sequential' }), /다음 문제로 넘어갈 수 없습니다: 관문/);
  assert.equal(await warned({ progression: 'sequential', unlockOnExhaustion: true }), '');
  assert.equal(await warned({}), '');
});


test('배포 취소·실패·재시도와 검토 중 편집 변경을 구분하고 미리보기 중복 호출을 막는다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, setTimeout: global.setTimeout };
  t.after(() => Object.assign(global, original));
  global.setTimeout = (fn, ms) => { const timer = original.setTimeout(fn, ms); timer.unref(); return timer; };
  const root = new Element('main'), explorer = new Element('aside'), editorArea = new Element('section'), distribute = new Element('aside');
  root.append(explorer, editorArea, distribute);
  global.document = { createElement: tag => new Element(tag), createTextNode: text => Object.assign(new Element('#text'), { textContent: String(text) }), createElementNS: (_, tag) => new Element(tag), getElementById: () => root, body: root };
  global.localStorage = { getItem: () => null, setItem() {} };
  const workspace = createWorkspace();
  workspace.lessons = [{ id: 'l', title: '실습', settings: {}, problems: [{ id: 'p', title: '퀴즈', type: 'short', quiz: { answers: ['답'] }, description: '설명', files: [], tests: [], settings: {} }] }];
  let revision = 1, publishMode = 'cancel', saveFails = false, previewResolve;
  const publications = [], previews = [];
  global.window = { addEventListener() {}, classTime: { invoke: async (channel, payload) => {
    if (channel === 'workspace:save') { if (saveFails) throw new Error('저장 공간 부족'); return { revision: ++revision }; }
    if (channel === 'workspace:publish-check') return { revision, issues: [], lessonCount: 1, problemCount: 1 };
    if (channel === 'workspace:publish') {
      publications.push(payload.revision);
      if (publishMode === 'fail') throw new Error('완성 코드 검증 실패');
      return publishMode === 'cancel' ? null : { path: 'lesson.classtime' };
    }
    if (channel === 'workspace:preview') { previews.push(payload.problemId); return new Promise(resolve => { previewResolve = resolve; }); }
    return [];
  } } };
  const ide = { element: root, editorArea, tabStrip: {}, breadcrumb: {}, view() {},
    clearView(name) { if (name === 'explorer') { explorer.replaceChildren(); return explorer; } if (name === 'distribute') { distribute.replaceChildren(); return distribute; } },
    setMenus() {}, setStatus() {}, setSubtitle() {}, sidebarHeading() {}, clearPanel: () => new Element('section') };
  const { renderTeacherWorkspace, setOpenedWorkspace, flushWorkspace, disposeWorkspaceEditor } = await import('../src/teacher-workspace.mjs?publication-flow-test');
  t.after(disposeWorkspaceEditor);
  setOpenedWorkspace({ workspace, revision }); renderTeacherWorkspace(ide, monaco);
  const click = async node => { assert.ok(node); node.dispatchEvent(new Event('click')); for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  // 학생용 수업 파일 만들기 and its notices are in the 배포 side view; 미리보기 stays above the editor.
  const button = text => root.find(node => node.tag === 'button' && node.textContent === text);
  const dialog = () => root.find(node => node.tag === 'dialog' && node.open);
  const notice = text => distribute.find(node => node.className === 'test-card publication-issues' && !node.hidden)?.find(node => node.textContent === text);
  const begin = () => click(button('학생용 수업 파일 만들기'));
  const confirm = () => click(dialog()?.find(node => node.textContent === '저장 위치 선택'));
  await begin(); await click(dialog().find(node => node.textContent === '취소'));
  assert.ok(notice('배포 검토 취소')); assert.deepEqual(publications, []);
  await begin(); await confirm();
  assert.ok(notice('배포 취소')); assert.equal(publications.length, 1);
  publishMode = 'fail'; await begin(); await confirm();
  assert.ok(notice('배포 실패 · 다시 시도 가능')); assert.ok(notice('완성 코드 검증 실패'));
  await click(explorer.find(node => node.tag === 'button' && node.title === '퀴즈'));
  assert.ok(notice('배포 실패 · 다시 시도 가능'), '화면 재렌더 후에도 실패 원인 유지');
  saveFails = true; await begin();
  assert.equal(dialog(), undefined); assert.ok(notice('저장 공간 부족')); assert.equal(publications.length, 2);
  saveFails = false; publishMode = 'success';
  await begin();
  const name = editorArea.find(node => node.tag === 'label' && node.children[0]?.textContent === '문제 이름').children[1];
  name.value = '수정된 퀴즈'; name.dispatchEvent(new Event('input'));
  await confirm(); assert.ok(notice('배포 재검토 필요')); assert.equal(publications.length, 2);
  await begin(); await confirm(); assert.ok(notice('배포 완료')); assert.equal(publications.length, 3);
  assert.equal(publications.at(-1), revision);
  await click(button('학생 화면 미리보기')); assert.deepEqual(previews, ['p']);
  await click(explorer.find(node => node.tag === 'button' && node.title === '수정된 퀴즈')); await click(button('학생 화면 미리보기'));
  assert.deepEqual(previews, ['p'], '화면 재렌더 이후에도 중복 요청 금지');
  previewResolve(); await new Promise(resolve => setImmediate(resolve));
  await click(button('학생 화면 미리보기')); assert.deepEqual(previews, ['p', 'p']);
  previewResolve(); await flushWorkspace();
});

test('테스트 입력 칸은 워크스페이스가 거부하는 값을 저장 대상에 넣지 않는다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage };
  t.after(() => Object.assign(global, original));
  global.document = { createElement: tag => new Element(tag) };
  global.window = { addEventListener() {}, classTime: { invoke: async () => [] } };
  const { testFieldIssue } = await import('../src/teacher-workspace.mjs?test-field');
  assert.equal(testFieldIssue('input', 'x'.repeat(10000)), null);
  assert.match(testFieldIssue('expectedOutput', 'x'.repeat(10001)), /10,000자/);
  assert.match(testFieldIssue('className', 'app.'), /패키지/);
  assert.equal(testFieldIssue('className', 'app.Solution'), null);
  assert.equal(testFieldIssue('className', 'package.solution'), null);
  assert.match(testFieldIssue('methodName', 'solve()'), /메서드/);
  assert.equal(testFieldIssue('methodName', 'solve'), null);
  // Whatever the field lets through, the workspace accepts.
  const { normalizeWorkspace } = require('../core/workspace.cjs');
  const w = createWorkspace();
  w.lessons = [{ id: 'l', title: '수업', settings: {}, problems: [{ id: 'p', title: '문제', description: '', type: 'method', points: 10, settings: { language: 'java' },
    files: [{ id: 'f', path: 'Main.java', content: 'class Main {}', readOnly: false }],
    tests: [{ id: 't', type: 'method', weight: 1, required: true, className: 'app.Solution', methodName: 'solve', arguments: [], expected: null, isStatic: true, expectedException: '' }] }] }];
  assert.doesNotThrow(() => normalizeWorkspace(w));
});
