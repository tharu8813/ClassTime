'use strict';
// Disposable LocalDB CI only. Reuse the PowerShell host, never a SQL connection.
// Every request runs the existing production MSSQL_RUNNER in a child scope;
// the runner creates a non-pooled SqlConnection and closes it in finally.
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const { inheritedEnvironment } = require('../../core/process-environment.cjs');

function workerScript(runner) {
  return [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::InputEncoding = New-Object Text.UTF8Encoding $false",
    "[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false",
    '$run = {', runner, '}',
    'while ($null -ne ($line = [Console]::ReadLine())) {',
    '  $job = $line | ConvertFrom-Json',
    '  $watch = [Diagnostics.Stopwatch]::StartNew()',
    '  try {',
    '    $env:CT_REQUEST = [string]$job.request',
    '    $env:CT_RESULT = [string]$job.result',
    '    $env:CT_PASSWORD = [string]$job.password',
    '    $env:CT_CI_LOCALDB_PIPE = [string]$job.pipe',
    '    & $run | Out-Null',
    "    [Console]::WriteLine('OK ' + $watch.ElapsedMilliseconds)",
    '  } catch {',
    // No SQL, credentials, or file contents in stdout/stderr diagnostics.
    "    [Console]::WriteLine('ERROR ' + $watch.ElapsedMilliseconds)",
    '  } finally {',
    '    Remove-Item Env:CT_REQUEST,Env:CT_RESULT,Env:CT_PASSWORD,Env:CT_CI_LOCALDB_PIPE -ErrorAction SilentlyContinue',
    '  }',
    '}'
  ].join('\n');
}

function createLocalDbWorker(runner, { spawnProcess = spawn, idleMs = 5000, log = console.log } = {}) {
  let current = null, tail = Promise.resolve(), retirement = Promise.resolve();
  function close(worker, kill = false) {
    if (worker.closing) return;
    if (current === worker) current = null;
    clearTimeout(worker.idle);
    worker.closing = true;
    retirement = worker.closed;
    if (kill) worker.child.kill();
    else worker.child.stdin.end();
  }
  function start() {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const encoded = Buffer.from(workerScript(runner), 'utf16le').toString('base64');
    // LocalDB/Windows authentication needs the real CI account profile. Only
    // OS and login essentials are inherited, never arbitrary CI secrets.
    const child = spawnProcess(exe, ['-NoProfile','-NonInteractive','-EncodedCommand',encoded], {
      windowsHide: true, shell: false, stdio: ['pipe','pipe','pipe'],
      env: inheritedEnvironment(process.env, { login: true })
    });
    const closed = new Promise(resolve => child.once('close', resolve));
    const worker = { child, closed, pending: null, closing: false, idle: null };
    current = worker;
    function fail(message) {
      if (worker.pending) worker.pending.finish({ ok: false, stdout: '', stderr: message });
      close(worker, true);
    }
    child.once('error', () => fail('LocalDB PowerShell worker failed to start'));
    child.once('close', () => {
      if (worker.pending) worker.pending.finish({ ok: false, stdout: '', stderr: 'LocalDB PowerShell worker exited' });
      if (current === worker) current = null;
      clearTimeout(worker.idle);
      worker.closing = true;
    });
    child.stdin.on('error', () => fail('LocalDB PowerShell worker input failed'));
    child.stderr.resume(); // Do not log SQL/connection details or accumulate output.
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      const match = /^(OK|ERROR) (\d+)$/.exec(line.trim());
      if (!worker.pending || !match) { fail('LocalDB PowerShell worker protocol error'); return; }
      const duration = Number(match[2]);
      if (duration >= 1000) log('[LocalDB SQL worker] execution: ' + duration + 'ms');
      worker.pending.finish({ ok: match[1] === 'OK', stdout: '', stderr: match[1] === 'OK' ? '' : 'LocalDB PowerShell request failed' });
    });
    return worker;
  }
  async function invoke(env, timeout) {
    await retirement;
    const worker = current && !current.closing ? current : start();
    clearTimeout(worker.idle);
    const result = await new Promise(resolve => {
      const timer = setTimeout(() => {
        close(worker, true);
        finish({ ok: false, stdout: '', stderr: 'LocalDB PowerShell request timed out' });
      }, timeout);
      function finish(value) {
        clearTimeout(timer);
        worker.pending = null;
        resolve(value);
      }
      worker.pending = { finish };
      worker.child.stdin.write(JSON.stringify({
        request: env.CT_REQUEST, result: env.CT_RESULT,
        password: env.CT_PASSWORD || '', pipe: env.CT_CI_LOCALDB_PIPE
      }) + '\n', 'utf8');
    });
    if (!worker.closing) worker.idle = setTimeout(() => close(worker), idleMs);
    return result;
  }
  return (env, timeout) => {
    const job = tail.then(() => invoke(env, timeout));
    // Never replay a failed SQL request. The next request can start a new host.
    tail = job.catch(() => {});
    return job;
  };
}
module.exports = { createLocalDbWorker, workerScript };
