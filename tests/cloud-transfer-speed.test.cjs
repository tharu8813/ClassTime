'use strict';
// Uploads/downloads must run in parallel and a slow upload must not be cut off by the 10 s answer timeout.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mapPool, BLOB_CONCURRENCY } = require('../electron/cloud/pool.cjs');
const { createApiClient } = require('../electron/cloud/api-client.cjs');
const { reconstructWorkspaceFromDraft } = require('../electron/cloud/sync/mapper.cjs');

const tick = ms => new Promise(resolve => setTimeout(resolve, ms));

test('mapPool keeps order, respects the limit and starts nothing after a failure', async () => {
  let active = 0, peak = 0;
  const out = await mapPool([1, 2, 3, 4, 5, 6, 7], async n => {
    peak = Math.max(peak, ++active);
    await tick(8 - n);
    active--;
    return n * 2;
  }, 3);
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
  assert.equal(peak, 3);
  assert.deepEqual(await mapPool([], async () => 1), []);

  const started = [];
  await assert.rejects(mapPool([0, 1, 2, 3, 4, 5], async n => { started.push(n); await tick(2); throw new Error('stop'); }, 2), /stop/);
  await tick(10);
  assert.deepEqual(started, [0, 1]);
});

test('a downloaded draft fetches its blobs in parallel, each distinct blob once, in the right places', async () => {
  let active = 0, peak = 0;
  const calls = [];
  const jar = Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(40)]);
  const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, problemId: 'p1', path: `F${i}.java`, position: i, objectId: `o${i % 10}`, sha256: null }));
  const ws = await reconstructWorkspaceFromDraft({
    workspace: { id: 'w', title: '수업' },
    libraries: [{ id: 'l1', name: 'a.jar', objectId: 'lib' }],
    lessons: [{ id: 'les', title: '1', position: 0 }],
    problems: [{ id: 'p1', lessonId: 'les', title: '문제', type: 'console', points: 10, settings: { language: 'java' }, position: 0 }],
    projectNodes: nodes
  }, { resolveBlob: async ({ objectId }) => {
    calls.push(objectId);
    peak = Math.max(peak, ++active);
    await tick(5);
    active--;
    return objectId === 'lib' ? jar : Buffer.from(`body-${objectId}`);
  } });
  assert.equal(peak, BLOB_CONCURRENCY);
  assert.equal(calls.length, 11);
  assert.equal(new Set(calls).size, 11);
  assert.deepEqual(ws.lessons[0].problems[0].files.map(f => f.content), nodes.map(n => `body-${n.objectId}`));
  assert.equal(ws.libraries[0].data, jar.toString('base64'));
});

test('an upload gets answer time for its size; small requests keep the short timeout', async () => {
  const slow = delay => async (_url, { signal }) => {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, delay);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    });
    return new Response('{"data":{}}', { status: 200 });
  };
  const api = createApiClient({ baseUrl: 'http://127.0.0.1:1', fetch: slow(150), timeouts: { connectMs: 40, totalMs: 1000, uploadMs: 2000 } });
  const big = Buffer.alloc(50_000); // 40 ms + 1000 ms
  assert.equal((await api.uploadBinary('/v1/storage/uploads/x', big, { auth: false, retry: false })).status, 200);
  await assert.rejects(api.uploadBinary('/v1/storage/uploads/x', Buffer.alloc(10), { auth: false, retry: false }), { code: 'network_timeout' });
  await assert.rejects(api.request('GET', '/v1/me', { auth: false, retry: false }), { code: 'network_timeout' });
  assert.equal((await api.request('POST', '/v1/me', { auth: false, retry: false, upload: true, body: {} })).status, 200);
});
