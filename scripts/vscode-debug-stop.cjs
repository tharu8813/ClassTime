'use strict';

/**
 * Stop the Electron app a VS Code debug session started.
 *
 * Ending a debug session leaves the background preLaunchTask and its Electron child
 * running, so ports 9229/9222 stay busy and the next F5 fails. This runs as the
 * postDebugTask. It only ever touches processes whose command line carries the
 * --classtime-vscode-debug marker, never another Electron or Node process.
 */
const { spawnSync } = require('node:child_process');

const MARKER = '--classtime-vscode-debug';

function parseProcessList(stdout) {
  if (!stdout || !stdout.trim()) return [];
  let parsed;
  try { parsed = JSON.parse(stdout); } catch { return []; }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows
    .filter(row => row && Number.isInteger(row.ProcessId))
    .map(row => ({ pid: row.ProcessId, command: typeof row.CommandLine === 'string' ? row.CommandLine : '' }));
}

function debugProcesses(list) {
  return list.filter(entry => entry.command.includes(MARKER)).map(entry => entry.pid);
}

function listProcesses() {
  if (process.platform === 'win32') {
    const query = "Get-CimInstance Win32_Process -Filter \"Name='electron.exe' or Name='node.exe'\" | " +
      'Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress';
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 });
    return parseProcessList(result.stdout);
  }
  const result = spawnSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', timeout: 20000 });
  return (result.stdout || '').split('\n').map(line => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match ? { pid: Number(match[1]), command: match[2] } : null;
  }).filter(Boolean);
}

function stopProcess(pid) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true });
    return;
  }
  try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
}

function run() {
  const pids = debugProcesses(listProcesses());
  for (const pid of pids) stopProcess(pid);
  console.log(pids.length
    ? `[ClassTime] 디버그 세션 프로세스 ${pids.length}개를 종료했습니다 (${pids.join(', ')}).`
    : '[ClassTime] 종료할 디버그 세션이 없습니다.');
}

if (require.main === module) run();

module.exports = { MARKER, parseProcessList, debugProcesses, listProcesses, run };
