'use strict';
// Phase 6E regressions found by the remote E2E run against classtime-api-dev:
// 1. Student .classtime files keep local problem ids while Phase 6 APIs need cloud UUIDs (5C ↔ 6B).
// 2. Desktop grading/learning clients must read the api-contract response shapes, not the shapes their fake servers assumed.
const test = require('node:test');
const assert = require('node:assert/strict');

const { withCloudProblemIds } = require('../electron/cloud/learning/service.cjs');
const { sanitizeSubmissionRow, sanitizeDetail, sanitizeGradebook, STATUS_TO_API } = require('../electron/cloud/grading/client.cjs');
const { createLearningClient } = require('../electron/cloud/learning/client.cjs');

const ENR = '11111111-1111-4111-8111-111111111111';
const HELLO = '22222222-2222-4222-8222-222222222222';
const SUB = '33333333-3333-4333-8333-333333333333';
const SNAP = '44444444-4444-4444-8444-444444444444';
const STUDENT = '55555555-5555-4555-8555-555555555555';
const RUN = '66666666-6666-4666-8666-666666666666';

test('학생 문제 ID는 클라우드 UUID로 바꿔 보내고 응답은 로컬 ID로 되돌린다', async () => {
  const sent = [];
  const inner = {
    recordAttempt: async ({ body }) => { sent.push(body.problemId); return { problemId: body.problemId }; },
    createSubmission: async ({ body }) => { sent.push(body.problemId); return { id: SUB, problemId: body.problemId }; },
    getProblemProgress: async ({ problemId }) => { sent.push(problemId); return { problemId, draftRevision: 2 }; },
    listProgress: async () => [{ problemId: HELLO, draftRevision: 1 }, { problemId: 'unmapped', draftRevision: 0 }],
    listSubmissions: async ({ problemId }) => { sent.push(problemId); return { items: [{ id: SUB, problemId: HELLO }], page: {} }; }
  };
  const client = withCloudProblemIds(inner, { problemIdMap: async id => (id === ENR ? { hello: HELLO } : null) });

  assert.equal((await client.recordAttempt({ enrollmentId: ENR, body: { problemId: 'hello' } })).problemId, 'hello');
  assert.equal((await client.createSubmission({ enrollmentId: ENR, body: { problemId: 'hello' } })).problemId, 'hello');
  assert.equal((await client.getProblemProgress({ enrollmentId: ENR, problemId: 'hello' })).problemId, 'hello');
  assert.deepEqual((await client.listProgress({ enrollmentId: ENR })).map(i => i.problemId), ['hello', 'unmapped']);
  assert.equal((await client.listSubmissions({ enrollmentId: ENR, problemId: 'hello' })).items[0].problemId, 'hello');
  assert.deepEqual(sent, [HELLO, HELLO, HELLO, HELLO]);
  assert.equal(await client.toCloudProblemId(ENR, 'hello'), HELLO);
  // Older caches may still use cloud UUIDs directly, but cannot send unmapped legacy IDs.
  const other = '99999999-9999-4999-8999-999999999999';
  assert.equal(await client.toCloudProblemId(other, HELLO), HELLO);
  await assert.rejects(client.toCloudProblemId(other, 'hello'), { code: 'invalid_request' });
  await assert.rejects(client.toCloudProblemId(ENR, 'constructor'), { code: 'invalid_request' });
  const malformed = withCloudProblemIds(inner, { problemIdMap: async () => ({ hello: 'invalid' }) });
  await assert.rejects(malformed.toCloudProblemId(ENR, 'hello'), { code: 'invalid_request' });
  assert.deepEqual(sent, [HELLO, HELLO, HELLO, HELLO]);
});

