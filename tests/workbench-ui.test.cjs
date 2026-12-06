'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
class Element extends EventTarget {
  constructor(tag) {
    super(); this.tag = tag; this.children = []; this.attributes = {}; this.dataset = {}; this.style = {}; this.textContent = '';
    const classes = new Set();
    this.classList = { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
      toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) };
  }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  replaceChildren(...nodes) { for(const node of this.children)node.parentElement=null;this.children=[];this.append(...nodes); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  removeAttribute(key) { delete this.attributes[key]; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
  all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all(predicate))]; }
}
function dom(t) {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const store = new Map(), events = new Map();
  global.window = { classTime: {}, addEventListener: (name, fn) => events.set(fn, name), removeEventListener: (name, fn) => events.delete(fn),
    dispatchEvent(event) { for (const [fn, name] of [...events]) if (name === event.type) fn(event); return true; } };
  global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), body: new Element('body') };
  global.localStorage = { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) };
  global.classtimeSettingsScope = 'student-A';
  return { store, events };
}

test('Markdown은 중첩 목록·강조·표·인용·코드를 표시하고 HTML·위험 URL·이미지 요청은 실행하지 않는다', async t => {
  dom(t);
  const { renderMarkdown } = await import('../src/shared/markdown.mjs');
  const host = new Element('div');
  renderMarkdown(host, '# 제목\n\n**강조**와 *기울임*, ~~취소~~, `a < b` & 값\n\n> 인용\n\n3. 항목\n   - 하위\n\n| 이름 | 값 |\n| --- | --- |\n| x | 1 |\n\n```java\n<script>alert(1)</script>\n```\n\n<script>alert(2)</script>\n\n[위험](javascript:alert%281%29) [자료](https://example.com)\n\n![원격](https://example.com/image.png)');
  const tags = host.all(() => true).map(node => node.tag);
  for (const tag of ['h1', 'strong', 'em', 'del', 'code', 'blockquote', 'ol', 'ul', 'table', 'th', 'td']) assert.ok(tags.includes(tag), tag);
  assert.equal(tags.includes('script'), false); assert.equal(tags.includes('img'), false);
  const links = host.all(node => node.tag === 'a'); assert.equal(links.length, 1); assert.equal(links[0].attributes.href, 'https://example.com');
  assert.ok(host.all(node => node.textContent.includes('<script>')).length);
  assert.equal(host.all(node => node.className === 'markdown-token-keyword').some(node => node.textContent === 'alert'), false);
  assert.ok(host.all(node => node.className === 'markdown-code-language').some(node => node.textContent === 'java'));
  assert.ok(host.all(node => node.className === 'markdown-code-copy').some(node => node.attributes['aria-label'] === '코드 블록 전체 복사'));
  renderMarkdown(host, '새 설명'); assert.equal(host.all(node => node.tag === 'table').length, 0);
});

test('Markdown 코드 블록은 언어에 맞춰 토큰을 강조하고 전체 원문을 복사한다', async t => {
  dom(t);
  let copied = '';
  global.document.getElementById = () => null;
  global.window.classTime.invoke = async (channel, text) => {
    assert.equal(channel, 'clipboard:write-text');
    copied = text;
  };
  const { renderMarkdown } = await import('../src/shared/markdown.mjs');
  const host = new Element('div');
  const source = 'public class Main {\n  // greeting\n  String name = "Clio";\n  int count = 2;\n}';
  renderMarkdown(host, `\`\`\`java\n${source}\n\`\`\``);
  const nodes = host.all(() => true);
  for (const [style, text] of [
    ['markdown-token-keyword', 'public'],
    ['markdown-token-comment', '// greeting'],
    ['markdown-token-string', '"Clio"'],
    ['markdown-token-number', '2']
  ]) assert.ok(nodes.some(node => node.className === style && node.textContent === text), `${style}: ${text}`);
  const code = nodes.find(node => node.tag === 'code');
  assert.equal(code.children.map(node => node.textContent).join(''), source);
  const copy = nodes.find(node => node.className === 'markdown-code-copy');
  copy.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(copied, source);
  assert.equal(copy.textContent, '복사됨');
});

test('Clio 창을 위로 끌어도 앱 상단 막대 영역을 가리지 않는다', async t => {
  dom(t);
  const { clampAssistantRect } = await import('../src/shared/ai-assistant.mjs');
  const placed = clampAssistantRect({ x: 100, y: -30, w: 420, h: 640 }, 1280, 900);
  assert.equal(placed.y, 44);
});

test('Clio는 선택 직후 메모를 그리고 입력까지 끝나면 1초 뒤 돌아간다', async t => {
  dom(t);
  Object.assign(window, { innerWidth: 800, innerHeight: 500 });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { showTutorSelection,createTypingSequence,typingDuration } = await import('../src/shared/tutor-selection.mjs');
  const originalFrame = globalThis.requestAnimationFrame, originalCancel = globalThis.cancelAnimationFrame;
  t.after(() => Object.assign(globalThis, { requestAnimationFrame: originalFrame, cancelAnimationFrame: originalCancel }));
  const originalObserver = globalThis.ResizeObserver;
  t.after(() => { globalThis.ResizeObserver = originalObserver; });
  let resize, savedSize;
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe() {}
    disconnect() {}
  };
  let frame, edited, hover;
  const decorations = [];
  globalThis.requestAnimationFrame = callback => { frame = callback; return 1; };
  globalThis.cancelAnimationFrame = () => { frame = null; };
  const at = column => ({ lineNumber: 1, column });
  const range = { startLineNumber: 1, endLineNumber: 1, getStartPosition: () => at(2), getEndPosition: () => at(12) };
  const disposable = { dispose() {} };
  const model = { getOffsetAt: p => p.column - 1, getPositionAt: offset => at(offset + 1),
    onDidChangeContent(fn) { edited = fn; return disposable; } };
  const editor = {
    createDecorationsCollection: () => ({ set: ranges => decorations.push(ranges[0].range), clear: () => decorations.push(null) }),
    revealRangeInCenterIfOutsideViewport() {},
    getDomNode: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }) }),
    getScrolledVisiblePosition: p => ({ top: 10, left: p.column * 8, height: 20 }),
    onMouseMove(fn) { hover = fn; return disposable; },
    onDidScrollChange: () => disposable, onDidLayoutChange: () => disposable
  };
  const monaco = { Range: { fromPositions: (start, end) => ({ start, end }) },
    editor: { ScrollType: { Immediate: 1 } } };
  const clear = showTutorSelection(editor, monaco, model, range, () => ({ x: 100, y: 50 }), null, '메모예요.',
    undefined, undefined, { onNoteResize: size => { savedSize = size; } });
  const cursor = document.body.children[0];
  assert.equal(cursor.children[0].tag, 'svg');
  assert.equal(cursor.children[1].textContent, '클리오 AI');
  assert.equal(cursor.style.transform, 'translate3d(100px, 50px, 0)');
  assert.equal(document.body.classList.contains('clio-cursor-moving'), true);
  frame(0);
  frame(220);
  assert.notEqual(cursor.style.transform, 'translate3d(100px, 50px, 0)');
  assert.equal(decorations.length, 0);
  frame(600);
  frame(620);
  frame(885);
  assert.deepEqual(decorations.at(-1), { start: at(2), end: at(7) });
  frame(1200);
  assert.deepEqual(decorations.at(-1), { start: at(2), end: at(12) });
  edited({ changes: [{ rangeOffset: 14, rangeLength: 0, text: 'x' }] });
  assert.ok(decorations.at(-1));
  const note = document.body.children.find(node => node.className === 'clio-code-note');
  assert.ok(note.classList.contains('is-drawing'));
  Object.assign(note, { offsetWidth: 236, offsetHeight: 96, getBoundingClientRect: () => ({ left: 40, top: 37 }) });
  const outline=document.body.children.find(node=>node.attributes.class==='clio-note-outline');
  const connector=document.body.children.find(node=>node.className==='clio-code-note-line');
  // Use the actual CSS position assigned by the renderer, not a guessed rectangle.
  const x=parseFloat(note.style.left),y=parseFloat(note.style.top);
  frame(1216);frame(1616);
  assert.equal(cursor.style.transform,'translate3d('+x+'px, '+y+'px, 0)');
  frame(1620);frame(1945);
  assert.equal(cursor.style.transform,'translate3d('+(x+236)+'px, '+(y+96)+'px, 0)');
  assert.equal(outline.style.display,'');
  frame(2270);
  assert.equal(note.classList.contains('is-drawing'),false);
  assert.equal(outline.style.display,'none');
  frame(2271);frame(2571);
  assert.equal(connector.hidden,true);
  frame(2572);frame(2782);
  assert.equal(connector.hidden,false);
  const half=parseFloat(connector.style.width);
  frame(2992);
  assert.ok(parseFloat(connector.style.width)>half);
  frame(2993);frame(3293);
  const duration=typingDuration(createTypingSequence('메모예요.'),'note');
  frame(3294);frame(3294+duration*.5);
  assert.ok(note.children[1].children[0].textContent.length>0);
  frame(3294+duration);
  assert.equal(note.children[1].children[0].textContent,'메모예요.');
  const lastFrame = frame;
  t.mock.timers.tick(999);
  assert.equal(frame, lastFrame);
  assert.equal(document.body.children.includes(cursor), true);
  t.mock.timers.tick(1);
  assert.notEqual(frame, lastFrame);
  frame(3294+duration+1);
  frame(3294+duration+461);
  assert.equal(cursor.style.transform, 'translate3d(100px, 50px, 0)');
  assert.equal(document.body.children.includes(cursor), false);
  assert.equal(document.body.classList.contains('clio-cursor-moving'), false);
  assert.ok(decorations.at(-1));
  const header = note.children[0];
  assert.equal(header.textContent, '');
  assert.equal(header.children[0].children[0].tag, 'svg');
  const pointer = (name, clientX, clientY) => Object.assign(new Event(name), { clientX, clientY, pointerId: 1, button: 0 });
  header.setPointerCapture = () => {};
  assert.equal(connector.hidden, false);
  header.dispatchEvent(pointer('pointerdown', 45, 42));
  header.dispatchEvent(pointer('pointermove', 105, 102));
  header.dispatchEvent(pointer('pointerup', 105, 102));
  assert.equal(note.style.left, '100px');
  assert.equal(connector.hidden, false);
  assert.equal(connector.style.left, '96px');
  assert.equal(connector.style.top, '30px');
  assert.equal(parseFloat(connector.style.width), Math.hypot(4, 67));
  Object.assign(note.style, { width: '300px', height: '112px' });
  Object.assign(note, { offsetWidth: 300, offsetHeight: 112 });
  resize();
  assert.deepEqual(savedSize, { width: 300, height: 112 });
  header.children[0].dispatchEvent(new Event('click'));
  assert.equal(document.body.children.includes(note), false);
  assert.equal(document.body.children.includes(outline),false);
  assert.equal(document.body.children.includes(connector),false);
  const dismiss = document.body.children.find(node => node.className === 'clio-clear-selection');
  assert.equal(dismiss.children[0].tag, 'svg');
  assert.equal(dismiss.hidden, true);
  hover({ target: { position: at(4) } });
  assert.equal(dismiss.hidden, false);
  dismiss.dispatchEvent(new Event('click'));
  assert.equal(decorations.at(-1), null);
  clear();
});

