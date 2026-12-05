'use strict';
const { judge, runProblem } = require('./judge.cjs');
const { isQuiz, gradeQuiz } = require('../quiz.cjs');

// Common built-in problem execution. Role-specific authorization, attempt accounting,
// persistence, external-IDE routing and feedback filtering remain with the caller.
async function executeProblem({ workspace, problem, files, settings, toolchains, signal, checking, input, runners = { judge, runProblem } }) {
  if (isQuiz(problem)) return gradeQuiz(problem, files[0].content, settings);
  const options = { files, settings, libraries: workspace.libraries.filter(l => problem.libraryIds.includes(l.id)), toolchains, signal };
  return checking
    ? runners.judge({ ...options, problem, tests: problem.tests })
    : runners.runProblem({ ...options, problem, input: input || '' });
}

// Student and student-preview attempts must refund infrastructure failures instead of
// treating them as wrong answers. The teacher authoring UI deliberately receives errors.
async function executeLearningProblem(options) {
  try { return await executeProblem(options); }
  catch (error) { return { passed: false, score: null, infrastructure: true, details: [], error: error.message }; }
}
module.exports = { executeProblem, executeLearningProblem };
