'use strict';
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const classtimeFile = require('../core/classtime-file.cjs');
const { createStudentFiles } = require('../core/student-files.cjs');
const { createApiClient } = require('../electron/cloud/api-client.cjs');
const { createEnrollmentService } = require('../electron/cloud/enrollment/service.cjs');
const { accountIdHash } = require('../electron/cloud/enrollment/cache.cjs');
const { startFakeEnrollmentCloud, STUDENT_ONE, STUDENT_TWO, sha256 } = require('./helpers/cloud-enrollment-fake-server.cjs');

let fake;
const tempDirs = [];

async function makeTempDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-5c-service-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await fake?.close?.();
  fake = null;
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

function makeService({ server, userData, user = STUDENT_ONE, learning = null, events = [], account = null, resetLocalProgress }) {
  let activeUser = user;
  const tokens = new Map([
    [STUDENT_ONE.id, server.issue(STUDENT_ONE).access_token],
    [STUDENT_TWO.id, server.issue(STUDENT_TWO).access_token]
  ]);
  const auth = {
    getAccountId: () => activeUser?.id || null,
    getAccessToken: async () => (activeUser ? tokens.get(activeUser.id) : null),
    handleUnauthorized: async () => null,
    ...(account ? { publicState: () => account } : {})
  };
  const api = createApiClient({
    baseUrl: server.baseUrl,
    fetch: (url, init) => fetch(url, init),
    role: 'student',
    version: '2.0.0',
    auth
  });
  const service = createEnrollmentService({
    auth,
    api,
    userData,
    learning,
    ...(resetLocalProgress ? { resetLocalProgress } : {}),
    onEvent: evt => events.push(evt)
  });
  return {
    service,
    setUser: next => { activeUser = next; }
  };
}

