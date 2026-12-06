'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { writeIfUnchanged, fingerprint, LOCK_STALE_MS } = require('../core/atomic-file.cjs');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-atomic-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, 'lesson.classtime');
  fs.writeFileSync(target, 'original');
  return { root, target, lock: target + '.ct-write-lock' };
}

test('a lock left by a crashed process on this PC is reclaimed', async t => {
  const { target, lock } = setup(t);
  const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  assert.ok(Number.isSafeInteger(dead.pid));
  fs.writeFileSync(lock, JSON.stringify({ pid: dead.pid, host: os.hostname(), at: Date.now(), token: 'dead' }));
  const digest = await writeIfUnchanged(target, 'saved', fingerprint(fs.readFileSync(target)));
  assert.equal(digest, fingerprint(Buffer.from('saved')));
  assert.equal(fs.readFileSync(target, 'utf8'), 'saved');
  assert.equal(fs.existsSync(lock), false);
});

test('a live writer still blocks another save', async t => {
  const { target, lock } = setup(t);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, host: os.hostname(), at: Date.now(), token: 'live' }));
  await assert.rejects(writeIfUnchanged(target, 'saved', fingerprint(fs.readFileSync(target))), /저장 중|잠금/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'original');
  assert.ok(fs.existsSync(lock), 'a live lock is never removed by another writer');
});

test('a lock older than the stale window is reclaimed even if its PID was reused', async t => {
  const { target, lock } = setup(t);
  // Windows reuses PIDs, so a crashed writer's lock can name a live unrelated process.
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, host: os.hostname(), at: Date.now(), token: 'reused' }));
  const old = new Date(Date.now() - LOCK_STALE_MS - 60_000);
  fs.utimesSync(lock, old, old);
  await writeIfUnchanged(target, 'saved', fingerprint(fs.readFileSync(target)));
  assert.equal(fs.readFileSync(target, 'utf8'), 'saved');
  assert.equal(fs.existsSync(lock), false);
});

test('an old unreadable lock from another PC is reclaimed after the stale window', async t => {
  const { target, lock } = setup(t);
  fs.writeFileSync(lock, 'partial');
  const old = new Date(Date.now() - LOCK_STALE_MS - 60_000);
  fs.utimesSync(lock, old, old);
  await writeIfUnchanged(target, 'saved', fingerprint(fs.readFileSync(target)));
  assert.equal(fs.readFileSync(target, 'utf8'), 'saved');
  assert.equal(fs.existsSync(lock), false);
});

test('a fresh unreadable lock is a conflict, not a reason to delete someone else\'s lock', async t => {
  const { target, lock } = setup(t);
  fs.writeFileSync(lock, 'another program is writing');
  await assert.rejects(writeIfUnchanged(target, 'saved', fingerprint(fs.readFileSync(target))), /저장 중|잠금/);
  assert.equal(fs.existsSync(lock), true);
});

test('a changed target is still rejected and the lock is released', async t => {
  const { target, lock } = setup(t);
  const expected = fingerprint(fs.readFileSync(target));
  fs.writeFileSync(target, 'changed elsewhere');
  await assert.rejects(writeIfUnchanged(target, 'saved', expected), /변경되었습니다/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'changed elsewhere');
  assert.equal(fs.existsSync(lock), false);
});

test('concurrent saves serialize: exactly one wins and no lock remains', async t => {
  const { target, lock } = setup(t);
  const expected = fingerprint(fs.readFileSync(target));
  const results = await Promise.allSettled([
    writeIfUnchanged(target, 'one', expected),
    writeIfUnchanged(target, 'two', expected)
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(fs.existsSync(lock), false);
  assert.ok(['one', 'two'].includes(fs.readFileSync(target, 'utf8')));
});