test('Clio 작업 묶음은 한 커서로 이어지고 마지막에만 1초 뒤 복귀한다', async t => {
  dom(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { createTutorWorkBatch, showTutorSelection } = await import('../src/shared/tutor-selection.mjs');
  const oldFrame = globalThis.requestAnimationFrame, oldCancel = globalThis.cancelAnimationFrame;
  t.after(() => Object.assign(globalThis, { requestAnimationFrame: oldFrame, cancelAnimationFrame: oldCancel }));
  let frame;
  globalThis.requestAnimationFrame = fn => { frame = fn; return 1; };
  globalThis.cancelAnimationFrame = () => { frame = null; };
  const advance = now => { const fn = frame; frame = null; fn(now); };
  const disposable = { dispose() {} };
  const at = column => ({ lineNumber: 1, column });
  const model = { getOffsetAt: p => p.column - 1, getPositionAt: offset => at(offset + 1),
    onDidChangeContent: () => disposable };
  const editor = {
    createDecorationsCollection: () => ({ set() {}, clear() {} }),
    revealRangeInCenterIfOutsideViewport() {},
    getDomNode: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }) }),
    getScrolledVisiblePosition: p => ({ top: 10, left: p.column * 8, height: 20 }),
    onDidScrollChange: () => disposable, onDidLayoutChange: () => disposable
  };
  const monaco = { Range: { fromPositions: () => ({}) }, editor: { ScrollType: { Immediate: 1 } } };
  const origin = () => ({ x: 400, y: 60 });
  const batch = createTutorWorkBatch(origin);
  let completed = 0;
  const select = (start, end) => showTutorSelection(editor, monaco, model, {
    startLineNumber: 1, endLineNumber: 1, getStartPosition: () => at(start), getEndPosition: () => at(end)
  }, origin, null, '', undefined, () => { completed++; }, { batch });
  const clearFirst = select(2, 12);
  advance(0); advance(700); advance(701); advance(1350);
  assert.equal(completed, 1);
  t.mock.timers.tick(1000);
  assert.equal(frame, null);
  const cursor = batch.motion.cursor, previous = cursor.style.transform;
  const clearSecond = select(14, 24);
  assert.equal(cursor.style.transform, previous);
  advance(1400); advance(2100); advance(2101); advance(2800);
  assert.equal(completed, 2);
  const done = batch.finish();
  t.mock.timers.tick(999);
  assert.equal(frame, null);
  t.mock.timers.tick(1);
  advance(2801); advance(3261);
  await done;
  assert.equal(document.body.children.includes(cursor), false);
  clearFirst(); clearSecond();
});

test('Clio는 중복 및 겹친 하이라이트만 합치고 떨어진 범위는 따로 표시한다', async t => {
  dom(t);
  const { showTutorSelection } = await import('../src/shared/tutor-selection.mjs');
  const at = column => ({ lineNumber: 1, column });
  const disposable = { dispose() {} };
  const model = { getOffsetAt: p => p.column - 1, getPositionAt: offset => at(offset + 1), onDidChangeContent: () => disposable };
  let drawn = [];
  const editor = {
    getModel: () => model,
    createDecorationsCollection: () => ({ set: ranges => { drawn = ranges.map(({ range }) => range); }, clear: () => { drawn = []; } }),
    onDidScrollChange: () => disposable, onDidLayoutChange: () => disposable
  };
  const monaco = { Range: { fromPositions: (start, end) => [start.column, end.column] }, editor: {} };
  const select = (start, end) => showTutorSelection(editor, monaco, model, {
    getStartPosition: () => at(start), getEndPosition: () => at(end)
  }, null, null, '', undefined, undefined, { restore: true });
  const clear = [select(2, 9), select(2, 9), select(6, 14), select(20, 25)];
  assert.deepEqual(drawn, [[2, 14], [20, 25]]);
  const close = document.body.children.find(node => node.className === 'clio-clear-selection');
  close.dispatchEvent(new Event('click'));
  assert.deepEqual(drawn, [[6, 14], [20, 25]]);
  for (const remove of clear) remove();
  assert.deepEqual(drawn, []);
});

test('Clio 주석은 이동 뒤에 자모를 조합하고 마지막 키 입력 뒤에만 확정된다', async t => {
  dom(t);
  const { showTutorComment, createTypingSequence, typingDuration } = await import('../src/shared/tutor-selection.mjs');
  const originalFrame = globalThis.requestAnimationFrame, originalCancel = globalThis.cancelAnimationFrame;
  t.after(() => Object.assign(globalThis, { requestAnimationFrame: originalFrame, cancelAnimationFrame: originalCancel }));
  let frame, preview, completed = 0;
  globalThis.requestAnimationFrame = callback => { frame = callback; return 1; };
  globalThis.cancelAnimationFrame = () => { frame = null; };
  const editor = {
    applyFontInfo() {}, revealRangeInCenterIfOutsideViewport() {},
    changeViewZones(fn) {
      fn({ addZone(zone) {
        preview = zone.domNode.children[0];
        preview.getBoundingClientRect = () => ({ right: 100 + preview.textContent.length * 8, top: 120, height: 20 });
        return 'preview';
      }, removeZone() { preview = null; } });
    }
  };
  const monaco = { editor: { ScrollType: { Immediate: 1 } } };
  const line = '// 입력값을 확인하세요.';
  const play = () => showTutorComment(editor, monaco, { startLineNumber: 2 }, line, () => ({ x: 10, y: 20 }), () => completed++);
  play();
  frame(0); frame(470);
  assert.equal(preview.textContent, '');
  const sequence = createTypingSequence(line), duration = typingDuration(sequence, 'comment');
  frame(471);
  const firstJamo = sequence.keys.indexOf('ㅇ');
  const atJamo = (sequence.schedule[firstJamo]+sequence.schedule[firstJamo+1])/2;
  frame(471 + duration * atJamo);
  assert.equal(preview.textContent, '// ㅇ');
  frame(471 + duration * .8);
  assert.ok(preview.textContent.length > 0 && preview.textContent !== line);
  assert.equal(completed, 0);
  assert.equal(document.body.classList.contains('clio-cursor-moving'), true);
  frame(471 + duration - 1);
  assert.equal(completed, 0);
  assert.notEqual(preview, null);
  frame(471 + duration + 1);
  assert.equal(preview, null);
  assert.equal(completed, 1);
  assert.equal(document.body.classList.contains('clio-cursor-moving'), false);
  const cancel = play();
  cancel();
  assert.equal(completed, 1);
  assert.equal(frame, null);
  assert.equal(document.body.classList.contains('clio-cursor-moving'), false);
});

