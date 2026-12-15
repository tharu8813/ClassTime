// Keep the review informational: deferred grading is not a failure or a submission receipt.
export function studentSubmissionSummary(workspace, progress) {
  const result = { total: 0, passed: 0, deferred: 0, assessment: 0, incomplete: 0, pending: [] };
  for (const lesson of workspace.lessons) for (const problem of lesson.problems) {
    result.total++;
    const title = lesson.title + ' / ' + problem.title;
    if (problem.assessmentMode === 'assessment') { result.assessment++; result.pending.push({ title, status: progress[problem.id]?.unlocked ? '평가 · 교사 채점' : '평가 · 잠김' }); }
    else if (problem.deferredGrading) { result.deferred++; result.pending.push({ title, status: '추후 채점' }); }
    else if (progress[problem.id]?.currentPassed) result.passed++;
    else { result.incomplete++; result.pending.push({ title, status: progress[problem.id]?.unlocked ? '미완료' : '잠김' }); }
  }
  return result;
}

// Native confirmation dialogs accept at most 4000 characters. Keep aggregate
// counts exact and explicitly indicate any omitted problem names.
export function formatStudentSubmissionReview(summary, { saveWarning = '' } = {}) {
  const lines = [`전체 ${summary.total}문제 · 정답/읽기 완료 ${summary.passed} · 추후 채점 ${summary.deferred} · 평가 전용 ${summary.assessment ?? 0} · 미완료 ${summary.incomplete}`, ''];
  // Reserve space for the warning and fixed delivery instructions.
  const warning = String(saveWarning).slice(0, 300);
  let displayed = 0, length = lines.join('\n').length;
  // One heading per state: what still needs work comes first, not mixed into the lesson order.
  const groups = new Map([['미완료', []]]);
  for (const item of summary.pending) groups.set(item.status, [...(groups.get(item.status) || []), item.title]);
  list: for (const [status, titles] of groups) for (const [index, title] of titles.entries()) {
    const line = `${index ? '' : `[${status}]\n`}· ${title}`;
    if (length + 1 + line.length > 3300) break list;
    lines.push(line); displayed++; length += 1 + line.length;
  }
  if (displayed < summary.pending.length) lines.push(`외 ${summary.pending.length - displayed}문제 (전체 문제 수는 위 집계에 포함됨)`);
  if (warning) lines.push('', `저장 상태: ${warning}${String(saveWarning).length > 300 ? '…' : ''}`);
  lines.push('', '현재 코드와 답안, 학습 진도 및 학생 정보가 파일에 포함됩니다.', '파일 생성은 교사에게 전달된 상태가 아닙니다. 생성한 .classresult 파일을 선생님께 직접 전달하세요.');
  return lines.join('\n');
}
export const studentSubmissionSavedNotice = '제출 파일 저장 완료 · 교사에게 아직 전달되지 않았습니다. 생성한 .classresult 파일을 선생님께 직접 전달하세요.';
