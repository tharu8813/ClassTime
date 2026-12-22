'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.className = ''; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  all() { return [this, ...this.children.flatMap(node => node.all())]; }
}

test('a skeleton keeps its message for screen readers and hides the shapes from them', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag) };
  const { skeleton, skeletonText } = await import('../src/shared/skeleton.mjs');
  for (const shape of ['list', 'table', 'dashboard', 'code', 'text', 'workspace']) {
    const node = skeleton('목록을 불러오는 중…', { shape });
    assert.equal(node.attributes.role, 'status', shape);
    assert.equal(node.children[0].textContent, '목록을 불러오는 중…');
    assert.equal(node.children[1].attributes['aria-hidden'], 'true');
    assert.ok(node.all().some(child => child.className.includes('skeleton-bar')), `${shape}: 모양이 있다`);
  }
  assert.ok(skeleton('여는 중', { shape: 'workspace', caption: true }).all().some(node => node.className === 'skeleton-caption'));
  assert.equal(skeletonText('확인 중').all().some(node => node.textContent === '확인 중'), true);
});