test('Clio 타이핑은 사람처럼 리듬이 있지만 정해진 시간 안에 모두 입력되고 문장부호 뒤에서 쉰다', async () => {
  const { typingSchedule, typedCount } = await import('../src/shared/tutor-selection.mjs');
  const characters = Array.from('// 값을 확인. 다음 줄');
  const schedule = typingSchedule(characters);
  assert.equal(schedule.length, characters.length);
  assert.equal(schedule.at(-1), 1);
  for (let index = 1; index < schedule.length; index++) assert.ok(schedule[index] > schedule[index - 1]);
  const gaps = schedule.map((value, index) => value - (schedule[index - 1] || 0));
  const afterPeriod = characters.indexOf('.') + 1;
  assert.ok(gaps[afterPeriod] > Math.max(...gaps.filter((_, index) => index !== afterPeriod)) * 0.9);
  assert.equal(typedCount(schedule, 0), 0);
  assert.equal(typedCount(schedule, 1), characters.length);
  assert.equal(typedCount([], 0.5), 0);
});

test('Clio 커서는 지금 하는 일을 말풍선으로 보여 주고 클릭할 때 물결이 퍼진다', async t => {
  dom(t);
  const { showTutorComment, createTypingSequence, typingDuration } = await import('../src/shared/tutor-selection.mjs');
  const originalFrame = globalThis.requestAnimationFrame, originalCancel = globalThis.cancelAnimationFrame;
  t.after(() => Object.assign(globalThis, { requestAnimationFrame: originalFrame, cancelAnimationFrame: originalCancel }));
  let frame, scan = [];
  globalThis.requestAnimationFrame = callback => { frame = callback; return 1; };
  globalThis.cancelAnimationFrame = () => { frame = null; };
  const editor = {
    applyFontInfo() {}, revealRangeInCenterIfOutsideViewport() {},
    getModel: () => ({ getLineContent: () => '    total += value;' }),
    getDomNode: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }) }),
    getScrolledVisiblePosition: p => ({ top: 40, left: p.column * 8, height: 20 }),
    createDecorationsCollection: () => ({ set: items => { scan = items; }, clear: () => { scan = []; } }),
    changeViewZones(fn) {
      fn({ addZone(zone) {
        const text = zone.domNode.children[0];
        text.getBoundingClientRect = () => ({ right: 40 + text.textContent.length * 8, top: 20, height: 20 });
        return 'zone';
      }, removeZone() {} });
    }
  };
  const monaco = { Range: class { constructor(...args) { this.args = args; } }, editor: { ScrollType: { Immediate: 1 } } };
  let completed = 0;
  showTutorComment(editor, monaco, { startLineNumber: 3 }, '// 합계를 더해요', () => ({ x: 10, y: 20 }), () => completed++);
  const cursor = document.body.children[0], status = cursor.children[2];
  assert.equal(cursor.children[1].textContent, '클리오 AI');
  assert.equal(status.textContent, '살펴볼 코드 찾는 중');
  frame(0); frame(470);
  assert.equal(status.textContent, '코드 읽는 중');
  assert.equal(scan[0].options.className, 'clio-scan-line');
  frame(471); frame(1400);
  frame(1401); frame(1800);
  assert.equal(status.textContent, '설명 주석 쓰는 중');
  assert.deepEqual(scan, []);
  assert.ok(document.body.children.some(node => node.className === 'clio-click-ripple'));
  frame(1801);
  frame(1801 + typingDuration(createTypingSequence('// 합계를 더해요'), 'comment') + 1);
  assert.equal(completed, 1);
  assert.equal(status.hidden, true);
});

test('Java 파일명 경고는 공개 최상위 선언만 검사하고 주석·문자열·중첩 선언은 무시한다', async () => {
  const { javaFileWarnings } = await import('../src/shared/java-source.mjs');
  for (const type of ['class', 'interface', 'enum', 'record', '@interface']) {
    const warnings = javaFileWarnings({ path: 'pkg/Main.java', content: `// public class Fake {}\npublic ${type} Helper {}` });
    assert.equal(warnings.length, 1, type); assert.equal(warnings[0].lineNumber, 2); assert.match(warnings[0].message, /Helper.java/);
  }
  assert.deepEqual(javaFileWarnings({ path: 'Main.java', content: '/* public class Fake {} */ public class Main { String s = "public class Fake {}"; public class Nested {} }' }), []);
  assert.deepEqual(javaFileWarnings({ path: 'Main.java', content: 'public @Info(Main.class) class Main {}' }), []);
  assert.deepEqual(javaFileWarnings({ path: '한글.java', content: 'public class 한글 {}' }), []);
  assert.deepEqual(javaFileWarnings({ path: 'Main.java', content: 'class Helper {}' }), []);
});

test('편집 위치는 프로필별로 분리하고 손상 데이터·삭제된 파일은 무시한다', async t => {
  const { store } = dom(t);
  const { editorStateKey, readEditorState, writeEditorState } = await import('../src/shared/editor-state.mjs');
  const key = editorStateKey('w', 'p');
  writeEditorState(key, { selectedFileId: 'gone', files: { f: { lineNumber: -1, column: 1, scrollTop: 0, scrollLeft: 0 }, gone: {} } });
  assert.deepEqual(readEditorState(key, [{ id: 'f' }]), { selectedFileId: null, files: {} });
  store.set(key, '{broken'); assert.deepEqual(readEditorState(key, []), { selectedFileId: null, files: {} });
  global.classtimeSettingsScope = 'student-B'; assert.notEqual(editorStateKey('w', 'p'), key);
  assert.notEqual(editorStateKey('w', 'q'), editorStateKey('w', 'p'));
  assert.notEqual(editorStateKey('other', 'p'), editorStateKey('w', 'p'));
  assert.doesNotThrow(() => writeEditorState(key, {}, { setItem() { throw new Error('quota'); } }));
});

function monacoStub() {
  const dispose = () => ({ dispose() {} }), markers = [];
  const monaco = { markers, KeyMod: { CtrlCmd: 1, Shift: 2, Alt: 4 }, KeyCode: new Proxy({}, { get: () => 1 }), MarkerSeverity: { Warning: 4 }, editor: {
    setTheme() {}, setModelMarkers(model, owner, values) { markers.push({ model, owner, values }); },
    createModel(value) {
      let handler;
      return { getValue: () => value, onDidChangeContent(fn) { handler = fn; return dispose(); }, setValue(next) { value = next; handler?.(); },
        validatePosition(p) { const lines = value.split('\n'); const lineNumber = Math.min(lines.length, p.lineNumber); return { lineNumber, column: Math.min(lines[lineNumber - 1].length + 1, p.column) }; }, dispose() {} };
    },
    create() {
      let model, position = { lineNumber: 1, column: 1 }, scroll = { scrollTop: 0, scrollLeft: 0 }, cursor, scrolled;
      return { setModel(next) { model = next; position = { lineNumber: 1, column: 1 }; scroll = { scrollTop: 0, scrollLeft: 0 }; }, getModel: () => model,
        getPosition: () => position, setPosition(next) { position = next; cursor?.({ position }); },
        getScrollTop: () => scroll.scrollTop, getScrollLeft: () => scroll.scrollLeft, setScrollPosition(next) { scroll = next; scrolled?.(); },
        saveViewState: () => ({ position, scroll }), restoreViewState(state) { position = state.position; scroll = state.scroll; },
        onDidChangeCursorPosition(fn) { cursor = fn; return dispose(); }, onDidScrollChange(fn) { scrolled = fn; return dispose(); },
        options: {}, updateOptions(options) { Object.assign(this.options, options); }, addAction: dispose, addCommand() {}, dispose() {} };
    }
  } };
  return monaco;
}

