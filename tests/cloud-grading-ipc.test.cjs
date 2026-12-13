'use strict';
// Phase 6C: teacher online submission management, SHA-256 verified code viewing, official regrading through
// withOfficialGrading + core/gradebook.cjs verifySubmission, limited-isolation approval, :batch upload and cancel,
// manual grades / feedback / resubmission requests, online gradebook and the IPC role boundary.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { guardTeacherIpc, teacherChannel } = require('../electron/ipc-security.cjs');
const { createCloudServices, registerCloudHandlers } = require('../electron/cloud/ipc.cjs');
const { registerCloudGradingHandlers, GRADING_CLOUD_CHANNELS } = require('../electron/cloud/grading/ipc.cjs');
const { createGradingRunner } = require('../electron/cloud/grading/runner.cjs');
const { isOfficialGrading, withOfficialGrading } = require('../core/official-security.cjs');
const { verifySubmission } = require('../core/gradebook.cjs');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { answerFileId } = require('../core/quiz.cjs');
const { startFakeGradingCloud, TEACHER_USER, PUBLISHABLE_KEY } = require('./helpers/cloud-grading-fake-server.cjs');
const { fakeSafeStorage } = require('./helpers/cloud-fake-server.cjs');

function teacherWorkspace() {
  const w = createWorkspace('온라인 채점 수업');
  w.lessons.push({ id: 'L1', title: '1차시', settings: {}, problems: [
    { id: 'short1', title: '출력 함수', description: '', type: 'short', points: 5, settings: {}, files: [], tests: [],
      quiz: { answers: ['System.out.println', 'println'], caseSensitive: true } },
    { id: 'code1', title: '코드 문제', description: '', type: 'console', points: 10, settings: { language: 'java' },
      tests: [{ id: 't-public', type: 'console', input: '', expectedOutput: 'hi', weight: 1, required: true },
        { id: 't-hidden', type: 'console', input: '', expectedOutput: 'hi', weight: 1, required: true, officialOnly: true }],
      files: [{ id: 'main-java', path: 'Main.java', content: 'class Main {}', readOnly: false }] },
    { id: 'vs1', title: '윈폼 계산기', description: '', type: 'console', points: 10, settings: { language: 'csharp' }, externalIde: { enabled: true },
      files: [{ id: 'program-cs', path: 'Program.cs', content: 'class P {}', readOnly: false }], tests: [] }
  ] });
  return normalizeWorkspace(w);
}

