'use strict';
const { isQuiz, sealQuiz } = require('./quiz.cjs');
const modeOf = problem => problem.assessmentMode || 'learning';
const noLocalCheck = problem => !!problem.deferredGrading || modeOf(problem) === 'assessment';
// Optional teacher policy; never inferred from student files or merely choosing assessment mode.
const requiresIdentityConfirmation = workspace => !!workspace?.lessons.some(lesson => lesson.problems.some(problem => modeOf(problem) === 'assessment' && problem.requireIdentityConfirmation === true));
function assessmentIssue(problem) {
  const mode = modeOf(problem), tests = problem.tests || [];
  if (mode === 'assessment' && problem.deferredGrading) return '평가 모드와 추후 채점 모드를 동시에 사용할 수 없습니다.';
  if (mode === 'learning' && tests.some(t => t.officialOnly)) return '비공개 테스트는 과제 또는 평가 모드에서 사용하세요.';
  if (mode === 'assignment' && !problem.deferredGrading && !tests.some(t => !t.officialOnly)) return '과제 모드에는 공개 연습 테스트가 하나 이상 필요합니다. 모두 비공개로 채점하려면 평가 모드를 사용하세요.';
  if (mode === 'assessment' && isQuiz(problem)) return problem.quiz?.sealed ? '교사 원본의 평가지 정답을 입력하세요.' : null;
  if (mode === 'assessment' && !tests.length) return '평가 모드에는 공식 채점 테스트가 하나 이상 필요합니다.';
  return null;
}
// Redact private tests even in an inconsistent teacher draft (e.g. student preview).
function projectAssessment(problem) {
  problem.tests = noLocalCheck(problem) ? [] : (problem.tests || []).filter(t => !t.officialOnly);
  if (modeOf(problem) === 'assessment') {
    delete problem.aiHelp; delete problem.aiTutorGuidance;
    if (isQuiz(problem)) problem.quiz = sealQuiz(problem);
  }
  return problem;
}
// All student-facing paths use the same projection, including previews and historical problems.
function projectPublicProblem(problem) {
  problem.teacherNotes = '';
  delete problem.referenceCode;
  delete problem.requireIdentityConfirmation;
  projectAssessment(problem);
  if (isQuiz(problem)) problem.quiz = sealQuiz(problem);
  return problem;
}
function assertPublicAssessment(problem) {
  if (problem.tests.some(t => t.officialOnly)) throw new Error('교사 전용 비공개 테스트가 포함된 학생 파일');
  if (noLocalCheck(problem) && problem.tests.length) throw new Error('추후 채점 또는 평가 문제에는 교사 테스트를 배포할 수 없습니다.');
  if (modeOf(problem) === 'assessment' && isQuiz(problem) && !problem.quiz?.withheld) throw new Error('평가 학생 파일에 정답 또는 검증용 해시가 포함되어 있습니다.');
  if (modeOf(problem) === 'assessment' && (problem.aiHelp || problem.aiTutorGuidance)) throw new Error('평가 문제에는 학생 AI 설정을 배포할 수 없습니다.');
}
function assertPublicProblem(problem) {
  assertPublicAssessment(problem);
  if (problem.teacherNotes || problem.referenceCode || problem.requireIdentityConfirmation) throw new Error('교사 전용 정보가 포함된 학생 파일');
  if (isQuiz(problem) && !problem.quiz?.sealed) throw new Error('정답이 그대로 들어 있는 학생 파일');
}
module.exports = { modeOf, noLocalCheck, requiresIdentityConfirmation, assessmentIssue, projectAssessment, assertPublicAssessment, projectPublicProblem, assertPublicProblem };