test('편집기 글자 확대와 축소는 마우스 휠과 일반 키 및 숫자 키패드를 지원한다', async t => {
  dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const monaco = monacoStub(), actions = [], commands = [];
  monaco.KeyMod = { CtrlCmd: 1024, Shift: 2048 };
  monaco.KeyCode = { Equal: 86, Minus: 88, NumpadAdd: 109, NumpadSubtract: 111 };
  const create = monaco.editor.create;
  let options;
  monaco.editor.create = (host, initialOptions) => {
    options = initialOptions;
    const editor = create(host, initialOptions);
    editor.addAction = action => { actions.push(action); return { dispose() {} }; };
    editor.getAction = id => ({ run: () => commands.push(id) });
    return editor;
  };
  const workbench = createCodeWorkbench(monaco, new Element('div'), { problem: { id: 'p', files: [] } });
  t.after(() => workbench.dispose());
  assert.equal(options.mouseWheelZoom, true);
  const zoomIn = actions.find(action => action.id === 'classtime-font-zoom-in');
  const zoomOut = actions.find(action => action.id === 'classtime-font-zoom-out');
  assert.deepEqual(zoomIn.keybindings, [1024 | 86, 1024 | 2048 | 86, 1024 | 109]);
  assert.deepEqual(zoomOut.keybindings, [1024 | 88, 1024 | 111]);
  zoomIn.run();
  zoomOut.run();
  assert.deepEqual(commands, ['editor.action.fontZoomIn', 'editor.action.fontZoomOut']);
});

test('정의로 이동은 열어 본 적 없는 문제 파일을 열고 선언 위치를 선택한다', async t => {
  dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const monaco = monacoStub(), providers = new Map();
  const createModel = monaco.editor.createModel;
  let opener, modelCount = 0;
  monaco.languages = { registerDefinitionProvider(language, provider) {
    providers.set(language, provider); return { dispose: () => providers.delete(language) };
  } };
  monaco.editor.registerEditorOpener = value => { opener = value; return { dispose: () => { opener = null; } }; };
  monaco.editor.createModel = value => {
    const model = createModel(value);
    model.uri = `model:${++modelCount}`;
    model.getOffsetAt = ({ lineNumber, column }) => value.split('\n').slice(0, lineNumber - 1).join('\n').length + (lineNumber > 1 ? 1 : 0) + column - 1;
    model.getPositionAt = offset => { const lines = value.slice(0, offset).split('\n'); return { lineNumber: lines.length, column: lines.at(-1).length + 1 }; };
    return model;
  };
  const files = [
    { id: 'main', path: 'Main.java', content: 'class Main { int run() { return Helper.answer(); } }' },
    { id: 'helper', path: 'pkg/Helper.java', content: 'class Helper {\n  static int answer() { return 42; }\n}', readOnly: true }
  ];
  const workbench = createCodeWorkbench(monaco, new Element('div'), { problem: { id: 'p', files }, editable: false });
  t.after(() => workbench.dispose());
  const { editor } = workbench;
  let selection;
  editor.setSelection = value => { selection = value; };
  const links = providers.get('java').provideDefinition(editor.getModel(), { lineNumber: 1, column: files[0].content.indexOf('answer') + 2 });
  assert.equal(links.length, 1);
  assert.equal(workbench.activeFile(), 'Main.java');
  assert.equal(opener.openCodeEditor({}, links[0].uri, links[0].range), false);
  assert.equal(opener.openCodeEditor(editor, links[0].uri, links[0].range), true);
  assert.equal(workbench.activeFile(), 'pkg/Helper.java');
  assert.equal(editor.options.readOnly, true);
  assert.deepEqual(selection, { startLineNumber: 2, startColumn: 14, endLineNumber: 2, endColumn: 20 });
  workbench.dispose();
  assert.equal(providers.size, 0);
  assert.equal(opener, null);
});

test('다섯 언어에서 문제 파일 안의 정의를 찾고 편집 직후 새 위치를 반영한다', async () => {
  const { createSourceDefinitionLookup } = await import('../src/shared/source-definitions.mjs');
  const examples = [
    ['java', 'Main.java', 'class Main { int run(int value) { return value + Helper.answer(); } }',
      'Helper.java', 'class Helper { static int answer() { return 42; } }'],
    ['python', 'pkg/main.py', 'from .helper import answer as result\nprint(result())',
      'pkg/helper.py', 'def answer():\n    return 42'],
    ['c', 'main.c', 'int answer(void);\nint main(void) { return answer(); }',
      'helper.c', 'int answer(void) { return 42; }'],
    ['cpp', 'main.cpp', 'int main() { return Helper::answer(); }',
      'helper.cpp', 'int Helper::answer() { return 42; }'],
    ['csharp', 'Main.cs', 'class Main { int Run() { var helper = new Helper(); return helper.Answer(); } }',
      'Helper.cs', 'class Helper { public int Answer() { return 42; } }']
  ];
  for (const [language, mainPath, content, helperPath, helperContent] of examples) {
    const file = { path: mainPath, content }, helper = { path: helperPath, content: helperContent };
    const name = { python: 'result', csharp: 'Answer' }[language] || 'answer';
    const target = language === 'csharp' ? 'Answer' : 'answer';
    const lookup = createSourceDefinitionLookup(language);
    const resolve = offset => lookup([file, helper], file, offset);
    const offset = file.content.lastIndexOf(name) + 1;
    assert.deepEqual(resolve(offset), [{ file: helper, offset: helper.content.indexOf(target), length: target.length }], language);
    helper.content = '\n' + helper.content;
    assert.equal(resolve(offset)[0]?.offset, helper.content.indexOf(target), language);
    file.content += `\n${language === 'python' ? '#' : '//'} ${name}()`;
    assert.deepEqual(resolve(file.content.lastIndexOf(name) + 1), [], language);
  }
  const lookup = createSourceDefinitionLookup('java');
  const file = { path: 'Main.java', content: 'class Main { int value; int run(int value) { return value; } }' };
  assert.equal(lookup([file], file, file.content.lastIndexOf('value') + 1)[0]?.offset, file.content.indexOf('int value)') + 4);
});

test('외부 정의는 선택할 때만 임시 탭으로 열리고 다른 탭으로 이동하면 폐기된다', async t => {
  dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const monaco = monacoStub(), models = [], selected = [];
  let provider, opener;
  const createModel = monaco.editor.createModel;
  monaco.editor.createModel = (value, language) => {
    const model = createModel(value, language);
    model.uri = 'model:' + models.length;
    model.getOffsetAt = ({ column }) => column - 1;
    model.dispose = () => { model.disposed = true; };
    models.push(model);
    return model;
  };
  monaco.languages = { registerDefinitionProvider(_language, value) { provider = value; return { dispose() {} }; } };
  monaco.editor.registerEditorOpener = value => { opener = value; return { dispose() {} }; };
  const files = [{ id: 'main', path: 'Main.java', content: 'class Main { String value; }' }];
  const host = new Element('div');
  const workbench = createCodeWorkbench(monaco, host, { problem: { id: 'p', files }, editable: true,
    javaLsp: { open() {}, disposeModel() {}, definition: async () => ({
      id: 'jdt://contents/java.base/String.class', name: 'String.java', content: 'public class String {}',
      range: { startLineNumber: 1, startColumn: 14, endLineNumber: 1, endColumn: 20 }
    }) }, onFileSelected: file => selected.push(file.id) });
  t.after(() => workbench.dispose());
  const { editor } = workbench;
  editor.setSelection = () => {};
  const visibleTabs = () => host.all(node => node.className === 'file-tab').map(tab => tab.title);
  const links = await provider.provideDefinition(editor.getModel(), { lineNumber: 1, column: 15 });
  assert.deepEqual(visibleTabs(), ['Main.java']);
  assert.equal(links.length, 1);
  assert.equal(opener.openCodeEditor(editor, links[0].uri, links[0].range), true);
  assert.equal(editor.options.readOnly, true);
  assert.equal(editor.getModel().getValue(), 'public class String {}');
  assert.match(visibleTabs()[1], /String\.java.*읽기 전용/);
  assert.deepEqual(selected, ['main']);
  assert.equal(files.length, 1);
  workbench.selectFile(files[0]);
  assert.deepEqual(visibleTabs(), ['Main.java']);
  assert.equal(editor.options.readOnly, false);
  assert.equal(models[1].disposed, true);
});

