'use strict';
// Python and C# programs, built and run inside the Windows sandbox with ClassTime's own
// toolchains (docs/RUNTIME_DESIGN.md R2). Java has its own engine (java-engine.cjs).
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { csharpToolchain, csharpBootstrap, cleanPaths, IMPLICIT_USINGS } = require('./runtime/csharp-support.cjs');
const { runInSandbox } = require('./windows-sandbox.cjs');
const { compareOutput } = require('./runtime/grading-rules.cjs');
const { succeeded } = require('./runtime/process-outcome.cjs');

const RUN_LIMIT = 5000, COMPILE_LIMIT = 30000;
const MEMORY = { python: 512, csharp: 512, csharpCompile: 1024 };
function toolchainRoot(language, toolchains) {
  const root = toolchains[language];
  if (!root || !fsSync.existsSync(root)) {
    const label = language === 'python' ? 'Python' : '.NET SDK';
    throw new Error(`${label} 실행 환경이 없습니다. 앱 설정 › 실행 환경에서 설치하거나 이 PC의 ${label}을(를) 가져오세요.`);
  }
  return path.resolve(root);
}

async function withSandbox({ language, code, toolchains, signal }, callback) {
  if (typeof code !== 'string' || code.length > 150000) throw new Error('코드는 150,000자 이하여야 합니다.');
  if (!toolchains.sandboxHelper) throw new Error('Windows 실행 격리 도우미가 없습니다.');
  const root = toolchainRoot(language, toolchains);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `ct-${language}-`));
  const sandbox = (binary, args, { input = '', limit = RUN_LIMIT, memoryMb }) =>
    runInSandbox({ binary, args, cwd: dir, input, limit, signal, roots: [root], language, helper: toolchains.sandboxHelper, memoryMb });
  try {
    if (language === 'python') {
      const source = path.join(dir, 'main.py');
      await fs.writeFile(source, code, 'utf8');
      // -E -s instead of -I: -I also drops the script folder from sys.path, which would break
      // multi-file problems (import helper). User site-packages and PYTHON* variables stay off.
      const run = input => sandbox(path.join(root, 'python.exe'), ['-E', '-s', '-B', '-X', 'utf8', source], { input, memoryMb: MEMORY.python });
      return await callback({ run });
    }
    if (language === 'csharp') {
      const tc = csharpToolchain(root);
      const out = path.join(dir, 'out');
      await fs.mkdir(out);
      const sources = { 'Program.cs': code, 'ClassTimeConsole.cs': csharpBootstrap(), 'GlobalUsings.cs': IMPLICIT_USINGS.map(ns => `global using global::${ns};`).join('\n') };
      for (const [name, text] of Object.entries(sources)) await fs.writeFile(path.join(dir, name), text, 'utf8');
      const app = path.join(out, 'app.dll');
      const compile = await sandbox(tc.dotnet, [tc.csc, '-noconfig', '-nostdlib+', '-nologo', '-utf8output', '-target:exe', '-langversion:latest', '-nullable:disable',
        '-deterministic', `-out:${app}`, `-lib:${tc.refDir}`, ...tc.references.map(name => `-r:${name}`), ...Object.keys(sources).map(name => path.join(dir, name))],
      { limit: COMPILE_LIMIT, memoryMb: MEMORY.csharpCompile });
      if (compile.exitCode !== 0 || compile.error || compile.timedOut || compile.overflow || compile.canceled) {
        return await callback({ compile: { ...compile, stdout: cleanPaths(compile.stdout), stderr: cleanPaths(compile.stderr) } });
      }
      await fs.writeFile(path.join(out, 'app.runtimeconfig.json'), JSON.stringify({ runtimeOptions: { tfm: tc.tfm, framework: { name: 'Microsoft.NETCore.App', version: tc.runtimeVersion } } }));
      const run = input => sandbox(tc.dotnet, [app], { input, memoryMb: MEMORY.csharp });
      return await callback({ run });
    }
    throw new Error('격리 실행을 지원하지 않는 언어입니다.');
  } finally {
    if (!path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('실행 폴더 경로 오류');
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

async function executeSandboxed({ language, code, input = '', toolchains, signal }) {
  if (typeof input !== 'string' || input.length > 10000) throw new Error('입력은 10,000자 이하여야 합니다.');
  return withSandbox({ language, code, toolchains, signal }, async prep => prep.compile
    ? { stage: 'compile', ...prep.compile }
    : { stage: 'run', ...(await prep.run(input)) });
}

async function gradeSandboxed({ language, code, tests, toolchains, signal }) {
  if (!Array.isArray(tests) || !tests.length || tests.length > 30) throw new Error('테스트 케이스는 1~30개여야 합니다.');
  for (const t of tests) if (typeof t.input !== 'string' || t.input.length > 10000 || typeof t.expectedOutput !== 'string' || t.expectedOutput.length > 10000) throw new Error('테스트 형식 오류');
  return withSandbox({ language, code, toolchains, signal }, async prep => {
    if (prep.compile) return { passed: false, details: tests.map((test, i) => ({ number: i + 1, passed: false, stage: 'compile', ...prep.compile, expectedOutput: test.expectedOutput })) };
    const details = [];
    for (let i = 0; i < tests.length; i++) {
      const r = await prep.run(tests[i].input);
      const passed = succeeded(r) && compareOutput(r.stdout, tests[i].expectedOutput);
      details.push({ number: i + 1, passed, stage: 'run', ...r, expectedOutput: tests[i].expectedOutput });
    }
    return { passed: details.every(d => d.passed), details };
  });
}

module.exports = { executeSandboxed, gradeSandboxed, csharpToolchain, csharpBootstrap, cleanPaths, IMPLICIT_USINGS };
