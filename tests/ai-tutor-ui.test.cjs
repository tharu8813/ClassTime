'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.parentElement = null;
    this.isConnected = true;
    this.style = { setProperty() {} };
    const classes = () => new Set(String(this.className || '').split(/\s+/).filter(Boolean));
    const updateClasses = values => { this.className = [...values].join(' '); };
    this.classList = {
      add: (...names) => { const values = classes(); names.forEach(name => values.add(name)); updateClasses(values); },
      remove: (...names) => { const values = classes(); names.forEach(name => values.delete(name)); updateClasses(values); },
      toggle: (name, force) => {
        const values = classes();
        const enabled = force === undefined ? !values.has(name) : !!force;
        if (enabled) values.add(name); else values.delete(name);
        updateClasses(values);
        return enabled;
      },
      contains: name => classes().has(name)
    };
  }
  // Like the browser: setting the text drops the child nodes.
  get textContent() { return this.ownText; }
  set textContent(value) { this.ownText = value; this.children = []; }
  append(...children) {
    for (const child of children) {
      if (child?.parentElement) child.parentElement.children = child.parentElement.children.filter(item => item !== child);
      this.children.push(child);
      if (child) child.parentElement = this;
    }
  }
  insertBefore(child,before) {
    const index=this.children.indexOf(before); if(index<0)throw Error('missing child');
    this.children.splice(index,0,child);child.parentElement=this;
  }
  getBoundingClientRect() {return {left:100,top:100,right:400,bottom:320,width:300,height:220};}
  prepend(...children) {
    for (const child of children) {
      if (child?.parentElement) child.parentElement.children = child.parentElement.children.filter(item => item !== child);
      if (child) child.parentElement = this;
    }
    this.children.unshift(...children);
  }
  replaceChildren(...children) {
    for (const child of this.children) if (child) child.parentElement = null;
    this.children = children;
    for (const child of children) if (child) child.parentElement = this;
  }
  contains(node) { return node === this || this.children.some(child => child?.contains?.(node)); }
  querySelector(selector) {
    const className = selector.startsWith('.') ? selector.slice(1) : '';
    return className ? find(this, node => typeof node.className === 'string' && node.className.split(/\s+/).includes(className)) : null;
  }
  querySelectorAll(selector) {
    const className = selector.startsWith('.') ? selector.slice(1) : '';
    const found = [];
    const visit = node => {
      if ((className && typeof node.className === 'string' && node.className.split(/\s+/).includes(className)) || selector==='button'&&node.tag==='button' || selector==='input[type="checkbox"]'&&node.tag==='input'&&node.type==='checkbox') found.push(node);
      for (const child of node.children || []) visit(child);
    };
    visit(this);
    return found;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  remove() {
    this.removed = true;
    this.isConnected = false;
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
    this.parentElement = null;
  }
  focus() {}
}

function find(node, predicate) {
  if (predicate(node)) return node;
  for (const child of node.children || []) {
    const result = find(child, predicate);
    if (result) return result;
  }
  return null;
}

function textOf(node) {
  return `${node.textContent || ''}${(node.children || []).map(textOf).join('')}`;
}