test('다른 파일의 Clio 힌트가 적용되고 같은 학생과 문제에서만 복원된다', async t => {
  dom(t);
  Object.assign(window, { innerWidth: 800, innerHeight: 500 });
  const oldMatch = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: true });
  t.after(() => { globalThis.matchMedia = oldMatch; });
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const { Range } = await import('../node_modules/monaco-editor/esm/vs/editor/common/core/range.js');
  const monaco = monacoStub(), highlights = [];
  monaco.Range = Range;
  monaco.editor.ScrollType = { Immediate: 1 };
  const create = monaco.editor.create, createModel = monaco.editor.createModel;
  const disposable = { dispose() {} };
  monaco.editor.create = () => Object.assign(create(), {
    createDecorationsCollection: () => ({ set: ranges => highlights.push(...ranges.filter(range => range.options?.className)), clear() {} }),
    getDomNode: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }) }),
    getScrolledVisiblePosition: p => ({ top: 10, left: p.column * 8, height: 20 }),
    revealRangeInCenterIfOutsideViewport() {}, onDidChangeCursorSelection: () => disposable, onDidLayoutChange: () => disposable
  });
  monaco.editor.createModel = value => Object.assign(createModel(value), {
    validateRange: range => range, getValueInRange: range => value.slice(range.startColumn - 1, range.endColumn - 1),
    getOffsetAt: position => position.column - 1, getPositionAt: offset => ({ lineNumber: 1, column: offset + 1 })
  });
  const files = [{ id: 'main', path: 'Main.java', content: 'class Main {}' },
    { id: 'helper', path: 'Helper.java', content: 'class Helper {}' }];
  const host = new Element('main');
  const make = (studentId, target = new Element('main')) =>
    createCodeWorkbench(monaco, target, { problem: { id: 'p', title: '문제', files }, workspaceId: 'w', studentId });
  let workbench = make('student-A', host);
  t.after(() => workbench.dispose());
  const helperTab = host.all(node => node.dataset.fileId === 'helper')[0];
  const hint = { file: 'Helper.java', startLine: 1, endLine: 1, startColumn: 7, endColumn: 13, source: 'Helper',
    note: '기존 클래스 이름이에요.', noteOffset: { x: 80, y: 40 }, noteSize: { width: 280, height: 120 } };
  assert.equal(workbench.focusTutorCode(hint), true);
  assert.equal(workbench.editor.getModel().getValue(), files[0].content);
  assert.equal(helperTab.classList.contains('has-clio-hint'), true);
  assert.equal(highlights.length, 0);
  helperTab.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(workbench.editor.getModel().getValue(), files[1].content);
  assert.equal(helperTab.classList.contains('has-clio-hint'), false);
  assert.deepEqual(highlights[0].range, new Range(1, 7, 1, 13));
  const managed = workbench.listTutorHints()[0];
  assert.equal(managed.file, 'Helper.java');
  assert.equal(managed.hidden, false);
  assert.equal(workbench.manageTutorHints('hide',managed.id),true);
  assert.equal(workbench.listTutorHints()[0].hidden,true);
  assert.equal(workbench.manageTutorHints('show',managed.id),true);
  assert.equal(workbench.listTutorHints()[0].hidden,false);
  assert.equal(files[1].content,'class Helper {}');
  const afterManage = highlights.length;
  workbench.dispose();
  workbench = make('student-B');
  assert.equal(highlights.length, afterManage);
  workbench.dispose();
  workbench = make('student-A');
  assert.equal(highlights.length, afterManage + 1);
  const note = document.body.children.find(node => node.className === 'clio-code-note');
  assert.equal(note.children[1].children[0].textContent, hint.note);
  assert.equal(note.style.left, '136px');
  assert.equal(note.style.width, '280px');
  assert.equal(note.style.height, '120px');
  note.children[0].children[0].dispatchEvent(new Event('click'));
  workbench.dispose();
  workbench = make('student-A');
  assert.equal(highlights.length, afterManage + 3);
  assert.equal(document.body.children.some(node => node.className === 'clio-code-note'), false);
  document.body.children.find(node => node.className === 'clio-clear-selection').dispatchEvent(new Event('click'));
  workbench.dispose();
  workbench = make('student-A');
  assert.equal(highlights.length, afterManage + 3);
  const editorHost = new Element('main');
  workbench.dispose();
  workbench = make('student-A', editorHost);
  let editorHeight = 240, layoutChanged;
  Object.assign(workbench.editor, {
    getDomNode: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: editorHeight }) }),
    getVisibleRanges: () => [{ startLineNumber: 1, endLineNumber: 12 }],
    getScrolledVisiblePosition: p => ({ top: (p.lineNumber - 1) * 20, left: p.column * 8, height: 20 }),
    onDidLayoutChange(fn) { layoutChanged = fn; return disposable; }
  });
  workbench.editor.getModel().getLineLastNonWhitespaceColumn = () => 70;
  workbench.focusTutorCode({ ...hint, noteOffset: undefined }, true);
  const automaticNote = document.body.children.find(node => node.className === 'clio-code-note');
  assert.equal(automaticNote.hidden, true);
  editorHeight = 500;
  layoutChanged();
  assert.equal(automaticNote.hidden, false);
  assert.ok(parseFloat(automaticNote.style.top) >= 246);
});

test('승인된 Clio 주석은 한 번만 삽입되고 그 뒤에 밀린 줄의 코드가 강조된다', async t => {
  dom(t);
  const oldMatch = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: true });
  t.after(() => { globalThis.matchMedia = oldMatch; });
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const { Range } = await import('../node_modules/monaco-editor/esm/vs/editor/common/core/range.js');
  const monaco = monacoStub(), actions = [];
  const create = monaco.editor.create, createModel = monaco.editor.createModel;
  monaco.Range = Range;
  monaco.editor.ScrollType = { Immediate: 1 };
  monaco.editor.tokenize = () => [[{ offset: 0, type: 'comment.java' }]];
  const disposable = { dispose() {} };
  monaco.editor.create = () => Object.assign(create(), {
    createDecorationsCollection: () => ({ set: ranges => actions.push(['select', ranges[0].range]), clear() {} }),
    revealRangeInCenterIfOutsideViewport() {}, onDidChangeCursorSelection: () => disposable, onDidLayoutChange: () => disposable,
    pushUndoStop() { actions.push(['undo-stop']); }, executeEdits(source, [edit]) {
      actions.push(['edit', source, edit]);
      const model = this.getModel();
      model.setValue(edit.text + model.getValue());
      return true;
    }
  });
  monaco.editor.createModel = initial => {
    const model = createModel(initial), listeners = new Set();
    let version = 1;
    return Object.assign(model, {
      getLanguageId: () => 'java', getVersionId: () => version, getEOL: () => '\n',
      onDidChangeContent(fn) { listeners.add(fn); return { dispose: () => listeners.delete(fn) }; },
      setValue: ((set) => next => { set(next); version++; for (const fn of listeners) fn({ isFlush: true }); })(model.setValue),
      getLineContent: line => model.getValue().split('\n')[line - 1],
      validateRange: range => range, getValueInRange: range => model.getLineContent(range.startLineNumber).slice(range.startColumn - 1, range.endColumn - 1),
      getOffsetAt: pos => model.getValue().split('\n').slice(0, pos.lineNumber - 1).join('\n').length + pos.column - Number(pos.lineNumber === 1),
      getPositionAt: offset => { const lines = model.getValue().slice(0, offset).split('\n'); return { lineNumber: lines.length, column: lines.at(-1).length + 1 }; }
    });
  };
  const files = [{ id: 'm', path: 'Main.java', content: 'class Main {}' }, { id: 't', path: 'TV.java', content: 'class TV {}' }];
  const host = new Element('main');
  const workbench = createCodeWorkbench(monaco, host, { problem: { id: 'p', title: '문제', files } });
  t.after(() => workbench.dispose());
  const focus = { file: 'Main.java', startLine: 1, endLine: 1, startColumn: 7, endColumn: 11, source: 'Main' };
  const comment = { location: focus, text: '클래스 이름과 파일 이름을 비교해 보세요.' };
  const cancelledBatch = workbench.beginTutorWork(() => null);
  const cancelledComment = workbench.applyTutorComment(comment, null, undefined, cancelledBatch);
  cancelledBatch.cancel();
  assert.equal(await cancelledComment, null);
  await cancelledBatch.finish();
  assert.equal(actions.length, 0);
  const applying = workbench.applyTutorComment(comment, focus);
  assert.equal(workbench.editor.getModel().getValue(), 'class Main {}');
  const result = await applying;
  assert.deepEqual(actions.map(([action]) => action), ['undo-stop', 'edit', 'undo-stop', 'select']);
  assert.deepEqual(actions[3][1], new Range(2, 7, 2, 11));
  assert.equal(workbench.editor.getModel().getValue(), `// ${comment.text}\nclass Main {}`);
  assert.equal(await workbench.applyTutorComment(comment, focus), null);
  const interrupted = workbench.applyTutorComment({ location: result.focus, text: comment.text }, result.focus);
  workbench.editor.getModel().setValue('class Changed {}');
  assert.equal(await interrupted, null);
  assert.equal(actions.filter(([action]) => action === 'edit').length, 1);
  workbench.editor.getModel().setValue('class Main {}');
  const other = { ...focus, file: 'TV.java', endColumn: 9, source: 'TV' };
  const otherTab = host.all(node => node.dataset.fileId === 't')[0];
  const crossFile = workbench.applyTutorComment(comment, other);
  assert.equal(otherTab.classList.contains('has-clio-hint'), false);
  assert.deepEqual((await crossFile).focus, other);
  assert.equal(workbench.activeFile(), 'Main.java');
  assert.equal(otherTab.classList.contains('has-clio-hint'), true);
  otherTab.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(actions.at(-1), ['select', new Range(1, 7, 1, 9)]);
});

