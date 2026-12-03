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
  replaceChildren() { this.children = []; }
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

test('Clio SVG 커서는 아이콘에서 출발하고 선택 후 돌아가며 범위 안 편집만 하이라이트를 지운다', async t => {
  dom(t);
  const { showTutorSelection } = await import('../src/shared/tutor-selection.mjs');
  const originalFrame = globalThis.requestAnimationFrame, originalCancel = globalThis.cancelAnimationFrame;
  t.after(() => Object.assign(globalThis, { requestAnimationFrame: originalFrame, cancelAnimationFrame: originalCancel }));
  let frame, edited, chosen;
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
    onDidChangeCursorSelection(fn) { chosen = fn; return disposable; },
    onDidScrollChange: () => disposable, onDidLayoutChange: () => disposable
  };
  const monaco = { Range: { fromPositions: (start, end) => ({ start, end }) },
    editor: { ScrollType: { Immediate: 1 } } };
  const clear = showTutorSelection(editor, monaco, model, range, () => ({ x: 100, y: 50 }));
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
  assert.equal(document.body.classList.contains('clio-cursor-moving'), false);
  edited({ changes: [{ rangeOffset: 14, rangeLength: 0, text: 'x' }] });
  assert.ok(decorations.at(-1));
  chosen({ selection: { isEmpty: () => false, getStartPosition: () => at(3), getEndPosition: () => at(9) } });
  assert.equal(document.body.classList.contains('clio-cursor-moving'), false);
  frame(1216);
  frame(1700);
  assert.equal(cursor.style.transform, 'translate3d(100px, 50px, 0)');
  assert.equal(document.body.children.length, 0);
  assert.equal(document.body.classList.contains('clio-cursor-moving'), false);
  assert.ok(decorations.at(-1));
  edited({ changes: [{ rangeOffset: 5, rangeLength: 0, text: 'x' }] });
  assert.equal(decorations.at(-1), null);
  clear();
});

test('Clio 주석은 이동 뒤에 한 글자씩 보이고 마지막 글자 뒤에만 확정된다', async t => {
  dom(t);
  const { showTutorComment } = await import('../src/shared/tutor-selection.mjs');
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
  frame(471); frame(771);
  assert.ok(preview.textContent.length > 0 && preview.textContent.length < line.length);
  assert.equal(completed, 0);
  assert.equal(document.body.classList.contains('clio-cursor-moving'), true);
  frame(1100);
  assert.equal(preview, null);
  assert.equal(completed, 1);
  assert.equal(document.body.classList.contains('clio-cursor-moving'), false);
  const cancel = play();
  cancel();
  assert.equal(completed, 1);
  assert.equal(frame, null);
  assert.equal(document.body.classList.contains('clio-cursor-moving'), false);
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

test('다른 파일의 Clio 힌트는 탭을 강조하고 해당 탭을 열 때 적용된다', async t => {
  dom(t);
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
    createDecorationsCollection: () => ({ set: ranges => highlights.push(...ranges), clear() {} }),
    revealRangeInCenterIfOutsideViewport() {}, onDidChangeCursorSelection: () => disposable, onDidLayoutChange: () => disposable
  });
  monaco.editor.createModel = value => Object.assign(createModel(value), {
    validateRange: range => range, getValueInRange: range => value.slice(range.startColumn - 1, range.endColumn - 1),
    getOffsetAt: position => position.column - 1, getPositionAt: offset => ({ lineNumber: 1, column: offset + 1 })
  });
  const files = [{ id: 'main', path: 'Main.java', content: 'class Main {}' },
    { id: 'helper', path: 'Helper.java', content: 'class Helper {}' }];
  const host = new Element('main');
  const workbench = createCodeWorkbench(monaco, host, { problem: { id: 'p', title: '문제', files } });
  t.after(() => workbench.dispose());
  const helperTab = host.all(node => node.dataset.fileId === 'helper')[0];
  const hint = { file: 'Helper.java', startLine: 1, endLine: 1, startColumn: 7, endColumn: 13, source: 'Helper' };
  assert.equal(workbench.focusTutorCode(hint), true);
  assert.equal(workbench.editor.getModel().getValue(), files[0].content);
  assert.equal(helperTab.classList.contains('has-clio-hint'), true);
  assert.equal(highlights.length, 0);
  helperTab.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(workbench.editor.getModel().getValue(), files[1].content);
  assert.equal(helperTab.classList.contains('has-clio-hint'), false);
  assert.deepEqual(highlights[0].range, new Range(1, 7, 1, 13));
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
