'use strict';
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const classtimeFile = require('../core/classtime-file.cjs');
const { createStudentFiles } = require('../core/student-files.cjs');
const { readSubmission } = require('../core/submission.cjs');
const { createApiClient } = require('../electron/cloud/api-client.cjs');
const { createEnrollmentCache } = require('../electron/cloud/enrollment/cache.cjs');
const { createLearningService } = require('../electron/cloud/learning/service.cjs');
const { startFakeLearningCloud, STUDENT_ONE } = require('./helpers/cloud-learning-fake-server.cjs');

let fake;
const tempDirs = [];

afterEach(async () => {
  await fake?.close?.();
  fake = null;
  while (tempDirs.length) {
    await fsp.rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

async function createLockedLessonDoc({ userData, accountId, enrollmentId, workspaceId, snapshotId, problems }) {
  const cache = createEnrollmentCache({ userData });
  const cachePath = cache.lessonPath(accountId, enrollmentId);
  await fsp.mkdir(path.dirname(cachePath), { recursive: true });

  const workspace = {
    kind: 'classtime.workspace',
    schemaVersion: 3,
    id: workspaceId,
    title: '온라인 수업 테스트',
    settings: { language: 'java', attemptLimit: 3 },
    libraries: [],
    lessons: [{ id: 'lesson-1', title: '1차시', settings: {}, problems }]
  };
  const distribution = {
    id: snapshotId,
    contentHash: 'a'.repeat(64),
    metadata: { workspaceId, contentVersion: 1, snapshotId, enrollmentId, source: 'cloud' }
  };
  const student = { name: '홍길동', grade: '1', className: '1', number: '12' };
  const files = createStudentFiles({ userData, kdf: classtimeFile.FAST });
  const freshBuf = classtimeFile.encodeFresh({ workspace, distribution });
  await fsp.writeFile(cachePath, freshBuf);
  const setupDoc = await files.setup(cachePath, { identity: student, password: '123456', remember: false });
  await setupDoc.close();

  await cache.setSyncMeta(accountId, enrollmentId, { snapshotId, versionNumber: 1, workspaceId });

  const openDocument = targetPath => files.login(targetPath, { name: student.name, password: '123456', remember: false });

  return { cachePath, openDocument };
}

function buildContext(fakeServer, { userData, openDocument, learning, idleDebounceMs = 20, minIntervalMs = 50, now = Date.now, fetchImpl = fetch } = {}) {
  const issued = fakeServer.issue(STUDENT_ONE);
  const auth = {
    getAccountId: () => STUDENT_ONE.id,
    getAccessToken: async () => issued.access_token,
    handleUnauthorized: async () => null
  };
  const api = createApiClient({
    baseUrl: fakeServer.baseUrl,
    fetch: (url, init) => fetchImpl(url, init),
    role: 'student',
    version: '2.0.0',
    auth
  });
  const events = [];
  const service = createLearningService({
    auth,
    api,
    userData,
    openDocument,
    learning,
    idleDebounceMs,
    minIntervalMs,
    now,
    onEvent: ev => events.push(ev)
  });
  return { service, events };
}

describe('cloud learning service: autosave, conflict backup, offline queue, submission & security', () => {
  it('maps retained local workspace and problem IDs through student IPC to cloud storage and learning API', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'ct-legacy-learning-'));
    tempDirs.push(userData);
    const enrollmentId = crypto.randomUUID(), cloudWorkspace = crypto.randomUUID(), cloudProblem = crypto.randomUUID(), snapshotId = crypto.randomUUID();
    const workspaceId = 'local-course', problemId = 'lesson_problem-1';
    fake.seedEnrollment({ enrollmentId, workspaceId: cloudWorkspace, snapshotId, problems: [{ problemId: cloudProblem, visible: true, attemptLimit: 3 }] });
    const { openDocument } = await createLockedLessonDoc({ userData, accountId: STUDENT_ONE.id, enrollmentId, workspaceId, snapshotId,
      problems: [{ id: problemId, title: '로컬 ID', description: '', type: 'console', points: 10,
        files: [{ id: 'f1', path: 'Main.java', content: 'class Main {}', readOnly: false }],
        tests: [{ id: 't1', type: 'console', input: '', expectedOutput: '', weight: 1, required: true }] }]
    });
    const cache = createEnrollmentCache({ userData });
    await cache.setSyncMeta(STUDENT_ONE.id, enrollmentId, { cloudWorkspaceId: cloudWorkspace, problemIds: { [problemId]: cloudProblem } });
    const { service } = buildContext(fake, { userData, openDocument });
    const handlers = new Map();
    require('../electron/cloud/learning/ipc.cjs').registerCloudLearningHandlers({ handle: (ch, fn) => handlers.set(ch, fn) }, { service });
    const call = (name, payload) => handlers.get('cloud:learning-' + name)({}, { enrollmentId, ...payload });
    const saved = await call('save-draft', { problemId, reason: 'manual' });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.draftRevision, 1);
    const sync = await call('sync-progress', { problemId });
    assert.equal(sync.ok, true);
    assert.equal(sync.items[0].problemId, problemId);
    assert.equal(sync.items[0].draftRevision, 1);
    const submitted = await call('submit-problem', { problemId, alsoSaveLocalResult: false });
    assert.equal(submitted.ok, true, JSON.stringify(submitted));
    const server = fake.state.submissions.get(submitted.submission.id);
    assert.equal(server.problemId, cloudProblem);
    const manifest = JSON.parse(fake.state.objects.get(server.manifestObjectId).buffer.toString('utf8'));
    assert.equal(manifest.workspaceId, cloudWorkspace);
    const detail = await call('get-submission-detail', { submissionId: submitted.submission.id });
    assert.equal(detail.ok, true);
    assert.equal(detail.submission.problemId, problemId);
    for (const invalid of ['../other', '', 'a'.repeat(101), null]) {
      assert.equal((await call('save-draft', { problemId: invalid })).error.code, 'invalid_request');
    }
    const bad = await call('submit-lesson', { problemIds: [problemId, problemId.toUpperCase()] });
    assert.equal(bad.error.code, 'invalid_request');
    assert.equal(fake.state.submissions.size, 1);
  });

  it('uploads only changed files (SHA-256 delta) and enforces autosave debounce + 60s cooldown + flush', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-6b-svc-'));
    tempDirs.push(userData);

    const enrollmentId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const snapshotId = crypto.randomUUID();
    const prob1 = crypto.randomUUID();

    fake.seedEnrollment({
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [{ problemId: prob1, visible: true, dueAt: null, attemptLimit: 3 }]
    });

    const { cachePath, openDocument } = await createLockedLessonDoc({
      userData,
      accountId: STUDENT_ONE.id,
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [{
        id: prob1,
        title: '다중 파일 문제',
        description: '다중 파일 문제 설명',
        type: 'console',
        points: 100,
        allowStudentCreateFile: true,
        settings: { language: 'java', attemptLimit: 3 },
        files: [
          { id: 'f1', path: 'Main.java', content: 'class Main {}', readOnly: false },
          { id: 'f2', path: 'Helper.java', content: 'class Helper {}', readOnly: false }
        ],
        tests: [{ id: 't1', type: 'console', input: '', expectedOutput: 'ok', weight: 1, required: true }]
      }]
    });

    let fakeNow = 1_000_000;
    const { service } = buildContext(fake, { userData, openDocument, idleDebounceMs: 15, minIntervalMs: 60_000, now: () => fakeNow });

    // First manual save uploads 2 files + 1 manifest = 3 uploads
    const first = await service.saveDraft({ enrollmentId, problemId: prob1, reason: 'manual' });
    assert.equal(first.saved, true);
    assert.equal(first.draftRevision, 1);
    assert.equal(first.uploadedFileCount, 2);
    assert.equal(fake.state.uploadCount, 3);

    // Autosave within 60s cooldown is skipped
    const skippedCooldown = await service.saveDraft({ enrollmentId, problemId: prob1, reason: 'autosave' });
    assert.equal(skippedCooldown.skipped, true);
    assert.equal(skippedCooldown.retryAfterMs, 60_000);
    assert.equal(fake.state.uploadCount, 3);

    // Modify only f1; f2 stays unchanged -> only 1 file + 1 manifest uploaded
    const doc = await openDocument(cachePath);
    doc.mutate(doc.profile.id, doc.workspaceId, s => {
      s.codes.f1 = 'class Main { public static void main(String[] a) {} }';
    });
    await doc.flush();

    fakeNow += 65_000;
    const second = await service.saveDraft({ enrollmentId, problemId: prob1, reason: 'autosave' });
    assert.equal(second.saved, true);
    assert.equal(second.draftRevision, 2);
    assert.equal(second.uploadedFileCount, 1);
    assert.equal(second.reusedFileCount, 1);
    assert.equal(fake.state.uploadCount, 5); // +1 changed file +1 manifest

    // Unchanged flush skips completely
    const third = await service.saveDraft({ enrollmentId, problemId: prob1, reason: 'flush' });
    assert.equal(third.skipped, true);
    assert.equal(fake.state.uploadCount, 5);

    // Independent IPC flush requests for one problem must read the latest acknowledged revision.
    const changed = await openDocument(cachePath);
    changed.mutate(changed.profile.id, changed.workspaceId, s => { s.codes.f1 = 'third revision'; });
    await changed.flush(); await changed.close();
    const concurrent = await Promise.all(Array.from({ length: 3 }, () =>
      service.saveDraft({ enrollmentId, problemId: prob1, reason: 'flush' })));
    assert.equal(concurrent.filter(r => r.saved).length, 1);
    assert.equal(concurrent.filter(r => r.skipped).length, 2);
    assert.ok(concurrent.every(r => r.draftRevision === 3 && !r.conflict));
    assert.equal(fake.state.uploadCount, 7);
  });

  it('detects 409 revision_conflict without auto-overwriting and backs up .classtime snapshot on use-cloud', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-6b-conflict-'));
    tempDirs.push(userData);

    const enrollmentId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const snapshotId = crypto.randomUUID();
    const prob1 = crypto.randomUUID();

    fake.seedEnrollment({
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [{ problemId: prob1, visible: true, dueAt: null, attemptLimit: 3 }]
    });

    const { cachePath, openDocument } = await createLockedLessonDoc({
      userData,
      accountId: STUDENT_ONE.id,
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [{
        id: prob1,
        title: '충돌 테스트',
        description: '충돌 테스트 설명',
        type: 'console',
        points: 100,
        settings: { language: 'java', attemptLimit: 3 },
        files: [{ id: 'f1', path: 'Main.java', content: 'local v1', readOnly: false }],
        tests: [{ id: 't1', type: 'console', input: '', expectedOutput: 'ok', weight: 1, required: true }]
      }]
    });

    const { service, events } = buildContext(fake, { userData, openDocument });
    await service.saveDraft({ enrollmentId, problemId: prob1, reason: 'manual' });

    // Simulate another PC saving revision 2 on server
    const cloudCode = 'cloud v2 from second PC';
    const cloudBuf = Buffer.from(cloudCode, 'utf8');
    const cloudFileObjId = 'obj_cloud_file';
    fake.state.objects.set(cloudFileObjId, {
      objectId: cloudFileObjId,
      purpose: 'student_draft',
      sha256: crypto.createHash('sha256').update(cloudBuf).digest('hex'),
      buffer: cloudBuf
    });
    const cloudManifest = {
      format: 'classtime.manifest',
      version: 1,
      kind: 'student_draft',
      workspaceId,
      enrollmentId,
      problemId: prob1,
      snapshotId,
      gradingVersion: 1,
      createdAt: new Date().toISOString(),
      files: [{
        fileId: 'f1',
        path: 'Main.java',
        origin: 'starter',
        objectId: cloudFileObjId,
        sha256: crypto.createHash('sha256').update(cloudBuf).digest('hex'),
        sizeBytes: cloudBuf.length,
        encoding: 'utf-8'
      }],
      sourceEdits: {},
      studentProject: { files: [], folders: [] },
      externalProject: null,
      quizAnswer: null
    };
    const manBuf = Buffer.from(JSON.stringify(cloudManifest), 'utf8');
    const cloudManObjId = 'obj_cloud_man';
    fake.state.objects.set(cloudManObjId, {
      objectId: cloudManObjId,
      purpose: 'student_draft',
      sha256: crypto.createHash('sha256').update(manBuf).digest('hex'),
      buffer: manBuf
    });
    fake.state.progress.set(`${enrollmentId}:${prob1}`, {
      enrollmentId,
      problemId: prob1,
      snapshotId,
      state: 'in_progress',
      draftRevision: 2,
      draftObjectId: cloudManObjId,
      draftSha256: crypto.createHash('sha256').update(manBuf).digest('hex'),
      draftSizeBytes: manBuf.length,
      activeSeconds: 10,
      updatedAt: new Date().toISOString()
    });

    // Local edits f1 without knowing server moved to r2 -> 409 conflict
    const docBefore = await openDocument(cachePath);
    docBefore.mutate(docBefore.profile.id, docBefore.workspaceId, s => {
      s.codes.f1 = 'local unsynced edit';
    });
    await docBefore.flush();

    const saveConflict = await service.saveDraft({ enrollmentId, problemId: prob1, reason: 'manual' });
    assert.equal(saveConflict.saved, false);
    assert.equal(saveConflict.conflict.serverRevision, 2);
    assert.ok(events.some(e => e.type === 'sync_conflict'));
    const beforeBlocked = fake.state.uploadCount;
    const blocked = await service.saveDraft({ enrollmentId, problemId: prob1, reason: 'manual' });
    assert.equal(blocked.conflict.serverRevision, 2);
    assert.equal(fake.state.uploadCount, beforeBlocked);

    // Verify local code was NOT overwritten
    const docCheck = await openDocument(cachePath);
    assert.equal(docCheck.data.session.codes.f1, 'local unsynced edit');

    // Resolve with use-cloud -> creates local snapshot backup and applies cloud code
    const resolved = await service.resolveConflict({ enrollmentId, problemId: prob1, resolution: 'use-cloud' });
    assert.equal(resolved.applied, true);
    assert.equal(resolved.backupSnapshotCreated, true);
    assert.equal(resolved.draftRevision, 2);

    const docAfter = await openDocument(cachePath);
    assert.equal(docAfter.data.session.codes.f1, cloudCode);
    assert.equal(docAfter.data.snapshots.length, 1);
    assert.equal(docAfter.data.snapshots[0].reason, 'cloud-conflict-backup');
    assert.equal(docAfter.data.snapshots[0].session.codes.f1, 'local unsynced edit');
  });

  it('queues offline attempts and submissions atomically with immutable Idempotency-Key and replays without duplicates', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-6b-queue-'));
    tempDirs.push(userData);

    const enrollmentId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const snapshotId = crypto.randomUUID();
    const prob1 = crypto.randomUUID();

    fake.seedEnrollment({
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [{ problemId: prob1, visible: true, dueAt: null, attemptLimit: 3 }]
    });

    const { openDocument } = await createLockedLessonDoc({
      userData,
      accountId: STUDENT_ONE.id,
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [{
        id: prob1,
        title: '오프라인 큐 테스트',
        description: '오프라인 큐 테스트 설명',
        type: 'console',
        points: 100,
        settings: { language: 'java', attemptLimit: 3 },
        files: [{ id: 'f1', path: 'Main.java', content: 'offline code', readOnly: false }],
        tests: [{ id: 't1', type: 'console', input: '', expectedOutput: 'ok', weight: 1, required: true }]
      }]
    });

    const { service } = buildContext(fake, { userData, openDocument });

    // Force offline
    fake.state.faults.forceOffline = true;
    const attRes = await service.recordAttempt({
      enrollmentId,
      problemId: prob1,
      outcome: 'passed',
      practice: false,
      reportedScore: 100,
      durationMs: 500
    });
    assert.equal(attRes.queued, true);
    assert.equal(attRes.synced, false);

    const subRes = await service.submitProblem({
      enrollmentId,
      problemId: prob1,
      alsoSaveLocalResult: true
    });
    assert.equal(subRes.queued, true);
    assert.ok(subRes.localResultPath);
    assert.ok(fs.existsSync(subRes.localResultPath));
    // Verify .classresult is valid & readable
    const parsedBackup = await readSubmission(await fsp.readFile(subRes.localResultPath));
    assert.equal(parsedBackup.session.workspace.id, workspaceId);

    // Queue file exists under accountIdHash
    const qItems = await service.store.listQueue(STUDENT_ONE.id);
    assert.equal(qItems.length, 2);
    const savedSubKey = qItems[1].idempotencyKey;
    assert.match(savedSubKey, /^[0-9a-f-]{36}$/i);

    assert.ok(qItems[1].payload.replaySha256);
    const replayPath = path.join(service.store.submissionsDir(STUDENT_ONE.id), 'pending-' + qItems[1].payload.submissionId + '.classresult');
    assert.ok(fs.existsSync(replayPath));
    const cachePath = createEnrollmentCache({ userData }).lessonPath(STUDENT_ONE.id, enrollmentId);
    const doc = await openDocument(cachePath);
    doc.mutate(doc.profile.id, doc.workspaceId, session => { session.codes.f1 = 'edited while offline after submission'; });
    await doc.flush(); await doc.close();

    // Back online -> retryQueue processes both with exact Idempotency-Key
    fake.state.faults.forceOffline = false;
    const retried = await service.retryQueue({ enrollmentId });
    assert.equal(retried.processed, 2);
    assert.equal(retried.remaining, 0);
    assert.equal(fake.state.submissions.size, 1);

    const subCalls = fake.state.calls.filter(c => c.method === 'POST' && c.path.endsWith('/submissions'));
    assert.equal(subCalls.length, 1);
    assert.equal(subCalls[0].headers['idempotency-key'], savedSubKey);
    const submitted = [...fake.state.submissions.values()][0];
    const detail = await service.getSubmissionDetail({ enrollmentId, submissionId: submitted.id });
    assert.equal(detail.files[0].content, 'offline code', 'replay must use the submitted code, not the later edit');
    assert.equal(fs.existsSync(replayPath), false);
    const after = await openDocument(cachePath);
    assert.equal(after.get(after.profile.id, after.workspaceId).codes.f1, 'edited while offline after submission');
    await after.close();
    // A replay with no acknowledged draft must not prevent the edited code from being saved.
    assert.equal((await service.store.getProblemState(STUDENT_ONE.id, enrollmentId, prob1)).lastContentFingerprint, null);
    assert.equal((await service.saveDraft({ enrollmentId, problemId: prob1, reason: 'flush' })).saved, true);

  });

  it('preserves an offline submission even without optional export and refuses a damaged replay file', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-frozen-submit-'));
    tempDirs.push(userData);
    const enrollmentId = crypto.randomUUID(), workspaceId = crypto.randomUUID(), snapshotId = crypto.randomUUID(), problemId = crypto.randomUUID();
    fake.seedEnrollment({ enrollmentId, workspaceId, snapshotId, problems: [{ problemId, visible: true, attemptLimit: 3 }] });
    const { cachePath, openDocument } = await createLockedLessonDoc({
      userData, accountId: STUDENT_ONE.id, enrollmentId, workspaceId, snapshotId,
      problems: [{ id: problemId, title: '제출 보존', description: '', type: 'console', points: 100,
        files: [{ id: 'f1', path: 'Main.java', content: 'original submission', readOnly: false }],
        tests: [{ id: 't1', type: 'console', input: '', expectedOutput: '', weight: 1, required: true }] }]
    });
    const { service } = buildContext(fake, { userData, openDocument });
    fake.state.faults.forceOffline = true;
    const queued = await service.submitProblem({ enrollmentId, problemId, alsoSaveLocalResult: false });
    assert.equal(queued.queued, true);
    assert.equal(queued.localResultPath, undefined);
    const [item] = await service.store.listQueue(STUDENT_ONE.id);
    const replay = path.join(service.store.submissionsDir(STUDENT_ONE.id), 'pending-' + item.payload.submissionId + '.classresult');
    const original = await fsp.readFile(replay);
    const doc = await openDocument(cachePath);
    doc.mutate(doc.profile.id, doc.workspaceId, session => { session.codes.f1 = 'later edit'; });
    await doc.flush(); await doc.close();
    await fsp.writeFile(replay, 'corrupted');
    fake.state.faults.forceOffline = false;
    const { service: restarted } = buildContext(fake, { userData, openDocument });
    const failed = await restarted.retryQueue({ enrollmentId });
    assert.equal(failed.processed, 0);
    assert.equal(failed.errors[0].code, 'state_conflict');
    assert.equal(fake.state.submissions.size, 0);
    assert.equal((await restarted.store.listQueue(STUDENT_ONE.id))[0].status, 'failed');
    await fsp.writeFile(replay, original);
    const retried = await restarted.retryQueue({ enrollmentId });
    assert.equal(retried.processed, 1);
    const sub = [...fake.state.submissions.values()][0];
    const detail = await restarted.getSubmissionDetail({ enrollmentId, submissionId: sub.id });
    assert.equal(detail.files[0].content, 'original submission');
    assert.equal(fs.existsSync(replay), false);
  });

  it('reuses student_draft objects on submit, separates post-submit edits, enforces deadline 403 & resubmission, and hides hidden tests', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-6b-submit-'));
    tempDirs.push(userData);

    const enrollmentId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const snapshotId = crypto.randomUUID();
    const probOpen = crypto.randomUUID();
    const probPastDue = crypto.randomUUID();

    fake.seedEnrollment({
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [
        { problemId: probOpen, visible: true, dueAt: new Date(Date.now() + 3600_000).toISOString(), attemptLimit: 3 },
        { problemId: probPastDue, visible: true, dueAt: new Date(Date.now() - 3600_000).toISOString(), attemptLimit: 3 }
      ]
    });

    const { cachePath, openDocument } = await createLockedLessonDoc({
      userData,
      accountId: STUDENT_ONE.id,
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [
        {
          id: probOpen,
          title: '열린 문제',
          description: '열린 문제 설명',
          type: 'console',
          points: 100,
          allowStudentCreateFile: true,
          settings: { language: 'java', attemptLimit: 3 },
          files: [{ id: 'f1', path: 'Main.java', content: 'submitted v1', readOnly: false }],
          tests: [{ id: 't1', type: 'console', input: '', expectedOutput: 'ok', weight: 1, required: true }]
        },
        {
          id: probPastDue,
          title: '마감된 문제',
          description: '마감된 문제 설명',
          type: 'console',
          points: 100,
          settings: { language: 'java', attemptLimit: 3 },
          files: [{ id: 'f2', path: 'Late.java', content: 'late code', readOnly: false }],
          tests: [{ id: 't2', type: 'console', input: '', expectedOutput: 'ok', weight: 1, required: true }]
        }
      ]
    });

    const { service } = buildContext(fake, { userData, openDocument });

    // Save draft first
    await service.saveDraft({ enrollmentId, problemId: probOpen, reason: 'manual' });
    const uploadsBeforeSubmit = fake.state.uploadCount;

    // Submit probOpen -> reuses draft file object (only 1 new upload for submission manifest)
    const submitRes = await service.submitProblem({ enrollmentId, problemId: probOpen, alsoSaveLocalResult: true });
    assert.equal(submitRes.queued, false);
    assert.equal(fake.state.uploadCount, uploadsBeforeSubmit + 1);

    // Edit .classtime after submission -> submitted snapshot stays immutable
    const docAfterSubmit = await openDocument(cachePath);
    docAfterSubmit.mutate(docAfterSubmit.profile.id, docAfterSubmit.workspaceId, s => {
      s.codes.f1 = 'modified after submission';
    });
    await docAfterSubmit.flush();

    // Inject hidden test + public test + feedback on server submission
    const serverSub = fake.state.submissions.get(submitRes.submission.id);
    serverSub.publicTests = [
      { testRef: 'pub-1', visibility: 'public', outcome: 'passed', earnedPoints: 50, maxPoints: 50 },
      { testRef: 'secret-hidden-1', visibility: 'hidden', outcome: 'failed', earnedPoints: 0, maxPoints: 50, message: 'SECRET_INPUT' }
    ];
    serverSub.feedback = [{ id: 'fb1', body: '잘 작성했습니다.', filePath: 'Main.java', lineStart: 1, lineEnd: 1 }];

    const detail = await service.getSubmissionDetail({ enrollmentId, submissionId: submitRes.submission.id });
    assert.equal(detail.files[0].content, 'submitted v1');
    assert.equal(detail.publicTests.length, 1);
    assert.equal(detail.publicTests[0].testRef, 'pub-1');
    assert.equal(detail.feedback.length, 1);

    // prepareSubmit flags probPastDue as canSubmit = false
    const prep = await service.prepareSubmit({ enrollmentId });
    const latePrep = prep.problems.find(p => p.problemId === probPastDue);
    assert.equal(latePrep.isPastDue, true);
    assert.equal(latePrep.canSubmit, false);

    // Direct submit on probPastDue returns 403 deadline_passed
    await assert.rejects(
      () => service.submitProblem({ enrollmentId, problemId: probPastDue, alsoSaveLocalResult: false }),
      err => err.code === 'forbidden'
    );

    // Attempt limit 422 check
    for (let i = 0; i < 3; i++) {
      await service.recordAttempt({ enrollmentId, problemId: probOpen, outcome: 'failed', practice: false, reportedScore: 0, durationMs: 10 });
    }
    await assert.rejects(
      () => service.recordAttempt({ enrollmentId, problemId: probOpen, outcome: 'failed', practice: false, reportedScore: 0, durationMs: 10 }),
      err => err.code === 'limit_exceeded'
    );
  });

  it('detects 3-problem multi-PC conflict, compares diffs read-only, and resolves all with snapshot backup', async () => {
    fake = await startFakeLearningCloud();
    const userDataA = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-8b-pcA-'));
    const userDataB = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-8b-pcB-'));
    tempDirs.push(userDataA, userDataB);

    const enrollmentId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const snapshotId = crypto.randomUUID();
    const probs = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];

    fake.seedEnrollment({
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: probs.map(problemId => ({ problemId, visible: true, dueAt: null, attemptLimit: 3 }))
    });

    const problemDefs = probs.map((id, i) => ({
      id,
      title: `문제 ${i + 1}`,
      description: `문제 ${i + 1} 설명`,
      type: 'console',
      points: 100,
      settings: { language: 'java', attemptLimit: 3 },
      files: [{ id: `main-${i}`, path: 'Main.java', content: `class Main { int x = ${i}; }`, readOnly: false }],
      tests: [{ id: `t-${i}`, type: 'console', input: '', expectedOutput: 'ok', weight: 1, required: true }]
    }));

    // PC A saves all 3 problems to cloud (draftRevision = 1)
    const pcADoc = await createLockedLessonDoc({ userData: userDataA, accountId: STUDENT_ONE.id, enrollmentId, workspaceId, snapshotId, problems: problemDefs });
    const { service: svcA } = buildContext(fake, { userData: userDataA, openDocument: pcADoc.openDocument });
    for (const [i, pId] of probs.entries()) {
      const doc = await pcADoc.openDocument(pcADoc.cachePath);
      doc.mutate(doc.profile.id, doc.workspaceId, s => {
        s.codes[`main-${i}`] = `// PC A cloud code ${i}\nclass Main { int x = ${i + 100}; }`;
      });
      await doc.flush();
      await doc.close();
      await svcA.saveDraft({ enrollmentId, problemId: pId, reason: 'manual' });
    }

    // PC B has local edits against starter code on all 3 problems without prior cloud sync
    const pcBDoc = await createLockedLessonDoc({ userData: userDataB, accountId: STUDENT_ONE.id, enrollmentId, workspaceId, snapshotId, problems: problemDefs });
    for (const [i, pId] of probs.entries()) {
      const doc = await pcBDoc.openDocument(pcBDoc.cachePath);
      doc.mutate(doc.profile.id, doc.workspaceId, s => {
        s.codes[`main-${i}`] = `// PC B local code ${i}\nclass Main { int x = ${i + 200}; }`;
      });
      await doc.flush();
      await doc.close();
    }
    const { service: svcB, events: eventsB } = buildContext(fake, { userData: userDataB, openDocument: pcBDoc.openDocument });

    const syncRes = await svcB.syncProgress({ enrollmentId });
    const conflicts = syncRes.items.filter(item => item.hasConflict);
    assert.equal(conflicts.length, 3, 'all 3 problems must be flagged as conflicts on second PC');
    assert.equal(eventsB.filter(e => e.type === 'sync_conflict').length, 3);

    // compareConflict must be read-only and return accurate file diffs
    const cmp = await svcB.compareConflict({ enrollmentId, problemId: probs[0] });
    assert.equal(cmp.problemTitle, '문제 1');
    assert.equal(cmp.summary.modifiedCount, 1);
    assert.match(cmp.files[0].localContent, /PC B local code 0/);
    assert.match(cmp.files[0].cloudContent, /PC A cloud code 0/);

    // Verify .classtime was NOT modified by compareConflict
    {
      const doc = await pcBDoc.openDocument(pcBDoc.cachePath);
      const sess = doc.get(doc.profile.id, doc.workspaceId);
      assert.match(sess.codes['main-0'], /PC B local code 0/);
      await doc.close();
    }

    // Resolve problem 0 & 1 with use-cloud (creates snapshot backup), problem 2 with keep-local
    const r0 = await svcB.resolveConflict({ enrollmentId, problemId: probs[0], resolution: 'use-cloud' });
    const r1 = await svcB.resolveConflict({ enrollmentId, problemId: probs[1], resolution: 'use-cloud' });
    const r2 = await svcB.resolveConflict({ enrollmentId, problemId: probs[2], resolution: 'keep-local' });
    assert.equal(r0.backupSnapshotCreated, true);
    assert.equal(r1.backupSnapshotCreated, true);
    assert.equal(r2.backupSnapshotCreated, false);

    // Verify final codes and snapshot backup
    {
      const doc = await pcBDoc.openDocument(pcBDoc.cachePath);
      const sess = doc.get(doc.profile.id, doc.workspaceId);
      assert.match(sess.codes['main-0'], /PC A cloud code 0/);
      assert.match(sess.codes['main-1'], /PC A cloud code 1/);
      assert.match(sess.codes['main-2'], /PC B local code 2/);
      assert.ok((doc.data.snapshots || []).some(sn => sn.reason === 'cloud-conflict-backup'));
      await doc.close();
    }
  });

  it('prevents duplicate submissions on uncertain timeout and concurrent double-submit', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-8b-idem-'));
    tempDirs.push(userData);

    const enrollmentId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const snapshotId = crypto.randomUUID();
    const prob1 = crypto.randomUUID();
    const prob2 = crypto.randomUUID();

    fake.seedEnrollment({
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [
        { problemId: prob1, visible: true, dueAt: null, attemptLimit: 3 },
        { problemId: prob2, visible: true, dueAt: null, attemptLimit: 3 }
      ]
    });

    const { cachePath, openDocument } = await createLockedLessonDoc({
      userData,
      accountId: STUDENT_ONE.id,
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [
        {
          id: prob1,
          title: '문제1',
          description: '문제1 설명',
          type: 'console',
          points: 100,
          settings: { language: 'java', attemptLimit: 3 },
          files: [{ id: 'f1', path: 'Main.java', content: 'class Main {}', readOnly: false }],
          tests: [{ id: 't1', type: 'console', input: '', expectedOutput: 'ok', weight: 1, required: true }]
        },
        {
          id: prob2,
          title: '문제2',
          description: '문제2 설명',
          type: 'console',
          points: 100,
          settings: { language: 'java', attemptLimit: 3 },
          files: [{ id: 'f2', path: 'Main.java', content: 'class Main {}', readOnly: false }],
          tests: [{ id: 't2', type: 'console', input: '', expectedOutput: 'ok', weight: 1, required: true }]
        }
      ]
    });

    const { service } = buildContext(fake, { userData, openDocument });

    // 1. Uncertain outcome: server commits submission + idempotency record, then drops connection
    fake.state.faults.dropAfterSubmissionCommitOnce = true;
    const firstTry = await service.submitProblem({ enrollmentId, problemId: prob1, alsoSaveLocalResult: false });
    assert.equal(firstTry.queued, true);
    assert.equal(fake.state.submissions.size, 1);

    const queued = await service.store.listQueue(STUDENT_ONE.id, { enrollmentId });
    assert.equal(queued.length, 1);
    assert.ok(queued[0].payload.manifestObjectId, 'uploaded manifest metadata is preserved on uncertain failure');

    // Re-submitting same unchanged problem once network returns reuses the queued idempotencyKey + manifestObjectId without 409 or duplicate
    fake.state.faults.forceOffline = false;
    const secondTry = await service.submitProblem({ enrollmentId, problemId: prob1, alsoSaveLocalResult: false });
    assert.equal(secondTry.queued, false);
    assert.equal(fake.state.submissions.size, 1, 'server must not create duplicate submission');
    assert.equal((await service.store.listQueue(STUDENT_ONE.id, { enrollmentId })).length, 0);

    // 2. Concurrent double-submit for prob2 uses single-flight guard
    const [a, b] = await Promise.all([
      service.submitProblem({ enrollmentId, problemId: prob2, alsoSaveLocalResult: false }),
      service.submitProblem({ enrollmentId, problemId: prob2, alsoSaveLocalResult: false })
    ]);
    assert.equal(a.submission.id, b.submission.id);
    assert.equal(fake.state.submissions.size, 2);
    assert.ok(cachePath);
  });

  it('coalesces overlapping manual submission and queue replay without suppressing later intentional submissions', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'ct-replay-race-'));
    tempDirs.push(userData);
    const enrollmentId = crypto.randomUUID(), workspaceId = crypto.randomUUID(), snapshotId = crypto.randomUUID(), problemId = crypto.randomUUID();
    fake.seedEnrollment({ enrollmentId, workspaceId, snapshotId, problems: [{ problemId, visible: true, attemptLimit: 3 }] });
    const { cachePath, openDocument } = await createLockedLessonDoc({ userData, accountId: STUDENT_ONE.id, enrollmentId, workspaceId, snapshotId,
      problems: [{ id: problemId, title: '제출 경합', description: '', type: 'console', points: 100,
        files: [{ id: 'f1', path: 'Main.java', content: 'class Main {}', readOnly: false }],
        tests: [{ id: 't1', type: 'console', input: '', expectedOutput: '', weight: 1, required: true }] }]
    });
    function gate() {
      let entered, release;
      const started = new Promise(r => { entered = r; });
      const wait = new Promise(r => { release = r; });
      let used = false;
      return { started, release, fetchImpl: async (url, init) => {
        if (!used && init?.method === 'POST' && String(url).endsWith('/submissions')) {
          used = true; entered(); await wait;
        }
        return fetch(url, init);
      } };
    }
    const options = { enrollmentId, problemId, alsoSaveLocalResult: false };
    const initial = buildContext(fake, { userData, openDocument }).service;
    fake.state.faults.forceOffline = true;
    assert.equal((await initial.submitProblem(options)).queued, true);
    fake.state.faults.forceOffline = false;
    const g = gate();
    const { service } = buildContext(fake, { userData, openDocument, fetchImpl: g.fetchImpl });
    const replay = service.retryQueue({ enrollmentId });
    await g.started;
    const manual = service.submitProblem(options);
    const sameScope = service.retryQueue({ enrollmentId });
    g.release();
    const [r1, m1, r2] = await Promise.all([replay, manual, sameScope]);
    assert.equal(r1.processed, 1);
    assert.equal(r2.processed, 1);
    assert.equal(m1.queued, false);
    assert.equal(fake.state.submissions.size, 1);
    assert.equal(m1.submission.id, [...fake.state.submissions.keys()][0]);
    assert.equal((await service.store.listQueue(STUDENT_ONE.id)).length, 0);
    const later = await service.submitProblem(options);
    assert.notEqual(later.submission.id, m1.submission.id);
    assert.equal(fake.state.submissions.size, 2);

    // Opposite ordering: manual retry takes ownership of the pending item before queue replay.
    const doc = await openDocument(cachePath);
    doc.mutate(doc.profile.id, doc.workspaceId, session => { session.codes.f1 = 'class Main { int next; }'; });
    await doc.flush(); await doc.close();
    fake.state.faults.forceOffline = true;
    assert.equal((await service.submitProblem(options)).queued, true);
    fake.state.faults.forceOffline = false;
    const h = gate();
    const second = buildContext(fake, { userData, openDocument, fetchImpl: h.fetchImpl }).service;
    const manualFirst = second.submitProblem(options);
    await h.started;
    const retrySecond = second.retryQueue({ enrollmentId });
    h.release();
    const [m2, r3] = await Promise.all([manualFirst, retrySecond]);
    assert.equal(m2.queued, false);
    assert.equal(r3.processed, 0);
    assert.equal(r3.remaining, 0);
    assert.equal(fake.state.submissions.size, 3);
  });

  it('persists fresh online submission before upload and recovers interruption before POST or after server acknowledgement', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'ct-durable-submit-'));
    tempDirs.push(userData);
    const enrollmentId = crypto.randomUUID(), workspaceId = crypto.randomUUID(), snapshotId = crypto.randomUUID(), problemId = crypto.randomUUID();
    fake.seedEnrollment({ enrollmentId, workspaceId, snapshotId, problems: [{ problemId, visible: true, attemptLimit: 3 }] });
    const { cachePath, openDocument } = await createLockedLessonDoc({ userData, accountId: STUDENT_ONE.id, enrollmentId, workspaceId, snapshotId,
      problems: [{ id: problemId, title: '제출 복구', description: '', type: 'console', points: 100,
        files: [{ id: 'f1', path: 'Main.java', content: 'class Main {}', readOnly: false }],
        tests: [{ id: 't1', type: 'console', input: '', expectedOutput: '', weight: 1, required: true }] }]
    });
    const options = { enrollmentId, problemId, alsoSaveLocalResult: false };
    const first = buildContext(fake, { userData, openDocument }).service;
    // Interrupt before writing the manifest metadata, after the upload.
    first.store.updateQueuedPayload = async () => { throw new Error('simulated interruption before POST'); };
    await assert.rejects(first.submitProblem(options), /simulated interruption before POST/);
    assert.equal(fake.state.submissions.size, 0);
    const [intent] = await first.store.listQueue(STUDENT_ONE.id);
    assert.equal(intent.payload.snapshotId, snapshotId);
    assert.ok(intent.payload.replaySha256);
    assert.equal(intent.payload.manifestObjectId, undefined);
    assert.equal(intent.status, 'pending');
    const frozenPath = path.join(first.store.submissionsDir(STUDENT_ONE.id), 'pending-' + intent.payload.submissionId + '.classresult');
    assert.ok(fs.existsSync(frozenPath));

    const doc = await openDocument(cachePath);
    doc.mutate(doc.profile.id, doc.workspaceId, session => { session.codes.f1 = 'class Main { int later; }'; });
    await doc.flush(); await doc.close();

    const second = buildContext(fake, { userData, openDocument }).service;
    assert.equal((await second.retryQueue({ enrollmentId })).processed, 1);
    const originalId = [...fake.state.submissions.keys()][0];
    assert.equal((await second.getSubmissionDetail({ enrollmentId, submissionId: originalId })).files[0].content, 'class Main {}');
    assert.equal(fs.existsSync(frozenPath), false);

    // A fresh request now commits at the server, but local acknowledgement cleanup is interrupted.
    second.store.markCompleted = async () => { throw new Error('simulated interruption after POST'); };
    await assert.rejects(second.submitProblem(options), /simulated interruption after POST/);
    assert.equal(fake.state.submissions.size, 2);
    const [committed] = await second.store.listQueue(STUDENT_ONE.id);
    assert.ok(committed.payload.manifestObjectId);
    assert.ok(committed.payload.replaySha256);
    assert.notEqual(committed.idempotencyKey, intent.idempotencyKey);
    const committedId = [...fake.state.submissions.keys()].find(id => id !== originalId);
    assert.equal(fake.state.submissions.get(committedId).manifestObjectId, committed.payload.manifestObjectId);

    const restarted = buildContext(fake, { userData, openDocument }).service;
    assert.equal((await restarted.retryQueue({ enrollmentId })).processed, 1);
    assert.equal(fake.state.submissions.size, 2, 'replay must not create a third submission');
    assert.equal((await restarted.getSubmissionDetail({ enrollmentId, submissionId: committedId })).files[0].content, 'class Main { int later; }');
    assert.equal((await restarted.store.listQueue(STUDENT_ONE.id)).length, 0);
    const posts = fake.state.calls.filter(c => c.method === 'POST' && c.path.endsWith('/submissions'));
    assert.deepEqual(posts.map(c => c.headers['idempotency-key']), [intent.idempotencyKey, committed.idempotencyKey, committed.idempotencyKey]);
  });

  it('recovers local code, offline queue, and unresolved conflicts after force-quit and reconnects cleanly', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-8b-crash-'));
    tempDirs.push(userData);

    const enrollmentId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const snapshotId = crypto.randomUUID();
    const prob1 = crypto.randomUUID();

    fake.seedEnrollment({
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [{ problemId: prob1, visible: true, dueAt: null, attemptLimit: 3 }]
    });

    const { cachePath, openDocument } = await createLockedLessonDoc({
      userData,
      accountId: STUDENT_ONE.id,
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [{
        id: prob1,
        title: '문제1',
        description: '문제1 설명',
        type: 'console',
        points: 100,
        settings: { language: 'java', attemptLimit: 3 },
        files: [{ id: 'f1', path: 'Main.java', content: 'class Main {}', readOnly: false }],
        tests: [{ id: 't1', type: 'console', input: '', expectedOutput: 'ok', weight: 1, required: true }]
      }]
    });

    // Session 1: student edits, goes offline, queues attempt + submission, and "crashes" (no close() call)
    {
      const { service, events } = buildContext(fake, { userData, openDocument });
      const doc = await openDocument(cachePath);
      doc.mutate(doc.profile.id, doc.workspaceId, s => {
        s.codes.f1 = 'class Main { int crashSafe = 42; }';
      });
      await doc.flush();
      await doc.close();

      fake.state.faults.forceOffline = true;
      await assert.rejects(() => service.saveDraft({ enrollmentId, problemId: prob1, reason: 'manual' }));
      assert.ok(events.some(e => e.type === 'autosave_status' && e.status === 'offline'));

      const attRes = await service.recordAttempt({ enrollmentId, problemId: prob1, outcome: 'passed', reportedScore: 100 });
      const subRes = await service.submitProblem({ enrollmentId, problemId: prob1, alsoSaveLocalResult: true });
      assert.equal(attRes.queued, true);
      assert.equal(subRes.queued, true);
      assert.ok(fs.existsSync(subRes.localResultPath));
    }

    // Session 2 (restart after force-quit): network is back, transient 503 once then succeeds
    fake.state.faults.forceOffline = false;
    fake.state.faults.forceStatusQueue.push({ status: 503, code: 'upstream_unavailable', message: '일시 오류' });

    const { service: recovered } = buildContext(fake, { userData, openDocument });
    assert.equal((await recovered.store.countPending(STUDENT_ONE.id)) >= 2, true);

    // Concurrent retryQueue calls share single-flight execution
    const [r1, r2] = await Promise.all([
      recovered.retryQueue({ enrollmentId }),
      recovered.retryQueue({ enrollmentId })
    ]);
    assert.equal(r1.processed, r2.processed);
    // First item hit 503 -> still pending; second retry drains it cleanly
    const r3 = await recovered.retryQueue({ enrollmentId });
    assert.equal(r3.remaining, 0);
    assert.equal(fake.state.submissions.size, 1);

    // Verify student code in .classtime is intact
    const doc = await openDocument(cachePath);
    assert.match(doc.get(doc.profile.id, doc.workspaceId).codes.f1, /crashSafe = 42/);
    await doc.close();
  });

  it('recovers persisted unsent edits after restart, never uploads pristine or excluded problems, and rechecks remote revision', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'ct-recover-unsent-'));
    tempDirs.push(userData);
    const enrollmentId = crypto.randomUUID(), workspaceId = crypto.randomUUID(), snapshotId = crypto.randomUUID();
    const [edited, clean, excluded] = Array.from({ length: 3 }, () => crypto.randomUUID());
    fake.seedEnrollment({ enrollmentId, workspaceId, snapshotId, problems: [edited, clean, excluded].map(problemId => ({ problemId, visible: true, attemptLimit: 3 })) });
    const problems = [edited, clean].map((id, i) => ({ id, title: '문제 ' + i, description: '', type: 'console', points: 100,
      files: [{ id: 'f' + i, path: 'Main.java', content: 'class Main {}', readOnly: false }],
      tests: [{ id: 't' + i, type: 'console', input: '', expectedOutput: '', weight: 1, required: true }] }));
    const { cachePath, openDocument } = await createLockedLessonDoc({ userData, accountId: STUDENT_ONE.id, enrollmentId, workspaceId, snapshotId, problems });
    const edit = async value => {
      const doc = await openDocument(cachePath);
      doc.mutate(doc.profile.id, doc.workspaceId, session => { session.codes.f0 = value; });
      await doc.flush(); await doc.close();
    };
    // Persist a local edit before any cloud save request, then recreate the service.
    await edit('class Main { int first; }');
    const { service } = buildContext(fake, { userData, openDocument });
    fake.state.progress.set(enrollmentId + ':' + excluded, {
      enrollmentId, problemId: excluded, snapshotId, draftRevision: 8, state: 'in_progress', updatedAt: new Date().toISOString()
    });
    let scan = await service.syncProgress({ enrollmentId });
    assert.deepEqual(scan.items.map(x => x.problemId).sort(), [edited, clean].sort());
    assert.equal(scan.items.find(x => x.problemId === edited).needsUpload, true);
    assert.equal(scan.items.find(x => x.problemId === clean).needsUpload, false);
    assert.equal(fake.state.uploadCount, 0);
    assert.equal((await service.saveDraft({ enrollmentId, problemId: edited, reason: 'recovery' })).draftRevision, 1);
    assert.equal((await service.saveDraft({ enrollmentId, problemId: clean, reason: 'recovery' })).skipped, true);
    assert.equal(fake.state.uploadCount, 2);
    // Restart again: compare against the acknowledged fingerprint, not only starter text.
    await edit('class Main {}');
    const { service: restarted } = buildContext(fake, { userData, openDocument });
    scan = await restarted.syncProgress({ enrollmentId });
    assert.equal(scan.items.find(x => x.problemId === edited).needsUpload, true);
    const remote = fake.state.progress.get(enrollmentId + ':' + edited);
    remote.draftRevision = 2;
    const uploads = fake.state.uploadCount;
    const refused = await restarted.saveDraft({ enrollmentId, problemId: edited, reason: 'recovery' });
    assert.equal(refused.conflict.serverRevision, 2);
    assert.equal(fake.state.uploadCount, uploads);
    assert.equal(fake.state.progress.get(enrollmentId + ':' + edited).draftRevision, 2);
    scan = await restarted.syncProgress({ enrollmentId });
    assert.equal(scan.items.find(x => x.problemId === edited).needsUpload, false);
    assert.equal(scan.items.find(x => x.problemId === edited).hasConflict, true);
    const doc = await openDocument(cachePath);
    assert.equal(doc.get(doc.profile.id, doc.workspaceId).codes.f0, 'class Main {}');
    await doc.close();
  });

  it('handles lesson unpublish (410 gone) and enrollment block (403 forbidden) without losing local work', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-8b-access-'));
    tempDirs.push(userData);

    const enrollmentId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const snapshotId = crypto.randomUUID();
    const prob1 = crypto.randomUUID();

    fake.seedEnrollment({
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [{ problemId: prob1, visible: true, dueAt: null, attemptLimit: 3 }]
    });

    const { cachePath, openDocument } = await createLockedLessonDoc({
      userData,
      accountId: STUDENT_ONE.id,
      enrollmentId,
      workspaceId,
      snapshotId,
      problems: [{
        id: prob1,
        title: '문제1',
        description: '문제1 설명',
        type: 'console',
        points: 100,
        settings: { language: 'java', attemptLimit: 3 },
        files: [{ id: 'f1', path: 'Main.java', content: 'class Main {}', readOnly: false }],
        tests: [{ id: 't1', type: 'console', input: '', expectedOutput: 'ok', weight: 1, required: true }]
      }]
    });

    const doc = await openDocument(cachePath);
    doc.mutate(doc.profile.id, doc.workspaceId, s => {
      s.codes.f1 = 'class Main { int preserved = 1; }';
    });
    await doc.flush();
    await doc.close();

    const { service, events } = buildContext(fake, { userData, openDocument });

    fake.state.faults.forceStatusOnce = { status: 410, code: 'gone', message: '수업 종료' };
    await assert.rejects(
      () => service.saveDraft({ enrollmentId, problemId: prob1, reason: 'manual' }),
      err => err.code === 'gone'
    );
    assert.ok(events.some(e => e.type === 'autosave_status' && e.status === 'access_changed' && e.code === 'gone'));

    fake.state.faults.forceStatusOnce = { status: 403, code: 'forbidden', message: '차단됨' };
    await assert.rejects(
      () => service.saveDraft({ enrollmentId, problemId: prob1, reason: 'manual' }),
      err => err.code === 'forbidden'
    );
    assert.ok(events.some(e => e.type === 'autosave_status' && e.status === 'access_changed' && e.code === 'forbidden'));

    const docAfter = await openDocument(cachePath);
    assert.match(docAfter.get(docAfter.profile.id, docAfter.workspaceId).codes.f1, /preserved = 1/);
    await docAfter.close();
  });
});