test('편집기는 재생성 후 선택 파일·커서·스크롤을 복원하고 파일명 경고를 실시간 갱신한다', async t => {
  const { events } = dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const monaco = monacoStub(), problem = { id: 'p', title: '문제', description: '', files: [
    { id: 'f1', path: 'Main.java', content: 'class Main {}' }, { id: 'f2', path: 'Helper.java', content: 'public class Wrong {\n  int value;\n}' }
  ] };
  const make = () => createCodeWorkbench(monaco, new Element('main'), { problem, workspaceId: 'w' });
  let workbench = make(); t.after(() => workbench.dispose());
  workbench.selectFile(problem.files[1]); workbench.editor.setPosition({ lineNumber: 2, column: 5 }); workbench.editor.setScrollPosition({ scrollTop: 100, scrollLeft: 20 });
  assert.equal(monaco.markers.filter(entry => entry.owner === 'classtime-source-name').at(-1).values.length, 1);
  workbench.dispose(); assert.equal(events.size, 0);
  workbench = make(); assert.equal(workbench.editor.getModel().getValue(), problem.files[1].content);
  const { readIdeSettings, writeIdeSettings } = await import('../src/shared/ide-settings.mjs');
  writeIdeSettings({ ...readIdeSettings(), fontSize: 20, fontFamily: 'consolas', autoIndent: false, completion: false });
  assert.equal(workbench.editor.options.fontSize, 20); assert.equal(workbench.editor.options.fontFamily, 'Consolas, monospace');
  assert.equal(workbench.editor.options.autoIndent, 'none'); assert.equal(workbench.editor.options.quickSuggestions, false);
  assert.deepEqual(workbench.editor.getPosition(), { lineNumber: 2, column: 5 }); assert.equal(workbench.editor.getScrollTop(), 100);
  workbench.editor.getModel().setValue('public class Helper {}');
  assert.equal(monaco.markers.filter(entry => entry.owner === 'classtime-source-name').at(-1).values.length, 0);
  workbench.dispose(); workbench = make();
  assert.deepEqual(workbench.editor.getPosition(), { lineNumber: 1, column: 5 }, '짧아진 코드에 맞게 위치를 제한한다');
  workbench.dispose();
});


test('프로젝트 탐색기 모드의 파일 탭은 열린 파일만 표시하고 닫아도 소스를 삭제하지 않는다', async t => {
  dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const host = new Element('div'), monaco = monacoStub();
  const problem = { id: 'tabs-project', title: '프로젝트', files: [
    { id: 'a', path: 'Main.java', content: 'class Main {}', readOnly: false },
    { id: 'b', path: 'model/Member.java', content: 'package model; class Member {}', readOnly: false }
  ] };
  const editor = createCodeWorkbench(monaco, host, { problem, workspaceId: 'ws', dynamicTabs: true });
  t.after(() => editor.dispose());
  const tabs = () => host.all(node => node.className === 'file-tab').map(tab => tab.title);
  assert.deepEqual(tabs(), ['Main.java']);
  editor.selectFile(problem.files[1]);
  assert.deepEqual(tabs(), ['Main.java', 'model/Member.java']);
  host.all(node => node.className === 'file-tab-close').at(-1).dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.deepEqual(tabs(), ['Main.java']); assert.equal(editor.activeFile(), 'Main.java');
  host.all(node => node.className === 'file-tab-close')[0].dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.deepEqual(tabs(), []); assert.equal(editor.activeFile(), undefined);
  assert.equal(problem.files.length, 2);
  editor.selectFile(problem.files[1]);
  assert.deepEqual(tabs(), ['model/Member.java']);
});


test('편집기는 설정·리소스·SQL 파일을 프로젝트 언어로 처리하지 않는다', async t => {
  dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const monaco = monacoStub(), modes = [];
  const create = monaco.editor.createModel;
  monaco.editor.createModel = (value, mode) => { modes.push(mode); return create(value); };
  const problem = { id: 'file-modes', title: '프로젝트', files: [
    { id: 'a', path: 'App.config', content: '<configuration />', readOnly: false },
    { id: 'b', path: 'Form1.resx', content: '<root />', readOnly: false },
    { id: 'c', path: 'data.json', content: '{"ok":true}', readOnly: false },
    { id: 'd', path: 'query.sql', content: 'SELECT 1;', readOnly: false },
    { id: 'e', path: 'unknown.xyz', content: 'text', readOnly: false }
  ] };
  const editor = createCodeWorkbench(monaco, new Element('div'), { problem, language: 'csharp', dynamicTabs: true });
  t.after(() => editor.dispose());
  for (const file of problem.files.slice(1)) editor.selectFile(file);
  assert.deepEqual(modes, ['xml', 'xml', 'json', 'sql', 'plaintext']);
  assert.equal(monaco.markers.filter(m => m.owner === 'classtime-syntax').every(m => !m.values.length), true);
});

test('C# partial 클래스의 디자이너 메서드는 Roslyn이 없어도 찾을 수 있다', async () => {
  const { createSourceDefinitionLookup } = await import('../src/shared/source-definitions.mjs');
  const main = { path: 'Form1.cs', content: 'namespace 새_문제 { public partial class Form1 : Form { public Form1() { InitializeComponent(); } } }' };
  const designer = { path: 'Form1.Designer.cs', content: 'namespace 새_문제 { partial class Form1 { private void InitializeComponent() {} } }' };
  const result = createSourceDefinitionLookup('csharp')([main, designer], main, main.content.indexOf('InitializeComponent') + 2);
  assert.deepEqual(result, [{ file: designer, offset: designer.content.indexOf('InitializeComponent'), length: 'InitializeComponent'.length }]);
});

test('C# 의미 분석 결과는 원본 파일을 열고 비 C# 파일은 분석에서 제외한다', async t => {
  dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const monaco = monacoStub(), createModel = monaco.editor.createModel;
  let provider, opener, count = 0, received;
  monaco.languages = { registerDefinitionProvider(_language, value) { provider = value; return { dispose() {} }; } };
  monaco.editor.registerEditorOpener = value => { opener = value; return { dispose() {} }; };
  monaco.editor.createModel = value => Object.assign(createModel(value), {
    uri: 'model:' + ++count, getOffsetAt: pos => pos.column - 1,
    getPositionAt: offset => ({ lineNumber: 1, column: offset + 1 })
  });
  const files = [
    { id: 'main', path: 'Form1.cs', content: 'partial class Form1 { Form1() { InitializeComponent(); } }' },
    { id: 'resource', path: 'Form1.resx', content: '<root />' },
    { id: 'designer', path: 'Form1.Designer.cs', content: 'partial class Form1 { void InitializeComponent() {} }' }
  ];
  const range = { startLineNumber: 1, startColumn: 28, endLineNumber: 1, endColumn: 47 };
  const service = { open() {}, disposeModel() {}, isActive: () => true, async definition(_model, _pos, sources) {
    received = sources; return { sourceIndex: 1, range };
  } };
  const workbench = createCodeWorkbench(monaco, new Element('div'), { problem: { id: 'p', files }, language: 'csharp', csharpLsp: service });
  t.after(() => workbench.dispose());
  const { editor } = workbench;
  editor.setSelection = () => {};
  const links = await provider.provideDefinition(editor.getModel(), { lineNumber: 1, column: files[0].content.indexOf('InitializeComponent') + 2 });
  assert.deepEqual(received, [files[2].content]);
  assert.equal(links.length, 1);
  assert.equal(opener.openCodeEditor(editor, links[0].uri, links[0].range), true);
  assert.equal(workbench.activeFile(), 'Form1.Designer.cs');
});

