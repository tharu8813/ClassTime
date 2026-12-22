'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWorkspace } = require('../core/workspace.cjs');
const { WorkspaceStore, openWorkspace, updateWorkspace } = require('../core/workspace-store.cjs');
const { createApiClient } = require('../electron/cloud/api-client.cjs');
const { createCloudAuth } = require('../electron/cloud/auth.cjs');
const { createCloudStatus } = require('../electron/cloud/status.cjs');
const { createSessionStore } = require('../electron/cloud/session-store.cjs');
const { createCloudWorkspaceSyncEngine, MAX_CONCURRENT_BLOB_UPLOADS } = require('../electron/cloud/sync/engine.cjs');
const { createSyncQueue } = require('../electron/cloud/sync/queue.cjs');
const { accountIdHash } = require('../electron/cloud/sync/cache.cjs');
const { startFakeWorkspaceCloud, TEACHER_USER, SECOND_USER, PUBLISHABLE_KEY } = require('./helpers/cloud-workspace-fake-server.cjs');
const { fakeSafeStorage } = require('./helpers/cloud-fake-server.cjs');

function makeSampleWorkspace(title = 'Java 기초 수업') {
  const ws = createWorkspace(title);
  // Minimal valid ZIP header for .jar library
  const jarBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 0x41)]);
  ws.libraries.push({
    id: 'lib-1',
    name: 'helper.jar',
    data: jarBytes.toString('base64'),
    purpose: 'classpath'
  });
  const bigCode = 'public class Big {\n' + '  // padding\n'.repeat(3000) + '}\n';
  const imgB64 = Buffer.alloc(1500, 0x89).toString('base64');
  ws.lessons.push({
    id: 'lesson-1',
    title: '1차시',
    settings: {},
    problems: [{
      id: 'prob-1',
      title: '출력 문제',
      description: `설명입니다.\n![img](data:image/png;base64,${imgB64})`,
      type: 'console',
      points: 10,
      settings: { language: 'java' },
      teacherNotes: '교사 전용 메모(비공개)',
      referenceCode: { 'file-1': 'public class Main { public static void main(String[] a) { System.out.println("ok"); } }' },
      libraryIds: ['lib-1'],
      files: [
        { id: 'file-1', path: 'Main.java', content: 'public class Main {}', readOnly: false },
        { id: 'file-2', path: 'Big.java', content: bigCode, readOnly: true }
      ],
      tests: [{ id: 'test-1', type: 'console', input: '', expectedOutput: 'ok', weight: 1, required: true }]
    }]
  });
  return ws;
}

async function createTestHarness(t, { online = true, fakeServer = null, fetchImpl = globalThis.fetch } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-sync-engine-'));
  const fake = fakeServer || await startFakeWorkspaceCloud();

  let isOnlineFlag = online;
  const events = [];
  const eventBus = new EventEmitter();
  const config = {
    authConfigured: true,
    apiConfigured: true,
    webConfigured: false,
    supabaseUrl: fake.base,
    publishableKey: PUBLISHABLE_KEY,
    apiBaseUrl: fake.base
  };
  const status = createCloudStatus({ config, isOnline: () => isOnlineFlag });
  const store = createSessionStore({ userData: dir, safeStorage: fakeSafeStorage() });
  const auth = createCloudAuth({ config, fetch: fetchImpl, store, status });
  const api = createApiClient({ baseUrl: fake.base, fetch: fetchImpl, role: 'teacher', version: '2.0.1', auth, status, sleep: async () => {} });
  auth.setApi(api);

  const engine = createCloudWorkspaceSyncEngine({
    auth,
    api,
    status,
    userData: dir,
    backoffOptions: { baseMs: 20, maxMs: 200 },
    onEvent: ev => {
      events.push(ev);
      eventBus.emit(ev.type, ev);
    }
  });
  t.after(async () => {
    engine.close();
    if (!fakeServer) await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return {
    dir,
    fake,
    auth,
    status,
    engine,
    events,
    eventBus,
    setOnline: val => { isOnlineFlag = val; }
  };
}

test('워크스페이스 최초 업로드 → 다른 PC 다운로드 → 증분 동기화 및 중복 블롭 생략', async t => {
  const h = await createTestHarness(t);
  await h.auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });

  const fileA = path.join(h.dir, 'teacher-a.classworkspace');
  const ws = makeSampleWorkspace('1학기 수업');
  const s = new WorkspaceStore(fileA, { create: true });
  const saved = s.save(ws, 0, 'create');
  s.close();

  const uploaded = await h.engine.uploadWorkspace({ filename: fileA });
  assert.equal(uploaded.status, 'synced');
  assert.ok(uploaded.cloudWorkspaceId);
  assert.equal(uploaded.draftRevision, 2);

  // Download to a second file (simulating another PC)
  const fileB = path.join(h.dir, 'teacher-b.classworkspace');
  const downloaded = await h.engine.downloadWorkspace({ cloudWorkspaceId: uploaded.cloudWorkspaceId, targetPath: fileB });
  assert.equal(downloaded.status, 'downloaded');
  const loadedB = openWorkspace(fileB);
  assert.equal(loadedB.workspace.title, '1학기 수업');
  assert.equal(loadedB.workspace.lessons[0].problems[0].teacherNotes, '교사 전용 메모(비공개)');
  assert.equal(loadedB.workspace.libraries.length, 1);
  assert.equal(loadedB.workspace.lessons[0].problems[0].files.length, 2);

  // Incremental sync: modify only problem title, library & big file must NOT be re-uploaded
  const putCountBefore = h.fake.state.calls.filter(c => c.method === 'PUT').length;
  updateWorkspace(fileA, store => {
    const cur = store.load();
    const next = structuredClone(cur.workspace);
    next.lessons[0].problems[0].title = '수정된 문제 제목';
    store.save(next, cur.revision, 'manual');
  });

  const synced = await h.engine.syncWorkspace({ filename: fileA });
  assert.equal(synced.status, 'synced');
  assert.equal(synced.changesApplied, 1, 'only the changed problem should be sent');
  assert.equal(synced.blobsUploaded, 0, 'unchanged blobs must not be re-uploaded');
  assert.equal(h.fake.state.calls.filter(c => c.method === 'PUT').length, putCountBefore);
});

