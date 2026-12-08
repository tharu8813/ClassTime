'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWorkspace } = require('../core/workspace.cjs');
const { WorkspaceStore, openWorkspace, updateWorkspace } = require('../core/workspace-store.cjs');
const { createApiClient } = require('../electron/cloud/api-client.cjs');
const { createCloudAuth } = require('../electron/cloud/auth.cjs');
const { createCloudStatus } = require('../electron/cloud/status.cjs');
const { createSessionStore } = require('../electron/cloud/session-store.cjs');
const { createCloudWorkspaceSyncEngine } = require('../electron/cloud/sync/engine.cjs');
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

async function createTestHarness(t, { online = true, fakeServer = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-sync-engine-'));
  const fake = fakeServer || await startFakeWorkspaceCloud();

  let isOnlineFlag = online;
  const events = [];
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
  const auth = createCloudAuth({ config, fetch: globalThis.fetch, store, status });
  const api = createApiClient({ baseUrl: fake.base, fetch: globalThis.fetch, role: 'teacher', version: '2.0.1', auth, status, sleep: async () => {} });
  auth.setApi(api);

  const engine = createCloudWorkspaceSyncEngine({
    auth,
    api,
    status,
    userData: dir,
    backoffOptions: { baseMs: 20, maxMs: 200 },
    onEvent: ev => events.push(ev)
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

  await new Promise(resolve => setTimeout(resolve, 200));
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
  h.setOnline(true);
  h.engine.handleConnectivityChange('online');
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(h.engine.getQueueState().pending, 0);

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