test('학생 Clio는 교사와 같은 모델 선택기·컨텍스트 게이지·팝업 배치를 제공하면서 승인 범위를 지킨다', async t => {
  const original = {
    window: global.window,
    document: global.document,
    localStorage: Object.getOwnPropertyDescriptor(global, 'localStorage'),
    innerWidth: Object.getOwnPropertyDescriptor(globalThis, 'innerWidth'),
    innerHeight: Object.getOwnPropertyDescriptor(globalThis, 'innerHeight'),
  };
  t.after(() => {
    global.window = original.window;
    global.document = original.document;
    if (original.localStorage) Object.defineProperty(global, 'localStorage', original.localStorage);
    else delete global.localStorage;
    if (original.innerWidth) Object.defineProperty(globalThis, 'innerWidth', original.innerWidth);
    else delete globalThis.innerWidth;
    if (original.innerHeight) Object.defineProperty(globalThis, 'innerHeight', original.innerHeight);
    else delete globalThis.innerHeight;
  });
  const calls = [];
  const focusCalls = [];
  const focus = { file: 'Main.java', startLine: 1, startColumn: 1, endLine: 1, endColumn: 6, source: 'class' };
  let comment;
  const commentCalls = [];
  const storage = new Map();
  let flushed = false;
  let flushGate = null;
  let answerGate = null;
  let historyGate = null;
  let preferenceGate = null, infoGate = null, preferenceFailure = false;
  let tutorEventListener = null;
  let activeProblem = '두 수의 합';
  let activeHistory = [];
  const cli = { id: 'claude-code-cli', label: 'Claude Code CLI', loggedIn: true,
    models: [['sonnet', 'Sonnet'], ['haiku', 'Haiku']], kind: 'cli' };
  const apiProviders = [
    { id: 'gemini', label: 'Google AI Studio', loggedIn: false, models: [], kind: 'key' },
    { id: 'groq', label: 'Groq', loggedIn: true, models: [['openai/gpt-oss-20b', 'GPT-OSS 20B']], kind: 'key' },
    { id: 'mistral', label: 'Mistral AI', loggedIn: false, models: [], kind: 'key' }
  ];
  let pickerPreferences = { provider: 'claude-code-cli', models: { 'claude-code-cli': 'sonnet' }, effort: 'high' };
  const body = new Element('body');
  global.innerWidth = 1024;
  global.innerHeight = 768;
  global.localStorage = {
    getItem: key => storage.get(key) || null,
    setItem: (key, value) => storage.set(key, value)
  };
  global.document = {
    body,
    activeElement: body,
    getElementById: () => body,
    createElement: tag => new Element(tag),
    createElementNS: (_namespace, tag) => new Element(tag),
    createTextNode: text => ({ textContent: text }),
    createDocumentFragment: () => new Element('fragment')
  };
  global.window = { classTime: { invoke: async (channel, payload) => {
    calls.push([channel, payload]);
    if (channel === 'ai:tutor-open') {
      activeProblem = payload.problemId === 'p1' ? '두 수의 합' : '다른 문제';
      activeHistory = [];
      return true;
    }
    if (channel === 'ai:status') return {
      providers: [apiProviders[0], apiProviders[1], cli, apiProviders[2]],
      preferences: pickerPreferences,
      efforts: [['low', '낮음'], ['medium', '보통'], ['high', '높음']]
    };
    if (channel === 'ai:tutor-info') { if (infoGate) await infoGate; return {
      title: activeProblem, lesson: '기초', history: activeHistory,
      sessions: [{ id: 'saved-chat', title: '저장한 질문', updatedAt: Date.now(), active: false }],
      problem: { title: activeProblem, type: 'code', description: `${activeProblem} 설명.`,
        examples: [{ input: '2 3', output: '5' }], hint: '두 수를 읽으세요.', ...(activeProblem === '다른 문제' ? { aiTutorGuidance: '한 단계씩 힌트를 제공하세요.' } : {}) },
      codeFiles: ['Main.java'],
      status: {
        providers: [{ id: 'claude-code-cli', label: 'Claude Code CLI', loggedIn: true,
          models: [['sonnet', 'Sonnet'], ['haiku', 'Haiku']], kind: 'cli' }],
        preferences: { provider: 'claude-code-cli', models: { 'claude-code-cli': 'sonnet' }, effort: 'high' },
        efforts: [['low', '낮음'], ['medium', '보통'], ['high', '높음']]
      }
    }; }
    if (channel === 'ai:tutor-remember') {
      if (preferenceGate) await preferenceGate;
      if (preferenceFailure) throw new Error('설정 저장 실패 테스트');
      pickerPreferences = { ...pickerPreferences, ...payload,
        models: { ...pickerPreferences.models, ...payload.models } };
      return {
        providers: [apiProviders[0], apiProviders[1], cli, apiProviders[2]],
        preferences: pickerPreferences,
        efforts: [['low', '낮음'], ['medium', '보통'], ['high', '높음']]
      };
    }
    if (channel === 'ai:tutor-ask') {
      assert.equal(flushed, true);
      if (answerGate) await answerGate;
      if (payload.question === '힌트를 받을 수 있을까요?') return { reply: '', notice: 'no-reply' };
      return { reply: '입력을 먼저 확인해 보세요.\n다음 줄은 그대로 보여요.\n\n- **변수**를 확인해요.\n- `add()`를 살펴봐요.', highlights: [focus], comments: comment ? [comment] : [], context: { used: 100, budget: 12000 } };
    }
    if (channel === 'ai:tutor-sessions') {
      if (historyGate) await historyGate;
      return [{ id: 'saved-chat', title: '저장한 질문', updatedAt: Date.now(), active: false }];
    }
    if (channel === 'ai:tutor-chat-open') {
      activeHistory = [
        { role: 'user', content: '이전 질문' },
        { role: 'assistant', content: '이전 답변', notice: 'answer-seeking' }
      ];
      return { id: payload.id, messages: activeHistory, context: { used: 40, budget: 12000 } };
    }
    if (channel === 'ai:tutor-reset') {
      activeHistory = [];
      return { context: { used: 1200, budget: 12000 } };
    }
    if (channel === 'ai:tutor-close') return true;
    throw new Error(channel);
  }, onAiTutorEvent: callback => {
    tutorEventListener = callback;
    return () => { if (tutorEventListener === callback) tutorEventListener = null; };
  } } };
  const { createAiTutor } = await import('../src/shared/ai-tutor.mjs');
  let openedBeforeConsent = false;
  const tutor = createAiTutor({
    beforeOpen: async () => { openedBeforeConsent = true; },
    beforeAsk: async () => { if (flushGate) await flushGate; flushed = true; },
    getActiveFile: () => 'Main.java',
    onFocusCode: (location, replay) => { focusCalls.push([location, replay]); return true; },
    onApplyComment: async (proposal, selection) => {
      commentCalls.push([proposal, selection]);
      return { focus: { ...selection, startLine: 2, endLine: 2 } };
    }
  });
  const titleActions = new Element('div');
  const ideBody = new Element('div');
  tutor.attach({ titleActions, body: ideBody });
  assert.equal(titleActions.children[0], tutor.launcher);
  assert.equal(tutor.launcher.disabled, true);

  tutor.setContext({ id: 'p1', title: '두 수의 합', aiHelp: true }, { workspaceId: 'w1', lessonTitle: '기초' });
  assert.equal(tutor.launcher.disabled, false);
  await tutor.open();
  const panel = ideBody.children[0];
  const consent = find(panel, node => node.className === 'aia-tutor-consent');
  assert.equal(panel.hidden, false);
  assert.equal(consent.hidden, false);
  assert.match(textOf(consent), /입력·선택한 답안도 AI에 전달됩니다.*질문과 답변은 학습 기록에 남습니다/);
  assert.equal(openedBeforeConsent, false);
  assert.equal(calls.length, 0);
  find(consent, node => node.className?.includes('is-secondary')).dispatchEvent(new Event('click'));
  assert.equal(panel.hidden, true);
  assert.equal(calls.length, 0);

  await tutor.open();
  assert.equal(consent.hidden, false);
  find(consent, node => node.className?.includes('is-primary')).dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(consent.hidden, true);
  assert.equal(openedBeforeConsent, true);
  assert.equal(ideBody.children[0].hidden, false);
  assert.ok(ideBody.children[0].className.includes('is-docked'));
  assert.deepEqual(calls.slice(0, 2).map(([channel]) => channel), ['ai:tutor-open', 'ai:tutor-info']);
  await tutor.toggle();
  await tutor.open();
  assert.equal(consent.hidden, true);
  assert.equal(panel.hidden, false);
  assert.equal(find(panel, node => node.className === 'aia-footnote'), null);
  assert.ok(find(panel, node => node.attributes['aria-label'] === '대화 목록'));
  assert.ok(find(panel, node => node.attributes['aria-label'] === '새 대화'));
  const composer = find(panel, node => typeof node.className === 'string' && node.className.includes('aia-composer'));
  const usageDetails = composer.children.at(-1);
  assert.equal(usageDetails.tag, 'details');
  assert.ok(!usageDetails.open);
  assert.equal(usageDetails.children.at(-1), find(composer, node => node.className === 'aia-context'));
  const problemContext = find(panel, node => node.className === 'aia-tutor-context');
  assert.equal(problemContext.tag, 'div');
  assert.equal(problemContext.children.length, 1);
  assert.match(textOf(problemContext), /^AI가 보고 있는 문제두 수의 합$/);
  const modelButton = find(panel, node => node.className === 'aia-chip');
  assert.ok(modelButton);
  assert.equal(modelButton.disabled, false);
  modelButton.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  const pickerMenu = find(panel, node => typeof node.className === 'string' && node.className.split(/\s+/).includes('aia-menu'));
  assert.equal(pickerMenu.hidden, false);
  assert.ok(calls.some(([channel]) => channel === 'ai:status'), '선택창을 열 때 최신 연결 상태를 가져온다');
  const serviceRows = pickerMenu.children[0].children.slice(1);
  assert.ok(serviceRows.every(row => find(row, node => node.className === 'ai-provider-icon')));
  assert.ok(find(modelButton, node => node.className === 'ai-provider-icon'));
  assert.deepEqual(serviceRows.map(row => find(row, node => node.className === 'aia-menu-label').textContent), ['Groq', 'Claude Code CLI', 'Google AI Studio', 'Mistral AI']);
  assert.match(textOf(serviceRows[0]), /GroqCloud API 키/);
  assert.doesNotMatch(textOf(serviceRows[0]), /연결 필요/);
  assert.match(textOf(serviceRows[3]), /Mistral API 키.*연결 필요/);
  assert.match(textOf(pickerMenu), /AI 서비스|모델|노력 레벨|높을수록 정확/);
  const alternateModel = find(pickerMenu, node => node.className === 'aia-menu-label' && node.textContent === 'Haiku');
  let releasePreference;
  preferenceGate = new Promise(resolve => { releasePreference = resolve; });
  alternateModel.parentElement.parentElement.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  const pendingSend = find(panel, node => node.className?.includes('aia-tutor-send'));
  const pendingQuestion = find(panel, node => node.className === 'aia-textarea');
  pendingQuestion.value = '모델 저장 중에는 전송하지 않아요';
  assert.equal(pendingSend.disabled, true);
  pendingSend.dispatchEvent(new Event('click'));
  assert.equal(calls.some(([channel]) => channel === 'ai:tutor-ask'), false);
  releasePreference(); preferenceGate = null;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pendingSend.disabled, false);
  assert.equal(pickerMenu.hidden, true, '성공한 모델 저장 후 선택창을 닫는다');
  pendingQuestion.value = '';
  assert.equal(calls.some(([channel, payload]) => channel === 'ai:tutor-remember' && payload.models?.['claude-code-cli'] === 'haiku'), true);
  modelButton.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  preferenceFailure = true;
  const failedModel = find(pickerMenu, node => node.className === 'aia-menu-label' && node.textContent === 'Sonnet');
  failedModel.parentElement.parentElement.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pickerMenu.hidden, false, '모델 저장 실패 시 팝업을 유지한다');
  assert.match(textOf(pickerMenu), /모델 설정을 저장하지 못했습니다.*설정 저장 실패 테스트/);
  assert.equal(find(pickerMenu, node => node.className === 'aia-menu-label' && node.textContent === 'Haiku').parentElement.parentElement.attributes['aria-checked'], 'true');
  assert.equal(pendingSend.disabled, false);
  preferenceFailure = false;
  const effort = find(pickerMenu, node => node.className === 'aia-effort-option' && node.attributes['aria-label'] === '보통');
  effort.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.some(([channel, payload]) => channel === 'ai:tutor-remember' && payload.effort === 'medium'), true);
  assert.equal(find(pickerMenu, node => node.className === 'aia-menu-save-error'), null, '다음 설정 저장이 성공하면 이전 오류를 지운다');

  const historyButton = find(panel, node => node.attributes['aria-label'] === '대화 목록');
  let releaseHistory;
  historyGate = new Promise(resolve => { releaseHistory = resolve; });
  historyButton.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  const historyPopup = find(panel, node => node.className === 'aia-sessions');
  assert.equal(historyPopup.hidden, false);
  assert.match(textOf(historyPopup), /대화 목록을 불러오는 중/);
  historyButton.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(historyPopup.hidden, true);
  releaseHistory(); historyGate = null;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(historyPopup.hidden, true, '닫은 목록을 늦은 응답이 다시 열지 않는다');
  historyButton.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  const historySearch = find(panel, node => node.className === 'aia-history-search');
  assert.ok(historySearch);
  historySearch.value = '없는 대화'; historySearch.dispatchEvent(new Event('input'));
  assert.match(textOf(panel), /검색 결과가 없습니다/);
  assert.equal(find(panel, node => node.className === 'aia-session'), null);
  historySearch.value = '저장한'; historySearch.dispatchEvent(new Event('input'));
  const savedChat = find(panel, node => node.className === 'aia-session');
  assert.ok(savedChat);
  savedChat.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(textOf(panel), /이전 질문|이전 답변/);
  const savedCallout = find(panel, node => typeof node.className === 'string' && node.className.includes('clio-callout'));
  assert.ok(savedCallout, '저장된 대화도 정답 요청 안내를 다시 표시한다');
  assert.equal(savedCallout.attributes.role, 'note');
  assert.match(textOf(savedCallout), /정답은 알려 드릴 수 없어요.*돌려서 묻는 것도 마찬가지예요/s);
  assert.equal(savedCallout.parentElement.children[0], savedCallout, '안내는 답변 위에 놓인다');
  const draftInput = find(panel, node => node.className === 'aia-textarea');
  draftInput.value = '새 대화에서도 유지할 미전송 질문';
  find(panel, node => node.attributes['aria-label'] === '새 대화').dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.some(([channel]) => channel === 'ai:tutor-reset'), true);
  assert.doesNotMatch(textOf(panel), /이전 질문|이전 답변/);
  assert.equal(draftInput.value, '새 대화에서도 유지할 미전송 질문');
  draftInput.value = '';
  draftInput.dispatchEvent(new Event('input'));
  assert.equal(find(panel, node => node.className === 'aia-context-label').textContent, '10%');

  const placement = find(panel, node => node.attributes['aria-label'] === 'Clio 팝업으로 띄우기');
  placement.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(panel.className.includes('is-floating'));
  assert.equal(panel.parentElement, body);
  panel.getBoundingClientRect = () => ({ left: 16, top: 40, width: 420, height: 600 });
  const header = find(panel, node => node.className === 'aia-header aia-tutor-header');
  const pointer = (type, values) => {
    const event = new Event(type);
    Object.assign(event, values);
    header.dispatchEvent(event);
  };
  pointer('pointerdown', { button: 0, pointerId: 1, clientX: 100, clientY: 80 });
  pointer('pointermove', { pointerId: 1, clientX: 140, clientY: 110 });
  pointer('pointerup', { pointerId: 1 });
  assert.equal(panel.style.left, '56px');
  assert.equal(panel.style.top, '70px');
  assert.deepEqual(JSON.parse(storage.get('classtime.aiTutor.position')), { x: 56, y: 70 });
  placement.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(panel.className.includes('is-docked'));
  assert.equal(panel.parentElement, ideBody);
  assert.ok(find(panel, node => node.className === 'aia-context'));

  const question = find(panel, node => node.className === 'aia-textarea');
  const toolMenu = find(panel, node => node.className === 'aia-mentions aia-tutor-tools');
  assert.ok(find(panel, node => node.attributes['aria-label'] === 'Clio Lens 스킬 선택'));
  assert.ok(find(panel, node => node.className === 'aia-jump'));
  question.value = '';
  find(panel, node => node.attributes['aria-label'] === 'Clio Lens 스킬 선택').dispatchEvent(new Event('click'));
  assert.equal(question.value, '@');
  question.dispatchEvent(new Event('input'));
  assert.equal(toolMenu.hidden, false);
  assert.match(textOf(toolMenu), /@주석.*@하이라이트.*@하이라이트\+메모/);
  assert.match(textOf(toolMenu), /@연결.*@집중.*@힌트.*@체크리스트.*@변수.*@오류추적.*@비교/);
  assert.doesNotMatch(textOf(toolMenu), /@진단|@흐름|@질문|@북마크|@구조|@개념|@이해도|@복습|@연습/);
  const noteRow = find(toolMenu, node => node.className === 'aia-mention-title' && node.textContent === '@하이라이트+메모');
  noteRow.parentElement.dispatchEvent(new Event('click'));
  assert.equal(question.value, '@하이라이트+메모 ');
  assert.equal(toolMenu.hidden, true);
  question.value = '@연';
  question.dispatchEvent(new Event('input'));
  const relationRow = find(toolMenu, node => node.className === 'aia-mention-title' && node.textContent === '@연결');
  assert.ok(relationRow);
  relationRow.parentElement.dispatchEvent(new Event('click'));
  assert.equal(question.value, '@연결 ');
  assert.equal(toolMenu.hidden, true);
  question.value = '@주';
  question.dispatchEvent(new Event('input'));
  assert.equal(toolMenu.children.length, 2);
  assert.equal(toolMenu.children[0].className, 'aia-lens-brand');
  assert.match(textOf(toolMenu.children[0]), /Clio Lens/);
  const escape = Object.assign(new Event('keydown'), { key: 'Escape' });
  question.dispatchEvent(escape);
  assert.equal(toolMenu.hidden, true);
  const codeSelection = { file: 'Main.java', start: 10, end: 23, firstLine: 2, lastLine: 2, preview: 'int count = 0;' };
  tutor.setCodeSelection(codeSelection);
  const selectionSummary = find(problemContext, node => node.className === 'aia-tutor-selection');
  assert.match(textOf(selectionSummary), /AI가 보고 있는 선택 코드Main\.java · 2줄int count = 0;/);
  question.value = '도와주세요';
  const beforeIme = calls.length;
  question.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter', keyCode: 229 }));
  assert.equal(calls.length, beforeIme, '한글 조합 확정은 질문을 전송하지 않는다');
  assert.equal(question.value, '도와주세요');
  const send = find(panel, node => typeof node.className === 'string' && node.className.includes('aia-tutor-send'));
  let releaseAnswer;
  answerGate = new Promise(resolve => { releaseAnswer = resolve; });
  send.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  const firstAsk = calls.find(([channel]) => channel === 'ai:tutor-ask');
  assert.ok(firstAsk);
  assert.match(firstAsk[1].requestId, /^tutor-/);
  assert.equal(firstAsk[1].activeFile, 'Main.java');
  assert.deepEqual(firstAsk[1].codeSelection, { file: 'Main.java', start: 10, end: 23, excluded: false });
  tutorEventListener({ requestId: 'stale-request', type: 'draft', text: '오래된 초안' });
  tutorEventListener({ requestId: firstAsk[1].requestId, type: 'status', text: '로컬 AI 모델을 불러오는 중…' });
  const activity = find(panel, node => node.className === 'aia-thinking');
  assert.match(textOf(activity), /로컬 AI 모델을 불러오는 중/);
  assert.ok(!activity.hidden);
  tutorEventListener({ requestId: firstAsk[1].requestId, type: 'status', text: '답변을 작성하고 있습니다…' });
  tutorEventListener({ requestId: firstAsk[1].requestId, type: 'draft', text: '실시간 초안입니다.' });
  tutorEventListener({ requestId: firstAsk[1].requestId, type: 'notice', notice: 'answer-seeking' });
  tutorEventListener({ requestId: firstAsk[1].requestId, type: 'notice', notice: 'answer-seeking' });
  tutorEventListener({ requestId: firstAsk[1].requestId, type: 'notice', notice: 'unknown' });
  assert.equal(panel.querySelectorAll('.clio-callout').length, 1, '답변을 기다리는 동안 바로 한 번만 표시한다');
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.match(textOf(panel), /실시간 초안입니다/);
  assert.doesNotMatch(textOf(panel), /오래된 초안/);
  assert.equal(activity.hidden, true, '첫 답변 조각이 표시되면 대기 표시를 숨긴다');
  tutorEventListener({ requestId: firstAsk[1].requestId, type: 'clear' });
  assert.doesNotMatch(textOf(panel), /실시간 초안입니다/);
  releaseAnswer();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  answerGate = null;
  assert.match(textOf(panel), /입력을 먼저 확인해 보세요/);
  const rendered = find(panel, node => node.className === 'aia-answer' && textOf(node).includes('다음 줄은 그대로 보여요.'));
  assert.equal(rendered.children[0].tag, 'p');
  assert.match(textOf(rendered.children[0]), /확인해 보세요\.\n다음 줄은/);
  assert.equal(rendered.children[1].tag, 'ul');
  assert.equal(find(rendered, node => node.tag === 'strong').children[0].textContent, '변수');
  assert.doesNotMatch(textOf(panel), /답변을 작성하고 있습니다/);
  assert.match(textOf(find(panel, node => node.className === 'aia-sr-status')), /클리오 AI 안내가 도착했습니다|클리오 AI 답변이 완료되었습니다/);
  assert.deepEqual(focusCalls, [[focus, false]]);
  const showCode = find(panel, node => node.textContent === `${focus.file} · ${focus.startLine}줄 보기`);
  assert.equal(showCode.parentElement.className, 'aia-turn-body');
  showCode.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(focusCalls, [[focus, false], [focus, true]]);

  let releaseFlush;
  flushGate = new Promise(resolve => { releaseFlush = resolve; });
  question.value = '이 질문은 보내지 않아요';
  send.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(send.attributes['aria-label'], '저장 중, 전송 취소');
  assert.match(textOf(panel), /현재 작업을 저장하고 있습니다/);
  send.dispatchEvent(new Event('click'));
  assert.equal(question.value, '이 질문은 보내지 않아요');
  assert.doesNotMatch(textOf(panel), /이 질문은 보내지 않아요|현재 작업을 저장하고 있습니다/);
  releaseFlush();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.filter(([channel]) => channel === 'ai:tutor-ask').length, 1);
  flushGate = null;
  // Cancelling a new question must not invalidate the preceding answer's code link.
  showCode.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(focusCalls, [[focus,false],[focus,true],[focus,true]]);

  const dismissSelection = find(selectionSummary, node => node.attributes['aria-label'] === '선택한 코드 제외');
  dismissSelection.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(find(problemContext, node => node.className === 'aia-tutor-selection'), null);
  comment = { location: focus, text: '입력을 먼저 확인해 보세요.' };
  question.value = '이 부분에 설명 주석을 남겨 줘';
  send.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(focusCalls.length, 4);
  assert.deepEqual(commentCalls, [[comment, null]]);
  assert.match(textOf(panel), /설명 주석 1개를 추가했어요/);
  const workLog = [...panel.querySelectorAll('.clio-worklog')].at(-1);
  assert.ok(workLog.className.includes('is-done'));
  assert.match(textOf(workLog), /Main\.java 1줄에 설명 주석 쓰기/);
  assert.equal(workLog.querySelectorAll('.clio-step').every(step => step.className.includes('is-done')), true);
  assert.deepEqual(calls.filter(([channel]) => channel === 'ai:tutor-ask')[1][1].codeSelection,
    { file: 'Main.java', start: 10, end: 23, excluded: true });
  tutor.setCodeSelection(null);
  tutor.setCodeSelection(codeSelection);
  assert.ok(find(problemContext, node => node.className === 'aia-tutor-selection'));
  assert.equal(find(panel, node => node.textContent === '주석 추가'), null);

  question.value = '힌트를 받을 수 있을까요?';
  send.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  const warning = [...panel.querySelectorAll('.clio-callout')].at(-1);
  assert.match(textOf(warning), /Clio가 답변을 만들지 못했어요/);
  assert.equal(warning.parentElement.querySelector('.aia-answer').hidden, true);

  question.value = '첫 문제의 미전송 질문';
  let releaseInfo;
  infoGate = new Promise(resolve => { releaseInfo = resolve; });
  tutor.setContext({ id: 'p2', title: '다른 문제', aiHelp: true }, { workspaceId: 'w1', lessonTitle: '기초' });
  assert.equal(question.value, '');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(historyButton.disabled, true, '새 문제 로딩 중 이전 대화 목록을 열지 않는다');
  const historyCalls = calls.filter(([channel]) => channel === 'ai:tutor-sessions').length;
  historyButton.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.filter(([channel]) => channel === 'ai:tutor-sessions').length, historyCalls);
  releaseInfo(); infoGate = null;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(historyButton.disabled, false);
  assert.match(textOf(problemContext), /AI가 보고 있는 문제다른 문제/);
  const guidance = find(problemContext, node => node.className === 'aia-tutor-guidance');
  assert.equal(guidance.tag, 'details');
  assert.equal(guidance.open, false);
  assert.match(textOf(guidance), /교사 AI 지도 지침한 단계씩 힌트를 제공하세요/);

  question.value = '두 번째 문제의 미전송 질문';
  tutor.setContext({ id: 'p1', title: '두 수의 합', aiHelp: true }, { workspaceId: 'w1', lessonTitle: '기초' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(question.value, '첫 문제의 미전송 질문');
  tutor.setContext({ id: 'p3', title: '미승인 문제', aiHelp: false }, { workspaceId: 'w1', lessonTitle: '기초' });
  assert.equal(tutor.launcher.disabled, true);
  assert.equal(find(problemContext, node => node.className === 'aia-tutor-guidance'), null);
  assert.equal(ideBody.children[0].hidden, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.at(-1)[0], 'ai:tutor-close');

  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 4, 23, 59) });
  async function reopenAs(studentId) {
    const next = createAiTutor();
    const body = new Element('div');
    next.attach({ titleActions: new Element('div'), body });
    next.setContext({ id: 'p1', aiHelp: true }, { workspaceId: 'w1', studentId });
    await next.open();
    const app = body.children[0];
    return { next, notice: find(app, node => node.className === 'aia-tutor-consent'), app };
  }
  const first = await reopenAs('student-a');
  const skipToday = find(first.notice, node => node.tag === 'input' && node.type === 'checkbox');
  assert.ok(skipToday);
  assert.match(textOf(first.notice), /오늘은 다시 표시하지 않기/);
  skipToday.checked = true;
  find(first.notice, node => node.className?.includes('is-secondary')).dispatchEvent(new Event('click'));
  first.next.detach();

  const consenting = await reopenAs('student-a');
  assert.equal(consenting.notice.hidden, false, '닫기만 하면 선택을 저장하지 않는다');
  find(consenting.notice, node => node.tag === 'input' && node.type === 'checkbox').checked = true;
  find(consenting.notice, node => node.className?.includes('is-primary')).dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  consenting.next.detach();

  const sameDay = await reopenAs('student-a');
  assert.equal(sameDay.notice.hidden, true);
  sameDay.next.detach();
  const otherStudent = await reopenAs('student-b');
  assert.equal(otherStudent.notice.hidden, false);
  otherStudent.next.detach();
  t.mock.timers.setTime(new Date(2026, 11, 5, 0, 1).getTime());
  const nextDay = await reopenAs('student-a');
  assert.equal(nextDay.notice.hidden, false);
  nextDay.next.detach();
});