describe('cloud enrollment service & lesson assembly', () => {
  it('downloads manifest + public blobs, strips private teacher data, and saves standard .classtime under accountIdHash', async () => {
    fake = await startFakeEnrollmentCloud();
    const userData = await makeTempDir();
    const workspaceId = crypto.randomUUID();
    const starter = 'class Main { public static void main(String[] a) { System.out.println(1); } }';
    const blobReg = fake.registerObject('obj_public_main', 'workspace_file', starter);

    const manifest = {
      format: 'classtime.manifest',
      version: 1,
      kind: 'publication_student',
      workspaceId,
      title: '공개/비공개 분리 수업',
      versionNumber: 1,
      lessons: [
        {
          id: 'lesson-1',
          title: '1차시',
          problems: [
            {
              id: 'prob-visible',
              title: '공개 문제',
              description: '정답을 출력하세요.',
              type: 'console',
              assessmentMode: 'assignment',
              points: 100,
              teacherNotes: '교사 전용 비밀 메모',
              referenceCode: { 'file-1': 'secret reference solution' },
              requireIdentityConfirmation: true,
              settings: { language: 'java', attemptLimit: 3 },
              tests: [
                { id: 't-pub', type: 'console', input: '', expectedOutput: '1', weight: 1, required: true, officialOnly: false },
                { id: 't-priv', type: 'console', input: '', expectedOutput: '999', weight: 2, required: true, officialOnly: true }
              ],
              files: [
                { id: 'file-1', path: 'Main.java', objectId: blobReg.objectId, sha256: blobReg.sha256, purpose: 'workspace_file', readOnly: false }
              ]
            },
            {
              id: 'prob-hidden',
              title: '숨김 문제',
              description: '비공개',
              type: 'console',
              points: 50,
              settings: { language: 'java', attemptLimit: 3 },
              tests: [{ id: 't-h', type: 'console', input: '', expectedOutput: '2', weight: 1, required: true }],
              files: [{ id: 'file-2', path: 'Hidden.java', content: 'class Hidden {}', readOnly: false }]
            }
          ]
        }
      ]
    };

    const pub = fake.seedPublication({ workspaceId, lessonTitle: '공개/비공개 분리 수업', code: '222333', manifest });
    const snap = pub.snapshots.get(pub.currentSnapshotId);
    snap.problems = [
      { problemId: 'prob-visible', visible: true, dueAt: null },
      { problemId: 'prob-hidden', visible: false, dueAt: null }
    ];

    const events = [];
    const { service } = makeService({ server: fake, userData, events });
    const { enrollment } = await service.join({ code: '222333' });
    const opened = await service.open({ enrollmentId: enrollment.id });

    const expectedPath = path.join(userData, 'cloud-lessons', accountIdHash(STUDENT_ONE.id), `${enrollment.id}.classtime`);
    assert.equal(opened.opened.path, expectedPath);
    assert.equal(fsSync.existsSync(expectedPath), true);

    const parsed = classtimeFile.parse(await fs.readFile(expectedPath));
    assert.equal(parsed.header.state, 'fresh');
    assert.equal(JSON.stringify(parsed.header).includes(STUDENT_ONE.email), false);

    const fresh = classtimeFile.readFresh(parsed);
    assert.equal(fresh.workspace.lessons[0].problems.length, 1);
    const problem = fresh.workspace.lessons[0].problems[0];
    assert.equal(problem.id, 'prob-visible');
    assert.equal(problem.teacherNotes, '');
    assert.equal(problem.referenceCode, undefined);
    assert.equal(problem.requireIdentityConfirmation, undefined);
    assert.equal(problem.tests.length, 1);
    assert.equal(problem.tests[0].id, 't-pub');
    assert.equal(problem.files[0].content, starter);
    assert.ok(events.some(e => e.type === 'download_progress'));
  });

  it('rejects private_material object references', async () => {
    fake = await startFakeEnrollmentCloud();
    const userData = await makeTempDir();
    const workspaceId = crypto.randomUUID();
    const privReg = fake.registerObject('obj_priv_1', 'private_material', 'secret');
    const manifest = {
      format: 'classtime.manifest',
      version: 1,
      kind: 'publication_student',
      workspaceId,
      title: '비공개 참조 차단 테스트',
      lessons: [
        {
          id: 'l1',
          title: '1차시',
          problems: [
            {
              id: 'p1',
              title: '문제 1',
              description: '설명',
              type: 'console',
              points: 100,
              settings: { language: 'java', attemptLimit: 3 },
              tests: [{ id: 't1', type: 'console', input: '', expectedOutput: '1', weight: 1, required: true }],
              files: [{ id: 'f1', path: 'Main.java', objectId: privReg.objectId, sha256: privReg.sha256, purpose: 'private_material', readOnly: false }]
            }
          ]
        }
      ]
    };
    fake.seedPublication({ workspaceId, code: '333444', manifest });
    const { service } = makeService({ server: fake, userData });
    const { enrollment } = await service.join({ code: '333444' });

    await assert.rejects(
      () => service.open({ enrollmentId: enrollment.id }),
      err => err.code === 'forbidden'
    );
  });

  it('isolates cached lessons per student account', async () => {
    fake = await startFakeEnrollmentCloud();
    const userData = await makeTempDir();
    fake.seedPublication({ code: '444555' });
    const { service, setUser } = makeService({ server: fake, userData, user: STUDENT_ONE });

    const { enrollment: e1 } = await service.join({ code: '444555' });
    await service.open({ enrollmentId: e1.id });
    assert.equal(fsSync.existsSync(path.join(userData, 'cloud-lessons', accountIdHash(STUDENT_ONE.id), `${e1.id}.classtime`)), true);

    setUser(STUDENT_TWO);
    service.handleAccountChange();
    const list2 = await service.list();
    assert.equal(list2.items.length, 0);
    assert.equal(fsSync.existsSync(path.join(userData, 'cloud-lessons', accountIdHash(STUDENT_TWO.id), `${e1.id}.classtime`)), false);
  });

  it('preserves student code, progress, check count, and history on v1 -> v2 sync', async () => {
    fake = await startFakeEnrollmentCloud();
    const userData = await makeTempDir();
    const workspaceId = crypto.randomUUID();
    const pub = fake.seedPublication({ workspaceId, code: '555666', versionNumber: 1 });

    const files = createStudentFiles({ userData, kdf: { N: 1 << 14, r: 8, p: 1 } });
    const allowed = new Set();
    const learning = { files, allow: p => allowed.add(path.resolve(p)) };
    const events = [];
    const { service } = makeService({ server: fake, userData, learning, events });

    const { enrollment } = await service.join({ code: '555666' });
    const opened = await service.open({ enrollmentId: enrollment.id });
    const cachePath = opened.opened.path;

    // Student sets up locked .classtime and writes solution + spends 2 checks.
    const doc = await files.setup(cachePath, {
      identity: { name: '홍길동', grade: '1', className: '2', number: '3' },
      password: '123456',
      remember: false
    });
    doc.mutate(doc.profile.id, doc.workspaceId, session => {
      session.codes['file-1'] = 'class Main { /* student code */ }';
      session.progress['prob-1'].used = 2;
      session.progress['prob-1'].everPassed = true;
    });
    await doc.flush();
    await doc.close();

    // Teacher publishes v2 with updated problem description and starter code.
    const v2SnapshotId = crypto.randomUUID();
    const v2Manifest = {
      format: 'classtime.manifest',
      version: 1,
      kind: 'publication_student',
      workspaceId,
      title: '온라인 Java 기초 v2',
      versionNumber: 2,
      lessons: [
        {
          id: 'lesson-1',
          title: '1차시',
          problems: [
            {
              id: 'prob-1',
              title: 'Hello World (수정됨)',
              description: 'v2 설명입니다.',
              type: 'console',
              points: 100,
              settings: { language: 'java', attemptLimit: 3 },
              tests: [{ id: 't1', type: 'console', input: '', expectedOutput: 'Hello', weight: 1, required: true }],
              files: [{ id: 'file-1', path: 'Main.java', content: 'class Main { /* new v2 starter */ }', readOnly: false }]
            }
          ]
        }
      ]
    };
    const v2Obj = fake.registerObject('man_v2', 'publication_student', JSON.stringify(v2Manifest));
    pub.currentSnapshotId = v2SnapshotId;
    pub.snapshots.set(v2SnapshotId, {
      snapshotId: v2SnapshotId,
      versionNumber: 2,
      manifestObjectId: v2Obj.objectId,
      manifestSha256: v2Obj.sha256,
      problems: [{ problemId: 'prob-1', visible: true, dueAt: null }]
    });

    const synced = await service.sync({ enrollmentId: enrollment.id, name: '홍길동', password: '123456' });
    assert.equal(synced.updated, true);
    assert.equal(synced.previousVersion, 1);
    assert.equal(synced.currentVersion, 2);
    assert.equal(synced.preservedProblemsCount, 1);
    assert.ok(events.some(e => e.type === 'lesson_updated' && e.currentVersion === 2));

    const reopened = await files.login(cachePath, { name: '홍길동', password: '123456', remember: false });
    const session = reopened.get(reopened.profile.id, reopened.workspaceId);
    assert.equal(session.codes['file-1'], 'class Main { /* student code */ }');
    assert.equal(session.progress['prob-1'].used, 2);
    assert.equal(session.progress['prob-1'].everPassed, true);
    assert.equal(session.workspace.lessons[0].problems[0].description, 'v2 설명입니다.');
    assert.equal(session.conflicts.length, 1);
    const history = reopened.history(reopened.profile.id, reopened.workspaceId);
    assert.ok(history.some(h => h.reason === 'course-update'));
    await reopened.close();
  });

  it('keeps enrollment, locked work and project files through selected lesson removal and return', async () => {
    fake = await startFakeEnrollmentCloud();
    const userData = await makeTempDir();
    const workspaceId = crypto.randomUUID();
    const { createStudentItem, sources } = require('../core/learning.cjs');
    const lessons = [1, 2, 3].map(i => ({
      id: 'lesson-' + i, title: '수업 ' + i, problems: [{
        id: 'prob-' + i, title: '문제 ' + i, description: '설명', type: 'console', points: 100,
        settings: { language: 'java', attemptLimit: 3 }, allowStudentCreateFile: true, allowStudentCreateFolder: true,
        tests: [{ id: 't-' + i, type: 'console', input: '', expectedOutput: 'Hello', weight: 1, required: true }],
        files: [{ id: 'file-' + i, path: 'Main.java', content: 'class Main {}', readOnly: false }]
      }]
    }));
    const manifest = (versionNumber, indices) => ({
      format: 'classtime.manifest', version: 1, kind: 'publication_student', workspaceId,
      title: '개별 게시 검증', versionNumber, lessons: indices.map(i => lessons[i])
    });
    const pub = fake.seedPublication({ workspaceId, code: '565656', manifest: manifest(1, [0, 1]) });
    const files = createStudentFiles({ userData, kdf: { N: 1 << 14, r: 8, p: 1 } });
    const { service } = makeService({ server: fake, userData, learning: { files, allow: () => {} } });
    const { enrollment } = await service.join({ code: '565656' });
    const opened = await service.open({ enrollmentId: enrollment.id });
    const cachePath = opened.opened.path;
    const credentials = { name: '테스트 학생', password: '123456', remember: false };
    const doc = await files.setup(cachePath, {
      identity: { name: credentials.name, grade: '1', className: '1', number: '1' }, password: credentials.password, remember: false
    });
    let studentFile;
    doc.mutate(doc.profile.id, doc.workspaceId, session => {
      session.codes['file-1'] = 'class Main { int saved; }';
      session.codes['file-2'] = 'class Main { int kept; }';
      createStudentItem(session, 'prob-1', 'create-folder', '', 'model');
      createStudentItem(session, 'prob-1', 'create-file', 'model', 'Member.java', 'package model; class Member {}');
      studentFile = session.studentProject['prob-1'].files[0].id;
      session.progress['prob-1'].used = 2;
      session.progress['prob-1'].bonusUsed = true;
      session.progress['prob-1'].bestScore = 100;
      session.progress['prob-1'].everPassed = true;
      session.progress['prob-2'].used = 1;
    });
    await doc.flush(); await doc.close();
    function publish(versionNumber, indices) {
      const snapshotId = crypto.randomUUID();
      const data = manifest(versionNumber, indices);
      const obj = fake.registerObject('man_selected_' + versionNumber, 'publication_student', JSON.stringify(data));
      pub.snapshots.set(snapshotId, { snapshotId, versionNumber, manifestObjectId: obj.objectId, manifestSha256: obj.sha256,
        problems: data.lessons.flatMap(l => l.problems.map(p => ({ problemId: p.id, visible: true, dueAt: null }))) });
      pub.currentSnapshotId = snapshotId;
    }
    publish(2, [1, 2]);
    const pending = await service.sync({ enrollmentId: enrollment.id });
    assert.equal(pending.needsUnlock, true);
    assert.equal(pending.updated, false);
    const stillV1 = await files.login(cachePath, credentials);
    assert.equal(stillV1.get(stillV1.profile.id, stillV1.workspaceId).codes['file-1'], 'class Main { int saved; }');
    await stillV1.close();
    const v2 = await service.sync({ enrollmentId: enrollment.id, ...credentials });
    assert.equal(v2.updated, true);
    const second = await files.login(cachePath, credentials);
    const hidden = second.get(second.profile.id, second.workspaceId);
    assert.deepEqual(hidden.workspace.lessons.map(l => l.id), ['lesson-2', 'lesson-3']);
    assert.equal(hidden.progress['prob-1'], undefined);
    assert.ok(hidden.archived.some(a => a.problem?.id === 'prob-1' && a.progress.used === 2));
    assert.equal(hidden.codes['file-2'], 'class Main { int kept; }');
    assert.equal(hidden.progress['prob-3'].used, 0);
    await second.close();
    publish(3, [0, 1, 2]);
    const v3 = await service.sync({ enrollmentId: enrollment.id, ...credentials });
    assert.equal(v3.updated, true);
    const third = await files.login(cachePath, credentials);
    const restored = third.get(third.profile.id, third.workspaceId);
    assert.equal(restored.codes['file-1'], 'class Main { int saved; }');
    assert.equal(restored.codes['file-2'], 'class Main { int kept; }');
    assert.equal(restored.progress['prob-1'].used, 2);
    assert.equal(restored.progress['prob-1'].bonusUsed, true);
    assert.equal(restored.progress['prob-1'].bestScore, 100);
    assert.equal(restored.progress['prob-2'].used, 1);
    assert.deepEqual(restored.studentProject['prob-1'].folders, ['model']);
    assert.equal(sources(restored, restored.workspace.lessons[0].problems[0]).find(f => f.id === studentFile).content, 'package model; class Member {}');
    assert.ok(third.history(third.profile.id, third.workspaceId).filter(h => h.reason === 'course-update').length >= 2);
    await third.close();
    const list = await service.list();
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].id, enrollment.id);
    assert.equal(list.items[0].versionNumber, 3);
  });

  it('answers overlapping list calls and keeps the per-lecture sync record', async () => {
    fake = await startFakeEnrollmentCloud();
    const userData = await makeTempDir();
    fake.seedPublication({ code: '313131' });
    const { service } = makeService({ server: fake, userData });
    const { enrollment } = await service.join({ code: '313131' });
    await service.open({ enrollmentId: enrollment.id });

    // Joining refreshes twice at once; on Windows two renames onto the same index failed with EPERM.
    for (let round = 0; round < 5; round++) {
      const lists = await Promise.all(Array.from({ length: 6 }, () => service.list()));
      for (const list of lists) {
        assert.equal(list.items.length, 1);
        assert.equal(list.items[0].localVersion, 1);
        assert.ok(list.items[0].lastOpenedAt);
      }
    }
  });

  it('shows the list from the server even when the offline copy cannot be saved', async () => {
    fake = await startFakeEnrollmentCloud();
    const userData = await makeTempDir();
    fake.seedPublication({ code: '323232' });
    const { service } = makeService({ server: fake, userData });
    await service.join({ code: '323232' });
    const index = path.join(userData, 'cloud-lessons', accountIdHash(STUDENT_ONE.id), 'enrollments-index.json');
    fsSync.rmSync(index);
    fsSync.mkdirSync(path.join(index, 'blocked'), { recursive: true });
    const list = await service.list();
    assert.equal(list.cached, false);
    assert.equal(list.items.length, 1);
  });

  it('falls back to cached enrollment list and local .classtime when offline', async () => {
    fake = await startFakeEnrollmentCloud();
    const userData = await makeTempDir();
    fake.seedPublication({ code: '777888', lessonTitle: '오프라인 대비 수업' });
    const { service } = makeService({ server: fake, userData });

    const { enrollment } = await service.join({ code: '777888' });
    await service.list();
    await service.open({ enrollmentId: enrollment.id });

    // Close fake server to force network_unavailable on subsequent calls.
    await fake.close();
    fake = null;

    const offlineList = await service.list();
    assert.equal(offlineList.cached, true);
    assert.equal(offlineList.items.length, 1);
    assert.equal(offlineList.items[0].offlineCached, true);

    const offlineOpen = await service.open({ enrollmentId: enrollment.id });
    assert.equal(offlineOpen.cloud.offlineCached, true);
    assert.equal(offlineOpen.opened.lesson.title, '오프라인 대비 수업');
  });

  it('assembles Phase 5A flat WorkspaceDraft-style publication_student manifest and filters hidden problems', async () => {
    fake = await startFakeEnrollmentCloud();
    const userData = await makeTempDir();
    const workspaceId = crypto.randomUUID();
    const lessonId = crypto.randomUUID();
    const probVisId = crypto.randomUUID();
    const probHidId = crypto.randomUUID();
    const starter = 'print("flat-5a")';
    const blobReg = fake.registerObject('obj_flat_py', 'workspace_file', starter);

    const flatManifest = {
      format: 'classtime.manifest',
      version: 1,
      kind: 'publication_student',
      meta: { workspaceId, snapshotId: crypto.randomUUID(), sourceDraftRevision: 3, createdAt: new Date().toISOString() },
      workspace: { id: workspaceId, title: 'Phase 5A Flat 수업', description: '설명', settings: {}, sourceSchemaVersion: 3 },
      lessons: [{ id: lessonId, legacyId: 'l1', title: '1차시', position: 0 }],
      problems: [
        {
          id: probVisId,
          legacyId: 'p-vis',
          lessonId,
          title: '공개 파이썬',
          description: '출력하세요.',
          problemType: 'console',
          assessmentMode: 'learning',
          points: 100,
          attemptLimit: 5,
          exhaustionAction: 'practice',
          position: 0,
          projectSettings: { language: 'python' }
        },
        {
          id: probHidId,
          legacyId: 'p-hid',
          lessonId,
          title: '숨김 파이썬',
          description: '숨김',
          problemType: 'console',
          assessmentMode: 'learning',
          points: 50,
          attemptLimit: 3,
          exhaustionAction: 'auto',
          position: 1,
          projectSettings: { language: 'python' }
        }
      ],
      projectNodes: [
        {
          id: crypto.randomUUID(),
          problemId: probVisId,
          legacyId: 'f1',
          path: 'main.py',
          nodeType: 'file',
          objectId: blobReg.objectId,
          sha256: blobReg.sha256,
          sizeBytes: Buffer.byteLength(starter),
          readOnly: false,
          allowStudentDelete: false,
          allowStudentRename: false
        }
      ],
      tests: [
        { id: crypto.randomUUID(), problemId: probVisId, legacyId: 't1', testType: 'console', visibility: 'public', weight: 1, position: 0, config: { input: '', expectedOutput: 'flat-5a', required: true } }
      ],
      libraries: [],
      problemLibraries: []
    };

    const pub = fake.seedPublication({ workspaceId, lessonTitle: 'Phase 5A Flat 수업', code: '334455', manifest: flatManifest });
    const snap = pub.snapshots.get(pub.currentSnapshotId);
    snap.problems = [
      { problemId: probVisId, visible: true, dueAt: null, attemptLimit: 5, exhaustionAction: 'practice' },
      { problemId: probHidId, visible: false, dueAt: null, attemptLimit: 3, exhaustionAction: 'auto' }
    ];

    const { service } = makeService({ server: fake, userData });
    const { enrollment } = await service.join({ code: '334455' });
    const opened = await service.open({ enrollmentId: enrollment.id });
    const parsed = classtimeFile.parse(await fs.readFile(opened.opened.path));
    const fresh = classtimeFile.readFresh(parsed);
    assert.equal(fresh.workspace.lessons[0].problems.length, 1);
    assert.equal(fresh.workspace.lessons[0].problems[0].id, 'p-vis');
    assert.equal(fresh.workspace.lessons[0].problems[0].files[0].content, starter);
    assert.equal(fresh.workspace.lessons[0].problems[0].tests[0].expectedOutput, 'flat-5a');
  });

  // Opening an online lesson used to ask for name, grade, class, number and a password the first time.
  it('starts a fresh online lesson as the signed-in student, without the setup dialog', async () => {
    fake = await startFakeEnrollmentCloud();
    fake.seedPublication({ workspaceId: crypto.randomUUID(), code: '777888', versionNumber: 1 });
    const keyring = { available: () => true, encrypt: b => Buffer.from(b), decrypt: b => Buffer.from(b) };
    let enrollmentId = null;
    const open = async ({ account, canRemember = true }) => {
      const userData = await makeTempDir();
      const files = createStudentFiles({ userData, keyring: canRemember ? keyring : null, kdf: { N: 1 << 14, r: 8, p: 1 } });
      const { service } = makeService({ server: fake, userData, learning: { files, allow: () => {} }, account });
      enrollmentId ??= (await service.join({ code: '777888' })).enrollment.id;
      return { files, opened: await service.open({ enrollmentId }) };
    };

    const { files, opened } = await open({ account: { signedIn: true, displayName: '김온라인', email: 'student@example.test' } });
    assert.equal(opened.opened.lesson.state, 'locked');
    assert.equal(opened.opened.lesson.remembered, true);
    const doc = await files.openRemembered(opened.opened.path);
    assert.deepEqual({ ...doc.profile, id: undefined }, { id: undefined, name: '김온라인', grade: '-', className: '-', number: '-' });
    await doc.close();

    // Without secure storage the random password could not be kept: the student sets the file up as before.
    assert.equal((await open({ account: { signedIn: true, displayName: '김온라인' }, canRemember: false })).opened.opened.lesson.state, 'fresh');
    // Signed out according to the account state, or no name: also as before.
    assert.equal((await open({ account: { signedIn: false } })).opened.opened.lesson.state, 'fresh');
    assert.equal((await open({ account: { signedIn: true, displayName: '', email: '' } })).opened.opened.lesson.state, 'fresh');
  });

  // Lessons opened with an older version carry a hand-made name and password.
  it('opens an older password-locked lesson with the account: once by password, or without it from a fresh copy', async () => {
    fake = await startFakeEnrollmentCloud();
    const pub = fake.seedPublication({ workspaceId: crypto.randomUUID(), code: '777999', versionNumber: 1 });
    assert.ok(pub);
    const keyring = { available: () => true, encrypt: b => Buffer.from(b), decrypt: b => Buffer.from(b) };
    let enrollmentId = null;
    const start = async () => {
      const userData = await makeTempDir(), resets = [];
      const files = createStudentFiles({ userData, keyring, kdf: { N: 1 << 14, r: 8, p: 1 } });
      const account = { signedIn: false };
      const { service } = makeService({ server: fake, userData, learning: { files, allow: () => {} }, account, resetLocalProgress: async value => { resets.push(value); } });
      enrollmentId ??= (await service.join({ code: '777999' })).enrollment.id;
      const { opened } = await service.open({ enrollmentId });
      assert.equal(opened.lesson.state, 'fresh');
      const doc = await files.setup(opened.path, { identity: { name: '옛이름', grade: '1', className: '2', number: '3' }, password: '123456', remember: false });
      const studentId = doc.profile.id;
      await doc.close();
      Object.assign(account, { signedIn: true, displayName: '김온라인' });
      return { service, files, resets, account, path: opened.path, studentId };
    };
    const nameOf = async (files, file) => { const doc = await files.openRemembered(file); const value = { ...doc.profile }; await doc.close(); return value; };

    const first = await start();
    assert.equal((await first.service.open({ enrollmentId })).needsPassword, true);
    await assert.rejects(first.service.open({ enrollmentId, name: '옛이름', password: '000000' }), error => error.code === 'invalid_request' && error.message.length > 5);
    const unlocked = await first.service.open({ enrollmentId, name: '옛이름', password: '123456' });
    assert.equal(unlocked.opened.lesson.remembered, true);
    assert.deepEqual(await nameOf(first.files, first.path), { id: first.studentId, name: '김온라인', grade: '-', className: '-', number: '-' }, 'same student, account name');
    assert.deepEqual(first.resets, []);
    first.account.displayName = '김새이름';
    assert.equal((await first.service.open({ enrollmentId })).opened.lesson.remembered, true, 'no password from the second time on');
    assert.equal((await nameOf(first.files, first.path)).name, '김새이름', 'a changed account name is followed');

    const second = await start();
    const before = await fs.readFile(second.path);
    const fresh = await second.service.open({ enrollmentId, startOver: true });
    assert.equal(fresh.opened.lesson.remembered, true);
    assert.equal(second.resets.length, 1, 'the old sync marks are dropped, so empty code cannot overwrite the saved drafts');
    assert.equal((await nameOf(second.files, second.path)).name, '김온라인');
    const kept = (await fs.readdir(path.dirname(second.path))).filter(name => name.includes('.previous-'));
    assert.equal(kept.length, 1);
    assert.deepEqual(await fs.readFile(path.join(path.dirname(second.path), kept[0])), before, 'the old file is kept unchanged');

    const third = await start();
    await fake.close();
    await assert.rejects(third.service.open({ enrollmentId, startOver: true }), error => error.code === 'network_unavailable');
    assert.equal((await third.service.open({ enrollmentId })).needsPassword, true, 'offline the old file stays in place');
    fake = null;
  });
});
