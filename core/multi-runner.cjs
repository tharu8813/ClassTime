'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { compareOutput } = require('./runtime/grading-rules.cjs');
const { succeeded } = require('./runtime/process-outcome.cjs');
const { LANGUAGES } = require('./course-v2.cjs');

const { runBinary, killTree } = require('./runtime/process-runner.cjs');
const { executableName, toolFor } = require('./runtime/tool-resolver.cjs');
const TIME_LIMIT = 5000, COMPILE_LIMIT = 30000;
function csharpConsoleBootstrap() {
  return `namespace ClassTime.Runtime {
    internal static class Utf8Console {
      [System.Runtime.CompilerServices.ModuleInitializer]
      internal static void Setup() {
        var utf8 = new System.Text.UTF8Encoding(false);
        System.Console.InputEncoding = utf8;
        System.Console.OutputEncoding = utf8;
      }
    }
  }`;
}
function csharpProject() {
  return `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>disable</Nullable><NuGetAudit>false</NuGetAudit></PropertyGroup></Project>`;
}
async function prepare(language, code, dir, toolchains) {
  const info = LANGUAGES[language];
  const source = path.join(dir, info.filename);
  await fs.writeFile(source, code, 'utf8');
  if (language === 'python') return { launch: toolFor('python', process.platform === 'win32' ? 'python' : 'python3', toolchains), args: ['-I', '-X', 'utf8', '-B', source], dir };
  if (language === 'java') {
    const compile = await runBinary(toolFor('java', 'javac', toolchains), ['-encoding', 'UTF-8', '-d', dir, source], dir, '', COMPILE_LIMIT);
    if (compile.exitCode !== 0 || compile.timedOut || compile.overflow) return { compile };
    return { launch: toolFor('java', 'java', toolchains), args: ['-Xmx128m', '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-cp', dir, 'Main'], dir };
  }
  if (language === 'c' || language === 'cpp') {
    const target = path.join(dir, executableName('program'));
    const compiler = toolFor(language, language === 'c' ? 'gcc' : 'g++', toolchains);
    const compile = await runBinary(compiler, ['-std=' + (language === 'c' ? 'c11' : 'c++17'), '-O0', '-finput-charset=UTF-8', '-fexec-charset=UTF-8', '-o', target, source], dir, '', COMPILE_LIMIT);
    if (compile.exitCode !== 0 || compile.timedOut || compile.overflow) return { compile };
    return { launch: target, args: [], dir };
  }
  if (language === 'csharp') {
    await fs.writeFile(path.join(dir, 'ClassTime.csproj'), csharpProject(), 'utf8');
    await fs.writeFile(path.join(dir, 'ClassTimeConsole.cs'), csharpConsoleBootstrap(), 'utf8');
    await fs.writeFile(path.join(dir, 'NuGet.Config'), '<configuration><packageSources><clear /></packageSources></configuration>', 'utf8');
    const dotnet = toolFor('csharp', 'dotnet', toolchains);
    // This legacy build owns a temporary project. Do not share persistent MSBuild
    // or Roslyn servers with previous runs (or their inherited pipe handles).
    // Keep the compilation deadline and offline NuGet policy unchanged.
    const compile = await runBinary(dotnet, ['build', 'ClassTime.csproj', '-o', path.join(dir, 'out'), '--nologo', '-v:q',
      '--ignore-failed-sources', '--disable-build-servers', '-p:UseSharedCompilation=false', '-nr:false'], dir, '', COMPILE_LIMIT);
    if (compile.exitCode !== 0 || compile.timedOut || compile.overflow) return { compile };
    return { launch: dotnet, args: [path.join(dir, 'out', 'ClassTime.dll')], dir };
  }
  throw new Error('지원하지 않는 언어입니다.');
}
async function withPrepared(language, code, toolchains, callback) {
  if (!LANGUAGES[language]) throw new Error('지원하지 않는 언어입니다.');
  if (typeof code !== 'string' || code.length > 150000) throw new Error('코드는 150,000자 이하여야 합니다.');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-run-'));
  try { return await callback(await prepare(language, code, dir, toolchains)); }
  finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }).catch(() => {}); }
}
// Python and C# run inside the Windows sandbox with ClassTime's own toolchains whenever the
// app requires isolation; the unisolated paths below remain for C/C++ and for tests.
const sandboxed = (language, toolchains) => (language === 'python' || language === 'csharp') && toolchains.requireIsolation;
// R5: C/C++ use the same isolated build/run as run sessions and grading (core/runtime/judge.cjs).
const nativeIsolated = (language, toolchains) => (language === 'c' || language === 'cpp') && toolchains.requireIsolation;
const nativeFiles = (language, code) => [{ id: 'main', path: language === 'c' ? 'main.c' : 'main.cpp', content: code }];
const legacyFile = language => ({ id: 'main', path: language === 'python' ? 'main.py' : 'Program.cs', content: null });
async function executeCode({ language, code, input = '', toolchains = {} }) {
  if (language === 'java' && (toolchains.sandboxRoot || toolchains.requireIsolation)) return require('./java-engine.cjs').runJava({ files: [{ id: 'main', path: 'Main.java', content: code }], settings: { comparison: 'trim-lines' }, toolchains, input });
  if (sandboxed(language, toolchains)) {
    const result = await require('./runtime/judge.cjs').runProblem({ files: [{ ...legacyFile(language), content: code }], settings: { language, timeLimitMs: TIME_LIMIT, memoryMb: 256 }, toolchains, input });
    if (result.stage !== 'compile') return result;
    const text = require('./runtime/csharp-support.cjs').cleanPaths(result.stderr || result.stdout || '');
    return { ...result, stdout: text, stderr: text };
  }
  if (nativeIsolated(language, toolchains)) return require('./runtime/judge.cjs').runProblem({ files: nativeFiles(language, code), settings: { language, timeLimitMs: TIME_LIMIT, memoryMb: 256 }, toolchains, input });
  if (typeof input !== 'string' || input.length > 10000) throw new Error('입력은 10,000자 이하여야 합니다.');
  return withPrepared(language, code, toolchains, async prep => prep.compile
    ? { stage: 'compile', ...prep.compile }
    : { stage: 'run', ...(await runBinary(prep.launch, prep.args, prep.dir, input)) });
}
async function gradeCode({ language, code, tests, toolchains = {} }) {
  if (language === 'java' && (toolchains.sandboxRoot || toolchains.requireIsolation)) {
    const result = await require('./java-engine.cjs').judgeJava({ files: [{ id: 'main', path: 'Main.java', content: code }], problem: { points: 1 },
      tests: tests.map((t, i) => ({ ...t, id: String(i), type: 'console', weight: 1, required: true })), settings: { comparison: 'trim-lines' }, toolchains });
    return { ...result, details: result.details.map((d, i) => ({ ...d, number: i + 1 })) };
  }
  if (sandboxed(language, toolchains)) {
    const result = await require('./runtime/judge.cjs').judge({ files: [{ ...legacyFile(language), content: code }], problem: { points: 1 }, toolchains,
      tests: tests.map((t, i) => ({ ...t, id: String(i), type: 'console', weight: 1, required: true })),
      settings: { language, comparison: 'trim-lines', partialCredit: false, timeLimitMs: TIME_LIMIT, memoryMb: 256 } });
    return { ...result, details: result.details.map((d, i) => ({ ...d, number: i + 1, expectedOutput: tests[i]?.expectedOutput })) };
  }
  if (nativeIsolated(language, toolchains)) {
    const result = await require('./runtime/judge.cjs').judge({ files: nativeFiles(language, code), problem: { points: 1 }, toolchains,
      tests: tests.map((t, i) => ({ ...t, id: String(i), type: 'console', weight: 1, required: true })),
      settings: { language, comparison: 'trim-lines', timeLimitMs: TIME_LIMIT, memoryMb: 256 } });
    return { ...result, details: result.details.map((d, i) => ({ ...d, number: i + 1, expectedOutput: tests[i]?.expectedOutput })) };
  }
  if (!Array.isArray(tests) || !tests.length || tests.length > 30) throw new Error('테스트 케이스는 1~30개여야 합니다.');
  for (const t of tests) if (typeof t.input !== 'string' || t.input.length > 10000 || typeof t.expectedOutput !== 'string' || t.expectedOutput.length > 10000) throw new Error('테스트 형식 오류');
  return withPrepared(language, code, toolchains, async prep => {
    if (prep.compile) return { passed: false, details: tests.map((test, i) => ({ number: i + 1,
      passed: false, stage: 'compile', ...prep.compile, expectedOutput: test.expectedOutput })) };
    const details = [];
    for (let i = 0; i < tests.length; i++) {
      const r = await runBinary(prep.launch, prep.args, prep.dir, tests[i].input);
      const passed = succeeded(r) && compareOutput(r.stdout, tests[i].expectedOutput);
      details.push({ number: i + 1, passed, stage: 'run', ...r, expectedOutput: tests[i].expectedOutput });
    }
    return { passed: details.every(d => d.passed), details };
  });
}
module.exports = { executeCode, gradeCode, runBinary, LANGUAGES, killTree, toolFor, csharpConsoleBootstrap };