test('study cards reveal hints only on demand and track checklist independently', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  const { createTutorStudyCard } = await import('../src/shared/ai-tutor.mjs');
  const items = [{note:'첫 단계',file:'Main.java'},{note:'숨은 두 번째',file:'Main.java'}];
  const visited = [];
  const visit = async focus => { visited.push(focus); return true; };
  const hints = createTutorStudyCard('hint', items, visit);
  const next = find(hints, node => node.tag === 'button');
  assert.doesNotMatch(textOf(hints), /첫 단계|숨은 두 번째/);
  next.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(textOf(hints), /첫 단계/);
  assert.doesNotMatch(textOf(hints), /숨은 두 번째/);
  assert.equal(visited.length, 1);
  next.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(textOf(hints), /숨은 두 번째/);
  assert.equal(next.disabled, true);
  assert.equal(visited.length, 2);
  const checklist = createTutorStudyCard('checklist', items, visit);
  const check = find(checklist, node => node.tag === 'input');
  check.checked = true; check.dispatchEvent(new Event('change')); check.dispatchEvent(new Event('change'));
  assert.match(textOf(checklist), /1\/2/);
  check.checked = false; check.dispatchEvent(new Event('change'));
  assert.match(textOf(checklist), /0\/2/);
  assert.equal(visited.length, 2);
});

