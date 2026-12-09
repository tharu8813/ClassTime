'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createApiClient } = require('../electron/cloud/api-client.cjs');
const { createStorageClient, sha256Hex, LIMITS } = require('../electron/cloud/sync/storage-client.cjs');
const { startFakeWorkspaceCloud, TEACHER_USER } = require('./helpers/cloud-workspace-fake-server.cjs');

async function setupStorage(t, serverOptions = {}) {
  const fake = await startFakeWorkspaceCloud(serverOptions);
  t.after(fake.close);
  const tok = fake.issue(TEACHER_USER);
  const auth = {
    getAccessToken: async () => tok.access_token,
    handleUnauthorized: async () => null
  };
  const api = createApiClient({
    baseUrl: fake.base,
    fetch: globalThis.fetch,
    role: 'teacher',
    version: '2.0.1',
    auth,
    sleep: async () => {}
  });
  const storage = createStorageClient({ api });
  return { fake, storage, wsId: crypto.randomUUID() };
}

test('업로드 예약 → 본문 전송 → SHA-256 검증 → 다운로드 무결성 확인 및 중복 업로드 방지', async t => {
  const { fake, storage, wsId } = await setupStorage(t);
  const data = Buffer.from('hello-classtime-storage-blob-content', 'utf8');
  const progressEvents = [];

  const first = await storage.uploadBlob({
    purpose: 'workspace_file',
    buffer: data,
    scope: { workspaceId: wsId },
    onProgress: p => progressEvents.push(p)
  });
  assert.equal(first.alreadyStored, false);
  assert.equal(first.sha256, sha256Hex(data));
  assert.equal(first.sizeBytes, data.length);
  assert.ok(progressEvents.length >= 2);

  // Same content in same scope skips PUT (client dedup + server alreadyStored)
  const putCountBefore = fake.state.calls.filter(c => c.method === 'PUT').length;
  const second = await storage.uploadBlob({ purpose: 'workspace_file', buffer: data, scope: { workspaceId: wsId } });
  assert.equal(second.alreadyStored, true);
  assert.equal(second.objectId, first.objectId);

  // Even after clearing client cache, server returns alreadyStored: true
  storage.clearKnownObjects();
  const third = await storage.uploadBlob({ purpose: 'workspace_file', buffer: data, scope: { workspaceId: wsId } });
  assert.equal(third.alreadyStored, true);
  assert.equal(fake.state.calls.filter(c => c.method === 'PUT').length, putCountBefore);

  const downloaded = await storage.downloadBlob({ objectId: first.objectId, expectedSha256: first.sha256 });
  assert.deepEqual(downloaded.buffer, data);
  assert.equal(downloaded.sha256, first.sha256);

  const usage = await storage.getStorageUsage();
  assert.equal(usage.usedBytes, data.length);

  const del = await storage.deleteObject({ objectId: first.objectId });
  assert.equal(del.status, 'delete_pending');
});

test('변조된 다운로드 바이트는 integrity_mismatch로 거부된다', async t => {
  const { fake, storage, wsId } = await setupStorage(t);
  const data = Buffer.from('original-integrity-bytes', 'utf8');
  const stored = await storage.uploadBlob({ purpose: 'library', buffer: data, scope: { workspaceId: wsId } });

  fake.state.faults.corruptNextDownload = true;
  await assert.rejects(
    () => storage.downloadBlob({ objectId: stored.objectId, expectedSha256: stored.sha256 }),
    err => err.code === 'integrity_mismatch'
  );
});

test('만료된 예약(410) 복구, 503 재시도, 크기 초과 및 할당량 초과(422) 처리', async t => {
  const { fake, storage, wsId } = await setupStorage(t, { quotaLimitBytes: 100 });
  const data = Buffer.from('x'.repeat(60));

  fake.state.faults.expireNextReservation = true;
  fake.state.faults.nextUploadStatus = 503;
  // First PUT gets 503 -> retried -> gets 410 gone -> re-reserves -> succeeds!
  const res = await storage.uploadBlob({ purpose: 'workspace_file', buffer: data, scope: { workspaceId: wsId } });
  assert.equal(res.alreadyStored, false);

  // Exceeds quota (60 + 60 > 100)
  await assert.rejects(
    () => storage.uploadBlob({ purpose: 'workspace_file', buffer: Buffer.from('y'.repeat(60)), scope: { workspaceId: wsId } }),
    err => err.code === 'quota_exceeded'
  );

  // Exceeds 25MB object limit locally before hitting network
  const tooBig = Buffer.alloc(LIMITS.maxObjectBytes + 1);
  await assert.rejects(
    () => storage.uploadBlob({ purpose: 'library', buffer: tooBig, scope: { workspaceId: wsId } }),
    err => err.code === 'file_too_large'
  );
});

test('AbortSignal로 업로드 및 다운로드를 취소할 수 있다', async t => {
  const { fake, storage, wsId } = await setupStorage(t);
  const data = Buffer.from('cancel-me-bytes', 'utf8');
  const stored = await storage.uploadBlob({ purpose: 'workspace_file', buffer: data, scope: { workspaceId: wsId } });

  fake.state.faults.delayUploadMs = 150;
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(
    () => storage.uploadBlob({ purpose: 'workspace_file', buffer: Buffer.from('another-blob'), scope: { workspaceId: wsId }, signal: ac.signal }),
    err => err.name === 'AbortError'
  );

  const ac2 = new AbortController();
  ac2.abort();
  await assert.rejects(
    () => storage.downloadBlob({ objectId: stored.objectId, signal: ac2.signal }),
    err => err.name === 'AbortError'
  );
});
