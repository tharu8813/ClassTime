'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { compare, judgeJava, runJava, scoreTests } = require('../java-engine.cjs');
const { DEFAULT_SETTINGS, isInternalSwing, validSourcePath } = require('../workspace.cjs');
const { runInSandbox } = require('../windows-sandbox.cjs');
const { assertOfficialRuntime, assertExternalAllowed } = require('../official-security.cjs');
const { createBuildCache, compileCsharp, resolveToolchain } = require('./build-cache.cjs');

const LANGUAGES = ['java', 'python', 'csharp', 'c', 'cpp'];
// C/C++ (R5, tier 2): console tests only (docs/RUNTIME_DESIGN.md §5).
const TESTS = { java: ['console', 'method', 'junit'], python: ['console', 'method', 'unittest'], csharp: ['console', 'method'], c: ['console'], cpp: ['console'] };
const helpers = {
  python: path.join(__dirname, 'python-check.py'),
  csharp: path.join(__dirname, 'CSharpMethodCheck.cs')
};
const supportsGrading = language => LANGUAGES.includes(language);
const succeeded = result => result.exitCode === 0 && !result.error && !result.timedOut && !result.overflow && !result.canceled && !result.memoryLimited;

async function withBatch(options, tests, batch, use) {
  const { files, toolchains = {}, signal } = options;
  const settings = { ...DEFAULT_SETTINGS, ...options.settings }, { language } = settings;
  if (!toolchains.sandboxHelper) throw new Error('Windows 실행 격리 도우미가 없습니다.');
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-judge-'));
  try {
    const build = await createBuildCache({ root: folder }).prepare({ owner: 'batch', problemId: 'program', language, files, settings, toolchains, signal,
      batch: options => batch({ ...options, helper: toolchains.sandboxHelper }), csharpMethodsOnly: tests.length > 0 && tests.every(t => t.type === 'method') });
    const runtime = { language, version: build.toolchain.version, toolchainId: toolchains.selected?.[language]?.id ?? null, isolated: true, isolation: 'appcontainer', compileIsolation: 'appcontainer', platform: process.platform };
    const run = (target, cwd, input, limit = settings.timeLimitMs, memoryMb = settings.memoryMb + 512) =>
      batch({ ...target, cwd, input, limit, signal, memoryMb, helper: toolchains.sandboxHelper });
    if (build.ok && !signal?.aborted && tests.some(test => test.type !== 'console')) {
      const internal = path.join(build.work, '.classtime');
      if (language === 'python') await fs.writeFile(path.join(internal, 'check.py'), await fs.readFile(helpers.python));
      else {
        const toolchain = await resolveToolchain(language, toolchains);
        const source = path.join(internal, 'ClassTimeMethodCheck.cs');
        await fs.writeFile(source, await fs.readFile(helpers.csharp));
        const harness = await compileCsharp({ toolchain, sources: [source], work: build.work, assembly: path.join(internal, 'check.dll'),
          run: (binary, args, memoryMb) => run({ binary, args, language, roots: [toolchain.root] }, build.work, '', 60_000, memoryMb) });
        if (!succeeded(harness) && !signal?.aborted) throw new Error(harness.error || 'C# 메서드 검사 프로그램을 준비하지 못했습니다.');
      }
    }
    async function runCase(callback) {
      const work = path.join(folder, 'test');
      // Each test gets pristine sources and compiled files. A program may write to its own folder.
      await fs.cp(build.work, work, { recursive: true, errorOnExist: true, force: false });
      try { return await callback(work, build.launch({ batch: true }, work)); }
      finally { await fs.rm(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
    }
    return await use({ build, run, runCase, runtime, settings });
  } finally {
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

async function runTest(test, { run, runCase, settings }) {
  return runCase(async (work, launch) => {
    if (test.type === 'console') {
      const result = await run(launch, work, test.input);
      return { ...result, passed: succeeded(result) && compare(result.stdout, test.expectedOutput, settings.comparison), expectedOutput: test.expectedOutput };
    }
    const token = `@@CT-${randomUUID()}:`;
    const internal = path.join(work, '.classtime');
    const input = test.type === 'method' ? JSON.stringify({ module: test.className, className: test.className,
      methodName: test.methodName, arguments: test.arguments, isStatic: test.isStatic }) : '';
    let args;
    if (settings.language === 'python') {
      args = ['-I', '-B', '-X', 'utf8', path.join(internal, 'check.py'), token, test.type];
      if (test.type === 'unittest') {
        const testFile = path.join(internal, 'tests.py');
        await fs.writeFile(testFile, test.source, 'utf8');
        args.push(testFile);
      }
    } else args = [path.join(internal, 'check.dll'), path.join(internal, 'out', 'app.dll'), token];
    const result = await run({ ...launch, args }, work, input);
    let report;
    const visible = (result.stdout || '').split(/\r?\n/).filter(line => {
      if (!line.startsWith(token)) return true;
      try { report = JSON.parse(line.slice(token.length)); } catch {}
      return false;
    }).join('\n');
    const detail = { ...result, stdout: visible, passed: false };
    if (!succeeded(result) || !report) return detail;
    if (report.configurationError) return { ...detail, error: report.configurationError };
    if (test.type === 'unittest') return { ...detail, passed: report.passed === true };
    const passed = test.expectedException ? Array.isArray(report.exceptions) && report.exceptions.includes(test.expectedException)
      : Object.hasOwn(report, 'value') && isDeepStrictEqual(report.value, test.expected);
    if (passed) return { ...detail, passed };
    // Say what came back, so the student can compare (public tests are visible to them anyway).
    const show = value => { try { return JSON.stringify(value); } catch { return String(value); } };
    const got = Array.isArray(report.exceptions) ? `${report.exceptions[0]} 예외가 발생했습니다` : `반환값 ${show(report.value)}`;
    const want = test.expectedException ? `${test.expectedException} 예외` : show(test.expected);
    return { ...detail, passed, stderr: [detail.stderr, `${got} (기대: ${want})`].filter(Boolean).join('\n') };
  });
}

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
  const { problem, tests, signal } = options, language = options.settings?.language ?? 'java';
  if (!supportsGrading(language)) throw new Error('ClassTime 채점은 Java·Python·C#·C·C++를 지원합니다.');
  if (isInternalSwing(problem, language) && tests.length) {
    assertExternalAllowed();
    return judgeInternalSwing(options, tests, { judgeGui });
  }
  if (tests.length) assertOfficialRuntime(options.toolchains, language);
  if (!tests.every(test => TESTS[language].includes(test.type))) throw new Error('문제 언어에서 지원하는 테스트 유형을 사용하세요.');
  if (!tests.length) return scoreTests(problem, [], [], { ...DEFAULT_SETTINGS, ...options.settings });
  if (language === 'java') return judgeJava(options);
  return withBatch(options, tests, batch, async context => {
    const { build, runtime, settings } = context, details = [];
    for (const test of tests) {
      let result, stage = 'run';
      if (signal?.aborted) result = { canceled: true, passed: false };
      else if (!build.ok) {
        stage = 'compile';
        result = { passed: false, stderr: build.output, ...(build.infrastructure ? { error: build.output } : {}) };
      } else result = await runTest(test, context);
      details.push({ id: test.id, stage, ...result });
    }
    const scored = scoreTests(problem, tests, details, settings);
    return { ...scored, runtime, ...(scored.infrastructure ? { error: details.find(test => test.error && !test.canceled).error } : {}) };
  });
}

async function runProblem(options, { batch = runInSandbox, judgeGui } = {}) {
  const language = options.settings?.language ?? 'java', input = options.input ?? '';
  if (!supportsGrading(language)) throw new Error('ClassTime 실행은 Java·Python·C#·C·C++를 지원합니다.');
  if (isInternalSwing(options.problem, language)) {
    const result = await judgeInternalSwing(options, [{ id: 'preview-run', type: 'console', input, expectedOutput: '', compareOutput: false, weight: 1, required: true }], { visible: true, judgeGui });
    return { ...(result.details?.[0] || { exitCode: -1, error: result.error || '화면 앱을 실행하지 못했습니다.' }), runtime: result.runtime };
  }
  if (language === 'java') return runJava(options);
  if (typeof input !== 'string' || input.length > 10_000) throw new Error('표준 입력 크기 오류');
  return withBatch(options, [], batch, async ({ build, run, runtime, settings }) => {
    if (options.signal?.aborted) return { stage: 'run', canceled: true, runtime };
    if (!build.ok) return { stage: 'compile', exitCode: 1, stderr: build.output, runtime, ...(build.infrastructure ? { error: build.output } : {}) };
    return { stage: 'run', ...await run(build.launch({ batch: true }), build.work, input, settings.timeLimitMs), runtime };
  });
}

module.exports = { judge, runProblem, supportsGrading };