test('study card progress restores without replaying editor actions',async t=>{
  const original=global.document, storage=Object.getOwnPropertyDescriptor(global,'localStorage');
  t.after(()=>{global.document=original; if(storage) Object.defineProperty(global,'localStorage',storage); else delete global.localStorage;});
  global.document={createElement:tag=>new Element(tag)};
  const store=new Map(); Object.defineProperty(global,'localStorage',{configurable:true,value:{getItem:key=>store.get(key),setItem:(key,value)=>store.set(key,value)}});
  const {createTutorStudyCard}=await import('../src/shared/ai-tutor.mjs');
  const items=[{groupId:'00000000-0000-4000-8000-000000000099',note:'첫 힌트'},{groupId:'00000000-0000-4000-8000-000000000099',note:'둘째 힌트'}];
  let visits=0;
  const visit=async()=>{visits++;return true;};
  const card=createTutorStudyCard('hint',items,visit);
  find(card,node=>node.tag==='button').dispatchEvent(new Event('click'));
  await new Promise(resolve=>setImmediate(resolve));
  const restored=createTutorStudyCard('hint',items,visit);
  assert.match(textOf(restored),/첫 힌트/);
  assert.doesNotMatch(textOf(restored),/둘째 힌트/);
  assert.equal(visits,1);
});

