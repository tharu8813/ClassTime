'use strict';
const { judgeJava, runJava } = require('../java-engine.cjs');
const { scoreTests } = require('./grading-rules.cjs');
const { DEFAULT_SETTINGS, isInternalSwing, validSourcePath } = require('../workspace.cjs');
const { runInSandbox } = require('../windows-sandbox.cjs');
const { judgeBatch, runBatch } = require('./batch-adapter.cjs');

const LANGUAGES = ['java', 'python', 'csharp', 'c', 'cpp'];
// C/C++ (R5, tier 2): console tests only (docs/RUNTIME_DESIGN.md §5).
const TESTS = { java: ['console', 'method', 'junit'], python: ['console', 'method', 'unittest'], csharp: ['console', 'method'], c: ['console'], cpp: ['console'] };
const supportsGrading = language => LANGUAGES.includes(language);

// Reuse the existing Swing scenario harness without creating/opening an Eclipse project.
async function judgeInternalSwing(options, tests, { visible = false, judgeGui = require('../external-ide/judge.cjs').judgeExternal } = {}) {
  const { problem, settings, files, libraries = [], toolchains, signal } = options;
  if (!files.every(file => validSourcePath(file.path))) throw new Error('잘못된 소스 파일 경로입니다.');
  if (!tests.every(test => ['console', 'gui'].includes(test.type))) throw new Error('Java 화면 앱은 콘솔·화면 테스트만 지원합니다.');
  const workspace = { settings, libraries };
  const lesson = { settings: {} };
  return judgeGui({ workspace, lesson, problem, settings, toolchains, signal, tests,
    files: files.map(file => ({ path: 'src/' + file.path, content: file.content })),
    tools: { visible } });
}
async function judge(options, { batch = runInSandbox, judgeGui } = {}) {
  const { problem, tests } = options, language = options.settings?.language ?? 'java';
  if (!supportsGrading(language)) throw new Error('ClassTime 채점은 Java·Python·C#·C·C++를 지원합니다.');
  if (isInternalSwing(problem, language) && tests.length) return judgeInternalSwing(options, tests, { judgeGui });
  if (!tests.every(test => TESTS[language].includes(test.type))) throw new Error('문제 언어에서 지원하는 테스트 유형을 사용하세요.');
  if (!tests.length) return scoreTests(problem, [], [], { ...DEFAULT_SETTINGS, ...options.settings });
  if (language === 'java') return judgeJava(options);
  return judgeBatch(options, batch);
}

async function runProblem(options, { batch = runInSandbox, judgeGui } = {}) {
  const language = options.settings?.language ?? 'java', input = options.input ?? '';
  if (!supportsGrading(language)) throw new Error('ClassTime 실행은 Java·Python·C#·C·C++를 지원합니다.');
  if (isInternalSwing(options.problem, language)) {
    const result = await judgeInternalSwing(options, [{ id: 'preview-run', type: 'console', input, expectedOutput: '', compareOutput: false, weight: 1, required: true }], { visible: true, judgeGui });
    return { ...(result.details?.[0] || { exitCode: -1, error: result.error || '화면 앱을 실행하지 못했습니다.' }), runtime: result.runtime };
  }
  if (language === 'java') return runJava(options);
  return runBatch(options, batch, input);
}

module.exports = { judge, runProblem, supportsGrading };
