import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSkeleton, showSkeleton } from '../assets/js/skeleton.mjs';

class Node {
  constructor() { this.children = []; this.dataset = {}; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute() {}
}

test('skeleton rows fill only an empty list and never outlive a failed request', (t) => {
  const saved = globalThis.document;
  t.after(() => { globalThis.document = saved; });
  globalThis.document = { createElement: () => new Node() };
  const list = new Node();
  showSkeleton(list, 2);
  assert.equal(list.children.length, 2);
  clearSkeleton(list);
  assert.equal(list.children.length, 0);
  const row = new Node();
  list.append(row);
  showSkeleton(list, 2);
  clearSkeleton(list);
  assert.deepEqual(list.children, [row], '이미 받은 내용은 그대로 둔다');
});
