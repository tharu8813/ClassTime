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
