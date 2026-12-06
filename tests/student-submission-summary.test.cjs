const { test } = require('node:test');
const assert = require('node:assert/strict');
test('submission review separates passed, deferred and incomplete problems', async () => {
  const { studentSubmissionSummary } = await import('../src/shared/student-submission-summary.mjs');
  const workspace = { lessons: [{ title: '수업', problems: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B', deferredGrading: true }, { id: 'c', title: 'C' }, { id: 'd', title: 'D' }] }] };
  const result = studentSubmissionSummary(workspace, { a: { currentPassed: true }, b: { unlocked: true }, c: { unlocked: true } });
  assert.deepEqual([result.total, result.passed, result.deferred, result.incomplete], [4,1,1,2]);
  assert.deepEqual(result.pending.map(p => p.status), ['추후 채점','미완료','잠김']);
});

test('평가 전용 문제는 일반 미완료나 추후 채점과 구분하고 잠금은 그대로 표시한다', async () => {
  const { studentSubmissionSummary } = await import('../src/shared/student-submission-summary.mjs');
  const workspace = { lessons: [{ title: '수업', problems: [
    { id: 'a', title: '평가', assessmentMode: 'assessment' },
    { id: 'b', title: '잠긴 평가', assessmentMode: 'assessment', deferredGrading: true },
    { id: 'c', title: '추후', deferredGrading: true },
    { id: 'd', title: '공개 테스트', assessmentMode: 'assignment' },
    { id: 'e', title: '이론' }
  ] }] };
  const result = studentSubmissionSummary(workspace, { a: { unlocked: true }, b: { unlocked: false }, c: { unlocked: true }, d: { unlocked: true }, e: { currentPassed: true } });
  assert.deepEqual([result.total, result.passed, result.deferred, result.assessment, result.incomplete], [5, 1, 1, 2, 1]);
  assert.deepEqual(result.pending.map(item => item.status), ['평가 · 교사 채점', '평가 · 잠김', '추후 채점', '미완료']);
});