test('Python 모듈 별칭과 패키지 상대 import를 따라가고 다른 언어와 리소스는 정의 후보에서 제외한다', async () => {
  const { createSourceDefinitionLookup } = await import('../src/shared/source-definitions.mjs');
  const helper = { path: 'pkg/helper.py', content: 'def answer():\n    return 42' };
  const decoy = { path: 'pkg/helper.txt', content: 'def answer():\n    return 0' };
  const lookup = createSourceDefinitionLookup('python');
  for (const content of ['import pkg.helper\npkg.helper.answer()', 'import pkg.helper as h\nh.answer()', 'from . import helper\nhelper.answer()']) {
    const file = { path: 'pkg/main.py', content };
    assert.deepEqual(lookup([file, helper, decoy], file, content.lastIndexOf('answer') + 1),
      [{ file: helper, offset: 4, length: 6 }], content);
  }
  const java = { path: 'Main.java', content: 'class Main { Helper h; }' };
  const fake = { path: 'notes.txt', content: 'class Helper {}' };
  assert.deepEqual(createSourceDefinitionLookup('java')([java, fake], java, java.content.indexOf('Helper') + 1), []);
});


test('workbench supports a minimal editor adapter without getModel', async t => {
  dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const monaco = monacoStub(), create = monaco.editor.create;
  monaco.editor.create = (...args) => {
    const editor = create(...args);
    delete editor.getModel;
    return editor;
  };
  const workbench = createCodeWorkbench(monaco, new Element('div'), {
    problem: { id: 'minimal-editor', files: [{ id: 'main', path: 'Main.java', content: 'class Main {}' }] }
  });
  t.after(() => workbench.dispose());
  assert.equal(workbench.activeFile(), 'Main.java');
});


test('restored tabs follow persisted tab order when selected file no longer exists', async t => {
  const { store } = dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const { editorStateKey } = await import('../src/shared/editor-state.mjs');
  const problem = { id: 'reopen-order', files: [
    { id: 'a', path: 'A.java', content: 'class A {}' },
    { id: 'b', path: 'B.java', content: 'class B {}' }
  ] };
  store.set(editorStateKey('ws', problem.id), JSON.stringify({ selectedFileId: 'deleted', openFileIds: ['b', 'a'], files: {} }));
  const workbench = createCodeWorkbench(monacoStub(), new Element('div'), { problem, workspaceId: 'ws', dynamicTabs: true });
  t.after(() => workbench.dispose());
  assert.equal(workbench.activeFile(), 'B.java');
});


test('workbench commands follow toolbar availability, preserve locks and ignore IME composition', async t => {
  dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const monaco = monacoStub(), create = monaco.editor.create, actions = new Map();
  let editorHost;
  monaco.editor.create = (...args) => {
    editorHost = args[0];
    const editor = create(...args);
    editor.addAction = action => { actions.set(action.id, action); return { dispose() {} }; };
    return editor;
  };
  const host = new Element('div'), calls = [];
  const files = [{ id: 'main', path: 'Main.java', content: 'class Main {}', readOnly: true }];
  const workbench = createCodeWorkbench(monaco, host, { problem: { id: 'commands', files }, editable: false,
    onRun: () => calls.push('run'), onCheck: () => calls.push('check') });
  t.after(() => workbench.dispose());
  const run = actions.get('classtime-run'), check = actions.get('classtime-check');
  workbench.setStudentCommandAvailability({ run: false, check: true, stop: false });
  await run.run(); await check.run(); assert.deepEqual(calls, ['check']);
  workbench.setStudentLocked(true);
  workbench.setStudentCommandAvailability({ run: true, check: true, stop: false });
  await run.run(); await check.run(); assert.deepEqual(calls, ['check']);
  workbench.setStudentLocked(false);
  assert.equal(workbench.editor.options.readOnly, true);
  await run.run(); assert.deepEqual(calls, ['check', 'run']);
  editorHost.dispatchEvent(new Event('compositionstart'));
  await run.run(); assert.deepEqual(calls, ['check', 'run']);
  editorHost.dispatchEvent(new Event('compositionend'));
  await run.run(); assert.deepEqual(calls, ['check', 'run', 'run']);
});


test('unchanged source selection reuses diagnostics and edits invalidate the cache', async t => {
  dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const monaco = monacoStub();
  const files = [{ id: 'a', path: 'Main.java', content: 'class Main {}' }, { id: 'b', path: 'Helper.java', content: 'class Helper {}' }];
  const bench = createCodeWorkbench(monaco, new Element('div'), { problem: { id: 'diagnostic-cache', files } });
  t.after(() => bench.dispose());
  const count = () => monaco.markers.filter(m => m.owner === 'classtime-syntax').length;
  assert.equal(count(), 1);
  bench.selectFile(files[1]); bench.selectFile(files[0]); bench.selectFile(files[0]);
  assert.equal(count(), 2);
  bench.setFileContent('a', 'class Main {');
  assert.equal(count(), 3);
  assert.ok(monaco.markers.filter(m => m.owner === 'classtime-syntax').at(-1).values.length);
  bench.selectFile(files[1]); bench.selectFile(files[0]);
  assert.equal(count(), 3);
});


test('C++ projects include .h header definitions without changing C project mode', async () => {
  const { createSourceDefinitionLookup, projectSourceLanguage } = await import('../src/shared/source-definitions.mjs');
  assert.equal(projectSourceLanguage('lib/Point.h', 'cpp'), 'cpp');
  assert.equal(projectSourceLanguage('lib/Point.h', 'c'), 'c');
  const header = { path: 'lib/Point.h', content: 'struct Point { int x; };' };
  const main = { path: 'main.cpp', content: 'int main() { Point p; return p.x; }' };
  const result = createSourceDefinitionLookup('cpp')([main, header], main, main.content.lastIndexOf('x'));
  assert.ok(result.some(link => link.file === header && link.offset === header.content.indexOf('x')));
});


test('compiler status separates errors and warnings and resolves the longest matching source path', async t => {
  dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const monaco = monacoStub(), statuses = [];
  const files = [{ id: 'root', path: 'Main.java', content: 'class Main {}' },
    { id: 'nested', path: 'pkg/Main.java', content: 'package pkg; class Main {}' }];
  const bench = createCodeWorkbench(monaco, new Element('div'), {
    problem: { id: 'compiler-status', files }, shell: { setStatus: (...args) => statuses.push(args) }
  });
  t.after(() => bench.dispose());
  bench.selectFile(files[1]); const nestedModel = bench.editor.getModel();
  const count = bench.setDiagnostics({ stage: 'compile', stderr: 'Z:\\pkg\\Main.java:1: warning: example' });
  assert.equal(count, 1);
  const last = statuses.filter(item => item[0] === 'diagnostics').at(-1);
  assert.equal(last[1], '경고 1개'); assert.equal(last[2].tone, 'warn');
  assert.equal(monaco.markers.filter(m => m.owner === 'classtime-compiler' && m.model === nestedModel).at(-1).values.length, 1);
  assert.equal(bench.showDiagnostics([
    { file: 'pkg/Main.java', line: 1, column: 4, severity: 'error', message: 'error' },
    { file: 'Main.java', line: 1, severity: 'warning', message: 'warning' },
    { file: 'Main.java', line: 0, severity: 'error', message: 'invalid position' },
    { file: 'missing.java', line: 1, severity: 'error', message: 'unknown' }
  ]), 1);
  assert.equal(statuses.filter(item => item[0] === 'diagnostics').at(-1)[1], '오류 1개 · 경고 1개');
  bench.showDiagnostics([]);
  assert.equal(statuses.filter(item => item[0] === 'diagnostics').at(-1)[1], '오류 없음');
});