test('교사 제출 목록·상세·성적표는 API 계약(WorkspaceSubmissionItem 등) 필드를 읽는다', () => {
  const item = {
    enrollmentId: ENR, studentId: STUDENT, studentDisplayName: '김학생', problemId: HELLO, submissionId: SUB, snapshotId: SNAP,
    submittedAt: '2026-12-09T01:00:00Z', order: 2, status: 'pending_grading', officialScore: null, maxPoints: 10, officialPassed: null,
    hasOpenResubmissionRequest: true
  };
  const row = sanitizeSubmissionRow(item);
  assert.equal(row.id, SUB);
  assert.equal(row.studentName, '김학생');
  assert.equal(row.status, 'pending');
  assert.equal(row.openResubmission.status, 'open');
  assert.equal(JSON.stringify(row).includes(STUDENT), false, 'student user id must not reach the renderer');
  const unsubmitted = sanitizeSubmissionRow({ ...item, submissionId: null, status: 'unsubmitted', order: null, submittedAt: null });
  assert.equal(unsubmitted.id, null);
  assert.equal(unsubmitted.status, 'not_submitted');
  assert.equal(STATUS_TO_API.not_submitted, 'unsubmitted');
  assert.equal(STATUS_TO_API.pending, 'pending_grading');

  const detail = sanitizeDetail({
    id: SUB, workspaceId: SNAP, enrollmentId: ENR, studentId: STUDENT, studentDisplayName: '김학생', problemId: HELLO, snapshotId: SNAP,
    gradingVersion: 1, maxPoints: 10, submittedAt: '2026-12-09T01:00:00Z', order: 1, manifestObjectId: 'obj_1', sha256: 'a'.repeat(64), sizeBytes: 10,
    officialGrade: { gradeId: 3, score: 7, maxPoints: 10, passed: true, source: 'manual', recordedAt: '2026-12-09T02:00:00Z' },
    gradingRuns: [{ id: RUN, submissionId: SUB, source: 'teacher_local', graderUserId: STUDENT, outcome: 'completed', score: 10, passed: true,
      engineVersion: 'x', detailsObjectId: null, gradedAt: '2026-12-09T01:30:00Z',
      tests: [{ testRef: 'hid1', visibility: 'hidden', outcome: 'passed', earnedPoints: 5, maxPoints: 5, durationMs: 3 }] }],
    grades: [{ id: 3, submissionId: SUB, gradingRunId: null, source: 'manual', recordedBy: STUDENT, score: 7, maxPoints: 10, passed: true, reason: 'r', recordedAt: '2026-12-09T02:00:00Z' }],
    feedback: [], resubmissionRequests: [{ id: RUN, submissionId: SUB, message: 'm', requestedAt: '2026-12-09T03:00:00Z', expiresAt: null, fulfilledBy: STUDENT, closedAt: '2026-12-09T04:00:00Z' }]
  });
  assert.equal(detail.submission.status, 'graded');
  assert.equal(detail.submission.officialScore, 7);
  assert.equal(detail.manifest.sha256, 'a'.repeat(64));
  assert.equal(detail.testResults.length, 1);
  assert.equal(detail.testResults[0].visibility, 'hidden');
  assert.equal(detail.grades[0].id, 3);
  assert.equal(detail.resubmissionRequests[0].status, 'fulfilled');

  const book = sanitizeGradebook({
    workspaceId: SNAP,
    students: [{ enrollmentId: ENR, studentId: STUDENT, displayName: '김학생', visibleProblems: 1, completedOrGradedProblems: 1, gradedProblems: 1,
      officiallyPassedProblems: 1, officialScoreTotal: 7, gradedMaxPointsTotal: 10, currentMaxPointsTotal: 10, reportedActiveSeconds: 0, countedAttempts: 0,
      problems: [{ problemId: HELLO, snapshotId: SNAP, learningState: 'graded', attempts: 0, countedAttempts: 0, reportedActiveSeconds: 0,
        officialScore: 7, officialMaxPoints: 10, officialPassed: true, currentMaxPoints: 10, latestSubmissionId: SUB }] }],
    problemStats: [{ problemId: HELLO, submittedStudents: 1, gradedStudents: 1, passedStudents: 1, averageScore: 7, averageActiveSeconds: 0 }]
  });
  assert.deepEqual(book.problems, [{ id: HELLO, title: '문제', maxPoints: 10 }]);
  assert.equal(book.students[0].problems[0].status, 'graded');
  assert.equal(book.students[0].problems[0].submissionId, SUB);
  assert.equal(book.problemStats[0].submittedStudents, 1);
});

