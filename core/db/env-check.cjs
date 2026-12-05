'use strict';
// Competition DB environment check (docs/COMPETITION_DESIGN.md §5, C1).
// Reads the state of the locally installed SQL Server / MySQL and explains how to fix
// whatever does not match the national competition setup. It never changes anything.
//
// MSSQL settings are verified through the current Windows account (no `sa` login needed);
// the final item is a real login with the competition account. MySQL has no Windows
// authentication, so its account is verified by a real login only.
const path = require('node:path');
const net = require('node:net');
const { execFile } = require('node:child_process');
const { inheritedEnvironment } = require('../process-environment.cjs');

const COMPETITION = Object.freeze({
  mssql: { instance: 'SQLEXPRESS', user: 'sa', password: '1234', version: '16.' },
  mysql: { host: 'localhost', port: 3306, user: 'root', password: '1234', version: '8.0.' }
});
const SSMS = 'SSMS(SQL Server Management Studio)';

function runPowerShell(script, env = {}, timeout = 30_000) {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const exe = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise(resolve => execFile(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true, timeout, maxBuffer: 2_000_000, encoding: 'utf8', env: { ...inheritedEnvironment(), ...env } },
    (error, stdout, stderr) => resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || error?.message || '') })));
}
function parseJson(text) {
  const start = text.indexOf('{');
  if (start < 0) throw new Error('점검 결과를 읽지 못했습니다.');
  return JSON.parse(text.slice(start));
}