test('동시 수정 충돌(409) 감지 시 로컬 파일을 덮어쓰지 않고 모든 해결 전략을 지원한다', async t => {
  const hA = await createTestHarness(t);
  const hB = await createTestHarness(t, { fakeServer: hA.fake });
  await hA.auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });
  await hB.auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });

  const fileA = path.join(hA.dir, 'pc-a.classworkspace');
  const fileB = path.join(hB.dir, 'pc-b.classworkspace');
  const s = new WorkspaceStore(fileA, { create: true });
  s.save(makeSampleWorkspace('원본'), 0, 'create');
  s.close();

  const up = await hA.engine.uploadWorkspace({ filename: fileA });
  await hB.engine.downloadWorkspace({ cloudWorkspaceId: up.cloudWorkspaceId, targetPath: fileB });

  // PC A edits and pushes -> remote revision advances
  updateWorkspace(fileA, store => {
    const cur = store.load();
    const next = structuredClone(cur.workspace);
    next.lessons[0].problems[0].title = 'PC-A 수정';
    store.save(next, cur.revision, 'manual');
  });
  await hA.engine.syncWorkspace({ filename: fileA });

  // PC B also edits locally and tries to sync -> 409 conflict!
  updateWorkspace(fileB, store => {
    const cur = store.load();
    const next = structuredClone(cur.workspace);
    next.lessons[0].problems[0].title = 'PC-B 수정';
    store.save(next, cur.revision, 'manual');
  });
  const bytesBeforeConflict = fs.readFileSync(fileB);
  const conflictRes = await hB.engine.syncWorkspace({ filename: fileB });
  assert.equal(conflictRes.status, 'conflict');
  assert.equal(conflictRes.conflict.items.length, 1);
  assert.equal(conflictRes.conflict.items[0].status, 'modified_both');
  const shown = hB.engine.getConflictDetail({ filename: fileB });
  assert.equal(shown.diffs[0].change, 'modified');
  assert.match(shown.diffs[0].detail, /양쪽에서 고침$/, 'the dialog shows words, not status codes');
  assert.ok(Date.parse(shown.local.updatedAt) > 0);
  assert.deepEqual(fs.readFileSync(fileB), bytesBeforeConflict, 'local file bytes must be untouched on conflict');

  // Strategy 1: keep_local_save_remote_copy
  const remoteCopyPath = path.join(hB.dir, 'remote-copy.classworkspace');
  const res1 = await hB.engine.resolveConflict({ filename: fileB, strategy: 'keep_local_save_remote_copy', copyTargetPath: remoteCopyPath });
  assert.equal(res1.status, 'resolved');
  assert.equal(openWorkspace(fileB).workspace.lessons[0].problems[0].title, 'PC-B 수정');
  assert.equal(openWorkspace(remoteCopyPath).workspace.lessons[0].problems[0].title, 'PC-A 수정');

  // Re-trigger conflict on PC B, then test replace_local_with_remote (creates automatic backup first!)
  const conflictRes2 = await hB.engine.syncWorkspace({ filename: fileB });
  assert.equal(conflictRes2.status, 'conflict');
  const res2 = await hB.engine.resolveConflict({ filename: fileB, strategy: 'replace_local_with_remote' });
  assert.equal(res2.status, 'resolved');
  assert.ok(fs.existsSync(res2.backupPath), 'automatic backup must be created before applying remote');
  assert.equal(openWorkspace(fileB).workspace.lessons[0].problems[0].title, 'PC-A 수정');

  // Edit PC B again, PC A also pushes again, then test force_push_local_over_remote
  updateWorkspace(fileA, store => {
    const cur = store.load();
    const next = structuredClone(cur.workspace);
    next.lessons[0].problems[0].title = 'PC-A 또 수정';
    store.save(next, cur.revision, 'manual');
  });
  await hA.engine.syncWorkspace({ filename: fileA });

  updateWorkspace(fileB, store => {
    const cur = store.load();
    const next = structuredClone(cur.workspace);
    next.lessons[0].problems[0].title = 'PC-B 강제 반영';
    store.save(next, cur.revision, 'manual');
  });
  const conflictRes3 = await hB.engine.syncWorkspace({ filename: fileB });
  assert.equal(conflictRes3.status, 'conflict');
  const res3 = await hB.engine.resolveConflict({ filename: fileB, strategy: 'force_push_local_over_remote' });
  assert.equal(res3.status, 'resolved');
  const pullA = await hA.engine.pullWorkspace({ filename: fileA });
  assert.equal(pullA.status, 'pulled');
  assert.equal(openWorkspace(fileA).workspace.lessons[0].problems[0].title, 'PC-B 강제 반영');
});

