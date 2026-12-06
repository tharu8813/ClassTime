'use strict';
const { spawn } = require('node:child_process');
const { TextDecoder } = require('node:util');
const { canceledProcess } = require('./process-outcome.cjs');
const { assertHostProcess, isOfficialGrading } = require('../official-security.cjs');
const { inheritedEnvironment } = require('../process-environment.cjs');

// Compatibility runner for trusted tool processes and explicitly unisolated legacy execution.
// Isolation policy remains with callers. Keep existing timeout and output limits.
const TIME_LIMIT = 5000, OUTPUT_LIMIT = 65536;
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
  if (signal?.aborted) return Promise.resolve(canceledProcess());
  return new Promise(resolve => {
    let child; let closed = false, timedOut = false, overflow = false, error = null;
    const out = [], err = []; let size = 0;
    try {
      child = spawn(binary, args, { cwd, shell: false, detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: options.env || cleanEnv() });
    } catch (ex) { resolve({ exitCode: -1, stdout: '', stderr: '', error: ex.message, timedOut: false, overflow: false }); return; }
    let stopping = false;
    const terminate = () => { if (!stopping) { stopping = true; killTree(child); } };
    // Retain the deadline as a final termination attempt if cancellation did not stop the child.
    const timer = setTimeout(() => { timedOut = true; if (stopping) killTree(child); else terminate(); }, limit);
    const abort = terminate;
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const collect = (chunk, target) => {
      const remaining = OUTPUT_LIMIT - size;
      if (remaining > 0) { const part = chunk.subarray(0, remaining); target.push(part); size += part.length; }
      if (chunk.length > remaining && !overflow) { overflow = true; if (onOverflow) onOverflow(); else terminate(); }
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
module.exports = { runBinary, killTree };