describe('cloud learning service with the app wiring (no injected openDocument)', () => {
  it('compares and resolves conflicts on a lesson opened without remembering the login', async () => {
    fake = await startFakeLearningCloud();
    const userDataA = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-active-pcA-'));
    const userDataB = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-active-pcB-'));
    tempDirs.push(userDataA, userDataB);
    const enrollmentId = crypto.randomUUID(), workspaceId = crypto.randomUUID(), snapshotId = crypto.randomUUID();
    const probs = [crypto.randomUUID(), crypto.randomUUID()];
    fake.seedEnrollment({ enrollmentId, workspaceId, snapshotId, problems: probs.map(problemId => ({ problemId, visible: true, dueAt: null, attemptLimit: 3 })) });
    const problemDefs = probs.map((id, i) => ({ id, title: `문제 ${i + 1}`, description: '', type: 'console', points: 100,
      settings: { language: 'java', attemptLimit: 3 },
      files: [{ id: `main-${i}`, path: 'Main.java', content: `class Main { int x = ${i}; }`, readOnly: false }],
      tests: [{ id: `t-${i}`, type: 'console', input: '', expectedOutput: 'ok', weight: 1, required: true }] }));

    const pcA = await createLockedLessonDoc({ userData: userDataA, accountId: STUDENT_ONE.id, enrollmentId, workspaceId, snapshotId, problems: problemDefs });
    const { service: svcA } = buildContext(fake, { userData: userDataA, openDocument: pcA.openDocument });
    for (const [i, problemId] of probs.entries()) {
      const doc = await pcA.openDocument(pcA.cachePath);
      doc.mutate(doc.profile.id, doc.workspaceId, s => { s.codes[`main-${i}`] = `// PC A ${i}`; });
      await doc.flush(); await doc.close();
      await svcA.saveDraft({ enrollmentId, problemId, reason: 'manual' });
    }

    // PC B: the student opened the lesson with the password and did not tick "이 PC에 로그인 정보 저장".
    const pcB = await createLockedLessonDoc({ userData: userDataB, accountId: STUDENT_ONE.id, enrollmentId, workspaceId, snapshotId, problems: problemDefs });
    const open = await pcB.openDocument(pcB.cachePath);
    try {
      open.mutate(open.profile.id, open.workspaceId, s => { s.codes['main-0'] = '// PC B 0'; s.codes['main-1'] = '// PC B 1'; });
      await open.flush();
      const files = createStudentFiles({ userData: userDataB, kdf: classtimeFile.FAST });
      const learning = { files, activeDocument: filename => (path.resolve(filename) === path.resolve(open.filename) ? open : null) };
      const { service: svcB } = buildContext(fake, { userData: userDataB, learning });

      const sync = await svcB.syncProgress({ enrollmentId });
      assert.equal(sync.items.filter(item => item.hasConflict).length, 2);
      const cmp = await svcB.compareConflict({ enrollmentId, problemId: probs[0] });
      assert.match(cmp.files[0].localContent, /PC B 0/);
      assert.match(cmp.files[0].cloudContent, /PC A 0/);

      const used = await svcB.resolveConflict({ enrollmentId, problemId: probs[0], resolution: 'use-cloud' });
      assert.equal(used.backupSnapshotCreated, true);
      const kept = await svcB.resolveConflict({ enrollmentId, problemId: probs[1], resolution: 'keep-local' });
      assert.equal(kept.applied, true);
      // The open document (what the Student window shows) has the result, and the file on disk agrees.
      const session = open.get(open.profile.id, open.workspaceId);
      assert.match(session.codes['main-0'], /PC A 0/);
      assert.match(session.codes['main-1'], /PC B 1/);
      assert.ok(open.data.snapshots.some(sn => sn.reason === 'cloud-conflict-backup'));
    } finally {
      await open.close();
    }
    const reread = await pcB.openDocument(pcB.cachePath);
    try { assert.match(reread.get(reread.profile.id, reread.workspaceId).codes['main-0'], /PC A 0/); } finally { await reread.close(); }
  });
});