test('오프라인 편집, 자동 동기화 debounce·병합, 재연결 시 자동 동기화 및 강제 종료 복구', async t => {
  const h = await createTestHarness(t);
  await h.auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });

  const file = path.join(h.dir, 'offline-sync.classworkspace');
  const s = new WorkspaceStore(file, { create: true });
  s.save(makeSampleWorkspace('오프라인 수업'), 0, 'create');
  s.close();
  await h.engine.uploadWorkspace({ filename: file });

  // Enable auto-sync with short debounce
  h.engine.setAutoSync({ enabled: true, debounceMs: 120 });

  // Go offline & perform rapid local saves -> coalesced into 1 queue item
  h.setOnline(false);
  for (let i = 1; i <= 3; i++) {
    updateWorkspace(file, store => {
      const cur = store.load();
      const next = structuredClone(cur.workspace);
      next.title = `오프라인 수정 ${i}`;
      store.save(next, cur.revision, 'autosave');
      h.engine.notifyLocalSave({ filename: file, workspace: next, revision: cur.revision + 1, reason: 'autosave' });
    });
  }

  // Wait for the debounced enqueue, not an assumed wall-clock delay.
  await once(h.eventBus, 'queue_updated', { signal: AbortSignal.timeout(10_000) });
  const qState = h.engine.getQueueState();
  assert.equal(qState.pending, 1, 'rapid saves should coalesce into one queue entry');
  assert.equal(openWorkspace(file).workspace.title, '오프라인 수정 3');

  // Simulate crash recovery: leave an in_flight item in SQLite queue, then recoverOnStartup
  const rawQueue = createSyncQueue({ userData: h.dir });
  const accHash = accountIdHash(TEACHER_USER.id);
  rawQueue.claimNext({ accountIdHash: accHash });
  rawQueue.close();

  const recovered = h.engine.recoverOnStartup();
  assert.equal(recovered.resetInFlight, 1);

  // Reconnect -> handleConnectivityChange('online') flushes queue automatically
  // Subscribe before reconnect so even a fast flush cannot race the listener.
  const flushed = once(h.eventBus, 'queue_updated', { signal: AbortSignal.timeout(10_000) });
  h.setOnline(true);
  h.engine.handleConnectivityChange('online');
  await flushed;
  assert.equal(h.engine.getQueueState().pending, 0, 'automatic reconnect must drain the queue');

  // Verify remote received the latest coalesced edit
  const exported = path.join(h.dir, 'verify-export.classworkspace');
  const readStore = new WorkspaceStore(file);
  let link;
  try { link = readStore.getCloudLink(); } finally { readStore.close(); }
  await h.engine.exportWorkspace({ cloudWorkspaceId: link.cloudWorkspaceId, targetPath: exported });
  assert.equal(openWorkspace(exported).workspace.title, '오프라인 수정 3');
  const exportStore = new WorkspaceStore(exported);
  try {
    assert.equal(exportStore.getCloudLink(), null, 'exported file must remain standalone offline');
  } finally { exportStore.close(); }
});

const editTitle = (file, title) => updateWorkspace(file, store => {
  const cur = store.load(), next = structuredClone(cur.workspace);
  next.title = title;
  return store.save(next, cur.revision, 'autosave');
});
async function linkedFile(h, title) {
  await h.auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });
  const file = path.join(h.dir, 'linked.classworkspace');
  const s = new WorkspaceStore(file, { create: true });
  s.save(makeSampleWorkspace(title), 0, 'create'); s.close();
  await h.engine.uploadWorkspace({ filename: file });
  return file;
}

test('교사 앱은 자동 온라인 저장을 켠 채로 시작한다', () => {
  const main = fs.readFileSync(path.join(__dirname, '../electron/main.cjs'), 'utf8');
  assert.match(main, /autoSyncDefault: !collaborationReviewEnabled/);
});

test('같은 강의의 동기화가 겹쳐도 다른 PC의 수정으로 오인하지 않는다', async t => {
  const h = await createTestHarness(t);
  const file = await linkedFile(h, '겹침 검증');
  editTitle(file, '겹친 저장');
  const results = await Promise.all([1, 2, 3].map(() => h.engine.syncWorkspace({ filename: file })));
  assert.deepEqual(results.map(r => r.status), ['synced', 'up_to_date', 'up_to_date']);
  assert.equal(h.engine.getStatus(file).hasConflict, false);
  assert.equal(h.engine.getStatus(file).hasLocalChanges, false);
});

test('백그라운드 전송은 열린 강의를 서버 내용으로 바꾸지 않는다', async t => {
  const h = await createTestHarness(t);
  const file = await linkedFile(h, '열린 강의');
  const id = h.engine.getStatus(file).cloudWorkspaceId;
  h.engine.enqueueSync(file);
  h.fake.state.workspaces.get(id).draftRevision++;
  const before = fs.readFileSync(file);
  await h.engine.flushQueue();
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(h.engine.getQueueState().pending, 0);
});

test('일시 오류로 실패한 자동 저장은 다시 고치지 않아도 재시도한다', async t => {
  const h = await createTestHarness(t);
  const file = await linkedFile(h, '재시도');
  h.engine.setAutoSync({ enabled: true, debounceMs: 100 });
  const saved = editTitle(file, '재시도할 수정');
  // The API client retries a few times by itself, so the outage has to last longer than one answer.
  let down = true;
  Object.defineProperty(h.fake.state.faults, 'nextPatchStatus', { get: () => (down ? 503 : null), set() {} });
  h.engine.notifyLocalSave({ filename: file, workspace: saved.workspace, revision: saved.revision, reason: 'autosave' });
  const [failed] = await once(h.eventBus, 'sync_error', { signal: AbortSignal.timeout(10_000) });
  assert.equal(failed.code, 'upstream_unavailable');
  assert.ok(failed.message);
  down = false;
  await once(h.eventBus, 'synced', { signal: AbortSignal.timeout(10_000) });
  assert.equal(h.engine.getStatus(file).hasLocalChanges, false);
});

