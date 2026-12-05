'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('all built-in languages use the same interactive console IPC in both roles', async () => {
  const { createProblemRunApi } = await import('../src/shared/run-console.mjs');
  const calls = [], cb = () => {};
  const bridge = { invoke: async (channel, payload) => { calls.push([channel, payload]); return true; }, onRunEvent: callback => { assert.equal(callback, cb); return () => {}; } };
  for (const language of ['java', 'python', 'csharp', 'c', 'cpp']) for (const ids of [{ problemId: 'p' }, { lessonId: 'l', problemId: 'p', source: 'reference' }]) {
    const api = createProblemRunApi(bridge, { language, payload: () => ids });
    assert.equal(api.batch, undefined);
    await api.start({ rebuild: true }); await api.input('r', '한글\n'); await api.eof('r'); await api.stop('r'); api.subscribe(cb);
    assert.deepEqual(calls.splice(0), [['run:start', { ...ids, config: { rebuild: true } }], ['run:input', { runId: 'r', text: '한글\n' }], ['run:eof', { runId: 'r' }], ['run:stop', { runId: 'r' }]]);
  }
});

test('preview and external projects retain batch execution and cancellation rather than invoking teacher run IPC', async () => {
  const { createProblemRunApi } = await import('../src/shared/run-console.mjs');
  const bridge = { invoke() { throw new Error('unexpected interactive IPC'); }, onRunEvent() {} };
  let stopped = false;
  const batch = async input => ({ stdout: input, exitCode: 0 });
  const stopBatch = async () => { stopped = true; };
  for (const language of ['java', 'python', 'csharp', 'c', 'cpp']) for (const options of [{ preview: true }, { external: true }]) {
    const api = createProblemRunApi(bridge, { language, ...options, batch, stopBatch });
    assert.equal(api.start, undefined);
    assert.deepEqual(await api.batch('한글'), { stdout: '한글', exitCode: 0 });
    await api.stop(); assert.equal(stopped, true); stopped = false;
  }
});

class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.dataset = {}; this.value = ''; this.textContent = ''; this.scrollTop = 0; this.scrollHeight = 0; this.clientHeight = 0; }
  append(...children) { this.children.push(...children); children.forEach(child => { child.parent = this; }); }
  replaceChildren() { this.children = []; }
  setAttribute() {}
  focus() {}
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
  get lastChild() { return this.children.at(-1); }
  get firstChild() { return this.children[0]; }
  find(predicate) { return predicate(this) ? this : this.children.map(child => child.find(predicate)).find(Boolean); }
}
test('shared console displays batch output and errors, disables concurrent run, and supports stop', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const host = new Element('div');
  let finish, calls = 0, stops = 0;
  const panel = createRunConsole(host, { batch: input => { calls++; assert.equal(input, '한글'); return new Promise(resolve => { finish = resolve; }); }, stop: async () => { stops++; } });
  host.find(node => node.tag === 'textarea').value = '한글';
  const pending = panel.run(); await Promise.resolve();
  assert.equal(panel.running, true);
  await panel.run(); assert.equal(calls, 1);
  assert.equal(panel.supportsRebuild, false);
  assert.equal(host.find(node => node.className === 'run-input code-input').disabled, true);
  await panel.stop(); assert.equal(stops, 1);
  finish({ stdout: 'hello', stderr: 'error', exitCode: 1, canceled: true });
  await pending;
  assert.equal(host.find(node => node.className === 'run-out').textContent, 'hello');
  assert.equal(host.find(node => node.className === 'run-err').textContent, 'error');
  assert.equal(panel.running, false);
  panel.dispose();
});
