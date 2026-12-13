'use strict';
// Windows readiness signals only. Never start Docker, WSL distributions or databases.
const { spawnSync } = require('node:child_process');
const path = require('node:path');

function probe(exe, args, encoding = 'utf8') {
  const result = spawnSync(exe, args, { windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] });
  return result.status === 0 ? result.stdout.toString(encoding).trim() : null;
}

function inspect() {
  const system = path.join(process.env.SystemRoot, 'System32');
  const script = `
    $ErrorActionPreference = 'Stop'
    $control = 'HKLM:/SYSTEM/CurrentControlSet/Control'
    $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
    $events = Get-WinEvent -LogName Setup -MaxEvents 1000
    $latest = $events | Where-Object Message -Match 'VirtualMachinePlatform' | Select-Object -First 1
    [ordered]@{
      hypervisor = (Get-CimInstance Win32_ComputerSystem).HypervisorPresent
      vmpState = (Get-CimInstance Win32_OptionalFeature -Filter "Name='VirtualMachinePlatform'").InstallState
      vmpRebootEvidence = [bool]($latest -and $latest.TimeCreated -gt $boot -and $latest.Message -match 'reboot is necessary')
      servicingPending = Test-Path 'HKLM:/SOFTWARE/Microsoft/Windows/CurrentVersion/Component Based Servicing/RebootPending'
      computeRunning = [bool](Get-Service vmcompute -ErrorAction SilentlyContinue | Where-Object Status -eq Running)
      hibernate = (Get-ItemProperty "$control/Power").HibernateEnabled
      pagingEncryptionSetting = (Get-ItemProperty "$control/FileSystem").NtfsEncryptPagingFile
      crashDump = (Get-ItemProperty "$control/CrashControl").CrashDumpEnabled
    } | ConvertTo-Json -Compress
  `;
  const raw = probe(path.join(system, 'WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script]);
  if (!raw) throw Error('Windows probe failed');
  const host = JSON.parse(raw);
  const wsl = path.join(system, 'wsl.exe');
  const status = probe(wsl, ['--status'], 'utf16le');
  const distributions = probe(wsl, ['--list', '--quiet'], 'utf16le');
  const docker = path.join(process.env.LOCALAPPDATA, 'Programs/DockerDesktop/resources/bin/docker.exe');
  const engine = probe(docker, ['--host', 'npipe:////./pipe/dockerDesktopLinuxEngine', 'version', '--format', '{{.Server.Version}}']);
  return { ...host, wslStatusReturned: Boolean(status),
    distributionsListed: distributions === null ? null : distributions.split(/\r?\n/).filter(Boolean).length,
    engineResponded: /^\d+\.\d+\./.test(engine), writeFreezeVerified: false, restoreVerified: false,
    canRestore: false, deploymentAuthorized: false, backupStatus: 'PRELIMINARY_ONLY' };
}

if (require.main === module) {
  try {
    if (process.platform !== 'win32' || process.argv.length !== 2) throw Error();
    const report = inspect();
    console.log(JSON.stringify(report));
    if (!report.computeRunning || report.servicingPending || report.vmpRebootEvidence ||
        !report.engineResponded || !report.wslStatusReturned || report.vmpState !== 1) process.exitCode = 1;
  } catch {
    console.error('Windows readiness probe unavailable');
    process.exitCode = 1;
  }
}