test('계정 전환 시 캐시·대기열 격리 및 세션 만료 시 로컬 작업 보호', async t => {
  const h = await createTestHarness(t);
  await h.auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });

  const file = path.join(h.dir, 'account-isolation.classworkspace');
  const s = new WorkspaceStore(file, { create: true });
  s.save(makeSampleWorkspace('계정 A 수업'), 0, 'create');
  s.close();
  await h.engine.uploadWorkspace({ filename: file });

  // Switch to SECOND_USER
  await h.auth.signOut({ scope: 'local' });
  await h.auth.signIn({ email: SECOND_USER.email, password: SECOND_USER.password });
  h.engine.handleAccountChange(SECOND_USER.id);

  const st = h.engine.getStatus(file);
  assert.equal(st.accountMismatch, true);
  await assert.rejects(() => h.engine.syncWorkspace({ filename: file }), err => err.code === 'account_mismatch');
  assert.equal(h.engine.getQueueState().pending, 0, 'account B must not see account A queue');

  // Unlink preserves local workspace intact
  const unlinked = h.engine.unlinkWorkspace({ filename: file });
  assert.equal(unlinked.unlinked, true);
  assert.equal(openWorkspace(file).workspace.title, '계정 A 수업');
});

test('클라우드 워크스페이스 삭제·복원, 버전, 백업 및 취소 동작', async t => {
  const h = await createTestHarness(t);
  await h.auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });

  const file = path.join(h.dir, 'lifecycle.classworkspace');
  const s = new WorkspaceStore(file, { create: true });
  s.save(makeSampleWorkspace('수명주기 수업'), 0, 'create');
  s.close();

  const up = await h.engine.uploadWorkspace({ filename: file });
  const ver = await h.engine.createVersion({ cloudWorkspaceId: up.cloudWorkspaceId, filename: file, label: 'v1' });
  assert.equal(ver.label, 'v1');
  assert.equal((await h.engine.listVersions({ cloudWorkspaceId: up.cloudWorkspaceId })).items.length, 1);

  const bkp = await h.engine.createBackup({ cloudWorkspaceId: up.cloudWorkspaceId, filename: file });
  assert.ok(bkp.id);
  assert.equal((await h.engine.listBackups({ cloudWorkspaceId: up.cloudWorkspaceId })).items.length, 1);

  await h.engine.deleteCloudWorkspace({ cloudWorkspaceId: up.cloudWorkspaceId });
  assert.equal((await h.engine.listCloudWorkspaces()).items.length, 0);
  await h.engine.restoreCloudWorkspace({ cloudWorkspaceId: up.cloudWorkspaceId });
  assert.equal((await h.engine.listCloudWorkspaces()).items.length, 1);
  // A server without the permanent deletion endpoint answers 404: the message says so, nothing is lost.
  await assert.rejects(h.engine.purgeCloudWorkspace({ cloudWorkspaceId: up.cloudWorkspaceId }), /영구 삭제하지 못했습니다/);

  // Cancellation during upload
  h.fake.state.faults.delayUploadMs = 150;
  const file2 = path.join(h.dir, 'cancel-upload.classworkspace');
  const s2 = new WorkspaceStore(file2, { create: true });
  s2.save(makeSampleWorkspace('취소 테스트'), 0, 'create');
  s2.close();

  const transferId = 'tx-cancel-1';
  const p = h.engine.uploadWorkspace({ filename: file2, transferId });
  setTimeout(() => h.engine.cancelTransfer({ transferId }), 30);
  await assert.rejects(() => p, err => err.code === 'sync_cancelled');
});

function makeManyBlobsWorkspace(title, blobCount, { prefix = 'blob', startIndex = 0 } = {}) {
  const ws = createWorkspace(title);
  for (let i = 0; i < blobCount; i++) {
    const idx = startIndex + i;
    const jarBytes = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from(`${prefix}-${idx}-`.padEnd(128, String.fromCharCode(65 + (idx % 26))))
    ]);
    ws.libraries.push({
      id: `${prefix}-lib-${idx}`,
      name: `${prefix}-${idx}.jar`,
      data: jarBytes.toString('base64'),
      purpose: 'classpath'
    });
  }
  return ws;
}

