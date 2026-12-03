'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag; this.children = []; this.attributes = new Map(); this.style = {};
    this.classList = { add() {}, toggle() {} };
    this.value = ''; this.selectionStart = 0; this.selectionEnd = 0; this.hidden = false;
  }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name); }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  focus() {}
  all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all(predicate))]; }
  find(predicate) { return this.all(predicate)[0]; }
  get textContent() { return this._textContent ?? this.children.map(node => node.textContent).join(''); }
  set textContent(value) { this._textContent = String(value); this.children = []; }
}

test('Markdown 편집 바에서 선택 영역을 서식 처리하고 미리보기에서 색상을 렌더링한다', async t => {
  const originalDocument = global.document;
  t.after(() => { global.document = originalDocument; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag) };

  const { mountMarkdownEditor } = await import('../src/shared/markdown-editor.mjs?test=toolbar');
  const host = new Element('div'), field = new Element('label'), textarea = new Element('textarea');
  textarea.value = 'hello'; textarea.setSelectionRange(0, 5);
  let inputEvents = 0;
  textarea.addEventListener('input', () => { inputEvents++; });
  const editor = mountMarkdownEditor(host, field, textarea);

  assert.equal(editor.undoButton.disabled, true);
  editor.toolbar.find(node => node.getAttribute('aria-label') === '굵게').dispatchEvent(new Event('click'));
  assert.equal(textarea.value, '**hello**');
  assert.equal(inputEvents, 1);
  assert.equal(editor.undoButton.disabled, false);
  assert.ok(editor.toolbar.find(node => node.getAttribute('aria-label') === '굵게').find(node => node.tag === 'svg'));
  editor.undoButton.dispatchEvent(new Event('click'));
  assert.equal(textarea.value, 'hello');
  editor.redoButton.dispatchEvent(new Event('click'));
  assert.equal(textarea.value, '**hello**');

  const color = editor.toolbar.find(node => node.tag === 'input');
  color.value = '#0088cc';
  color.dispatchEvent(new Event('change'));
  assert.equal(textarea.value, '**<span style="color: #0088cc">hello</span>**');

  editor.previewTab.dispatchEvent(new Event('click'));
  assert.equal(field.hidden, true);
  assert.equal(editor.preview.hidden, false);
  assert.ok(editor.preview.find(node => node.tag === 'strong'));
  assert.equal(editor.preview.find(node => node.tag === 'span' && node.style.color === '#0088cc')?.style.color, '#0088cc');

  editor.codeTab.dispatchEvent(new Event('click'));
  textarea.value = 'System.out.println(1);';
  textarea.setSelectionRange(0, textarea.value.length);
  const codeButton = editor.toolbar.find(node => node.getAttribute('aria-label') === '코드 블록');
  codeButton.dispatchEvent(new Event('click'));
  const menu = editor.toolbar.find(node => node.getAttribute('role') === 'menu');
  assert.equal(menu.hidden, false);
  assert.equal(editor.toolbar.find(node => node.getAttribute('role') === 'group' && node.getAttribute('aria-label') === '문단 서식') !== undefined, true);
  menu.find(node => node.getAttribute('data-language') === 'java').dispatchEvent(new Event('click'));
  assert.equal(textarea.value, '```java\nSystem.out.println(1);\n```');
});