test('Clio display manager confirms bulk deletion and toggles only selected displays',async t=>{
  const original=global.document;
  t.after(()=>{global.document=original;});
  global.document={createElement:tag=>new Element(tag)};
  const {createTutorHintManager}=await import('../src/shared/ai-tutor.mjs');
  let items=[{id:1,file:'Main.java',startLine:2,endLine:2,kind:'note',note:'메모',hidden:false},{id:2,file:'Other.java',startLine:1,endLine:1,kind:'highlight',note:'',hidden:false}];
  const calls=[];
  const view=createTutorHintManager({getItems:()=>items,onClose:()=>{},onAction:async(action,id)=>{
    calls.push([action,id]);
    if(action==='hide')items=items.map(item=>item.id===id?{...item,hidden:true}:item);
    if(action==='clear')items=[];
    return true;
  }});
  const click=label=>find(view.element,node=>node.tag==='button'&&node.textContent===label).dispatchEvent(new Event('click'));
  click('숨기기');await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[['hide',1]]);
  assert.match(textOf(view.element),/숨김/);
  click('전체 삭제');assert.equal(calls.length,1);
  click('전체 삭제 확인');await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[['hide',1],['clear',undefined]]);
  assert.match(textOf(view.element),/코드 표시 0개/);
});

test('relation group preserves order and offers navigation across files',async t=>{
  const original=global.document;
  t.after(()=>{global.document=original;});
  global.document={createElement:tag=>new Element(tag)};
  const {createTutorRelationGroup}=await import('../src/shared/ai-tutor.mjs');
  const a=new Element('button'),b=new Element('button');a.textContent='A 보기';b.textContent='B 보기';
  let visits=0;b.addEventListener('click',()=>visits++);
  const card=createTutorRelationGroup([{focus:{file:'B.java',startLine:3,order:1,note:'사용'},show:b},{focus:{file:'A.java',startLine:1,order:0,note:'선언'},show:a}]);
  assert.match(textOf(card),/2개 위치 · 2개 파일/);
  assert.match(textOf(card),/1\. A\.java:1.*다른 파일.*2\. B\.java:3/);
  b.dispatchEvent(new Event('click'));assert.equal(visits,1);
});