test('블롭 병렬 업로드 동시성 상한(MAX_CONCURRENT_BLOB_UPLOADS = 6) 및 RATE_LIMIT_USER 한도 준수', async t => {
  assert.equal(MAX_CONCURRENT_BLOB_UPLOADS, 6);
  let inFlight = 0;
  let maxInFlight = 0;
  let totalApiRequests = 0;

  const instrumentedFetch = async (url, init = {}) => {
    const target = String(url);
    const method = (init.method || 'GET').toUpperCase();
    if (target.includes('/v1/')) totalApiRequests++;
    if (method === 'PUT' && target.includes('/v1/storage/uploads/')) {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 40);
          init.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          }, { once: true });
        });
        return await globalThis.fetch(url, init);
      } finally {
        inFlight--;
      }
    }
    return globalThis.fetch(url, init);
  };

  const h = await createTestHarness(t, { fetchImpl: instrumentedFetch });
  await h.auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });

  const file = path.join(h.dir, 'parallel-10.classworkspace');
  const s = new WorkspaceStore(file, { create: true });
  s.save(makeManyBlobsWorkspace('병렬 업로드 수업', 10), 0, 'create');
  s.close();

  const uploaded = await h.engine.uploadWorkspace({ filename: file });
  assert.equal(uploaded.status, 'synced');
  assert.equal(maxInFlight, MAX_CONCURRENT_BLOB_UPLOADS, 'concurrent PUT uploads must reach MAX_CONCURRENT_BLOB_UPLOADS (6)');
  assert.ok(maxInFlight <= MAX_CONCURRENT_BLOB_UPLOADS, 'concurrent PUT uploads must not exceed cap');
  assert.ok(totalApiRequests <= 120, `total API requests (${totalApiRequests}) must stay well within RATE_LIMIT_USER (120/60s)`);
  assert.equal(h.fake.state.calls.filter(c => c.method === 'PUT' && c.path.startsWith('/v1/storage/uploads/')).length, 10);
  const progress = h.events.filter(e => e.type === 'transfer_progress' && e.phase === 'uploading_blobs' && Number.isSafeInteger(e.blobsCompleted));
  assert.deepEqual(progress.map(e => e.blobsCompleted), Array.from({length:11}, (_, i) => i));
  assert.equal(progress.at(-1).blobTotal, 10);
  assert.equal(progress.at(-1).bytesCompleted, progress.at(-1).bytesTotal);
  assert.equal(progress.at(-1).bytesUploaded, progress.at(-1).bytesTotal);
  assert.equal(new Set(progress.map(e => e.transferId)).size, 1);

  const downloadedFile = path.join(h.dir, 'parallel-10-dl.classworkspace');
  await h.engine.downloadWorkspace({ cloudWorkspaceId: uploaded.cloudWorkspaceId, targetPath: downloadedFile });
  assert.equal(openWorkspace(downloadedFile).workspace.libraries.length, 10);
});

test('병렬 업로드 중 POST /v1/storage/uploads 동일 해시 중복 생략(alreadyStored: true) 및 신규 블롭 병렬 처리', async t => {
  const hA = await createTestHarness(t);
  const hB = await createTestHarness(t, { fakeServer: hA.fake });
  await hA.auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });
  await hB.auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });

  const fileA = path.join(hA.dir, 'dedup-a.classworkspace');
  const wsA = makeManyBlobsWorkspace('중복 생략 테스트', 4, { prefix: 'shared' });
  const sA = new WorkspaceStore(fileA, { create: true });
  sA.save(wsA, 0, 'create');
  sA.close();

  const up = await hA.engine.uploadWorkspace({ filename: fileA });

  // Download on engine B (empty knownObjects cache) and add 3 duplicate-content libs + 3 brand-new libs.
  const fileB = path.join(hB.dir, 'dedup-b.classworkspace');
  await hB.engine.downloadWorkspace({ cloudWorkspaceId: up.cloudWorkspaceId, targetPath: fileB });
  updateWorkspace(fileB, store => {
    const cur = store.load();
    const next = structuredClone(cur.workspace);
    for (let i = 0; i < 3; i++) {
      next.libraries.push({
        id: `dup-alias-${i}`,
        name: `dup-alias-${i}.jar`,
        data: wsA.libraries[i].data,
        purpose: 'classpath'
      });
    }
    const newWs = makeManyBlobsWorkspace('extra', 3, { prefix: 'fresh' });
    next.libraries.push(...newWs.libraries);
    store.save(next, cur.revision, 'manual');
  });

  const postBefore = hA.fake.state.calls.filter(c => c.method === 'POST' && c.path === '/v1/storage/uploads').length;
  const putBefore = hA.fake.state.calls.filter(c => c.method === 'PUT' && c.path.startsWith('/v1/storage/uploads/')).length;

  const synced = await hB.engine.syncWorkspace({ filename: fileB });
  assert.equal(synced.status, 'synced');
  assert.equal(synced.blobsUploaded, 3, 'only the 3 new blobs should require PUT upload');
  assert.equal(synced.blobsSkipped, 4, '1 unchanged unique blob + 3 alreadyStored deduplicated blobs should be skipped');

  const postAfter = hA.fake.state.calls.filter(c => c.method === 'POST' && c.path === '/v1/storage/uploads').length;
  const putAfter = hA.fake.state.calls.filter(c => c.method === 'PUT' && c.path.startsWith('/v1/storage/uploads/')).length;
  assert.equal(postAfter - postBefore, 6, 'all 6 new/alias blobs reserve via POST');
  assert.equal(putAfter - putBefore, 3, 'alreadyStored: true blobs must skip PUT');
});

test('병렬 블롭 업로드 중 AbortSignal 취소 전파 시 나머지 블롭 업로드를 중단하고 sync_cancelled 반환', async t => {
  let putStarted = 0;
  const instrumentedFetch = async (url, init = {}) => {
    const target = String(url);
    const method = (init.method || 'GET').toUpperCase();
    if (method === 'PUT' && target.includes('/v1/storage/uploads/')) {
      putStarted++;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 150);
        init.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
    }
    return globalThis.fetch(url, init);
  };

  const h = await createTestHarness(t, { fetchImpl: instrumentedFetch });
  await h.auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });

  const file = path.join(h.dir, 'cancel-parallel.classworkspace');
  const s = new WorkspaceStore(file, { create: true });
  s.save(makeManyBlobsWorkspace('병렬 취소 테스트', 9), 0, 'create');
  s.close();

  const transferId = 'tx-parallel-cancel';
  const p = h.engine.uploadWorkspace({ filename: file, transferId });
  setTimeout(() => h.engine.cancelTransfer({ transferId }), 35);
  await assert.rejects(() => p, err => err.code === 'sync_cancelled');
  assert.ok(putStarted <= MAX_CONCURRENT_BLOB_UPLOADS, `remaining queued blobs must not start after abort (started=${putStarted})`);
});

