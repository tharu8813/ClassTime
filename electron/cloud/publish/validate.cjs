'use strict';
// Pre-publish validation for ClassTime Editor workspaces (reuses core/assessment-policy.cjs read-only).
const { assessmentIssue, modeOf } = require('../../../core/assessment-policy.cjs');
const { isQuiz } = require('../../../core/quiz.cjs');
const { WorkspaceStore } = require('../../../core/workspace-store.cjs');

function validateWorkspaceForPublish(workspace, { lessonIds } = {}) {
  const issues = [];
  if (!workspace || typeof workspace !== 'object') {
    return {
      valid: false,
      issues: [{ level: 'error', message: '열린 워크스페이스가 없습니다.' }],
      summary: { lessonsCount: 0, problemsCount: 0, hiddenTestsCount: 0 }
    };
  }

  const allLessons = Array.isArray(workspace.lessons) ? workspace.lessons : [];
  const selection = lessonIds === undefined ? null : new Set(lessonIds);
  const lessons = selection ? allLessons.filter(lesson => selection.has(lesson.id)) : allLessons;
  if (selection && lessons.length !== selection.size) {
    issues.push({ level: 'error', message: '선택한 수업이 현재 워크스페이스에 없습니다.' });
  }
  let problemsCount = 0;
  let hiddenTestsCount = 0;

  if (!lessons.length) {
    issues.push({ level: 'error', message: '게시할 수업이 최소 1개 이상 필요합니다.' });
  }

  for (const lesson of lessons) {
    const lessonId = lesson?.id || null;
    const lessonTitle = typeof lesson?.title === 'string' ? lesson.title.trim() : '';
    const problems = Array.isArray(lesson?.problems) ? lesson.problems : [];

    if (!lessonTitle) {
      issues.push({ level: 'warning', message: '이름이 비어 있는 수업이 있습니다.', lessonId });
    }
    if (!problems.length) {
      issues.push({ level: selection ? 'error' : 'warning', message: `「${lessonTitle || '이름 없는 수업'}」에 문제가 없습니다.`, lessonId });
    }

    for (const problem of problems) {
      problemsCount++;
      const problemId = problem?.id || null;
      const problemTitle = typeof problem?.title === 'string' ? problem.title.trim() : '';
      const tests = Array.isArray(problem?.tests) ? problem.tests : [];
      hiddenTestsCount += tests.filter(t => t?.officialOnly).length;

      if (!problemTitle) {
        issues.push({ level: 'error', message: '제목이 비어 있는 문제가 있습니다.', lessonId, problemId });
      }

      const quizProblem = isQuiz(problem);
      if (!quizProblem && (!Array.isArray(problem?.files) || !problem.files.length)) {
        issues.push({
          level: 'error',
          message: `「${problemTitle || '이름 없는 문제'}」에 시작 코드 파일이 없습니다.`,
          lessonId,
          problemId
        });
      }

      const policyError = assessmentIssue(problem);
      if (policyError) {
        issues.push({
          level: 'error',
          message: `「${problemTitle || '이름 없는 문제'}」: ${policyError}`,
          lessonId,
          problemId
        });
      }

      const promptText = typeof problem?.description === 'string'
        ? problem.description.trim()
        : (typeof problem?.prompt === 'string' ? problem.prompt.trim() : '');
      if (!promptText) {
        issues.push({
          level: 'warning',
          message: `「${problemTitle || '이름 없는 문제'}」의 문제 설명이 비어 있습니다.`,
          lessonId,
          problemId
        });
      }

      if (!quizProblem && modeOf(problem) === 'learning' && !problem?.deferredGrading && !tests.length) {
        issues.push({
          level: 'warning',
          message: `「${problemTitle || '이름 없는 문제'}」에 채점 테스트가 없습니다.`,
          lessonId,
          problemId
        });
      }
    }
  }

  if (lessons.length > 0 && problemsCount === 0) {
    issues.push({ level: 'error', message: '게시할 문제가 최소 1개 이상 필요합니다.' });
  }

  return {
    valid: issues.every(item => item.level !== 'error'),
    issues,
    summary: {
      lessonsCount: lessons.length,
      problemsCount,
      hiddenTestsCount
    }
  };
}

function validateWorkspaceFile(filename, options) {
  if (!filename) {
    return validateWorkspaceForPublish(null);
  }
  const store = new WorkspaceStore(filename, { readOnly: true });
  try {
    const loaded = store.load();
    return validateWorkspaceForPublish(loaded.workspace, options);
  } finally {
    store.close();
  }
}

module.exports = {
  validateWorkspaceForPublish,
  validateWorkspaceFile
};
