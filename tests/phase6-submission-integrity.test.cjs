'use strict';
// Phase 6D: submission integrity across the shared engine (Student → .classresult → Editor verifySubmission).
// Online submissions (Phase 6B/6C) reuse these exact functions, so these checks pin the guarantees the
// online flow inherits: student-reported scores never become official, hidden tests and teacher-only data
// never reach the student package, multi-file/student-added projects restore identically, and a submission
// is immutable once created. Synthetic data only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { newSession, createStudentItem, updateCodes, sources } = require('../core/learning.cjs');
const { createSubmission, readSubmission } = require('../core/submission.cjs');
const { decodePackage } = require('../core/package-engine.cjs');
const { projectPublicProblem } = require('../core/assessment-policy.cjs');
const { verifySubmission } = require('../core/gradebook.cjs');

const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');
const HIDDEN_MARKER = 'hidden-expectation-6d';
const REFERENCE_MARKER = 'reference-answer-6d';
const NOTES_MARKER = 'teacher-notes-6d';

function authorityWorkspace() {
  const w = createWorkspace('6D 무결성 수업');
  w.lessons.push({ id: 'l1', title: '다중 파일', settings: {}, problems: [{
    id: 'p1', title: '다중 파일 과제', description: '', type: 'console', points: 30, assessmentMode: 'assignment',
    settings: { language: 'python', progression: 'free' },
    teacherNotes: NOTES_MARKER, referenceCode: { main: REFERENCE_MARKER },
    allowStudentCreateFile: true, allowStudentCreateFolder: true,
    files: [
      { id: 'main', path: 'main.py', content: 'from util import helper\n', readOnly: false },
      { id: 'util', path: 'util.py', content: 'def helper():\n    return 1\n', readOnly: false },
      { id: 'data', path: 'data.txt', content: 'fixed-data', readOnly: true },
    ],
    tests: [
      { id: 'pub', type: 'console', weight: 1, required: true, input: '', expectedOutput: 'public-ok' },
      { id: 'hid', type: 'console', weight: 2, required: true, input: '', expectedOutput: HIDDEN_MARKER, officialOnly: true },
    ],
  }] });
  return normalizeWorkspace(w);
}

// The student distribution goes through the same public projection the Editor uses when publishing.
function studentDistribution(authority) {
  const student = structuredClone(authority);
  for (const lesson of student.lessons) for (const problem of lesson.problems) projectPublicProblem(problem);
  return student;
}

function studentSession(authority) {
  const session = newSession({ id: 'student-6d', name: '가상 학생', className: '1', number: '1' }, studentDistribution(authority),
    { id: 'dist-6d', contentHash: 'c'.repeat(64), metadata: { workspaceId: authority.id, contentVersion: 1 } });
  updateCodes(session, { main: 'from util import helper\nfrom pkg.extra import more\nprint(helper() + more())\n', util: 'def helper():\n    return 41\n' });
  createStudentItem(session, 'p1', 'create-folder', '', 'pkg');
  createStudentItem(session, 'p1', 'create-file', 'pkg', 'extra.py', 'def more():\n    return 1\n');
  return session;
}

test('학생 배포·제출 패키지에 비공개 테스트·참조 답안·교사 메모가 없음', async () => {
  const authority = authorityWorkspace();
  const session = studentSession(authority);
  const distributed = session.workspace.lessons[0].problems[0];
  assert.deepEqual(distributed.tests.map(t => t.id), ['pub']);
  const buffer = (await createSubmission(session)).buffer;
  const decoded = await decodePackage(buffer, 'classtime.submission');
  const text = [...decoded.entries.values()].map(value => value.toString('utf8')).join('\n');
  for (const marker of [HIDDEN_MARKER, REFERENCE_MARKER, NOTES_MARKER]) assert.equal(text.includes(marker), false, marker);
  assert.equal(/"officialOnly"\s*:\s*true/.test(text), false);
});

test('다중 파일·학생 추가 파일/폴더 제출본을 교사 verifySubmission이 같은 구조로 복원·채점', async () => {
  const authority = authorityWorkspace();
  const session = studentSession(authority);
  const studentFiles = sources(session, session.workspace.lessons[0].problems[0]).map(f => ({ path: f.path, content: f.content }));
  const imported = await readSubmission((await createSubmission(session)).buffer);
  let judged = 0;
  const verification = await verifySubmission({ ...imported, id: 'sub-multi' }, authority, { judge: async options => {
    judged++;
    // Same paths and contents the student had, including the added package folder file.
    assert.deepEqual(options.files.map(f => ({ path: f.path, content: f.content })).sort((a, b) => a.path.localeCompare(b.path)),
      studentFiles.sort((a, b) => a.path.localeCompare(b.path)));
    assert.ok(options.files.some(f => f.path === 'pkg/extra.py' && /^student-/.test(f.id)));
    // Official grading re-runs the teacher's full test set, hidden tests included.
    assert.deepEqual(options.tests.map(t => t.id), ['pub', 'hid']);
    assert.equal(options.tests.find(t => t.id === 'hid').expectedOutput, HIDDEN_MARKER);
    return { available: true, passed: false, score: 12, details: [] };
  } });
  assert.equal(judged, 1);
  assert.equal(verification.status, 'verified');
  assert.equal(verification.score, 12);
});