test('병렬 블롭 업로드 부분 실패 시 일관된 오류 전파 및 대기열 재시도/중단 분류 유지', async t => {
  let putCounter = 0;
  let injectedErrorStatus = null;
  const instrumentedFetch = async (url, init = {}) => {
    const target = String(url);
    const method = (init.method || 'GET').toUpperCase();
    if (method === 'PUT' && target.includes('/v1/storage/uploads/')) {
      const idx = ++putCounter;
      if (injectedErrorStatus && idx >= 2) {
        const status = injectedErrorStatus;
        const code = status === 503 ? 'upstream_unavailable' : 'quota_exceeded';
        return new Response(JSON.stringify({ error: { code, message: 'injected failure' } }), {
          status,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 25);
        init.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
    }
    return globalThis.fetch(url, init);
  };

  const h = await createTestHarness(t, { fetchImpl: instrumentedFetch });
  await h.auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });

  // 1) Direct uploadWorkspace partial failure -> preserves original CloudError (not sync_cancelled) and aborts remaining blobs
  const file1 = path.join(h.dir, 'partial-fail-direct.classworkspace');
  const s1 = new WorkspaceStore(file1, { create: true });
  s1.save(makeManyBlobsWorkspace('부분 실패 직접 업로드', 9), 0, 'create');
  s1.close();

  injectedErrorStatus = 503;
  putCounter = 0;
  await assert.rejects(
    () => h.engine.uploadWorkspace({ filename: file1 }),
    err => err.code === 'upstream_unavailable'
  );
  assert.ok(putCounter < 9, `sibling workers must stop without uploading all remaining blobs (putCounter=${putCounter})`);
  assert.equal(h.fake.state.calls.filter(c => c.method === 'PATCH').length, 0, 'PATCH /draft must not be called on blob failure');

  // 2) Queue classification: retryable 503 -> pending with retry backoff; non-retryable 422 -> failed
  injectedErrorStatus = null;
  const file2 = path.join(h.dir, 'partial-fail-queue.classworkspace');
  const s2 = new WorkspaceStore(file2, { create: true });
  s2.save(makeManyBlobsWorkspace('대기열 실패 분류', 1, { prefix: 'base' }), 0, 'create');
  s2.close();
  await h.engine.uploadWorkspace({ filename: file2 });

  updateWorkspace(file2, store => {
    const cur = store.load();
    const next = structuredClone(cur.workspace);
    const extra = makeManyBlobsWorkspace('extra', 6, { prefix: 'q1' });
    next.libraries.push(...extra.libraries);
    store.save(next, cur.revision, 'manual');
  });

  h.engine.enqueueSync(file2);
  injectedErrorStatus = 503;
  putCounter = 0;
  await h.engine.flushQueue();
  let qItems = h.engine.getQueueState().items;
  assert.equal(qItems.length, 1);
  assert.equal(qItems[0].status, 'pending', 'retryable 503 during parallel blob upload must schedule retry');
  assert.equal(qItems[0].lastErrorCode, 'upstream_unavailable');

  // Make retry immediately due by re-enqueueing with a new local change and failing with non-retryable 422
  updateWorkspace(file2, store => {
    const cur = store.load();
    const next = structuredClone(cur.workspace);
    const extra2 = makeManyBlobsWorkspace('extra2', 1, { prefix: 'q2' });
    next.libraries.push(...extra2.libraries);
    store.save(next, cur.revision, 'manual');
  });
  h.engine.enqueueSync(file2);
  injectedErrorStatus = 422;
  putCounter = 0;
  await h.engine.flushQueue();
  qItems = h.engine.getQueueState().items;
  assert.equal(qItems.length, 1);
  assert.equal(qItems[0].status, 'failed', 'non-retryable 422 during parallel blob upload must pause item as failed');
  assert.equal(qItems[0].lastErrorCode, 'quota_exceeded');
});


test('review list rejects stale responses across account switch and same account relogin, never reads legacy cache',async t=>{
  const {createCloudCache}=require('../electron/cloud/sync/cache.cjs');
  const {CloudError}=require('../electron/cloud/errors.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ct-review-list-'));
  let account='teacher-a',generation=1,mode='pending',release,entered;
  const cache=createCloudCache({userData:dir});
  const auth={getAccountId:()=>account,getLoginGeneration:()=>generation};
  const api={request:async()=>{
    if(mode==='offline')throw new CloudError('network_unavailable');
    if(mode==='success')return {data:[{id:'current',title:'현재 강의'}]};
    entered();
    return new Promise(r=>{release=r;});
  }};
  const engine=createCloudWorkspaceSyncEngine({auth,api,userData:dir,collaborationReview:true});
  t.after(()=>{engine.close();fs.rmSync(dir,{recursive:true,force:true});});
  await cache.saveWorkspaceList(account,[{id:'old',title:'철회된 공동 강의'}]);
  let ready=new Promise(r=>{entered=r;});
  const old=engine.listCloudWorkspaces();await ready;
  account='teacher-b';generation++;engine.handleAccountChange(account);
  release({data:[{title:'이전 계정 강의'}]});
  await assert.rejects(old,{code:'sync_cancelled'});
  assert.equal(cache.loadWorkspaceList(account),null);
  ready=new Promise(r=>{entered=r;});
  const trash=engine.listCloudTrash();await ready;
  generation++;
  release({data:[{title:'이전 로그인 휴지통'}]});
  await assert.rejects(trash,{code:'sync_cancelled'});
  account='teacher-a';generation++;engine.handleAccountChange(account);
  mode='offline';
  await assert.rejects(engine.listCloudWorkspaces(),{code:'network_unavailable'});
  mode='success';
  assert.deepEqual((await engine.listCloudWorkspaces()).items,[{id:'current',title:'현재 강의'}]);
  assert.equal(cache.loadWorkspaceList(account).items[0].id,'old','review must not update or replay existing offline list');
});