async function harness(t, { role = 'teacher', fake: shared = null, linked = true, runner = null, confirmNative = async () => true, dialog = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-cloud-grading-'));
  const fake = shared || await startFakeGradingCloud();
  const env = { CLASSTIME_API_URL: fake.base, CLASSTIME_SUPABASE_URL: fake.base, CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY };
  const handlers = new Map(), events = [], logs = [];
  const ipc = { handle: (name, handler) => handlers.set(name, handler) };
  const contents = page => ({ mainFrame: { url: `classtime://app/src/${page}.html` } });
  const main = contents(role), preview = contents('student'), tutor = contents('student');
  const pages = new WeakMap([[main, role], [preview, 'preview']]);
  const guarded = guardTeacherIpc(ipc, role, new WeakSet(role === 'teacher' ? [main] : []), pages);
  const services = createCloudServices({ role, version: '2.0.1', packaged: false, userData: dir, safeStorage: fakeSafeStorage(),
    fetch: globalThis.fetch, isOnline: () => true, env, log: line => logs.push(line) });
  registerCloudHandlers(guarded, { services, shell: { openExternal: async () => {} } });

  const workspace = teacherWorkspace();
  const ws = shared ? [...fake.state.workspaces.values()][0] : fake.createWorkspace({ problems: [
    { id: '0b4d2c63-6b1f-4d8b-9a3e-000000000001', legacyId: 'short1', title: '출력 함수', maxPoints: 5 },
    { id: '0b4d2c63-6b1f-4d8b-9a3e-000000000002', legacyId: 'code1', title: '코드 문제', maxPoints: 10 },
    { id: '0b4d2c63-6b1f-4d8b-9a3e-000000000003', legacyId: 'vs1', title: '윈폼 계산기', maxPoints: 10 }
  ] });
  const syncEngine = { getStatus: () => ({ linked, cloudWorkspaceId: linked ? ws.id : null, hasLocalChanges: false, accountMismatch: false }) };
  const workspaceApi = { hasOpenWorkspace: () => true, getFilename: () => path.join(dir, 'lesson.classworkspace'), assertOwned: () => {} };
  const { service } = registerCloudGradingHandlers(guarded, {
    api: services.api, auth: services.auth, syncEngine, workspaceApi, gradebookApi: { busyReason: () => null },
    getToolchains: () => ({}), readWorkspace: () => workspace, runner, confirmNative, dialog, appVersion: '2.0.1',
    onEvent: event => events.push(event), log: line => logs.push(line)
  });
  t.after(async () => { if (!shared) await fake.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const invoke = (name, payload, sender = main) => handlers.get(name)({ sender, senderFrame: sender.mainFrame }, payload);
  const signIn = async () => assert.equal((await invoke('cloud:auth-sign-in', { email: TEACHER_USER.email, password: TEACHER_USER.password })).ok, true);
  const problem = legacyId => ws.problems.find(p => p.legacyId === legacyId);
  return { dir, fake, ws, workspace, handlers, invoke, main, preview, tutor, events, logs, signIn, problem, service };
}

test('cloud:grading-* IPC는 교사 Editor 메인 창에서만 허용되고 학생 앱·미리보기·AI 튜터 창은 거부된다', async t => {
  assert.equal(GRADING_CLOUD_CHANNELS.length, 16);
  for (const ch of GRADING_CLOUD_CHANNELS) assert.equal(teacherChannel(ch, 'teacher'), true, ch);
  const teacher = await harness(t);
  for (const ch of GRADING_CLOUD_CHANNELS) {
    assert.ok(teacher.handlers.has(ch), `missing handler ${ch}`);
    await assert.rejects(async () => teacher.invoke(ch, {}, teacher.preview), /미리보기/);
    await assert.rejects(async () => teacher.invoke(ch, {}, teacher.tutor), /승인된 최상위/);
  }
  const student = await harness(t, { role: 'student', fake: teacher.fake });
  for (const ch of GRADING_CLOUD_CHANNELS) await assert.rejects(async () => student.invoke(ch, {}, student.main), /교사 프로그램/);
});

test('preload.cjs가 cloud:grading-* 채널과 onCloudGradingEvent를 노출한다', () => {
  const preload = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.cjs'), 'utf8');
  for (const ch of GRADING_CLOUD_CHANNELS) assert.ok(preload.includes(`'${ch}'`), `preload missing ${ch}`);
  assert.ok(preload.includes('onCloudGradingEvent('));
  assert.ok(preload.includes("'cloud:grading-event'"));
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.cjs'), 'utf8');
  assert.match(main, /registerCloudGradingHandlers\(guardedIpc, \{[^}]*gradebookApi, getToolchains, dbService/);
});

test('제출 목록은 검색·상태·문제·정렬을 서버에 전달하고 이메일·사용자 ID를 렌더러로 보내지 않는다', async t => {
  const h = await harness(t);
  await h.signIn();
  const kim = h.fake.addEnrollment(h.ws, '김학생'), lee = h.fake.addEnrollment(h.ws, '이학생');
  h.fake.addSubmission(h.ws, { enrollment: kim, problem: h.problem('short1'), quizAnswer: { values: ['println'] }, submittedAt: '2026-12-09T01:00:00.000Z' });
  h.fake.addSubmission(h.ws, { enrollment: lee, problem: h.problem('code1'), files: [{ fileId: 'main-java', path: 'Main.java', content: 'class Main {}' }], submittedAt: '2026-12-09T02:00:00.000Z', isLate: true });

  const all = await h.invoke('cloud:grading-list-submissions', { cloudWorkspaceId: h.ws.id, sort: 'submitted_desc' });
  assert.equal(all.ok, true);
  assert.deepEqual(all.items.map(i => i.studentName), ['이학생', '김학생']);
  // The late badge comes from the server (submitted after the current deadline).
  assert.equal(all.items[0].isLate, true);
  assert.equal(all.items[1].isLate, false);
  assert.equal(all.items[0].hasFeedback, false);
  assert.equal(all.items[0].status, 'submitted');
  assert.equal(all.items[0].problemTitle, h.problem('code1').title);
  const serialized = JSON.stringify(all);
  assert.doesNotMatch(serialized, /@student\.test|userId|studentEmail/);

  const search = await h.invoke('cloud:grading-list-submissions', { cloudWorkspaceId: h.ws.id, search: '김', problemId: h.problem('short1').id, status: 'submitted', sort: 'submitted_asc', limit: 10 });
  assert.equal(search.items.length, 1);
  const call = h.fake.state.calls.filter(c => c.path.endsWith('/submissions')).pop();
  const params = new URLSearchParams(call.search);
  assert.equal(params.get('search'), '김');
  assert.equal(params.get('status'), 'submitted');
  assert.equal(params.get('sort'), 'submitted_asc');
  assert.equal(params.get('limit'), '10');

  const missing = await h.invoke('cloud:grading-list-submissions', { cloudWorkspaceId: h.ws.id, status: 'not_submitted' });
  assert.equal(missing.items.length, 4); // 2 students × 3 problems − 2 submissions
  assert.ok(missing.items.every(i => i.id === null && i.status === 'not_submitted'));
  assert.equal(new URLSearchParams(h.fake.state.calls.filter(c => c.path.endsWith('/submissions')).pop().search).get('status'), 'unsubmitted');
  // Student/problem/score sorts are passed to the server, which sorts the whole list.
  for (const sort of ['student', 'problem', 'score_desc', 'score_asc']) {
    const res = await h.invoke('cloud:grading-list-submissions', { cloudWorkspaceId: h.ws.id, sort });
    assert.equal(res.ok, true, sort);
    assert.equal(new URLSearchParams(h.fake.state.calls.filter(c => c.path.endsWith('/submissions')).pop().search).get('sort'), sort);
  }
  assert.deepEqual((await h.invoke('cloud:grading-list-submissions', { cloudWorkspaceId: h.ws.id, sort: 'student' })).items.map(i => i.studentName), ['김학생', '이학생']);
  assert.equal((await h.invoke('cloud:grading-list-submissions', { cloudWorkspaceId: h.ws.id, sort: 'name' })).error.code, 'invalid_request');

  assert.equal((await h.invoke('cloud:grading-list-submissions', { cloudWorkspaceId: h.ws.id, status: 'deleted' })).error.code, 'invalid_request');
  assert.equal((await h.invoke('cloud:grading-list-submissions', { cloudWorkspaceId: h.ws.id, extra: 1 })).error.code, 'invalid_request');
  assert.equal((await h.invoke('cloud:grading-list-submissions', { cloudWorkspaceId: 'not-a-uuid' })).error.code, 'invalid_request');
});

test('제출 코드는 R2 매니페스트·파일의 SHA-256을 검증한 뒤에만 열람하고 변조되면 거부한다', async t => {
  const h = await harness(t);
  await h.signIn();
  const kim = h.fake.addEnrollment(h.ws, '김학생');
  const ok = h.fake.addSubmission(h.ws, { enrollment: kim, problem: h.problem('code1'), files: [
    { fileId: 'main-java', path: 'Main.java', content: 'class Main { public static void main(String[] a) { System.out.println("hi"); } }' },
    { fileId: 'util-java', path: 'util/Util.java', content: 'class Util {}', origin: 'student', inline: true }
  ] });
  const code = await h.invoke('cloud:grading-load-submission-code', { cloudWorkspaceId: h.ws.id, submissionId: ok.id });
  assert.equal(code.ok, true, JSON.stringify(code));
  assert.deepEqual(code.files.map(f => [f.path, f.origin]), [['Main.java', 'starter'], ['util/Util.java', 'student']]);
  assert.match(code.files[0].content, /System\.out\.println/);
  assert.equal(code.manifest.fileCount, 2);
  assert.ok(!('objectId' in code.files[0]));

  const bad = h.fake.addSubmission(h.ws, { enrollment: kim, problem: h.problem('code1'), files: [{ fileId: 'main-java', path: 'Main.java', content: 'class Main {}' }] });
  const manifest = JSON.parse(h.fake.state.objects.get(bad.manifestObjectId).toString('utf8'));
  h.fake.state.tamper.add(manifest.files[0].objectId);
  const tampered = await h.invoke('cloud:grading-load-submission-code', { cloudWorkspaceId: h.ws.id, submissionId: bad.id });
  assert.equal(tampered.ok, false);
  assert.equal(tampered.error.code, 'integrity_mismatch');

  const badManifest = h.fake.addSubmission(h.ws, { enrollment: kim, problem: h.problem('code1'), files: [{ fileId: 'main-java', path: 'Main.java', content: 'x' }] });
  h.fake.state.tamper.add(badManifest.manifestObjectId);
  assert.equal((await h.invoke('cloud:grading-load-submission-code', { cloudWorkspaceId: h.ws.id, submissionId: badManifest.id })).error.code, 'integrity_mismatch');
});

test('공식 채점은 withOfficialGrading 안에서 verifySubmission으로 실행되고 grading-runs에 기록된다(퀴즈 실채점)', async t => {
  let officialCalls = 0;
  const runner = createGradingRunner({
    verify: async (...args) => { assert.equal(isOfficialGrading(), true, 'verifySubmission must run in the official scope'); officialCalls++; return verifySubmission(...args); },
    captureEnvironment: async () => ({ status: 'unavailable' })
  });
  const h = await harness(t, { runner });
  await h.signIn();
  const kim = h.fake.addEnrollment(h.ws, '김학생');
  const sub = h.fake.addSubmission(h.ws, { enrollment: kim, problem: h.problem('short1'), quizAnswer: { values: ['System.out.println'] } });

  const graded = await h.invoke('cloud:grading-grade-submission', { cloudWorkspaceId: h.ws.id, submissionId: sub.id });
  assert.equal(graded.ok, true, JSON.stringify(graded));
  assert.equal(officialCalls, 1);
  assert.equal(graded.requiresLimitedConfirm, false);
  assert.equal(graded.verification.status, 'verified');
  assert.equal(graded.verification.score, 5);
  assert.equal(graded.officialGrade.score, 5);
  const post = h.fake.state.calls.find(c => c.method === 'POST' && c.path.endsWith('/grading-runs'));
  assert.equal(post.body.outcome, 'completed');
  assert.equal(post.body.recordAsOfficialGrade, true);
  assert.equal(post.body.passed, true);
  assert.match(post.body.engineVersion, /^classtime-core\/2\.0\.1$/);
  assert.match(post.headers['idempotency-key'], /^[0-9a-f-]{36}$/);

  const wrong = h.fake.addSubmission(h.ws, { enrollment: kim, problem: h.problem('short1'), files: [{ fileId: answerFileId({ id: 'short1' }), path: 'answer.json', content: JSON.stringify({ values: ['print'] }) }] });
  const r2 = await h.invoke('cloud:grading-grade-submission', { cloudWorkspaceId: h.ws.id, submissionId: wrong.id });
  assert.equal(r2.verification.score, 0);
  assert.equal(r2.officialGrade.passed, false);
});

test('격리 실행 환경이 없으면 비격리 호스트 실행으로 대체하지 않고 실패한 채점 실행만 기록한다', async t => {
  const runner = createGradingRunner({ getToolchains: () => ({}), captureEnvironment: async () => ({ status: 'unavailable' }) });
  const h = await harness(t, { runner });
  await h.signIn();
  const kim = h.fake.addEnrollment(h.ws, '김학생');
  const sub = h.fake.addSubmission(h.ws, { enrollment: kim, problem: h.problem('code1'), files: [{ fileId: 'main-java', path: 'Main.java', content: 'class Main { public static void main(String[] a){ System.out.println("hi"); } }' }] });
  const res = await h.invoke('cloud:grading-grade-submission', { cloudWorkspaceId: h.ws.id, submissionId: sub.id });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.verification.status, 'unavailable');
  assert.match(res.verification.error, /공식 채점 보안 정책|AppContainer/);
  const post = h.fake.state.calls.find(c => c.method === 'POST' && c.path.endsWith('/grading-runs'));
  assert.equal(post.body.outcome, 'failed');
  assert.equal(post.body.score, null);
  assert.equal(post.body.recordAsOfficialGrade, false);
  assert.equal(h.fake.state.grades.length, 0);
});

test('로그인 세대가 바뀌면 완료된 이전 단건 및 일괄 채점을 업로드하지 않는다', async t => {
  for (const batch of [false, true]) {
    const { promise: started, resolve: start } = Promise.withResolvers();
    const { promise: finish, resolve: complete } = Promise.withResolvers();
    const runner = { grade: async () => {
      start();
      await finish;
      return { status: 'unavailable', score: null, problems: [] };
    } };
    const h = await harness(t, { runner });
    await h.signIn();
    const enrollment = h.fake.addEnrollment(h.ws, 'Synthetic student');
    const sub = h.fake.addSubmission(h.ws, { enrollment, problem: h.problem('short1'), quizAnswer: { values: ['println'] } });
    const request = h.invoke(batch ? 'cloud:grading-grade-batch' : 'cloud:grading-grade-submission', {
      cloudWorkspaceId: h.ws.id, ...(batch ? { submissionIds: [sub.id] } : { submissionId: sub.id })
    });
    await started;
    assert.equal((await h.invoke('cloud:auth-sign-out', {})).ok, true);
    await h.signIn();
    complete();
    const result = await request;
    assert.equal(result.error?.code, 'sync_cancelled');
    assert.equal(h.fake.state.calls.some(c => c.method === 'POST' && c.path.includes('/grading-runs')), false);
  }
});

test('limited 외부 채점은 확인 전에는 실행하지 않고 이벤트를 보내며, 확인과 시스템 승인이 모두 있어야 허용된다', async t => {
  let captured = null, verifyCalls = 0, nativeAsked = 0, nativeAnswer = false;
  const runner = createGradingRunner({
    officialScope: (task, options) => { captured = options; return withOfficialGrading(task, options); },
    verify: async () => { verifyCalls++; return { status: 'unavailable', score: null, problems: [{ state: 'error', maxScore: 10, error: '대기' }] }; }
  });
  const h = await harness(t, { runner, confirmNative: async () => { nativeAsked++; return nativeAnswer; } });
  await h.signIn();
  const kim = h.fake.addEnrollment(h.ws, '김학생');
  const sub = h.fake.addSubmission(h.ws, { enrollment: kim, problem: h.problem('vs1'), files: [{ fileId: 'program-cs', path: 'Program.cs', content: 'class P {}' }] });

  const first = await h.invoke('cloud:grading-grade-submission', { cloudWorkspaceId: h.ws.id, submissionId: sub.id });
  assert.equal(first.ok, true);
  assert.equal(first.requiresLimitedConfirm, true);
  assert.equal(verifyCalls, 0);
  assert.equal(h.fake.state.gradingRuns.length, 0);
  const event = h.events.find(e => e.type === 'limited_external_confirm');
  assert.deepEqual(event.submissionIds, [sub.id]);
  assert.equal(event.problems[0].kind, 'visualstudio');

  const second = await h.invoke('cloud:grading-grade-submission', { cloudWorkspaceId: h.ws.id, submissionId: sub.id, confirmLimitedExternal: true });
  assert.equal(second.ok, true);
  assert.equal(verifyCalls, 1);
  // The engine's approval callback still asks the native dialog; a declined dialog keeps the run pending.
  assert.equal(await captured.confirmLimitedExternal({ kind: 'visualstudio', gui: false, engine: null }), false);
  nativeAnswer = true;
  assert.equal(await captured.confirmLimitedExternal({ kind: 'visualstudio', gui: false, engine: null }), true);
  assert.equal(await captured.confirmLimitedExternal({ kind: 'visualstudio', gui: false, engine: null }), true);
  assert.equal(nativeAsked, 2, 'approval is remembered for the same criteria');
});

test('일괄 재채점은 25건씩 :batch로 업로드하고 진행률 이벤트를 보내며 limited 제출은 건너뛴다', async t => {
  const runner = createGradingRunner({ captureEnvironment: async () => ({ status: 'unavailable' }) });
  const h = await harness(t, { runner });
  await h.signIn();
  const ids = [];
  for (let i = 0; i < 30; i++) {
    const e = h.fake.addEnrollment(h.ws, `학생${String(i).padStart(2, '0')}`);
    ids.push(h.fake.addSubmission(h.ws, { enrollment: e, problem: h.problem('short1'), quizAnswer: { values: [i % 2 ? 'println' : 'printf'] } }).id);
  }
  const vs = h.fake.addSubmission(h.ws, { enrollment: h.ws.enrollments[0], problem: h.problem('vs1'), files: [{ fileId: 'program-cs', path: 'Program.cs', content: 'class P {}' }] });
  const res = await h.invoke('cloud:grading-grade-batch', { cloudWorkspaceId: h.ws.id, submissionIds: [...ids, vs.id] });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.total, 31);
  assert.equal(res.completed, 30);
  assert.equal(res.uploaded, 30);
  assert.equal(res.failed, 0);
  assert.deepEqual(res.skippedLimited, [vs.id]);
  assert.equal(res.cancelled, false);
  assert.deepEqual(h.fake.state.batches.map(b => b.items.length), [25, 5]);
  for (const item of h.fake.state.batches.flatMap(b => b.items)) {
    assert.match(item.requestId, /^[0-9a-f-]{36}$/);
    assert.equal(item.recordAsOfficialGrade, true);
  }
  const progress = h.events.filter(e => e.type === 'batch_progress');
  assert.equal(progress[0].phase, 'started');
  assert.equal(progress.at(-1).phase, 'done');
  assert.ok(progress.some(e => e.phase === 'uploading'));
  assert.ok(progress.every(e => e.jobId === res.jobId));
  assert.ok(h.events.some(e => e.type === 'limited_external_confirm' && e.submissionIds.includes(vs.id)));
  assert.equal(h.fake.state.grades.filter(g => g.score === 5).length, 15);
});

test('일괄 재채점은 AbortSignal로 취소되고 이미 끝난 결과만 업로드한다', async t => {
  let release, seen = 0, h;
  const gate = new Promise(resolve => { release = resolve; });
  const runner = createGradingRunner({
    verify: async (submission, authority, options) => {
      seen++;
      if (seen === 2) {
        const progress = h.events.find(e => e.type === 'batch_progress');
        assert.equal((await h.invoke('cloud:grading-cancel-batch', { jobId: progress.jobId })).cancelled, true);
        assert.equal(options.signal.aborted, true);
        release();
      }
      return { status: 'verified', score: 5, problems: [{ state: 'correct', maxScore: 5, score: 5 }] };
    }
  });
  h = await harness(t, { runner });
  await h.signIn();
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(h.fake.addSubmission(h.ws, { enrollment: h.fake.addEnrollment(h.ws, `학생${i}`), problem: h.problem('short1'), quizAnswer: { values: ['println'] } }).id);
  const res = await h.invoke('cloud:grading-grade-batch', { cloudWorkspaceId: h.ws.id, submissionIds: ids });
  await gate;
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.cancelled, true);
  assert.equal(res.completed, 1);
  assert.equal(h.fake.state.batches.flatMap(b => b.items).length, 1);
  assert.equal(h.events.filter(e => e.type === 'batch_progress').at(-1).phase, 'cancelled');
  assert.deepEqual(await h.invoke('cloud:grading-cancel-batch', { jobId: res.jobId }), { ok: true, cancelled: false });
});

test('review 단건 채점은 표시된 리비전을 실행 전에 확인하고 실행 중 수정된 성적을 덮어쓰지 않는다', async t => {
  let h, sub, calls = 0, changeDuringGrade = true;
  const runner = { grade: async () => {
    calls++;
    if (changeDuringGrade) {
      const manual = await h.invoke('cloud:grading-record-manual-grade', {
        cloudWorkspaceId: h.ws.id, submissionId: sub.id, score: 3, passed: false, reason: 'Synthetic concurrent grade', expectedRevision: '0'
      });
      assert.equal(manual.ok, true);
    }
    return { status: 'verified', score: 5, problems: [{ state: 'correct', maxScore: 5, score: 5 }] };
  } };
  h = await harness(t, { runner });
  h.fake.state.reviewGrades = true;
  await h.signIn();
  sub = h.fake.addSubmission(h.ws, { enrollment: h.fake.addEnrollment(h.ws, 'Synthetic student'), problem: h.problem('short1'), quizAnswer: { values: ['println'] } });
  const base = { cloudWorkspaceId: h.ws.id, submissionId: sub.id };
  const shown = await h.invoke('cloud:grading-get-submission-detail', base);
  assert.equal(shown.gradeRevision, '0');
  const invalid = await h.invoke('cloud:grading-grade-submission', { ...base, expectedRevision: 0 });
  assert.equal(invalid.error.code, 'invalid_request');
  const stale = await h.invoke('cloud:grading-grade-submission', { ...base, expectedRevision: shown.gradeRevision });
  assert.equal(stale.error?.code, 'revision_conflict');
  assert.equal(calls, 1);
  assert.equal(h.fake.state.grades.length, 1);
  assert.equal(h.fake.state.grades[0].score, 3);
  assert.equal(h.fake.state.gradingRuns.length, 0);
  const writes = () => h.fake.state.calls.filter(c => c.method === 'POST' && c.path.endsWith('/grading-runs'));
  assert.equal(writes().length, 1);
  assert.equal(writes()[0].body.expectedRevision, '0');
  const staleAgain = await h.invoke('cloud:grading-grade-submission', { ...base, expectedRevision: '0' });
  assert.equal(staleAgain.error?.code, 'revision_conflict');
  assert.equal(calls, 1);
  assert.equal(writes().length, 1);
  changeDuringGrade = false;
  const refreshed = await h.invoke('cloud:grading-get-submission-detail', base);
  assert.equal(refreshed.gradeRevision, '1');
  const success = await h.invoke('cloud:grading-grade-submission', { ...base, expectedRevision: refreshed.gradeRevision });
  assert.equal(success.ok, true, JSON.stringify(success));
  assert.equal(success.officialGrade.score, 5);
  assert.equal(success.officialGrade.gradingRunId, success.gradingRun.id);
  assert.equal(writes()[1].body.expectedRevision, '1');
});

test('review 일괄 채점은 항목 실행 전 리비전을 보존하고 충돌 항목만 실패 처리한다', async t => {
  let h, first, calls = 0;
  const runner = { grade: async () => {
    calls++;
    if (calls === 1) {
      const manual = await h.invoke('cloud:grading-record-manual-grade', {
        cloudWorkspaceId: h.ws.id, submissionId: first.id, score: 2, passed: false, reason: 'Synthetic concurrent grade', expectedRevision: '0'
      });
      assert.equal(manual.ok, true);
    }
    return { status: 'verified', score: 5, problems: [{ state: 'correct', maxScore: 5, score: 5 }] };
  } };
  h = await harness(t, { runner });
  h.fake.state.reviewGrades = true;
  await h.signIn();
  const make = () => h.fake.addSubmission(h.ws, { enrollment: h.fake.addEnrollment(h.ws, 'Synthetic student'), problem: h.problem('short1'), quizAnswer: { values: ['println'] } });
  first = make();
  const second = make();
  const result = await h.invoke('cloud:grading-grade-batch', { cloudWorkspaceId: h.ws.id, submissionIds: [first.id, second.id] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.completed, 2);
  assert.equal(result.uploaded, 1);
  assert.equal(result.failed, 1);
  assert.deepEqual(result.revisionConflictIds, [first.id]);
  assert.deepEqual(result.errors, [{ submissionId: first.id, code: 'revision_conflict' }]);
  assert.deepEqual(h.fake.state.batches[0].items.map(i => i.expectedRevision), ['0', '0']);
  assert.equal(h.fake.state.batches.length, 1);
  assert.equal(h.fake.state.gradingRuns.length, 1);
  assert.equal(h.fake.state.gradingRuns[0].submissionId, second.id);
  assert.equal(h.fake.state.grades.find(g => g.submissionId === first.id).score, 2);
});

test('수동 성적은 사유가 필수이고 피드백·재제출 요청 생성/종료가 검증된 값으로 전달된다', async t => {
  const h = await harness(t);
  await h.signIn();
  const sub = h.fake.addSubmission(h.ws, { enrollment: h.fake.addEnrollment(h.ws, '김학생'), problem: h.problem('code1'), files: [{ fileId: 'main-java', path: 'Main.java', content: 'class Main {}' }] });
  const base = { cloudWorkspaceId: h.ws.id, submissionId: sub.id };

  for (const expectedRevision of [null, 0, '', '-1', '00', 'abc', '9223372036854775808']) {
    const invalid = await h.invoke('cloud:grading-record-manual-grade', { ...base, score: 7, passed: false, reason: 'fixture', expectedRevision });
    assert.equal(invalid.error.code, 'invalid_request');
  }
  const noReason = await h.invoke('cloud:grading-record-manual-grade', { ...base, score: 7, passed: false, reason: '   ' });
  assert.equal(noReason.error.code, 'invalid_request');
  assert.match(noReason.error.message, /사유/);
  assert.equal((await h.invoke('cloud:grading-record-manual-grade', { ...base, score: -1, passed: false, reason: 'x' })).error.code, 'invalid_request');
  const manual = await h.invoke('cloud:grading-record-manual-grade', { ...base, score: 7.25, passed: false, reason: '부분 점수 인정' });
  assert.equal(manual.ok, true);
  assert.equal(manual.officialGrade.source, 'manual');
  assert.equal(manual.officialGrade.reason, '부분 점수 인정');

  assert.equal((await h.invoke('cloud:grading-add-feedback', { ...base, body: '좋아요', lineStart: 3 })).error.code, 'invalid_request');
  assert.equal((await h.invoke('cloud:grading-add-feedback', { ...base, body: '좋아요', filePath: 'Main.java', lineStart: 5, lineEnd: 2 })).error.code, 'invalid_request');
  const line = await h.invoke('cloud:grading-add-feedback', { ...base, body: '여기서 반복을 줄여 보세요.', filePath: 'Main.java', lineStart: 2, lineEnd: 4 });
  assert.equal(line.ok, true);
  assert.deepEqual([line.feedback.filePath, line.feedback.lineStart, line.feedback.lineEnd], ['Main.java', 2, 4]);
  const whole = await h.invoke('cloud:grading-add-feedback', { ...base, body: '전체적으로 잘했어요.' });
  assert.equal(whole.feedback.filePath, null);

  assert.equal((await h.invoke('cloud:grading-request-resubmission', { ...base, message: '' })).error.code, 'invalid_request');
  assert.equal((await h.invoke('cloud:grading-request-resubmission', { ...base, message: '다시', expiresAt: '2000-01-01T00:00:00Z' })).error.code, 'invalid_request');
  const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
  const request = await h.invoke('cloud:grading-request-resubmission', { ...base, message: '예외 처리를 보완하세요.', expiresAt });
  assert.equal(request.ok, true);
  assert.equal(request.resubmissionRequest.status, 'open');
  assert.equal(request.resubmissionRequest.expiresAt, expiresAt);
  const again = await h.invoke('cloud:grading-request-resubmission', { ...base, message: '또' });
  assert.equal(again.ok, false);
  assert.equal(again.error.issue, 'resubmission_already_open');
  const closed = await h.invoke('cloud:grading-close-resubmission', { ...base, requestId: request.resubmissionRequest.id });
  assert.equal(closed.resubmissionRequest.status, 'closed');

  const detail = await h.invoke('cloud:grading-get-submission-detail', base);
  assert.equal(detail.ok, true);
  assert.equal(detail.feedback.length, 2);
  assert.equal(detail.grades[0].reason, '부분 점수 인정');
  assert.ok(!('problemLegacyId' in detail));
  assert.doesNotMatch(JSON.stringify(detail), /@student\.test|objectId/);
});

test('온라인 성적표는 통계와 함께 반환되고 CSV는 수식 주입을 막아 원자적으로 저장된다', async t => {
  const saved = [];
  const dialog = { showSaveDialog: async () => ({ canceled: false, filePath: path.join(os.tmpdir(), `ct-grading-${process.pid}-${Date.now()}`) }) };
  const runner = createGradingRunner({ captureEnvironment: async () => ({ status: 'unavailable' }) });
  const h = await harness(t, { runner, dialog });
  await h.signIn();
  const kim = h.fake.addEnrollment(h.ws, '=김학생'), lee = h.fake.addEnrollment(h.ws, '이학생');
  const s1 = h.fake.addSubmission(h.ws, { enrollment: kim, problem: h.problem('short1'), quizAnswer: { values: ['println'] }, isLate: true });
  h.fake.addSubmission(h.ws, { enrollment: lee, problem: h.problem('code1'), files: [{ fileId: 'main-java', path: 'Main.java', content: 'class Main {}' }] });
  assert.equal((await h.invoke('cloud:grading-grade-submission', { cloudWorkspaceId: h.ws.id, submissionId: s1.id })).ok, true);

  const book = await h.invoke('cloud:grading-get-gradebook', { cloudWorkspaceId: h.ws.id });
  assert.equal(book.ok, true);
  assert.equal(book.students.length, 2);
  assert.equal(book.stats.students, 2);
  assert.equal(book.stats.graded, 1);
  assert.equal(book.stats.submitted, 1);
  assert.equal(book.stats.notSubmitted, 4);
  assert.equal(book.stats.late, 1); // gradebook cells carry the server's late marker
  assert.equal(book.students.find(s => s.displayName === '=김학생').problems.find(p => p.submissionId === s1.id).isLate, true);
  assert.equal(book.stats.highestScore, 5);
  assert.doesNotMatch(JSON.stringify(book), /@student\.test/);

  const csv = await h.invoke('cloud:grading-export-gradebook-csv', { cloudWorkspaceId: h.ws.id });
  assert.equal(csv.ok, true, JSON.stringify(csv));
  assert.match(csv.path, /\.csv$/);
  saved.push(csv.path);
  t.after(() => saved.forEach(f => fs.rmSync(f, { force: true })));
  const content = fs.readFileSync(csv.path, 'utf8');
  assert.ok(content.startsWith('﻿'));
  assert.match(content, /"'=김학생"/);
  assert.match(content, /"미제출"/);
  assert.match(content, /"제출 완료"/);
  assert.equal(csv.count, 2);
});

test('연결되지 않은 워크스페이스에서는 공식 채점을 거부하고 로그인 전에는 원격 호출을 하지 않는다', async t => {
  const h = await harness(t, { linked: false });
  const before = await h.invoke('cloud:grading-list-submissions', { cloudWorkspaceId: h.ws.id });
  assert.equal(before.ok, false);
  assert.equal(before.error.code, 'unauthorized');
  await h.signIn();
  const sub = h.fake.addSubmission(h.ws, { enrollment: h.fake.addEnrollment(h.ws, '김학생'), problem: h.problem('short1'), quizAnswer: { values: ['println'] } });
  const res = await h.invoke('cloud:grading-grade-submission', { cloudWorkspaceId: h.ws.id, submissionId: sub.id });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'workspace_not_linked');
  const batch = await h.invoke('cloud:grading-grade-batch', { cloudWorkspaceId: h.ws.id, submissionIds: [sub.id] });
  assert.equal(batch.error.code, 'workspace_not_linked');
  assert.equal(h.fake.state.gradingRuns.length, 0);
});

test('정렬은 서버가 전체 제출 목록 기준으로 하고 다음 페이지도 같은 순서를 이어가며 지각·피드백 배지를 표시한다', async t => {
  const h = await harness(t);
  await h.signIn();
  const names = ['라학생', '가학생', '다학생', '나학생'];
  const subs = [];
  for (const [i, name] of names.entries()) {
    const enrollment = h.fake.addEnrollment(h.ws, name);
    subs.push(h.fake.addSubmission(h.ws, { enrollment, problem: h.problem('code1'), files: [{ fileId: 'main-java', path: 'Main.java', content: 'class Main {}' }],
      submittedAt: `2026-12-09T0${i}:00:00.000Z`, isLate: i % 2 === 1 }));
  }
  const fb = await h.invoke('cloud:grading-add-feedback', { cloudWorkspaceId: h.ws.id, submissionId: subs[2].id, body: '확인했어요', filePath: 'Main.java', lineStart: 1 });
  assert.equal(fb.ok, true);

  // Page size 1: concatenated pages must equal the global name order, not a per-page sort.
  const seen = [];
  let cursor;
  for (let i = 0; i < 6; i++) {
    const page = await h.invoke('cloud:grading-list-submissions', { cloudWorkspaceId: h.ws.id, sort: 'student', limit: 1, cursor });
    assert.equal(page.ok, true);
    seen.push(...page.items.map(r => r.studentName));
    cursor = page.page?.nextCursor || page.nextCursor;
    if (!cursor) break;
  }
  assert.deepEqual(seen, ['가학생', '나학생', '다학생', '라학생']);
  const calls = h.fake.state.calls.filter(c => c.path.endsWith('/submissions')).slice(-4);
  assert.ok(calls.every(c => new URLSearchParams(c.search).get('sort') === 'student'), 'every page asks the server for the same sort');

  const all = await h.invoke('cloud:grading-list-submissions', { cloudWorkspaceId: h.ws.id, sort: 'submitted_asc' });
  assert.deepEqual(all.items.map(r => r.isLate), [false, true, false, true]);
  assert.deepEqual(all.items.map(r => r.hasFeedback), [false, false, true, false]);

  const detail = await h.invoke('cloud:grading-get-submission-detail', { cloudWorkspaceId: h.ws.id, submissionId: subs[1].id });
  assert.equal(detail.ok, true);
  assert.equal(detail.submission.isLate, true);
  assert.equal(detail.dueAt, '2026-12-08T00:00:00.000Z');
});

test('교사 공지 작성·조회·수정·삭제가 동작하고 입력 검증 및 권한 오류를 차단한다', async t => {
  const h = await harness(t);
  await h.signIn();

  // Validation
  const emptyTitle = await h.invoke('cloud:grading-create-announcement', { cloudWorkspaceId: h.ws.id, title: '  ', body: '내용' });
  assert.equal(emptyTitle.ok, false);
  assert.equal(emptyTitle.error.code, 'invalid_request');

  // Create
  const created = await h.invoke('cloud:grading-create-announcement', {
    cloudWorkspaceId: h.ws.id,
    title: '1차 공지',
    body: '제출 기한을 확인하세요.'
  });
  assert.equal(created.ok, true);
  assert.equal(created.announcement.title, '1차 공지');

  // List
  const listed1 = await h.invoke('cloud:grading-list-announcements', { cloudWorkspaceId: h.ws.id });
  assert.equal(listed1.ok, true);
  assert.equal(listed1.items.length, 1);

  // Update (creates new, then withdraws old)
  const updated = await h.invoke('cloud:grading-update-announcement', {
    cloudWorkspaceId: h.ws.id,
    announcementId: created.announcement.id,
    title: '1차 공지 (수정)',
    body: '수정된 안내입니다.'
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.announcement.title, '1차 공지 (수정)');
  assert.equal(updated.replacedId, created.announcement.id);

  const listed2 = await h.invoke('cloud:grading-list-announcements', { cloudWorkspaceId: h.ws.id });
  assert.equal(listed2.items.length, 1);
  assert.equal(listed2.items[0].id, updated.announcement.id);

  // Withdraw (delete)
  const deleted = await h.invoke('cloud:grading-withdraw-announcement', {
    cloudWorkspaceId: h.ws.id,
    announcementId: updated.announcement.id
  });
  assert.equal(deleted.ok, true);
  assert.ok(deleted.announcement.withdrawnAt);

  const listed3 = await h.invoke('cloud:grading-list-announcements', { cloudWorkspaceId: h.ws.id });
  assert.equal(listed3.items.length, 0);

  // Permission error regression
  h.fake.state.nextError = { status: 403, code: 'forbidden', issue: 'workspace_permission_required' };
  const denied = await h.invoke('cloud:grading-create-announcement', { cloudWorkspaceId: h.ws.id, title: '권한 없음', body: '테스트' });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.issue, 'workspace_permission_required');
});
