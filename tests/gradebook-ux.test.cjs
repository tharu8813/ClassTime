'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
test('gradebook presentation preserves identity, zero, eligibility and partial operation outcomes', async () => {
  const { searchKey, searchWords, recordMatchesScope, clampPage, gradebookImportReport, gradingStep, awaitsDeferred, operationSummary, scorePresentation, checkCaseLabel } = await import('../src/shared/gradebook-ux.mjs');
  const profile = { name: '김학생', grade: '2', className: '3', number: '12' };
  assert.ok(searchWords('김학생 3반').every(word => searchKey(profile).includes(word)));
  assert.equal(recordMatchesScope({ studentId: 'same-name-a' }, 'same-name-b'), false);
  assert.equal(recordMatchesScope({ studentId: 'same-name-a' }, null), true);
  assert.equal(clampPage(4, 51, 50), 1);
  assert.equal(clampPage(4, 0, 50), 0);
  assert.equal(scorePresentation({ score: 0, status: 'verified', official: true }), '공식 점수');
  assert.equal(scorePresentation({ score: 0, scoreEligible: false, status: 'verified' }), '채점 결과(성적 미반영)');
  assert.equal(scorePresentation({ score: 10, status: 'unavailable' }), '이전 점수(최근 검증 미완료)');
  assert.equal(scorePresentation({ score: 10, official: false, status: 'verified' }), '이전 제출 점수');
  assert.equal(scorePresentation({ score: null }), '점수 미확정');
  const report = gradebookImportReport([{ id: '1', verificationStatus: 'verified' }, { id: '2', verificationStatus: 'pending-verification', verificationError: '환경' }, { id: '1', duplicate: true }, { filename: 'broken.classresult', error: '잘못된 파일' }, { warning: '백업' }]);
  assert.deepEqual([report.added, report.duplicate, report.verified, report.pending, report.failed], [2,1,1,1,1]);
  assert.equal(report.details.length, 3);
  assert.match(operationSummary(report), /등록 실패 1건/);
  const scoreBreakdown = { confirmedScore: 40, confirmedMaxScore: 110, pendingMaxScore: 10, deferred: 1, unavailable: 0 };
  const deferredOnly = gradebookImportReport([{ id: '3', verificationStatus: 'pending-verification', scoreBreakdown }]);
  assert.equal(deferredOnly.pending, 0, '추후 채점만 남은 제출은 검증 실패가 아니다');
  assert.match(operationSummary(deferredOnly), /추후 채점만 남음 1건/);
  assert.equal(awaitsDeferred({ status: 'pending-verification', scoreBreakdown: { ...scoreBreakdown, unavailable: 1 } }), false);
  assert.equal(gradingStep({ student: '김하나', problem: { index: 3, total: 14 } }), ' · 김하나 3/14번째 문제 채점 중');
  assert.equal(gradingStep({ completed: 1 }), '');
  assert.match(operationSummary({ kind: 'regrade', verified: 2, unavailable: 1, failed: 1, remaining: 3 }), /결과 미확인 3건/);
  assert.equal(checkCaseLabel({ stage: 'compile' }), '빌드 실패');
  assert.equal(checkCaseLabel({ timedOut: true }), '시간 초과');
  assert.equal(checkCaseLabel({ memoryLimited: true }), '메모리 초과');
  assert.equal(checkCaseLabel({ overflow: true }), '출력 한도 초과');
  assert.equal(checkCaseLabel({ exitCode: 1 }), '실행 오류');
  assert.equal(checkCaseLabel({ passed: true }), '통과');
});

test('statistics separate missing, deferred, verification errors and legitimate zero scores', async () => {
  const { problemStatistics, studentGradeStatus } = await import('../src/shared/gradebook-ux.mjs');
  const result = problemStatistics([{ state: 'correct', score: 10 }, { state: 'wrong', score: 0 }, { state: 'unattempted', score: 0 }, { state: 'deferred', score: null }, { state: 'error', score: null }, { state: 'future', score: null }], 8);
  assert.deepEqual(result, { correct: 1, wrong: 1, unattempted: 1, deferred: 1, error: 1, unknown: 1, recorded: 6, missing: 2, attempted: 5, accuracy: 17, average: 3.3, scoreCount: 3 });
  assert.equal(problemStatistics([], 3).average, null);
  assert.equal(studentGradeStatus(null, false), '미제출');
  assert.equal(studentGradeStatus(null, true), '성적 반영 대상 없음');
  assert.equal(studentGradeStatus({ status: 'verified', score: 0 }, true), '점수 확정');
  assert.equal(studentGradeStatus({ status: 'unavailable', score: 0 }, true), '검증 불가 · 이전 점수 유지');
});

test('review loader coalesces only overlapping gradebook reads and handles removed records', async () => {
  const { createReviewLoader, gradebookLoadMessage, scorePresentation } = await import('../src/shared/gradebook-ux.mjs');
  let calls = 0, resolveBook;
  const records = [{ id: 'r1', studentId: 's', official: false }, { id: 'r2', studentId: 's', official: true }, { id: 'unrelated' }];
  const load = createReviewLoader((channel, payload) => channel === 'teacher:gradebook'
    ? (++calls === 1 ? new Promise(resolve => { resolveBook = resolve; }) : Promise.resolve({ records }))
    : Promise.resolve({ id: payload.id }));
  const one = load('r1'), two = load('r2');
  await Promise.resolve(); assert.equal(calls, 1); resolveBook({ records });
  assert.equal((await one).mine.official, false); assert.equal((await two).history.length, 2);
  assert.deepEqual((await load('removed')).history, []); assert.equal(calls, 2);
  assert.match(scorePresentation({ score: 0, status: 'verified' }), /반영 여부 미확인/);
  assert.match(gradebookLoadMessage(new Error('워크스페이스를 먼저 열어 주세요.')), /먼저 열어/);
  assert.match(gradebookLoadMessage(new Error('DB read failed')), /불러오지 못했습니다/);
});

test('가져오기 보고는 파일 이름으로 구분하고 성적에 반영되지 않는 서명 키 변경 제출을 알린다', async () => {
  const { gradebookImportReport } = await import('../src/shared/gradebook-ux.mjs');
  const report = gradebookImportReport([
    { filename: 'C:\\제출\\3반\\broken.classresult', error: '잘못된 파일' },
    { id: 'a', filename: '1번.classresult', verificationStatus: 'verified', signature: 'key-changed' },
    { id: 'b', filename: '2번.classresult', verificationStatus: 'verified', linkedStudent: 'teacher-made' },
    { id: 'c', filename: '3번.classresult', verificationStatus: 'unavailable', verificationError: 'JDK 없음' }
  ]);
  assert.equal(report.details[0], 'broken.classresult: 잘못된 파일');
  assert.match(report.details[1], /^1번\.classresult: .*공식 성적에 반영되지 않습니다/);
  assert.match(report.details[2], /^2번\.classresult: 직접 등록/);
  assert.equal(report.details[3], '3번.classresult: 등록 완료 · 재채점 필요: JDK 없음');
});
