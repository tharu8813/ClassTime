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

function buildContext(fakeServer, { userData, openDocument, idleDebounceMs = 20, minIntervalMs = 50, now = Date.now } = {}) {
  const issued = fakeServer.issue(STUDENT_ONE);
  const auth = {
    getAccountId: () => STUDENT_ONE.id,
    getAccessToken: async () => issued.access_token,
    handleUnauthorized: async () => null
  };
  const api = createApiClient({
    baseUrl: fakeServer.baseUrl,
    fetch: (url, init) => fetch(url, init),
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
    idleDebounceMs,
    minIntervalMs,
    now,
    onEvent: ev => events.push(ev)
  });
  return { service, events };
}

describe('cloud learning service: autosave, conflict backup, offline queue, submission & security', () => {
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

    // Back online -> retryQueue processes both with exact Idempotency-Key
    fake.state.faults.forceOffline = false;
    const retried = await service.retryQueue({ enrollmentId });
    assert.equal(retried.processed, 2);
    assert.equal(retried.remaining, 0);
    assert.equal(fake.state.submissions.size, 1);

    const subCalls = fake.state.calls.filter(c => c.method === 'POST' && c.path.endsWith('/submissions'));
    assert.equal(subCalls.length, 1);
    assert.equal(subCalls[0].headers['idempotency-key'], savedSubKey);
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
});
