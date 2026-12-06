'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { withCacheLock } = require('../core/runtime/cache-lock.cjs');
const { createBuildCache } = require('../core/runtime/build-cache.cjs');
const { createRunSessionManager } = require('../core/runtime/run-session.cjs');
const { PassThrough } = require('node:stream');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-cache-lock-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return path.join(dir, 'cache');
}

test('another process cannot enter a held cache lease; release permits retry', { timeout: 15000 }, async t => {
  const root = await fixture(t);
  const modulePath = require.resolve('../core/runtime/cache-lock.cjs');
  const code = 'const {withCacheLock}=require(process.argv[1]); withCacheLock(process.argv[2],async()=>{process.send("held"); await new Promise(r=>process.once("message",r));}).then(()=>process.disconnect(),e=>{console.error(e);process.exit(1);});';
  const child = spawn(process.execPath, ['-e', code, modulePath, root], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const closed = once(child, 'close');
  try {
    await Promise.race([once(child, 'message'), closed.then(() => assert.fail('lease process exited early'))]);
    await assert.rejects(withCacheLock(root, () => assert.fail('overlapping lease'), { waitMs: 100 }), { code: 'CACHE_BUSY' });
    const owner = JSON.parse(await fs.readFile(root + '.lock', 'utf8'));
    assert.equal(owner.pid, child.pid);
    child.send('release');
    assert.equal((await closed)[0], 0);
    assert.equal(await withCacheLock(root, () => 'available'), 'available');
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill(); await closed.catch(() => {}); }
});

test('aborted waiter and failing operation do not delete or strand another lease', { timeout: 5000 }, async t => {
  const root = await fixture(t), ready = deferred(), release = deferred();
  const held = withCacheLock(root, async () => { ready.resolve(); await release.promise; });
  await ready.promise;
  try {
    const controller = new AbortController();
    const waiter = withCacheLock(root, () => assert.fail('must not enter'), { signal: controller.signal });
    controller.abort();
    await assert.rejects(waiter, { name: 'AbortError' });
    await fs.stat(root + '.lock');
  } finally { release.resolve(); await held; }
  await assert.rejects(withCacheLock(root, () => { throw Error('test failure'); }), /test failure/);
  await assert.rejects(fs.stat(root + '.lock'), { code: 'ENOENT' });
});

test('separate cache managers wait for the work-folder consumer before clearing', { timeout: 10000 }, async t => {
  const root = await fixture(t);
  const a = createBuildCache({ root }), b = createBuildCache({ root });
  const entered = deferred(), release = deferred();
  const opts = { owner: 'o', problemId: 'p', language: 'java', files: [{ path: 'Main.java', content: 'class Main {}' }],
    toolchains: { jdk: path.join(path.dirname(root), 'jdk') }, batch: async () => ({ exitCode: 0, stdout: '', stderr: '' }) };
  const active = a.withPrepared(opts, async built => { entered.resolve(built.work); await release.promise; });
  const work = await entered.promise;
  try {
    const clearing = b.clear();
    await new Promise(r => setTimeout(r, 100));
    assert.ok((await fs.stat(work)).isDirectory());
    release.resolve();
    await active;
    await clearing;
    await assert.rejects(fs.stat(work), { code: 'ENOENT' });
    assert.equal((await a.prepare(opts)).cached, false);
  } finally { release.resolve(); await active.catch(() => {}); }
});

test('interactive manager holds consumer lease until process result resolves', { timeout: 5000 }, async () => {
  const entered = deferred(), done = deferred(), released = deferred(), events = [];
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
  const cache = { withPrepared: async (options, use) => {
    try { return await use({ ok: true, work: os.tmpdir(), diagnostics: [], launch: () => ({ binary: 'fake' }) }); }
    finally { released.resolve(); }
  } };
  const runner = { batch() {}, spawn: async () => {
    entered.resolve();
    return { stdin, stdout, stderr, result: done.promise, stop: () => { stdout.end(); stderr.end(); done.resolve({ canceled: true, exitCode: 124 }); } };
  } };
  const manager = createRunSessionManager({ cache, runner, emit: e => events.push(e) });
  try {
    await manager.start({ owner: 'o', problemId: 'p', language: 'java', files: [] });
    await entered.promise;
    let ended = false;
    released.promise.then(() => { ended = true; });
    await Promise.resolve();
    assert.equal(ended, false);
    await manager.stopAll();
    await released.promise;
    assert.equal(events.at(-1).type, 'exit');
  } finally { await manager.stopAll(); }
});

test('stranded cache lock permits a disposable build without touching the old cache', { timeout: 5000 }, async t => {
  const root = await fixture(t), cache = createBuildCache({ root });
  await fs.mkdir(root);
  const sentinel = path.join(root, 'original.txt');
  await fs.writeFile(sentinel, 'preserved');
  // Even an incomplete lock (crash before metadata write) must not be stolen.
  await fs.writeFile(root + '.lock', '');
  const opts = { owner: 'o', problemId: 'p', language: 'java', files: [{ path: 'Main.java', content: 'class Main {}' }],
    toolchains: { jdk: path.join(path.dirname(root), 'jdk') }, batch: async () => ({ exitCode: 0, stdout: '', stderr: '' }) };
  let work;
  const returned = await cache.withPrepared(opts, async built => {
    work = built.work;
    assert.equal(built.ok, true);
    assert.equal(built.cached, false);
    assert.match(built.cacheWarning, /임시 폴더/);
    assert.ok(!work.startsWith(root + path.sep));
    assert.equal(await fs.readFile(path.join(work, 'Main.java'), 'utf8'), 'class Main {}');
    return 'done';
  }, { fallbackOnBusy: true, waitMs: 50 });
  assert.equal(returned, 'done');
  assert.equal(await fs.readFile(sentinel, 'utf8'), 'preserved');
  assert.equal(await fs.readFile(root + '.lock', 'utf8'), '');
  await assert.rejects(fs.stat(work), { code: 'ENOENT' });
});

test('temporary fallback never reruns a failing consumer or bypasses cancellation', { timeout: 5000 }, async t => {
  const root = await fixture(t), cache = createBuildCache({ root });
  const opts = { owner: 'o', problemId: 'p', language: 'java', files: [{ path: 'Main.java', content: 'class Main {}' }],
    toolchains: { jdk: path.join(path.dirname(root), 'jdk') }, batch: async () => ({ exitCode: 0, stdout: '', stderr: '' }) };
  let calls = 0;
  await assert.rejects(cache.withPrepared(opts, () => {
    calls++;
    throw Object.assign(Error('consumer failure'), { code: 'CACHE_BUSY' });
  }, { fallbackOnBusy: true, waitMs: 50 }), /consumer failure/);
  assert.equal(calls, 1);
  await fs.writeFile(root + '.lock', '');
  const controller = new AbortController();
  const waiting = cache.withPrepared({ ...opts, signal: controller.signal }, () => assert.fail('canceled consumer'), { fallbackOnBusy: true, waitMs: 1000 });
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  assert.equal(await fs.readFile(root + '.lock', 'utf8'), '');
});

test('disposable cache is removed even if its consumer rejects', { timeout: 5000 }, async t => {
  const root = await fixture(t), cache = createBuildCache({ root });
  await fs.writeFile(root + '.lock', '');
  const opts = { owner: 'o', problemId: 'p', language: 'java', files: [{ path: 'Main.java', content: 'class Main {}' }],
    toolchains: { jdk: path.join(path.dirname(root), 'jdk') }, batch: async () => ({ exitCode: 0, stdout: '', stderr: '' }) };
  let work;
  await assert.rejects(cache.withPrepared(opts, built => {
    work = built.work;
    throw Error('temporary consumer failed');
  }, { fallbackOnBusy: true, waitMs: 50 }), /temporary consumer failed/);
  assert.ok(work);
  await assert.rejects(fs.stat(work), { code: 'ENOENT' });
  assert.equal(await fs.readFile(root + '.lock', 'utf8'), '');
});