test('학생 제출 요약은 feedbackCount·hasOpenResubmissionRequest·OfficialGradeSummary를 읽는다', async () => {
  const api = {
    request: async () => ({ data: [{ id: SUB, problemId: HELLO, snapshotId: SNAP, submittedAt: '2026-12-09T01:00:00Z', order: 1, manifestObjectId: 'obj_1',
      officialGrade: { gradeId: 4, score: 9, maxPoints: 10, passed: true, source: 'verified_run', recordedAt: '2026-12-09T02:00:00Z' },
      feedbackCount: 2, hasOpenResubmissionRequest: true }], page: { nextCursor: null } })
  };
  const { items } = await createLearningClient({ api }).listSubmissions({ enrollmentId: ENR });
  assert.equal(items[0].hasFeedback, true);
  assert.equal(items[0].openResubmission.status, 'open');
  assert.equal(items[0].officialGrade.id, 4);
  assert.equal(items[0].officialGrade.gradedAt, '2026-12-09T02:00:00Z');
});

test('교사 제출 행·상세·성적표 셀은 isLate·feedbackCount·dueAt 계약 필드로 배지를 만든다', () => {
  const row = sanitizeSubmissionRow({
    enrollmentId: ENR, studentId: STUDENT, studentDisplayName: '김학생', problemId: HELLO, submissionId: SUB, snapshotId: SNAP,
    submittedAt: '2026-12-09T03:00:00.000Z', order: 2, status: 'submitted', officialScore: null, maxPoints: 10, officialPassed: null,
    hasOpenResubmissionRequest: false, isLate: true, feedbackCount: 2
  });
  assert.equal(row.isLate, true);
  assert.equal(row.hasFeedback, true);
  const quiet = sanitizeSubmissionRow({ submissionId: SUB, enrollmentId: ENR, problemId: HELLO, status: 'submitted', isLate: false, feedbackCount: 0 });
  assert.equal(quiet.isLate, false);
  assert.equal(quiet.hasFeedback, false);

  const detail = sanitizeDetail({
    id: SUB, workspaceId: SNAP, enrollmentId: ENR, studentId: STUDENT, studentDisplayName: '김학생', problemId: HELLO, snapshotId: SNAP,
    gradingVersion: 1, maxPoints: 10, submittedAt: '2026-12-09T03:00:00.000Z', order: 2, manifestObjectId: 'abc', sha256: 'a'.repeat(64), sizeBytes: 10,
    dueAt: '2026-12-09T00:00:00.000Z', isLate: true, officialGrade: null, gradingRuns: [], grades: [], feedback: [], resubmissionRequests: []
  });
  assert.equal(detail.submission.isLate, true);
  assert.equal(detail.dueAt, '2026-12-09T00:00:00.000Z');

  const book = sanitizeGradebook({ students: [{ enrollmentId: ENR, displayName: '김학생', problems: [
    { problemId: HELLO, officialScore: null, currentMaxPoints: 10, latestSubmissionId: SUB, isLate: true, feedbackCount: 1 }
  ] }], problemStats: [] });
  // An ungraded submission still opens from the gradebook and keeps its badges.
  assert.deepEqual({ ...book.students[0].problems[0] }, { problemId: HELLO, status: 'submitted', officialScore: null, maxPoints: 10, submissionId: SUB, submittedAt: null, isLate: true, hasFeedback: true });
});
