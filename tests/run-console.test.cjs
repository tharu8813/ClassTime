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
