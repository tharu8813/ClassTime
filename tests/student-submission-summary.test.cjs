const { test } = require('node:test');
const assert = require('node:assert/strict');
test('submission review separates passed, deferred and incomplete problems', async () => {
  const { studentSubmissionSummary } = await import('../src/shared/student-submission-summary.mjs');
  const workspace = { lessons: [{ title: '수업', problems: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B', deferredGrading: true }, { id: 'c', title: 'C' }, { id: 'd', title: 'D' }] }] };
  const result = studentSubmissionSummary(workspace, { a: { currentPassed: true }, b: { unlocked: true }, c: { unlocked: true } });
  assert.deepEqual([result.total, result.passed, result.deferred, result.incomplete], [4,1,1,2]);
  assert.deepEqual(result.pending.map(p => p.status), ['추후 채점','미완료','잠김']);
});
