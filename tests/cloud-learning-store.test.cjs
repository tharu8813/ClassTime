'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createLearningStore } = require('../electron/cloud/learning/queue.cjs');

async function fixture(t) {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-learning-store-'));
  t.after(() => fs.rm(userData, { recursive: true, force: true }));
  return [createLearningStore({ userData }), createLearningStore({ userData })];
}

const item = i => ({ kind: i % 2 ? 'attempt' : 'submission', enrollmentId: 'enrollment', problemId: 'p' + i, idempotencyKey: 'key-' + i, payload: { index: i } });

test('concurrent queue transactions retain every attempt and submission across store instances', async t => {
  const stores = await fixture(t);
  const account = 'student-a';
  await Promise.all(Array.from({ length: 24 }, (_, i) => stores[i % 2].enqueue(account, item(i))));
  const duplicate = await Promise.all(Array.from({ length: 8 }, (_, i) => stores[i % 2].enqueue(account, item(24))));
  assert.equal(new Set(duplicate.map(x => x.id)).size, 1);
  const initial = await stores[0].listQueue(account);
  assert.equal(initial.length, 25);
  const completed = initial.find(x => x.idempotencyKey === 'key-0');
  const failed = initial.find(x => x.idempotencyKey === 'key-1');
  await Promise.all([
    stores[0].markCompleted(account, completed.id),
    stores[1].markFailed(account, failed.id, { status: 'failed', errorCode: 'state_conflict', payloadPatch: { manifestObjectId: 'manifest' } }),
    stores[0].enqueue(account, item(25)),
    stores[1].enqueue(account, item(26)),
    stores[1].enqueue('student-b', item(99))
  ]);
  const remaining = await stores[1].listQueue(account);
  assert.equal(remaining.length, 26);
  assert.ok(!remaining.some(x => x.id === completed.id));
  assert.equal(remaining.find(x => x.id === failed.id).payload.manifestObjectId, 'manifest');
  assert.equal(remaining.find(x => x.id === failed.id).status, 'failed');
  assert.equal(await stores[0].countPending('student-b'), 1);
  assert.equal(await stores[1].resetForRetry(account), 1);
  assert.equal((await stores[0].listQueue(account, { status: 'pending' })).length, 26);
});

test('parallel problem state patches preserve unrelated problems, enrollments and fields', async t => {
  const stores = await fixture(t);
  const account = 'student-a';
  await Promise.all(Array.from({ length: 20 }, (_, i) => stores[i % 2].updateProblemState(account, 'e' + (i % 2), 'p' + i, { draftRevision: i + 1 })));
  await Promise.all([
    stores[0].updateProblemState(account, 'e0', 'p0', { lastContentFingerprint: 'saved' }),
    stores[1].updateProblemState(account, 'e0', 'p0', { conflict: { serverRevision: 4 } }),
    stores[0].updateProblemState(account, 'e0', 'p0', { fileObjects: { sha: 'obj' } })
  ]);
  for (let i = 0; i < 20; i++) assert.equal((await stores[1].getProblemState(account, 'e' + (i % 2), 'p' + i)).draftRevision, i + 1);
  const p0 = await stores[0].getProblemState(account, 'e0', 'p0');
  assert.equal(p0.lastContentFingerprint, 'saved');
  assert.deepEqual(p0.conflict, { serverRevision: 4 });
  assert.deepEqual(p0.fileObjects, { sha: 'obj' });
  assert.equal((await stores[0].getProblemState('student-b', 'e0', 'p0')).draftRevision, 0);
  // Local legacy identifiers must not traverse inherited object properties.
  await stores[0].updateProblemState(account, '__proto__', 'constructor', { draftRevision: 7 });
  assert.equal((await stores[1].getProblemState(account, '__proto__', 'constructor')).draftRevision, 7);
  assert.equal(Object.prototype.draftRevision, undefined);
});

test('replacing a lesson file forgets only the sync state of that enrollment', async t => {
  const [store] = await fixture(t);
  const account = 'student-a';
  await store.updateProblemState(account, 'e1', 'p1', { draftRevision: 5, lastContentFingerprint: 'old', conflict: { serverRevision: 6 }, liveGradeSeenId: 'grade-1' });
  await store.updateProblemState(account, 'e1', 'p2', { draftRevision: 3 });
  await store.updateProblemState(account, 'e2', 'p1', { draftRevision: 9 });
  await store.resetEnrollmentState(account, 'e1');
  const p1 = await store.getProblemState(account, 'e1', 'p1');
  assert.equal(p1.draftRevision, 0);
  assert.equal(p1.lastContentFingerprint, null);
  assert.equal(p1.conflict, null);
  assert.equal(p1.liveGradeSeenId, 'grade-1', 'a grade the student has read is not announced again');
  assert.equal((await store.getProblemState(account, 'e1', 'p2')).draftRevision, 0);
  assert.equal((await store.getProblemState(account, 'e2', 'p1')).draftRevision, 9);
  await store.resetEnrollmentState(account, 'unknown');
});

test('corrupt or incompatible persisted queue and state are not silently replaced', async t => {
  const [a,b] = await fixture(t);
  const account = 'student-a';
  await a.enqueue(account, item(0));
  await a.updateProblemState(account, 'e', 'p', { draftRevision: 1 });
  const queue = a.queuePath(account), state = a.statePath(account);
  const goodQueue = await fs.readFile(queue), goodState = await fs.readFile(state);
  for (const raw of ['{broken', '{"version":2,"items":[]}', '{"version":1,"items":[null]}']) {
    await fs.writeFile(queue, raw);
    await assert.rejects(a.enqueue(account, item(1)), { code: 'integrity_mismatch' });
    await assert.rejects(b.listQueue(account), { code: 'integrity_mismatch' });
    assert.equal(await fs.readFile(queue, 'utf8'), raw);
  }
  for (const raw of ['{broken', '{"enrollments":[]}', '{"enrollments":{"e":{"p":null}}}']) {
    await fs.writeFile(state, raw);
    await assert.rejects(a.updateProblemState(account, 'e', 'p', { draftRevision: 2 }), { code: 'integrity_mismatch' });
    await assert.rejects(b.getProblemState(account, 'e', 'p'), { code: 'integrity_mismatch' });
    assert.equal(await fs.readFile(state, 'utf8'), raw);
  }
  await fs.writeFile(queue, goodQueue);
  await fs.writeFile(state, goodState);
  await a.enqueue(account, item(1));
  assert.equal(await b.countPending(account), 2);
  assert.equal((await b.getProblemState(account, 'e', 'p')).draftRevision, 1);
});
