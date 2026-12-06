'use strict';
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { TextDecoder } = require('node:util');
const { compareOutput } = require('./runtime/grading-rules.cjs');
const { succeeded } = require('./runtime/process-outcome.cjs');

const MAX_CODE = 150000;
const MAX_INPUT = 10000;
const MAX_LOG = 65536;
const TIMEOUT_MS = 5000;
const COMPILE_TIMEOUT_MS = 30000;

// Java on Korean Windows can write CP949 even when its source was compiled
// with UTF-8. Decode completed byte streams, never individual chunks, and
// retain a legacy CP949 fallback for JDKs that ignore stdout.encoding.
function decodeJavaOutput(bytes, platform = process.platform) {
  if (!bytes || bytes.length === 0) return '';
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch (_) {
    // WHATWG euc-kr supports Windows code page 949 (including extended Hangul).
    if (platform === 'win32') return new TextDecoder('euc-kr').decode(buffer);
    return new TextDecoder('utf-8').decode(buffer);
  }
}
function runProcess(binary, args, cwd, stdin = '', timeoutMs = TIMEOUT_MS) {
  return new Promise(resolve => {
    let done = false, stdoutBuffers = [], stderrBuffers = [];
    let stdoutLength = 0, stderrLength = 0, timedOut = false, overflow = false;
    const env = { ...process.env };
    delete env.JAVA_TOOL_OPTIONS;
    delete env.JDK_JAVA_OPTIONS;
    delete env._JAVA_OPTIONS;
    let cp;
    try {
      cp = spawn(binary, args, { cwd, shell: false, windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'], env });
    } catch (error) {
      resolve({ exitCode: -1, stdout: '', stderr: '', timedOut: false,
        overflow: false, error: error.message });
      return;
    }
    const timer = setTimeout(() => { timedOut = true; cp.kill('SIGKILL'); }, timeoutMs);
    const finish = result => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...result, stdout: decodeJavaOutput(Buffer.concat(stdoutBuffers)),
        stderr: decodeJavaOutput(Buffer.concat(stderrBuffers)), timedOut, overflow });
    };
    cp.on('error', err => finish({ exitCode: -1, error: err.message }));
    const receive = (buf, isErr) => {
      const remaining = MAX_LOG - stdoutLength - stderrLength;
      if (remaining > 0) {
        const clipped = buf.subarray(0, remaining);
        if (isErr) { stderrBuffers.push(clipped); stderrLength += clipped.length; }
        else { stdoutBuffers.push(clipped); stdoutLength += clipped.length; }
      }
      if (buf.length > remaining) { overflow = true; cp.kill('SIGKILL'); }
    };
    cp.stdout.on('data', buf => receive(buf, false));
    cp.stderr.on('data', buf => receive(buf, true));
    cp.on('close', exitCode => finish({ exitCode: exitCode ?? -1 }));
    cp.stdin.on('error', () => {});
    cp.stdin.end(stdin, 'utf8');
  });
}
// Resolve java and javac as a matched pair. On Windows, unrelated Java
// installations can otherwise supply javac from one JDK and java from another.
function developmentJdkBin() {
  const extension = process.platform === 'win32' ? '.exe' : '';
  const directories = [];
  if (process.env.JAVA_HOME) directories.push(path.join(process.env.JAVA_HOME, 'bin'));
  directories.push(...(process.env.PATH || '').split(path.delimiter).filter(Boolean));
  for (const dir of directories) {
    try {
      if (fsSync.statSync(path.join(dir, `java${extension}`)).isFile()
        && fsSync.statSync(path.join(dir, `javac${extension}`)).isFile()) return dir;
    } catch (_) { /* Try the next PATH entry. */ }
  }
  return null;
}
function runtimeBinary(jdkPath, name) {
  const extension = process.platform === 'win32' ? '.exe' : '';
  if (jdkPath) return path.join(jdkPath, 'bin', `${name}${extension}`);
  const bin = developmentJdkBin();
  return bin ? path.join(bin, `${name}${extension}`) : name;
}
function friendlyRunResult(r) {
  return {
    exitCode: r.exitCode, stdout: r.stdout.slice(0, MAX_LOG),
    stderr: r.stderr.slice(0, MAX_LOG), timedOut: r.timedOut,
    overflow: r.overflow, error: r.error || null
  };
}
async function executeJava({ code, input = '', jdkPath = null }) {
  if (typeof code !== 'string' || code.length > MAX_CODE) throw new Error('코드 크기를 확인하세요.');
  if (typeof input !== 'string' || input.length > MAX_INPUT) throw new Error('입력 크기를 확인하세요.');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-'));
  try {
    const src = path.join(tmp, 'Main.java');
    const out = path.join(tmp, 'classes');
    await fs.mkdir(out);
    await fs.writeFile(src, code, 'utf8');
    const compile = await runProcess(runtimeBinary(jdkPath, 'javac'), ['-encoding', 'UTF-8', '-d', out, src], tmp, '', COMPILE_TIMEOUT_MS);
    if (compile.exitCode !== 0) return { stage: 'compile', ...friendlyRunResult(compile) };
    const run = await runProcess(runtimeBinary(jdkPath, 'java'), ['-Xmx128m', '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8',
      '-Dstderr.encoding=UTF-8', '-Dsun.stdout.encoding=UTF-8',
      '-Dsun.stderr.encoding=UTF-8', '-cp', out, 'Main'], tmp, input);
    return { stage: 'run', ...friendlyRunResult(run) };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
  }
}
async function evaluateTask({ code, tests, jdkPath }) {
  if (!Array.isArray(tests) || tests.length < 1 || tests.length > 30) throw new Error('테스트 형식이 올바르지 않습니다.');
  const details = [];
  for (let index = 0; index < tests.length; index++) {
    const t = tests[index];
    const run = await executeJava({ code, input: t.input, jdkPath });
    const passed = run.stage === 'run' && succeeded(run) && compareOutput(run.stdout, t.expectedOutput);
    details.push({ number: index + 1, passed, stage: run.stage, exitCode: run.exitCode,
      stdout: run.stdout, stderr: run.stderr, timedOut: run.timedOut,
      expectedOutput: t.expectedOutput });
    // Continue so the student can see which example failed.
  }
  return { passed: details.every(x => x.passed), details };
}
module.exports = { executeJava, evaluateTask, decodeJavaOutput };
