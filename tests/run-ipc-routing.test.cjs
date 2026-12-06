'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { registerRunHandlers } = require('../electron/run-ipc.cjs');

test('restarting from a different console delivers the old exit to its original sender', { timeout: 8000 }, async t => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-run-routing-'));
  t.after(() => fs.rm(userData, { recursive: true, force: true }));
  const handlers = new Map();
  const ipc = { handle: (name, callback) => handlers.set(name, callback) };
  const firstEvents = [], secondEvents = [];
  const sender = events => ({ isDestroyed: () => false, send: (channel, event) => {
    assert.equal(channel, 'run:event'); events.push(event);
  } });
  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const resolved = [];
  const runs = registerRunHandlers(ipc, { userData, getToolchains: () => ({}), resolve: async request => {
    resolved.push(request);
    return { owner: 'teacher', problemId: request.problemId, language: 'csharp', files: [], externalRun: async ({ signal, launch }) => {
      if (request.problemId === 'first') {
        entered();
        await new Promise(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); });
      }
      // Simulate the existing external adapter's early build failure/cancellation.
      return launch({ ok: false, cached: false, output: '', diagnostics: [] });
    } };
  } });
  try {
    const start = handlers.get('run:start');
    const firstSender = sender(firstEvents), secondSender = sender(secondEvents);
    const first = await start({ sender: firstSender }, { problemId: 'first', lessonId: 'l', source: 'reference', language: 'python' });
    await ready;
    for (const channel of ['run:input', 'run:eof', 'run:stop']) {
      assert.equal(await handlers.get(channel)({ sender: secondSender }, { runId: first.runId, text: 'foreign input' }), false);
    }
    assert.equal(runs.running, true);
    const second = await start({ sender: secondSender }, { problemId: 'second', lessonId: 'l' });
    for (let i = 0; i < 200 && !secondEvents.some(e => e.type === 'exit'); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(firstEvents.some(e => e.runId === first.runId && e.type === 'exit'));
    assert.ok(secondEvents.some(e => e.runId === second.runId && e.type === 'exit'));
    assert.ok(firstEvents.every(e => e.runId === first.runId));
    assert.ok(secondEvents.every(e => e.runId === second.runId));
    assert.equal(resolved[0].source, 'reference');
    assert.equal(Object.hasOwn(resolved[0], 'language'), false);
  } finally { await runs.stopAll(); }
});
