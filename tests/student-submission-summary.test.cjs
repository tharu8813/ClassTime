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

test('대규모 제출 검토는 저장 실패 경고와 평가 집계를 유지하며 네이티브 길이 제한을 지킨다', async () => {
  const { studentSubmissionSummary, formatStudentSubmissionReview, studentSubmissionSavedNotice } = await import('../src/shared/student-submission-summary.mjs');
  const problems = Array.from({ length: 200 }, (_, i) => ({ id: String(i), title: '긴 문제 이름'.repeat(100), assessmentMode: i === 0 ? 'assessment' : undefined }));
  const summary = studentSubmissionSummary({ lessons: [{ title: '수업', problems }] }, {});
  const detail = formatStudentSubmissionReview(summary, { saveWarning: '저장 오류'.repeat(2000) });
  assert.ok(detail.length <= 4000);
  assert.match(detail, /전체 200문제/);
  assert.match(detail, /평가 전용 1/);
  assert.match(detail, /미완료 199/);
  assert.match(detail, /외 \d+문제/);
  assert.match(detail, /저장 상태: 저장 오류/);
  assert.match(detail, /교사에게 전달된 상태가 아닙니다/);
  assert.match(studentSubmissionSavedNotice, /아직 전달되지 않았습니다/);
});

test('제출 검토는 상태별로 묶고 미완료를 맨 앞에 둔다', async () => {
  const { studentSubmissionSummary, formatStudentSubmissionReview } = await import('../src/shared/student-submission-summary.mjs');
  const problems = [{ id: 'a', title: '평가', assessmentMode: 'assessment' }, { id: 'b', title: '남은 문제' }, { id: 'c', title: '잠긴 문제' }, { id: 'd', title: '또 남은 문제' }];
  const progress = { a: { unlocked: true }, b: { unlocked: true }, c: {}, d: { unlocked: true } };
  const lines = formatStudentSubmissionReview(studentSubmissionSummary({ lessons: [{ title: '수업', problems }] }, progress)).split('\n');
  assert.deepEqual(lines.slice(2, 9), ['[미완료]', '· 수업 / 남은 문제', '· 수업 / 또 남은 문제', '[평가 · 교사 채점]', '· 수업 / 평가', '[잠김]', '· 수업 / 잠긴 문제']);
});