test('compact focus hides only unrelated lines and keeps two lines of context',async()=>{
  const {compactFocusBounds}=await import('../src/shared/code-workbench.mjs');
  assert.deepEqual(compactFocusBounds(30,10,12),{first:8,last:14,hidden:[[1,7],[15,30]]});
  assert.deepEqual(compactFocusBounds(5,1,3),{first:1,last:5,hidden:[]});
  assert.deepEqual(compactFocusBounds(10,9,10),{first:7,last:10,hidden:[[1,6]]});
  assert.equal(compactFocusBounds(10,9,11),null);
});

test('Korean Clio typing composes jamo, compound vowels and final consonants in keyboard order',async()=>{
  const {createTypingSequence,typingFrame,typingDuration}=await import('../src/shared/tutor-selection.mjs');
  const han=createTypingSequence('한글');
  assert.deepEqual(han.keys,['ㅎ','ㅏ','ㄴ','ㄱ','ㅡ','ㄹ']);
  assert.deepEqual(han.frames,['ㅎ','하','한','한ㄱ','한그','한글']);
  assert.deepEqual(createTypingSequence('하나').frames,['ㅎ','하','한','하나']);
  assert.deepEqual(createTypingSequence('괜').frames,['ㄱ','고','괘','괜']);
  assert.deepEqual(createTypingSequence('값').frames,['ㄱ','가','갑','값']);
  assert.deepEqual(createTypingSequence('갑사').frames,['ㄱ','가','갑','값','갑사']);
  assert.deepEqual(createTypingSequence('까').frames,['ㄲ','까']);
  assert.deepEqual(createTypingSequence('a+b;').frames,['a','a+','a+b','a+b;']);
  assert.equal(typingFrame(han,0),'');
  assert.equal(typingFrame(han,han.schedule[0]),'ㅎ');
  assert.equal(typingFrame(han,1),'한글');
  assert.equal(typingFrame(createTypingSequence(''),1),'');
  const mixed='// 한글 x = 2; 괜찮아요! \n😀 e\u0301';
  const seq=createTypingSequence(mixed);
  assert.equal(seq.frames.at(-1),mixed);
  assert.equal(typingFrame(seq,1),mixed);
  assert.ok(typingDuration(createTypingSequence('한글'.repeat(10)),'note')>typingDuration(createTypingSequence('ab'.repeat(10)),'note'));
  assert.ok(typingDuration(createTypingSequence('한'.repeat(500)),'note')<=6500);
});
test('every modern Hangul syllable ends in its unchanged original code point',async()=>{
  const {createTypingSequence}=await import('../src/shared/tutor-selection.mjs');
  for(let n=0xac00;n<=0xd7a3;n++){
    const char=String.fromCodePoint(n);
    const sequence=createTypingSequence(char);
    assert.equal(sequence.frames.at(-1),char);
    assert.equal(sequence.keys.length,sequence.frames.length);
  }
});

test('Clio note connector attaches to nearest edges and cursor shares line endpoint',async()=>{
  const {noteConnector,interpolatePoint,relationPath,localRect,rectanglePoint}=await import('../src/shared/clio-drawing-geometry.mjs');
  const link=noteConnector([{x:20,y:40,width:80,height:20}],{x:140,y:10,width:80,height:100});
  assert.deepEqual(link,{from:{x:100,y:50},to:{x:140,y:50},length:40});
  assert.deepEqual(interpolatePoint(link.from,link.to,.5),{x:120,y:50});
  assert.deepEqual(interpolatePoint(link.from,link.to,1),link.to);
  assert.equal(noteConnector([{x:0,y:0,width:30,height:30}],{x:10,y:10,width:20,height:20}),null);
  assert.equal(relationPath({x:100,y:20},{x:150,y:60},300),'M 100 20 C 176 20, 176 60, 150 60');
  assert.deepEqual(localRect({left:140,top:250,width:100,height:18},{clientLeft:1,clientTop:1,getBoundingClientRect:()=>({left:100,top:200})}),{x:39,y:49,width:100,height:18});
  assert.deepEqual(rectanglePoint({x:10,y:20,width:100,height:50},.5),{x:110,y:70});
});

test('relation cubic is drawn only up to the exact moving cursor tip',async()=>{
  const {relationStroke,relationPath}=await import('../src/shared/clio-drawing-geometry.mjs');
  const a={x:100,y:20},b={x:150,y:60};
  assert.deepEqual(relationStroke(a,b,300,0),{path:'M 100 20 C 100 20, 100 20, 100 20',tip:a});
  const half=relationStroke(a,b,300,.5);
  assert.deepEqual(half.tip,{x:163.25,y:40});
  assert.ok(half.path.endsWith('163.25 40'));
  assert.deepEqual(relationStroke(a,b,300,1),{path:relationPath(a,b,300),tip:b});
});
test('live relation waits for the second highlight and draws a partial curve before its endpoint',async t=>{
  dom(t);
  t.mock.timers.enable({apis:['setTimeout']});
  const {showTutorSelection,createTutorWorkBatch}=await import('../src/shared/tutor-selection.mjs');
  const original={requestAnimationFrame:globalThis.requestAnimationFrame,cancelAnimationFrame:globalThis.cancelAnimationFrame};
  t.after(()=>Object.assign(globalThis,original));
  let frame,completed=0;
  globalThis.requestAnimationFrame=fn=>{frame=fn;return 1;};
  globalThis.cancelAnimationFrame=()=>{frame=null;};
  const advance=now=>{const fn=frame;frame=null;assert.equal(typeof fn,'function');fn(now);};
  const disposable={dispose(){}};
  const at=n=>({lineNumber:n<20?1:2,column:n<20?n+1:n-19});
  const model={getOffsetAt:p=>(p.lineNumber-1)*20+p.column-1,getPositionAt:at,onDidChangeContent:()=>disposable};
  const editor={getModel:()=>model,createDecorationsCollection:()=>({set(){},clear(){}}),revealRangeInCenterIfOutsideViewport(){},
    getDomNode:()=>({getBoundingClientRect:()=>({left:10,top:20,width:300,height:180})}),
    getScrolledVisiblePosition:p=>({top:(p.lineNumber-1)*20+10,left:p.column*8,height:20}),
    onDidScrollChange:()=>disposable,onDidLayoutChange:()=>disposable};
  const monaco={Range:{fromPositions:()=>({})},editor:{ScrollType:{Immediate:1}}};
  const origin=()=>({x:250,y:40}),batch=createTutorWorkBatch(origin);
  const select=(start,end,order,restore=false)=>showTutorSelection(editor,monaco,model,{startLineNumber:at(start).lineNumber,endLineNumber:at(end).lineNumber,getStartPosition:()=>at(start),getEndPosition:()=>at(end)},origin,null,'',undefined,()=>{completed++;},{kind:'relation',groupId:'demo',order,restore,...(!restore?{batch}:{})});
  const first=select(1,8,0,true);
  const second=select(21,28,1);
  const overlay=()=>document.body.children.find(node=>node.attributes.class==='clio-relation-lines');
  advance(0);advance(700);advance(701);advance(1400);
  assert.equal(overlay(),undefined);
  advance(1401);advance(1801);
  advance(1802);advance(2127);
  const partial=overlay();assert.ok(partial);
  assert.equal(partial.children.length,2);
  assert.equal(completed,0);
  assert.ok(partial.children[1].attributes.d.startsWith('M 72 20 C '));
  advance(2452);
  assert.equal(overlay().children.length,3);
  assert.equal(overlay().children[2].attributes.cx,'72');
  assert.equal(completed,1);
  second();first();batch.cancel();
  assert.equal(overlay(),undefined);
});

test('relation annotations with a minimal editor adapter do not require screen geometry',async t=>{
  dom(t);
  const {showTutorSelection}=await import('../src/shared/tutor-selection.mjs');
  const at=column=>({lineNumber:1,column}),disposable={dispose(){}};
  const model={getOffsetAt:p=>p.column-1,getPositionAt:n=>at(n+1),onDidChangeContent:()=>disposable};
  const editor={getModel:()=>model,createDecorationsCollection:()=>({set(){},clear(){}}),onDidScrollChange:()=>disposable,onDidLayoutChange:()=>disposable};
  const monaco={Range:{fromPositions:()=>({})},editor:{}};
  const select=(start,end,order)=>showTutorSelection(editor,monaco,model,{getStartPosition:()=>at(start),getEndPosition:()=>at(end)},null,null,'',undefined,undefined,{restore:true,kind:'relation',groupId:'minimal',order});
  const first=select(2,4,0),second=select(7,10,1);
  assert.equal(document.body.children.some(node=>node.attributes.class==='clio-relation-lines'),false);
  second();first();
});