// ---- MSSQL -----------------------------------------------------------------
// Values travel in environment variables, never inside the script text.
const MSSQL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$inst = $env:CT_INSTANCE
$out = [ordered]@{ instanceId = $null; version = $null; edition = $null; loginModeRegistry = $null; service = $null; windows = $null; windowsError = $null; sqlLogin = $null }
$names = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Microsoft SQL Server\Instance Names\SQL' -ErrorAction SilentlyContinue
if ($names) { $out.instanceId = $names.$inst }
if ($out.instanceId) {
  $base = "HKLM:\SOFTWARE\Microsoft\Microsoft SQL Server\$($out.instanceId)"
  $setup = Get-ItemProperty "$base\Setup" -ErrorAction SilentlyContinue
  if ($setup) { $out.version = $setup.Version; $out.edition = $setup.Edition }
  $server = Get-ItemProperty "$base\MSSQLServer" -ErrorAction SilentlyContinue
  if ($server) { $out.loginModeRegistry = $server.LoginMode }
}
$serviceName = if ($inst -eq 'MSSQLSERVER') { 'MSSQLSERVER' } else { 'MSSQL$' + $inst }
$svc = Get-CimInstance Win32_Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $serviceName } | Select-Object -First 1
if ($svc) { $out.service = [ordered]@{ name = $svc.Name; state = $svc.State; startMode = $svc.StartMode } }
$source = if ($inst -eq 'MSSQLSERVER') { '.' } else { '.\' + $inst }
if ($svc -and $svc.State -eq 'Running') {
  try {
    $c = New-Object System.Data.SqlClient.SqlConnection ("Data Source=$source;Integrated Security=True;Connect Timeout=5;TrustServerCertificate=True")
    $c.Open()
    try {
      $q = $c.CreateCommand()
      $q.CommandText = "SELECT CAST(SERVERPROPERTY('IsIntegratedSecurityOnly') AS int), IS_SRVROLEMEMBER('sysadmin'), (SELECT CAST(is_disabled AS int) FROM sys.server_principals WHERE name = @u), (SELECT PWDCOMPARE(@p, password_hash) FROM sys.sql_logins WHERE name = @u), CAST(LOGINPROPERTY(@u, 'IsLocked') AS int), CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(64))"
      [void]$q.Parameters.AddWithValue('@u', $env:CT_USER)
      [void]$q.Parameters.AddWithValue('@p', $env:CT_PASSWORD)
      $r = $q.ExecuteReader(); [void]$r.Read()
      $val = { param($i) if ($r.IsDBNull($i)) { $null } else { $r.GetValue($i) } }
      $out.windows = [ordered]@{ windowsOnly = (& $val 0); sysadmin = (& $val 1); disabled = (& $val 2); passwordMatches = (& $val 3); locked = (& $val 4); productVersion = (& $val 5) }
      $r.Close()
    } finally { $c.Close() }
  } catch { $out.windowsError = $_.Exception.Message }
  try {
    $b = New-Object System.Data.SqlClient.SqlConnectionStringBuilder
    $b['Data Source'] = $source; $b['User ID'] = $env:CT_USER; $b['Password'] = $env:CT_PASSWORD
    $b['Connect Timeout'] = 5; $b['TrustServerCertificate'] = $true; $b['Pooling'] = $false
    $s = New-Object System.Data.SqlClient.SqlConnection $b.ConnectionString
    $s.Open(); $s.Close()
    $out.sqlLogin = [ordered]@{ ok = $true }
  } catch {
    $e = $_.Exception; while ($e.InnerException -and -not ($e -is [System.Data.SqlClient.SqlException])) { $e = $e.InnerException }
    $number = if ($e -is [System.Data.SqlClient.SqlException]) { $e.Number } else { $null }
    $out.sqlLogin = [ordered]@{ ok = $false; number = $number; message = $e.Message }
  }
}
$out | ConvertTo-Json -Depth 4 -Compress
`;

/** Turn raw MSSQL facts into checklist items. Pure, so every branch is unit-tested. */
function interpretMssql(raw, expected = COMPETITION.mssql) {
  const items = [];
  const add = (id, label, status, detail = '', fix = '') => items.push({ id, label, status, detail, fix });
  const source = expected.instance === 'MSSQLSERVER' ? '.' : `.\\${expected.instance}`;
  if (!raw.instanceId) {
    add('installed', `SQL Server 인스턴스 ${source}`, 'fail', '설치된 인스턴스를 찾지 못했습니다.',
      `SQL Server 2022 Express를 설치하세요(대회 설치 파일 SQL2022-SSEI-Expr.exe). 기본 인스턴스 이름 ${expected.instance}를 그대로 사용합니다.`);
    return finish('mssql', items, raw);
  }
  add('installed', `SQL Server 인스턴스 ${source}`, 'pass', `${raw.edition || 'SQL Server'} (${raw.instanceId})`);
  const version = raw.windows?.productVersion || raw.version || '';
  add('version', '버전', version.startsWith(expected.version) ? 'pass' : 'warn', version || '알 수 없음',
    version.startsWith(expected.version) ? '' : `대회는 SQL Server 2022(${expected.version}x)를 사용합니다. 다른 버전도 대부분 동작하지만 대회와 같은 버전을 권장합니다.`);
  if (!raw.service) {
    add('service', '서비스', 'fail', `SQL Server (${expected.instance}) 서비스가 없습니다.`, 'SQL Server를 다시 설치하거나 복구하세요.');
    return finish('mssql', items, raw);
  }
  if (raw.service.state !== 'Running') {
    add('service', '서비스 실행', 'fail', `현재 상태: ${raw.service.state}`, `Windows 검색에서 "서비스"를 열고 SQL Server (${expected.instance})를 시작하세요. 시작 유형은 "자동"으로 두세요.`);
    return finish('mssql', items, raw);
  }
  add('service', '서비스 실행', raw.service.startMode === 'Auto' ? 'pass' : 'warn', `실행 중 · 시작 유형 ${raw.service.startMode}`,
    raw.service.startMode === 'Auto' ? '' : `서비스 › SQL Server (${expected.instance}) › 시작 유형을 "자동"으로 바꾸면 PC를 켤 때마다 시작할 필요가 없습니다.`);

  const mixedFix = `${SSMS}에서 ${source} 우클릭 › 속성 › 보안 › "SQL Server 및 Windows 인증 모드"를 선택하고, SQL Server 서비스를 다시 시작하세요.`;
  const w = raw.windows;
  if (w) {
    if (w.windowsOnly === 0) add('mixedAuth', 'SQL Server 및 Windows 인증 모드', 'pass', '켜짐');
    else if (raw.loginModeRegistry === 2) add('mixedAuth', 'SQL Server 및 Windows 인증 모드', 'fail', '설정은 바뀌었지만 아직 적용되지 않았습니다.', `SQL Server (${expected.instance}) 서비스를 다시 시작하세요.`);
    else add('mixedAuth', 'SQL Server 및 Windows 인증 모드', 'fail', 'Windows 인증만 허용되어 있습니다.', mixedFix);
  } else if (raw.loginModeRegistry === 2) {
    add('mixedAuth', 'SQL Server 및 Windows 인증 모드', 'pass', '켜짐(레지스트리 기준)');
  } else {
    add('mixedAuth', 'SQL Server 및 Windows 인증 모드', raw.loginModeRegistry === 1 ? 'fail' : 'skip', raw.loginModeRegistry === 1 ? 'Windows 인증만 허용되어 있습니다.' : '확인하지 못했습니다.', mixedFix);
  }
  const loginPath = `${SSMS}에서 ${source} › 보안 › 로그인 › ${expected.user} 우클릭 › 속성`;
  const canInspect = w && w.sysadmin === 1 && w.disabled !== null && w.disabled !== undefined;
  if (canInspect) {
    const usable = w.disabled === 0 && w.locked !== 1;
    add('account', `${expected.user} 로그인: 사용`, usable ? 'pass' : 'fail', w.disabled === 1 ? '로그인이 "사용 안 함"입니다.' : w.locked === 1 ? '로그인 실패가 반복되어 잠겼습니다.' : '사용',
      usable ? '' : `${loginPath} › 상태 › 로그인: "사용"을 선택하세요.${w.locked === 1 ? ' 일반 › "계정 잠금 해제"도 확인하세요.' : ''}`);
    add('password', `${expected.user} 암호 = 대회 암호`, w.passwordMatches === 1 ? 'pass' : 'fail', w.passwordMatches === 1 ? '일치(로그인하지 않고 확인)' : '대회 암호와 다릅니다.',
      w.passwordMatches === 1 ? '' : `${loginPath} › 일반 › 암호와 암호 확인에 대회 암호를 입력하고, "암호 정책 강제 적용"을 해제하세요.`);
  } else {
    const why = raw.windowsError ? `Windows 계정으로 접속하지 못했습니다: ${raw.windowsError}` : '현재 Windows 계정이 sysadmin이 아니어서 직접 확인하지 못했습니다.';
    add('account', `${expected.user} 로그인: 사용`, 'skip', `${why} 아래 실제 접속 결과로 판단합니다.`);
    add('password', `${expected.user} 암호`, 'skip', '실제 접속 결과로 판단합니다.');
  }
  const login = raw.sqlLogin;
  if (login?.ok) add('login', `실제 접속 (${source}, ${expected.user})`, 'pass', '접속 성공');
  else add('login', `실제 접속 (${source}, ${expected.user})`, 'fail', login ? `오류 ${login.number ?? ''} ${login.message || ''}`.trim() : '시도하지 못했습니다.',
    login?.number === 18456 ? '로그인이 거부되었습니다. 위의 인증 모드·로그인 사용·암호 항목을 확인하세요.' : `${source} 인스턴스와 서비스 상태를 확인하세요.`);
  return finish('mssql', items, raw);
}

// ---- MySQL -----------------------------------------------------------------
const MYSQL_SERVICE_SCRIPT = String.raw`
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$list = @(Get-CimInstance Win32_Service -ErrorAction SilentlyContinue | Where-Object { $_.PathName -match 'mysqld(\.exe)?' } | ForEach-Object { [ordered]@{ name = $_.Name; state = $_.State; startMode = $_.StartMode; pathName = $_.PathName } })
@{ services = $list } | ConvertTo-Json -Depth 4 -Compress
`;
function serviceBinary(pathName) {
  const match = /^\s*"([^"]+)"|^\s*(\S+)/.exec(pathName || '');
  return match ? (match[1] || match[2]) : null;
}

/** Read the MySQL server greeting (no login): proves something answers as MySQL on the port. */
function mysqlGreeting(host, port, timeout = 3000) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port });
    let buffer = Buffer.alloc(0), done = false;
    const finishWith = result => { if (done) return; done = true; socket.destroy(); resolve(result); };
    socket.setTimeout(timeout, () => finishWith({ ok: false, error: '응답 시간 초과' }));
    socket.on('error', error => finishWith({ ok: false, error: error.code || error.message }));
    socket.on('close', () => finishWith({ ok: false, error: 'MySQL 응답을 받기 전에 연결이 종료되었습니다.' }));
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 5) return;
      const protocol = buffer[4];
      if (protocol === 0xff) return finishWith({ ok: false, error: buffer.subarray(7).toString('utf8') });
      const end = buffer.indexOf(0, 5);
      if (end < 0) return;
      finishWith({ ok: protocol === 10, protocol, version: buffer.subarray(5, end).toString('utf8') });
    });
  });
}
function mysqlLogin(client, { host, port, user, password }, timeout = 15_000) {
  return new Promise(resolve => execFile(client, ['--no-defaults', '--binary-mode', '--local-infile=0', '--skip-reconnect', '--protocol=TCP', '-h', host, '-P', String(port), '-u', user, '--connect-timeout=5', '-N', '-B', '-e', 'SELECT VERSION()'],
    { windowsHide: true, timeout, encoding: 'utf8', env: { ...inheritedEnvironment(), MYSQL_PWD: password } },
    (error, stdout, stderr) => {
      if (!error) return resolve({ ok: true, version: String(stdout).trim() });
      const text = String(stderr || error.message);
      resolve({ ok: false, number: Number(/ERROR (\d+)/.exec(text)?.[1]) || null, message: text.trim().split(/\r?\n/).pop() });
    }));
}

function interpretMysql(raw, expected = COMPETITION.mysql) {
  const items = [];
  const add = (id, label, status, detail = '', fix = '') => items.push({ id, label, status, detail, fix });
  const service = raw.services?.find(s => s.state === 'Running') || raw.services?.[0];
  if (!service) {
    add('installed', 'MySQL Server', 'fail', 'MySQL 서비스를 찾지 못했습니다.',
      `MySQL Installer(대회 설치 파일 mysql-installer-community-8.0.16.0.msi)로 MySQL Server 8.0을 설치하세요. 포트 ${expected.port}, root 암호는 대회 암호로 설정합니다.`);
    return finish('mysql', items, raw);
  }
  add('installed', 'MySQL Server', 'pass', `서비스 ${service.name}`);
  const version = raw.serverVersion || raw.greeting?.version || '';
  add('version', '버전', version.startsWith(expected.version) ? 'pass' : 'warn', version || '알 수 없음',
    version.startsWith(expected.version) ? '' : `대회는 MySQL ${expected.version}x(8.0.16)를 사용합니다. 다른 버전도 대부분 동작하지만 대회와 같은 버전을 권장합니다.`);
  if (service.state !== 'Running') {
    add('service', '서비스 실행', 'fail', `현재 상태: ${service.state}`, `Windows 검색에서 "서비스"를 열고 ${service.name}를 시작하세요. 시작 유형은 "자동"으로 두세요.`);
    return finish('mysql', items, raw);
  }
  add('service', '서비스 실행', service.startMode === 'Auto' ? 'pass' : 'warn', `실행 중 · 시작 유형 ${service.startMode}`,
    service.startMode === 'Auto' ? '' : `서비스 › ${service.name} › 시작 유형을 "자동"으로 바꾸세요.`);
  const greeting = raw.greeting || {};
  add('port', `${expected.host}:${expected.port} 응답`, greeting.ok ? 'pass' : 'fail', greeting.ok ? `MySQL ${greeting.version}` : `응답 없음 (${greeting.error || '알 수 없음'})`,
    greeting.ok ? '' : `MySQL이 포트 ${expected.port}를 사용하는지 확인하세요(MySQL Installer › Reconfigure › Type and Networking).`);
  const login = raw.login;
  if (!raw.client) add('login', `실제 접속 (${expected.user})`, 'skip', 'mysql 명령줄 클라이언트를 찾지 못해 계정은 확인하지 못했습니다.');
  else if (login?.ok) add('login', `실제 접속 (${expected.user})`, 'pass', '접속 성공');
  else add('login', `실제 접속 (${expected.user})`, 'fail', login ? (login.message?.startsWith('ERROR') ? login.message : `오류 ${login.number ?? ''} ${login.message || ''}`.trim()) : '시도하지 못했습니다.',
    login?.number === 1045 ? `${expected.user} 암호가 대회 암호와 다릅니다. MySQL Workbench에서 root로 접속해 ALTER USER '${expected.user}'@'localhost' IDENTIFIED BY '대회 암호'; 를 실행하세요.`
      : `MySQL 서비스와 포트 ${expected.port} 설정을 확인하세요.`);
  return finish('mysql', items, raw);
}

function finish(engine, items, raw) {
  return { engine, ok: items.every(item => item.status !== 'fail'), checkedAt: new Date().toISOString(), items,
    version: raw.windows?.productVersion || raw.version || raw.serverVersion || raw.greeting?.version || null };
}

function createDbEnvironmentChecker({ platform = process.platform, powershell = runPowerShell, greeting = mysqlGreeting, login = mysqlLogin, exec = execFile } = {}) {
  const unsupported = engine => ({ engine, ok: false, checkedAt: new Date().toISOString(), version: null,
    items: [{ id: 'platform', label: '운영체제', status: 'fail', detail: '대회 DB 점검은 Windows에서만 지원합니다.', fix: '' }] });
  return {
    async checkMssql(options = {}) {
      const expected = { ...COMPETITION.mssql, ...options };
      if (platform !== 'win32') return unsupported('mssql');
      if (!/^[A-Za-z][A-Za-z0-9_]{0,15}$/.test(expected.instance)) throw new Error('SQL Server 인스턴스 이름 오류');
      const result = await powershell(MSSQL_SCRIPT, { CT_INSTANCE: expected.instance, CT_USER: expected.user, CT_PASSWORD: expected.password });
      return interpretMssql(parseJson(result.stdout), expected);
    },
    async checkMysql(options = {}) {
      const expected = { ...COMPETITION.mysql, ...options };
      if (platform !== 'win32') return unsupported('mysql');
      const services = parseJson((await powershell(MYSQL_SERVICE_SCRIPT)).stdout).services || [];
      const raw = { services: Array.isArray(services) ? services : [services] };
      const running = raw.services.find(s => s.state === 'Running') || raw.services[0];
      const mysqld = running && serviceBinary(running.pathName);
      if (mysqld) {
        raw.serverVersion = await new Promise(resolve => exec(mysqld, ['--version'], { windowsHide: true, timeout: 10_000, encoding: 'utf8' },
          (error, stdout) => resolve(error ? null : /Ver\s+([\d.]+)/.exec(String(stdout))?.[1] || null)));
        const client = path.join(path.dirname(mysqld), 'mysql.exe');
        raw.client = require('node:fs').existsSync(client) ? client : null;
      }
      if (running?.state === 'Running') {
        raw.greeting = await greeting(expected.host, expected.port);
        if (raw.client) raw.login = await login(raw.client, expected);
      }
      return interpretMysql(raw, expected);
    }
  };
}

/** mysql.exe next to the running MySQL service's mysqld.exe (null when none is installed). */
async function findMysqlClient(powershell = runPowerShell) {
  const services = parseJson((await powershell(MYSQL_SERVICE_SCRIPT)).stdout).services || [];
  const list = Array.isArray(services) ? services : [services];
  const running = list.find(s => s.state === 'Running') || list[0];
  const mysqld = running && serviceBinary(running.pathName);
  const client = mysqld && path.join(path.dirname(mysqld), 'mysql.exe');
  return client && require('node:fs').existsSync(client) ? client : null;
}

module.exports = { findMysqlClient, runPowerShell, createDbEnvironmentChecker, interpretMssql, interpretMysql, mysqlGreeting, serviceBinary, COMPETITION, MSSQL_SCRIPT };
