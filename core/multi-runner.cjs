'use strict';
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { assertHostProcess, isOfficialGrading } = require('./official-security.cjs');
const { inheritedEnvironment } = require('./process-environment.cjs');
const { TextDecoder } = require('node:util');
const { compareOutput } = require('./formats.cjs');
const { LANGUAGES } = require('./course-v2.cjs');

const TIME_LIMIT = 5000, COMPILE_LIMIT = 30000, OUTPUT_LIMIT = 65536;
function decodeOutput(buf) {
  if (!buf?.length) return '';
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return process.platform === 'win32' ? new TextDecoder('euc-kr').decode(buf) : buf.toString('utf8'); }
}
function cleanEnv() {
  const env = { ...(isOfficialGrading() ? inheritedEnvironment() : process.env), PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1',
    DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
    DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1', DOTNET_MULTILEVEL_LOOKUP: '0' };
  delete env.JAVA_TOOL_OPTIONS; delete env.JDK_JAVA_OPTIONS; delete env._JAVA_OPTIONS;
  return env;
}
function killTree(proc) {
  if (!proc || !proc.pid) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/T', '/F', '/PID', String(proc.pid)], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => {});
  } else {
    try { process.kill(-proc.pid, 'SIGKILL'); } catch { try { proc.kill('SIGKILL'); } catch {} }
  }
}
function runBinary(binary, args, cwd, stdin = '', limit = TIME_LIMIT, signal, onOverflow, options = {}) {
  assertHostProcess(binary);
  return new Promise(resolve => {
    let child; let closed = false, timedOut = false, overflow = false, error = null;
    const out = [], err = []; let size = 0;
    try {
      child = spawn(binary, args, { cwd, shell: false, detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: options.env || cleanEnv() });
    } catch (ex) { resolve({ exitCode: -1, stdout: '', stderr: '', error: ex.message, timedOut: false, overflow: false }); return; }
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, limit);
    const abort = () => killTree(child);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const collect = (chunk, target) => {
      const remaining = OUTPUT_LIMIT - size;
      if (remaining > 0) { const part = chunk.subarray(0, remaining); target.push(part); size += part.length; }
      if (chunk.length > remaining && !overflow) { overflow = true; if (onOverflow) onOverflow(); else killTree(child); }
    };
    child.stdout.on('data', b => collect(b, out));
    child.stderr.on('data', b => collect(b, err));
    child.stdin.on('error', () => {});
    child.stdin.end(stdin, 'utf8');
    child.on('error', ex => { error = ex.message; });
    child.on('close', code => {
      if (closed) return; closed = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      resolve({ exitCode: code ?? -1, stdout: decodeOutput(Buffer.concat(out)), stderr: decodeOutput(Buffer.concat(err)),
        timedOut, overflow, error, canceled: signal?.aborted === true });
    });
  });
}
function executableName(file) { return process.platform === 'win32' ? file + '.exe' : file; }
function findTool(name, dirs = []) {
  for (const d of [...dirs, ...(process.env.PATH || '').split(path.delimiter).filter(Boolean)]) {
    try { const file = path.join(d, executableName(name)); if (fsSync.statSync(file).isFile()) return file; } catch {}
  }
  return name;
}
function toolFor(language, name, toolchains = {}) {
  const configured = toolchains[language] || toolchains[name];
  if (typeof configured === 'string') {
    if (fsSync.existsSync(configured) && fsSync.statSync(configured).isDirectory()) return findTool(name, [configured, path.join(configured, 'bin')]);
    return configured;
  }
  if (name === 'java' || name === 'javac') {
    if (toolchains.jdk) return path.join(toolchains.jdk, 'bin', executableName(name));
    return findTool(name, [toolchains.jdk ? path.join(toolchains.jdk, 'bin') : '',
      process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin') : ''].filter(Boolean));
  }
  return findTool(name, [toolchains[name] ? path.join(toolchains[name], 'bin') : ''].filter(Boolean));
}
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
    const compile = await runBinary(dotnet, ['build', 'ClassTime.csproj', '-o', path.join(dir, 'out'), '--nologo', '-v:q', '--ignore-failed-sources'], dir, '', COMPILE_LIMIT);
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
    const text = require('./sandboxed-runner.cjs').cleanPaths(result.stderr || result.stdout || '');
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
      const passed = r.exitCode === 0 && !r.error && !r.timedOut && !r.overflow && compareOutput(r.stdout, tests[i].expectedOutput);
      details.push({ number: i + 1, passed, stage: 'run', ...r, expectedOutput: tests[i].expectedOutput });
    }
    return { passed: details.every(d => d.passed), details };
  });
}
module.exports = { executeCode, gradeCode, runBinary, LANGUAGES, killTree, toolFor, csharpConsoleBootstrap };