test('학생 측 점수·정답 상태 조작은 공식 점수에 반영되지 않음', async () => {
  const authority = authorityWorkspace();
  const session = studentSession(authority);
  // A tampered student state: claims full marks and a pass. readSubmission accepts the shape (it is learning data),
  // but verifySubmission must take the score from the teacher-side re-run only.
  Object.assign(session.progress.p1, { bestScore: 1000, everPassed: true, used: 0 });
  session.reportedScore = 1000;
  const imported = await readSubmission((await createSubmission(session)).buffer);
  assert.equal(imported.session.progress.p1.bestScore, 1000);
  const verification = await verifySubmission({ ...imported, id: 'sub-tampered' }, authority,
    { judge: async () => ({ available: true, passed: false, score: 5, details: [] }) });
  assert.equal(verification.score, 5);
  assert.equal(verification.problems[0].score, 5);
  assert.equal(verification.problems[0].state, 'wrong');
  // A judge result above the teacher's max points is rejected rather than recorded.
  const inflated = await verifySubmission({ ...imported, id: 'sub-inflated' }, authority,
    { judge: async () => ({ available: true, passed: true, score: 31, details: [] }) });
  assert.equal(inflated.status, 'unavailable');
  assert.equal(inflated.score, null);
});

test('읽기 전용 파일 변경·교사 파일 ID 위장·경로 이탈은 실행 없이 0점 처리', async () => {
  const authority = authorityWorkspace();
  const base = await readSubmission((await createSubmission(studentSession(authority))).buffer);
  const neverRun = { judge: async () => assert.fail('변조된 제출은 실행하면 안 됨') };

  const readOnly = structuredClone(base); readOnly.session.codes.data = 'tampered';
  const r1 = await verifySubmission({ ...readOnly, id: 'sub-ro' }, authority, neverRun);
  assert.equal(r1.problems[0].state, 'wrong'); assert.equal(r1.problems[0].score, 0);

  const spoofed = structuredClone(base);
  spoofed.session.studentProject.p1.files.push({ id: 'main', path: 'pkg/shadow.py' });
  const r2 = await verifySubmission({ ...spoofed, id: 'sub-spoof' }, authority, neverRun);
  assert.equal(r2.problems[0].state, 'wrong'); assert.equal(r2.problems[0].score, 0);

  for (const bad of ['../escape.py', 'C:/abs.py', 'pkg/../../x.py']) {
    const traversal = structuredClone(base);
    const id = 'student-' + randomUUID();
    traversal.session.studentProject.p1.files.push({ id, path: bad });
    traversal.session.codes[id] = 'print(1)';
    const r3 = await verifySubmission({ ...traversal, id: 'sub-path' }, authority, neverRun);
    assert.equal(r3.problems[0].state, 'wrong', bad); assert.equal(r3.problems[0].score, 0, bad);
  }

  // Teacher disabled student-created files after distribution: the added file is no longer accepted.
  const locked = structuredClone(authority); locked.lessons[0].problems[0].allowStudentCreateFile = false;
  const r4 = await verifySubmission({ ...base, id: 'sub-locked' }, locked, neverRun);
  assert.equal(r4.problems[0].state, 'wrong');
});

test('제출 후 학생 코드 수정은 이미 만든 제출본의 해시·내용에 영향을 주지 않음', async () => {
  const authority = authorityWorkspace();
  const session = studentSession(authority);
  const buffer = (await createSubmission(session)).buffer;
  const frozen = Buffer.from(buffer), digest = sha256(buffer);
  const first = await readSubmission(buffer);

  // Keep editing after submitting (Phase 6: only the draft pointer moves, the submission manifest is sealed).
  updateCodes(session, { main: 'print("edited after submit")\n' });
  createStudentItem(session, 'p1', 'create-file', '', 'later.py', 'x = 1\n');

  assert.equal(sha256(buffer), digest);
  assert.deepEqual(buffer, frozen);
  const reread = await readSubmission(buffer);
  assert.equal(reread.session.codes.main, first.session.codes.main);
  assert.equal(reread.manifest.contentHash, first.manifest.contentHash);
  assert.equal(reread.session.studentProject.p1.files.some(f => f.path === 'later.py'), false);

  const resubmitted = await readSubmission((await createSubmission(session)).buffer);
  assert.notEqual(resubmitted.manifest.contentHash, first.manifest.contentHash);
  assert.equal(resubmitted.session.codes.main, 'print("edited after submit")\n');
});

test('제출 패키지의 바이트 변조는 읽기 단계에서 거부', async () => {
  const authority = authorityWorkspace();
  const buffer = (await createSubmission(studentSession(authority))).buffer;
  const tampered = Buffer.from(buffer);
  tampered[tampered.length - 5] ^= 0xff;
  await assert.rejects(readSubmission(tampered));
});

test('손상된 제출 파일은 원문 JSON 오류 대신 ClassTime 안내 문구로 거부한다', async () => {
  const { encodePackage } = require('../core/package-engine.cjs');
  const profile = JSON.stringify({ id: 'student-damaged', name: '학생', className: '1반', number: '1' });
  const cases = [
    [[{ path: 'progress.json', data: '{}' }], /학생 정보가 없거나 손상/],
    [[{ path: 'profile.json', data: 'not json' }, { path: 'progress.json', data: '{}' }], /학생 정보가 없거나 손상/],
    [[{ path: 'profile.json', data: profile }], /학습 상태가 없거나 손상/],
    [[{ path: 'profile.json', data: profile }, { path: 'progress.json', data: 'null' }], /학습 상태가 없거나 손상/],
    [[{ path: 'profile.json', data: profile }, { path: 'progress.json', data: '[]' }], /학습 상태가 없거나 손상/]
  ];
  for (const [entries, message] of cases) {
    const { buffer } = await encodePackage('classtime.submission', entries, {});
    await assert.rejects(readSubmission(buffer), error => !(error instanceof SyntaxError) && !(error instanceof TypeError) && message.test(error.message));
  }
});