test('authenticated JSON retry cannot switch accounts during retry delay or token acquisition',async()=>{
  let generation=1,calls=0;
  const auth={getLoginGeneration:()=>generation,getAccessToken:async()=> 'synthetic-token'};
  const api=createApiClient({baseUrl:'http://127.0.0.1:8787',auth,
    fetch:async()=>{calls++;return new Response('{}',{status:503});},
    sleep:async()=>{generation++;}});
  await assert.rejects(api.request('GET','/v1/workspaces'),{code:'sync_cancelled'});
  assert.equal(calls,1);
  const other=createApiClient({baseUrl:'http://127.0.0.1:8787',auth:{...auth,getAccessToken:async()=>{generation++;return 'next-token';}},
    fetch:async()=>{calls++;return new Response('{}');}});
  await assert.rejects(other.request('GET','/v1/workspaces'),{code:'sync_cancelled'});
  assert.equal(calls,1);
});


test('whole workspace operation rejects login transition between GET and PATCH',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ct-workflow-'));
  let generation=1,release,entered;
  const calls=[];
  const auth={getAccountId:()=>TEACHER_USER.id,getLoginGeneration:()=>generation};
  const api={request:async(method,url)=>{
    calls.push([method,url]);entered();
    return new Promise(r=>{release=r;});
  }};
  const engine=createCloudWorkspaceSyncEngine({auth,api,userData:dir,collaborationReview:true});
  t.after(()=>{engine.close();fs.rmSync(dir,{recursive:true,force:true});});
  const ready=new Promise(r=>{entered=r;});
  const task=engine.renameCloudWorkspace({cloudWorkspaceId:'d1000000-0000-4000-8000-000000000001',title:'새 이름'});
  await ready;generation++;
  engine.handleAccountChange(TEACHER_USER.id);
  release({data:{draftRevision:1}});
  await assert.rejects(task,{code:'sync_cancelled'});
  assert.equal(calls.length,1);
  assert.equal(calls[0][0],'GET');
});

test('review managed workspace must be authorized online before opening cached file',async t=>{
  const {CloudError}=require('../electron/cloud/errors.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ct-review-open-'));
  const id='d1000000-0000-4000-8000-000000000002';
  let denied=null;
  const auth={getAccountId:()=>TEACHER_USER.id,getLoginGeneration:()=>1};
  const api={request:async(method,url)=>{
    if(denied)throw new CloudError(denied);
    return {data:{id,draftRevision:1},etag:'"1"'};
  }};
  const engine=createCloudWorkspaceSyncEngine({auth,api,userData:dir,collaborationReview:true});
  t.after(()=>{engine.close();fs.rmSync(dir,{recursive:true,force:true});});
  const created=await engine.createCloudWorkspace({title:'가상 공동 강의'});
  const bytes=fs.readFileSync(created.targetPath);
  assert.equal((await engine.openCloudWorkspace({cloudWorkspaceId:id})).targetPath,created.targetPath);
  for(const code of ['network_unavailable','forbidden','not_found']){
    denied=code;
    await assert.rejects(engine.openCloudWorkspace({cloudWorkspaceId:id}),{code});
    assert.deepEqual(fs.readFileSync(created.targetPath),bytes);
  }
});

test('same-account relogin cancels old queue claim without completing or corrupting the resumed item',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ct-review-queue-'));
  const id='d1000000-0000-4000-8000-000000000003';
  let generation=1,hold=false,entered,release;
  const auth={getAccountId:()=>TEACHER_USER.id,getLoginGeneration:()=>generation};
  const api={request:async(method,url)=>{
    if(hold){entered();return new Promise(r=>{release=r;});}
    return {data:{id,draftRevision:1},etag:'"1"'};
  }};
  const engine=createCloudWorkspaceSyncEngine({auth,api,userData:dir,collaborationReview:true});
  t.after(()=>{engine.close();fs.rmSync(dir,{recursive:true,force:true});});
  const created=await engine.createCloudWorkspace({title:'대기열 검증'});
  const item=engine.enqueueSync(created.targetPath);
  assert.ok(item);
  const ready=new Promise(r=>{entered=r;});
  hold=true;const flush=engine.flushQueue();await ready;
  generation++;engine.handleAccountChange(TEACHER_USER.id);
  release({data:{id,draftRevision:1}});await flush;
  assert.equal(engine.getQueueState().items.find(row=>row.id===item.id)?.status,'pending');
  hold=false;
  await engine.flushQueue();
  assert.equal(engine.getQueueState().items.some(row=>row.id===item.id),false);
});