test('comparison cards show deleted code without presenting adjacent anchor as replacement',async t=>{
  const original=global.document;t.after(()=>{global.document=original;});
  global.document={createElement:tag=>new Element(tag)};
  const {createTutorVisualCard}=await import('../src/shared/ai-tutor.mjs');
  const item={file:'Main.java',startLine:3,source:'neighbor()',before:'removed()',after:'',changeType:'delete',oldLine:3,newLine:3,note:'삭제 위치'};
  const visits=[];
  const card=createTutorVisualCard('compare',[item],async x=>{visits.push(x);return true;});
  assert.match(textOf(card),/removed\(\).*삭제됨/);
  assert.doesNotMatch(textOf(card),/neighbor\(\)/);
  find(card,x=>x.textContent==='인접 코드 보기').dispatchEvent(new Event('click'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(visits,[item]);
});

test('skill hover preview covers the ten registered skills and clamps to the viewport',async()=>{
  const {SKILL_PREVIEW_IDS,skillPreviewPosition}=await import('../src/shared/clio-skill-preview.mjs');
  const {TOOL_MENTIONS}=require('../core/ai/tutor-tools.cjs');
  assert.deepEqual([...SKILL_PREVIEW_IDS].sort(),TOOL_MENTIONS.map(tool=>tool.id).sort());
  const menu={left:500,right:700,top:200,bottom:420},row={top:280};
  assert.deepEqual(skillPreviewPosition(menu,row,{width:300,height:200},{width:1000,height:600}),{left:190,top:280});
  const small=skillPreviewPosition({left:15,right:240,top:300,bottom:490},row,{width:230,height:250},{width:260,height:500});
  assert.ok(small.left>=8&&small.left+230<=252&&small.top>=8&&small.top+250<=492);
});
test('preview flight and timeline preserve endpoints even across dropped frames',async()=>{
  const {previewFlight,createPreviewTimeline}=await import('../src/shared/clio-skill-preview.mjs');
  const a={x:10,y:20},b={x:120,y:60},c={x:50,y:95};
  assert.deepEqual(previewFlight(a,b,0),a);
  assert.deepEqual(previewFlight(a,b,1),b);
  let starts=[];
  const timeline=createPreviewTimeline([
    {duration:100,draw:(p,from)=>{if(p===0)starts.push(from);return previewFlight(from,b,p);}},
    {duration:100,draw:(p,from)=>{if(p===0)starts.push(from);return previewFlight(from,c,p);}}
  ],a);
  assert.deepEqual(timeline.tick(0).point,a);
  assert.deepEqual(timeline.tick(500).point,b);
  assert.deepEqual(timeline.tick(501).point,b);
  assert.deepEqual(timeline.tick(601),{point:c,done:true});
  assert.deepEqual(starts,[a,b]);
});
test('reduced-motion hover mounts an isolated example and removes it on leave',async t=>{
  const original={document:global.document,matchMedia:global.matchMedia};
  t.after(()=>{global.document=original.document;global.matchMedia=original.matchMedia;});
  const body=new Element('body'),menu=new Element('div'),row=new Element('button');
  menu.append(row);body.append(menu);
  global.document={body,createElement:tag=>new Element(tag),createElementNS:(_,tag)=>new Element(tag)};
  global.matchMedia=()=>({matches:true});
  const {createSkillHoverPreview}=await import('../src/shared/clio-skill-preview.mjs');
  const preview=createSkillHoverPreview({menu});
  preview.show({id:'comment',token:'@주석'},row);
  const popup=find(body,n=>n.className==='clio-skill-preview');
  assert.ok(popup);
  assert.match(textOf(popup),/현재 값을 합계에 더합니다/);
  assert.equal(popup.attributes['aria-hidden'],'true');
  assert.equal(popup.inert,true);
  preview.leave(row);
  assert.equal(find(body,n=>n.className==='clio-skill-preview'),null);
});
test('static preview state uses the real study and variable card renderers',async t=>{
  const original=global.document;t.after(()=>{global.document=original;});
  global.document={createElement:tag=>new Element(tag)};
  const {createTutorStudyCard,createTutorVisualCard}=await import('../src/shared/ai-tutor.mjs');
  const items=[{note:'첫 번째',source:'int a=1;',values:{a:1},file:'Main.java',startLine:1},{note:'두 번째',source:'a++;',values:{a:2},file:'Main.java',startLine:2}];
  const hint=createTutorStudyCard('hint',items,async()=>true,{previewComplete:true});
  assert.match(textOf(hint),/2\/2/);
  assert.match(textOf(hint),/두 번째/);
  const trace=createTutorVisualCard('trace',items,async()=>true,{previewComplete:true});
  assert.match(textOf(trace),/1 → 2/);
});

test('note outline cursor follows the exact rectangular perimeter',async()=>{
  const {previewRectanglePoint}=await import('../src/shared/clio-skill-preview.mjs');
  const rect={x:20,y:30,width:100,height:50};
  assert.deepEqual(previewRectanglePoint(rect,0),{x:20,y:30});
  assert.deepEqual(previewRectanglePoint(rect,1/3),{x:120,y:30});
  assert.deepEqual(previewRectanglePoint(rect,.5),{x:120,y:80});
  assert.deepEqual(previewRectanglePoint(rect,1),{x:20,y:30});
});

test('skill preview student clicks use an independent neutral pointer before Clio highlights code',async t=>{
  const original={document:global.document,matchMedia:global.matchMedia,requestAnimationFrame:global.requestAnimationFrame,cancelAnimationFrame:global.cancelAnimationFrame};
  t.after(()=>Object.assign(global,original));
  const body=new Element('body'),menu=new Element('div'),row=new Element('button');menu.append(row);body.append(menu);
  global.document={body,createElement:tag=>new Element(tag),createElementNS:(_,tag)=>new Element(tag)};
  global.matchMedia=()=>({matches:false});
  let frame,clicks=0;
  global.requestAnimationFrame=fn=>{frame=fn;return 1;};
  global.cancelAnimationFrame=()=>{frame=null;};
  const {createSkillHoverPreview}=await import('../src/shared/clio-skill-preview.mjs');
  const preview=createSkillHoverPreview({menu,factories:{study:(_kind,_items,_visit,options)=>{
    const card=new Element('div'),next=new Element('button');next.textContent='첫 번째 힌트 보기';
    next.addEventListener('click',()=>{if(!options?.previewComplete)clicks++;next.textContent='다음 힌트 보기';});card.append(next);return card;
  }}});
  preview.show({id:'hint',token:'@힌트'},row);
  const scene=find(body,n=>n.classList?.contains('clio-preview-scene'));
  const ai=find(scene,n=>n.classList?.contains('clio-preview-cursor'));
  const student=find(scene,n=>n.classList?.contains('clio-preview-student-cursor'));
  assert.ok(ai&&student);assert.equal(student.hidden,true);
  frame(0);const aiStart=ai.style.transform;
  assert.equal(student.hidden,false);assert.equal(scene.classList.contains('is-preview-student-action'),true);
  frame(460);assert.equal(ai.style.transform,aiStart);
  frame(461);frame(631);assert.equal(clicks,1);assert.equal(ai.style.transform,aiStart);
  frame(632);frame(812);assert.equal(student.hidden,false,'the student pointer stays visible while Clio takes its turn');
  assert.equal(student.style.opacity,'1');
  assert.equal(scene.classList.contains('is-preview-student-action'),false);
  assert.notEqual(ai.style.opacity,'0','Clio stays visible during the student turn');
  frame(813);frame(913);frame(914);frame(1354);
  assert.notEqual(ai.style.transform,aiStart);
  preview.leave(row);assert.equal(frame,null);
});

test('cursor body language leans into travel, settles at rest and restarts after a gap',async()=>{
  const {cursorMotion,createCursorBodyLanguage}=await import('../src/shared/clio-drawing-geometry.mjs');
  assert.deepEqual(cursorMotion(null,{x:1,y:1}),{tilt:0,heading:0,speed:0});
  const right=cursorMotion({x:0,y:0},{x:40,y:0},16);
  assert.ok(right.tilt>0&&right.tilt<=14);assert.equal(right.heading,0);assert.ok(right.speed>0&&right.speed<=1);
  assert.ok(cursorMotion({x:40,y:0},{x:0,y:0},16).tilt<0);
  const props={};const element={style:{setProperty:(k,v)=>{props[k]=v;}}};
  const body=createCursorBodyLanguage(element);
  body.update({x:0,y:0},0);assert.equal(props['--clio-speed'],'0.000');
  body.update({x:30,y:0},16);body.update({x:60,y:0},32);
  assert.ok(body.state.speed>0&&body.state.tilt>0);
  const before=body.state.speed;body.update({x:400,y:400},1000);
  assert.equal(body.state.speed,before,'a long pause is a new flight, not a teleport');
  body.settle();assert.deepEqual(body.state,{tilt:0,speed:0,heading:0});assert.equal(props['--clio-tilt'],'0.00deg');
});
test('preview timeline reports overall playback progress',async()=>{
  const {createPreviewTimeline}=await import('../src/shared/clio-skill-preview.mjs');
  const timeline=createPreviewTimeline([{duration:100,draw:(_p,from)=>from},{duration:300,draw:(_p,from)=>from}],{x:0,y:0});
  assert.equal(timeline.progress,0);
  timeline.tick(0);timeline.tick(50);assert.equal(timeline.progress,50/400);
  timeline.tick(100);assert.equal(timeline.progress,100/400);
  timeline.tick(101);timeline.tick(251);assert.equal(timeline.progress,250/400);
  timeline.tick(1000);assert.equal(timeline.progress,1);
});
