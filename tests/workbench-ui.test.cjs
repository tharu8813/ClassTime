'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.attributes = {}; this.dataset = {}; this.style = { setProperty(key, value) { this[key] = value; } }; this.classList = { toggle() {}, contains() { return false; } }; this.textContent = ''; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  replaceChildren() { this.children = []; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  remove() {}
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
  renderMarkdown(host, '새 설명'); assert.equal(host.all(node => node.tag === 'table').length, 0);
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

test('학생 문제 설명은 드래그와 키보드로 크기를 조절하고 다음 문제에도 너비를 유지한다', async t => {
  const { events } = dom(t);
  const { createCodeWorkbench } = await import('../src/shared/code-workbench.mjs');
  const { readIdeSettings } = await import('../src/shared/ide-settings.mjs');
  const host = new Element('main');
  const problem = { id: 'p', title: '문제', description: '', files: [] };
  const make = problem => createCodeWorkbench(monacoStub(), host, { problem, fixedDescription: true });
  let workbench = make(problem);
  t.after(() => workbench.dispose());
  const handle = host.all(node => node.attributes['aria-label'] === '문제 설명 너비 조절')[0];
  assert.ok(handle);
  const split = handle.parentElement;
  const description = split.children.at(-1);
  split.clientWidth = 800;
  description.getBoundingClientRect = () => ({ width: Number.parseInt(split.style['--statement-width']) || 320 });
  const fire = (type, props = {}) => window.dispatchEvent(Object.assign(new Event(type), props));
  handle.dispatchEvent(Object.assign(new Event('mousedown'), { clientX: 480 }));
  fire('mousemove', { clientX: 420 });
  assert.equal(split.style['--statement-width'], '380px');
  assert.equal(handle.attributes['aria-valuenow'], '380');
  assert.equal(readIdeSettings().statementWidth, null);
  fire('mouseup');
  handle.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowLeft' }));
  assert.equal(readIdeSettings().statementWidth, 396);
  workbench.dispose();
  assert.equal(events.size, 0);
  host.replaceChildren();
  workbench = make({ ...problem, id: 'p2' });
  const nextPanel = host.all(node => node.className === 'workbench-split')[0];
  assert.equal(nextPanel.style['--statement-width'], '396px');
});