test('review cloud copy paths require ownership and preserve linked source on rejection',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ct-review-portable-'));
 const id='d1000000-0000-4000-8000-000000000013';
 const target=path.join(dir,'export.classworkspace');
 let permissions=['edit','grade'];
 const calls=[];
 const auth={getAccountId:()=>TEACHER_USER.id,getLoginGeneration:()=>1};
 const api={request:async(method,url)=>{
  calls.push([method,url]);
  if(method==='POST'&&url==='/v1/workspaces')return {data:{id,draftRevision:1}};
  if(method==='GET'&&url==='/v1/workspaces/'+id)return {data:{id,permissions,deletedAt:null,draftRevision:1}};
  if(method==='POST'&&url==='/v1/workspaces/'+id+':clone')return {data:{id:'d1000000-0000-4000-8000-000000000014'}};
  assert.fail('Unexpected request '+method+' '+url);
 }};
 const engine=createCloudWorkspaceSyncEngine({auth,api,userData:dir,collaborationReview:true});
 t.after(()=>{engine.close();fs.rmSync(dir,{recursive:true,force:true});});
 const created=await engine.createCloudWorkspace({title:'Protected course'});
 const before=fs.readFileSync(created.targetPath);
 await assert.rejects(engine.exportWorkspace({cloudWorkspaceId:id,targetPath:target}),{code:'forbidden'});
 await assert.rejects(engine.downloadWorkspace({cloudWorkspaceId:id,targetPath:target}),{code:'forbidden'});
 await assert.rejects(engine.duplicateCloudWorkspace({cloudWorkspaceId:id}),{code:'forbidden'});
 await assert.rejects(engine.createBackup({cloudWorkspaceId:id,filename:created.targetPath}),{code:'forbidden'});
 await assert.rejects(engine.listBackups({cloudWorkspaceId:id}),{code:'forbidden'});
 const count=calls.length;
 await assert.rejects(engine.importLocalFile({sourcePath:created.targetPath}),{code:'forbidden'});
 assert.throws(()=>engine.unlinkWorkspace({filename:created.targetPath}),{code:'forbidden'});
 assert.equal(calls.length,count);
 assert.equal(fs.existsSync(target),false);
 assert.deepEqual(fs.readFileSync(created.targetPath),before);
 permissions=['owner','edit','grade'];
 await assert.rejects(engine.duplicateCloudWorkspace({cloudWorkspaceId:id}),{code:'forbidden'});
 permissions.push('clone');
 assert.equal((await engine.duplicateCloudWorkspace({cloudWorkspaceId:id})).workspace.id,'d1000000-0000-4000-8000-000000000014');
 assert.equal(calls.filter(([method,url])=>method==='POST'&&url.endsWith(':clone')).length,1);
});


test('review export file dialog cannot resume under a different login',async()=>{
 const {registerCloudWorkspaceHandlers}=require('../electron/cloud/sync/ipc.cjs');
 const handlers=new Map();
 let generation=1,release,entered,exports=0;
 const ready=new Promise(r=>{entered=r;});
 registerCloudWorkspaceHandlers({handle:(name,fn)=>handlers.set(name,fn)},{
  engine:{exportWorkspace:async()=>{exports++;return {};}},
  workspaceApi:{},
  reviewAuth:{getAccountId:()=>TEACHER_USER.id,getLoginGeneration:()=>generation},
  dialog:{showSaveDialog:async()=>{entered();return new Promise(r=>{release=r;});}}
 });
 const pending=handlers.get('cloud:workspace-export-local')({},{
  workspaceId:'d1000000-0000-4000-8000-000000000015'
 });
 await ready;generation++;
 release({canceled:false,filePath:'synthetic.classworkspace'});
 const result=await pending;
 assert.equal(result.ok,false);
 assert.equal(result.error.code,'sync_cancelled');
 assert.equal(exports,0);
});


test('review version requests server capture without uploading a local metadata stub',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ct-review-version-'));
 const id='d1000000-0000-4000-8000-000000000016';
 const auth={getAccountId:()=>TEACHER_USER.id,getLoginGeneration:()=>1};
 let permissions=['owner','edit','grade'],revision=7;
 const posts=[];
 const api={request:async(method,url,options)=>{
   if(method==='GET'&&url==='/v1/workspaces/'+id)return {data:{id,permissions,deletedAt:null,draftRevision:revision}};
   if(method==='POST'&&url==='/v1/workspaces/'+id+'/versions'){
     posts.push(options);
     return {data:{id:'d1000000-0000-4000-8000-000000000017',canRestore:false}};
   }
   assert.fail('Unexpected request '+method+' '+url);
 }};
 const engine=createCloudWorkspaceSyncEngine({auth,api,userData:dir,collaborationReview:true});
 t.after(()=>{engine.close();fs.rmSync(dir,{recursive:true,force:true});});
 assert.equal((await engine.createVersion({cloudWorkspaceId:id,label:'version'})).canRestore,false);
 assert.deepEqual(posts[0].body,{label:'version'});
 assert.equal(posts[0].ifMatch,'7');
 permissions=['edit','grade'];
 await assert.rejects(engine.createVersion({cloudWorkspaceId:id,label:'denied'}),{code:'forbidden'});
 permissions=['owner','edit','grade'];revision=Number.MAX_SAFE_INTEGER+1;
 await assert.rejects(engine.createVersion({cloudWorkspaceId:id,label:'invalid'}),{code:'state_conflict'});
 assert.equal(posts.length,1);
});
