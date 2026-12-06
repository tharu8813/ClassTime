'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createRunSessionManager } = require('../core/runtime/run-session.cjs');
const { createBuildCache } = require('../core/runtime/build-cache.cjs');

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const request = { owner: 'owner', problemId: 'problem', language: 'java', files: [{ path: 'Main.java', content: 'class Main {}' }] };
const built = { ok: true, output: '', diagnostics: [], work: os.tmpdir(), toolchain: {}, launch: () => ({ binary: 'fake' }) };
const until = async check => {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('event not received');
};

test('concurrent restarts serialize; every run gets exactly one terminal event', { timeout: 8000 }, async () => {
  const events = [], processes = [];
  let live = 0, peak = 0;
  const runner = { batch: async () => ({}), spawn: async () => {
    const done = deferred(), stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
    live++; peak = Math.max(peak, live);
    let ended = false;
    const finish = result => {
      if (ended) return;
      ended = true; live--; stdout.end(); stderr.end(); done.resolve(result);
    };
    const proc = { stdin, stdout, stderr, result: done.promise, stop: () => finish({ canceled: true, exitCode: 124 }) };
    processes.push(proc);
    return proc;
  } };
  const manager = createRunSessionManager({ cache: { prepare: async () => built }, runner, emit: e => events.push(e) });
  try {
    const first = await manager.start(request);
    await until(() => processes.length === 1);
    const [second, third] = await Promise.all([manager.start(request), manager.start(request)]);
    await until(() => events.some(e => e.runId === third.runId && e.type === 'started'));
    assert.equal(manager.current.runId, third.runId);
    assert.equal(manager.eof(third.runId), true);
    assert.equal(manager.input(third.runId, 'late'), false);
    assert.equal(manager.eof(third.runId), false);
    await manager.stopAll();
    assert.equal(peak, 1);
    assert.equal(live, 0);
    for (const { runId } of [first, second, third]) {
      const own = events.filter(e => e.runId === runId);
      assert.equal(own.filter(e => e.type === 'exit').length, 1);
      assert.equal(own.at(-1).type, 'exit');
      assert.equal(own.at(-1).data.reason, 'stopped');
      assert.deepEqual(own.map(e => e.seq), own.map((_, i) => i + 1));
    }
  } finally { await manager.stopAll(); }
});

test('aborted build rejection is a stopped run, not an infrastructure error', { timeout: 5000 }, async () => {
  const events = [], ready = deferred();
  const manager = createRunSessionManager({ emit: e => events.push(e), runner: { batch() {}, spawn() { throw Error('must not spawn'); } },
    cache: { prepare: ({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('compiler aborted')), { once: true });
      ready.resolve();
    }) } });
  const { runId } = await manager.start(request);
  await ready.promise;
  await manager.stopAll();
  const terminal = events.filter(e => e.runId === runId && e.type === 'exit');
  assert.equal(terminal.length, 1);
  assert.equal(terminal[0].data.reason, 'stopped');
  assert.equal(manager.running, false);
});

test('interrupted rebuild invalidates previously successful cache metadata', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-cache-rebuild-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cache = createBuildCache({ root: path.join(root, 'cache') });
  const toolchains = { jdk: path.join(root, 'fake-jdk') };
  let calls = 0;
  const batch = async () => { calls++; return { exitCode: 0, stdout: '', stderr: '' }; };
  const options = { ...request, toolchains, batch };
  assert.equal((await cache.prepare(options)).cached, false);
  assert.equal((await cache.prepare(options)).cached, true);
  assert.equal(calls, 1);
  await assert.rejects(cache.prepare({ ...options, rebuild: true, batch: async () => { throw new Error('interrupted'); } }), /interrupted/);
  assert.equal((await cache.prepare(options)).cached, false);
  assert.equal(calls, 2);
});

test('cache clear waits for active compilation and subsequent prepare rebuilds', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-cache-queue-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cache = createBuildCache({ root: path.join(root, 'cache') });
  const entered = deferred(), release = deferred();
  const options = { ...request, toolchains: { jdk: path.join(root, 'fake-jdk') },
    batch: async () => { entered.resolve(); await release.promise; return { exitCode: 0, stdout: '', stderr: '' }; } };
  const pending = cache.prepare(options);
  await entered.promise;
  const clear = cache.clear();
  const again = cache.prepare(options);
  release.resolve();
  assert.equal((await pending).cached, false);
  await clear;
  assert.equal((await again).cached, false);
});

test('stream drain timeout removes all session listeners even without stream end', { timeout: 5000 }, async () => {
  const events = [], done = deferred(), entered = deferred();
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
  const manager = createRunSessionManager({ cache: { prepare: async () => built }, emit: e => events.push(e),
    runner: { batch() {}, spawn: async () => {
      entered.resolve();
      return { stdin, stdout, stderr, result: done.promise, stop: () => done.resolve({ exitCode: 124, canceled: true }) };
    } } });
  try {
    const { runId } = await manager.start(request);
    await entered.promise;
    await until(() => events.some(e => e.type === 'started'));
    done.resolve({ exitCode: 0 });
    await until(() => events.some(e => e.type === 'exit'));
    for (const stream of [stdout, stderr]) for (const name of ['data', 'end', 'close', 'error']) assert.equal(stream.listenerCount(name), 0, name);
    assert.equal(events.filter(e => e.runId === runId && e.type === 'exit').length, 1);
  } finally { await manager.stopAll(); stdin.destroy(); stdout.destroy(); stderr.destroy(); }
});
