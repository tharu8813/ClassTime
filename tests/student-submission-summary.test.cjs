const { test } = require('node:test');
const assert = require('node:assert/strict');
test('submission review separates passed, deferred and incomplete problems', async () => {
  const { studentSubmissionSummary } = await import('../src/shared/student-submission-summary.mjs');
  const workspace = { lessons: [{ title: '수업', problems: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B', deferredGrading: true }, { id: 'c', title: 'C' }, { id: 'd', title: 'D' }] }] };
  const result = studentSubmissionSummary(workspace, { a: { currentPassed: true }, b: { unlocked: true }, c: { unlocked: true } });
  assert.deepEqual([result.total, result.passed, result.deferred, result.incomplete], [4,1,1,2]);
  assert.deepEqual(result.pending.map(p => p.status), ['추후 채점','미완료','잠김']);
});

test('large submission review stays inside native dialog limit and states file delivery is separate', async () => {
  const { studentSubmissionSummary, formatStudentSubmissionReview, studentSubmissionSavedNotice } = await import('../src/shared/student-submission-summary.mjs');
  const problems = Array.from({ length: 200 }, (_, i) => ({ id: String(i), title: '아주 긴 문제 이름'.repeat(20) }));
  const summary = studentSubmissionSummary({ lessons: [{ title: '수업', problems }] }, {});
  const detail = formatStudentSubmissionReview(summary);
  assert.equal(summary.incomplete, 200);
  assert.ok(detail.length < 4000);
  assert.match(detail, /외 \d+문제/);
  assert.match(detail, /교사에게 전달된 상태가 아닙니다/);
  assert.match(studentSubmissionSavedNotice, /아직 전달되지 않았습니다/);
});
