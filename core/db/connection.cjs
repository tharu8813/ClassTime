'use strict';
// Runs SQL on the locally installed SQL Server / MySQL without any npm driver:
//   MSSQL — Windows PowerShell 5.1 + System.Data.SqlClient (present on every Windows 10/11)
//   MySQL — the mysql.exe client shipped next to the MySQL server
// Passwords travel in environment variables only; requests and results in temporary files.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { inheritedEnvironment } = require('../process-environment.cjs');
const { COMPETITION, runPowerShell, findMysqlClient } = require('./env-check.cjs');

const DEFAULT_CONNECTIONS = Object.freeze({
  mssql: { server: `.\\${COMPETITION.mssql.instance}`, user: COMPETITION.mssql.user, password: COMPETITION.mssql.password, integrated: false },
  mysql: { host: COMPETITION.mysql.host, port: COMPETITION.mysql.port, user: COMPETITION.mysql.user, password: COMPETITION.mysql.password }
});

const MSSQL_RUNNER = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Web.Extensions
$ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$ser.MaxJsonLength = [int]::MaxValue
$req = $ser.DeserializeObject([IO.File]::ReadAllText($env:CT_REQUEST, [Text.Encoding]::UTF8))
$inv = [Globalization.CultureInfo]::InvariantCulture
$b = New-Object System.Data.SqlClient.SqlConnectionStringBuilder
$b['Data Source'] = $req['server']
if ($req['integrated']) { $b['Integrated Security'] = $true } else { $b['User ID'] = $req['user']; $b['Password'] = $env:CT_PASSWORD }
$b['Initial Catalog'] = $req['database']; $b['Connect Timeout'] = 10; $b['TrustServerCertificate'] = $true; $b['Pooling'] = $false
$result = @{ ok = $true; results = (New-Object System.Collections.ArrayList); error = $null }
$conn = New-Object System.Data.SqlClient.SqlConnection $b.ConnectionString
$index = -1; $tx = $null
# Console mode (C4): keep the order of result sets, per-statement row counts and PRINT messages, like SSMS.
$console = [bool]$req['console']
$events = New-Object System.Collections.ArrayList
if ($console) { $conn.add_InfoMessage({ param($s, $e) [void]$events.Add(@{ type = 'message'; batch = $index; text = $e.Message }) }) }
$timeout = $(if ($req['timeout']) { [int]$req['timeout'] } else { 120 })
try {
  $conn.Open()
  if ($req['principal']) {
    $principal = [string]$req['principal']
    if ($principal -cnotmatch '^ctdb_[0-9a-f]{24} { $tx = $conn.BeginTransaction() }
  foreach ($sql in $req['batches']) {
    $index++
    $cmd = $conn.CreateCommand(); $cmd.CommandText = $sql; $cmd.CommandTimeout = $timeout
    if ($tx) { $cmd.Transaction = $tx }
    if ($console) { $cmd.add_StatementCompleted({ param($s, $e) [void]$events.Add(@{ type = 'count'; batch = $index; n = $e.RecordCount }) }) }
    if (-not $req['read']) { [void]$cmd.ExecuteNonQuery(); continue }
    $r = $cmd.ExecuteReader()
    try {
      do {
        $columns = New-Object System.Collections.ArrayList; $types = New-Object System.Collections.ArrayList
        for ($c = 0; $c -lt $r.FieldCount; $c++) { [void]$columns.Add($r.GetName($c)); [void]$types.Add($r.GetDataTypeName($c)) }
        $rows = New-Object System.Collections.ArrayList; $truncated = $false
        # Before reading: SQL Server raises StatementCompleted (the row count) as the last row is read.
        if ($console -and $r.FieldCount -gt 0) { [void]$events.Add(@{ type = 'rows'; batch = $index; set = $result.results.Count }) }
        while ($r.Read()) {
          if ($rows.Count -ge $req['maxRows']) { $truncated = $true; break }
          $row = New-Object object[] $r.FieldCount
          for ($c = 0; $c -lt $r.FieldCount; $c++) {
            if ($r.IsDBNull($c)) { $row[$c] = $null; continue }
            $v = $r.GetValue($c); $t = $types[$c]
            if ($v -is [DateTime]) { $row[$c] = if ($t -eq 'date') { $v.ToString('yyyy-MM-dd', $inv) } else { $v.ToString('yyyy-MM-dd HH:mm:ss', $inv) } }
            elseif ($v -is [DateTimeOffset]) { $row[$c] = $v.ToString('yyyy-MM-dd HH:mm:ss zzz', $inv) }
            elseif ($v -is [TimeSpan]) { $row[$c] = $v.ToString('hh\:mm\:ss', $inv) }
            elseif ($v -is [byte[]]) { $row[$c] = '0x' + [BitConverter]::ToString($v).Replace('-', '') }
            elseif ($v -is [bool]) { $row[$c] = if ($v) { '1' } else { '0' } }
            else { $row[$c] = [Convert]::ToString($v, $inv) }
          }
          [void]$rows.Add($row)
        }
        if ($r.FieldCount -gt 0) {
          [void]$result.results.Add(@{ columns = $columns; rows = $rows; truncated = $truncated })
        }
      } while ($r.NextResult())
    } finally { $r.Close() }
  }
  if ($tx) { $tx.Commit() }
} catch {
  $e = $_.Exception
  while ($e.InnerException -and -not ($e -is [System.Data.SqlClient.SqlException])) { $e = $e.InnerException }
  $sqlError = $e -is [System.Data.SqlClient.SqlException]
  $result.ok = $false
  $result.error = @{ index = $index; message = $e.Message; number = $(if ($sqlError) { $e.Number } else { $null }); line = $(if ($sqlError) { $e.LineNumber } else { $null }) }
  try { if ($tx) { $tx.Rollback() } } catch {}
} finally { $conn.Close() }
if ($console) { $result.events = $events }
# ConvertTo-Json -InputObject (not the pipeline) keeps one-element arrays as arrays and accepts PSObject values.
[IO.File]::WriteAllText($env:CT_RESULT, (ConvertTo-Json -InputObject $result -Depth 10 -Compress), (New-Object Text.UTF8Encoding $false))
`;

/** Put a MySQL statement on one line (outside quotes); newlines inside strings become \n escapes. */
function mysqlOneLine(text) {
  let out = '', quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote !== '`') { out += c + (text[i + 1] ?? ''); i++; continue; }
      if (c === quote) { if (text[i + 1] === quote) { out += c + c; i++; continue; } quote = null; out += c; continue; }
      if (c === '\n') { out += quote === '`' ? ' ' : '\\n'; continue; }
      if (c === '\r') { out += quote === '`' ? '' : '\\r'; continue; }
      out += c; continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; out += c; continue; }
    out += c === '\r' || c === '\n' ? ' ' : c;
  }
  return out;
}

const decodeXml = text => text.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()]);
/** Parse `mysql --xml` output into [{ columns, rows }]. NULL is xsi:nil, never the text "NULL". */
function parseMysqlXml(xml, maxRows = Infinity) {
  const results = [];
  for (const set of xml.matchAll(/<resultset\b([^>]*?)(?:\/>|>([\s\S]*?)<\/resultset>)/g)) {
    const columns = [], rows = []; let truncated = false;
    const statement = decodeXml(/statement="([^"]*)"/.exec(set[1])?.[1] ?? '').replace(/\r\n/g, '\n').trim();
    for (const row of (set[2] || '').matchAll(/<row>([\s\S]*?)<\/row>/g)) {
      const values = [];
      for (const field of row[1].matchAll(/<field name="([^"]*)"(\s+xsi:nil="true")?\s*(?:\/>|>([\s\S]*?)<\/field>)/g)) {
        if (!rows.length) columns.push(decodeXml(field[1]));
        // mysql.exe writes stdout in Windows text mode (LF → CRLF); undo exactly that translation.
        values.push(field[2] ? null : decodeXml(field[3] ?? '').replace(/\r\n/g, '\n'));
      }
      if (rows.length >= maxRows) { truncated = true; break; }
      rows.push(values);
    }
    results.push({ columns, rows, truncated, statement });
  }
  return results;
}

function createDbClient({ platform = process.platform, powershell = runPowerShell, locateMysql = findMysqlClient, connections = {}, principal = null } = {}) {
  const conn = engine => ({ ...DEFAULT_CONNECTIONS[engine], ...(connections[engine] || {}) });
  let mysqlClient;

  async function mssql({ database = 'master', batches, transaction = false, read = false, maxRows = 1000, consoleMode = false, timeout = null }) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-sql-'));
    try {
      const c = conn('mssql');
      const request = path.join(dir, 'request.json'), result = path.join(dir, 'result.json');
      await fs.writeFile(request, JSON.stringify({ server: c.server, user: c.user, integrated: !!c.integrated, database, batches, principal, transaction, read: read || consoleMode, maxRows, console: consoleMode, timeout }), 'utf8');
      const run = await powershell(MSSQL_RUNNER, { CT_REQUEST: request, CT_RESULT: result, CT_PASSWORD: c.password || '' }, 180_000);
      let parsed;
      try { parsed = JSON.parse((await fs.readFile(result, 'utf8')).replace(/^﻿/, '')); }
      catch { throw new Error(`SQL Server 실행 결과를 읽지 못했습니다. ${run.stderr.trim().split(/\r?\n/)[0] || ''}`.trim()); }
      return { ok: parsed.ok, results: parsed.results || [], events: parsed.events || [], error: parsed.error || null };
    } finally {
      if (!path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('임시 경로 오류');
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  async function mysql({ database = null, script, xml = false, maxRows = 1000, timeout = 180_000, batch = false, execute = null }) {
    mysqlClient ??= await locateMysql();
    if (!mysqlClient) throw new Error('MySQL 클라이언트(mysql.exe)를 찾지 못했습니다. MySQL Server가 설치되어 있는지 확인하세요.');
    const c = conn('mysql');
    const args = ['--no-defaults', '--binary-mode', '--local-infile=0', '--skip-reconnect', '--protocol=TCP', '-h', c.host, '-P', String(c.port), '-u', c.user, '--default-character-set=utf8mb4', '--connect-timeout=10',
      ...(xml ? ['--xml'] : ['-B']), ...(database ? ["-D", database] : []), ...(execute ? ["--column-type-info", "-e", execute] : [])];
    // MySQL 8.0 reads .mylogin.cnf even with --no-defaults. Use a fresh empty location
    // rather than --no-login-paths (introduced after 8.0).
    const loginDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-mysql-login-'));
    try { return await new Promise((resolve, reject) => {
      const child = spawn(mysqlClient, args, { windowsHide: true, env: { ...inheritedEnvironment(), MYSQL_PWD: c.password || '', MYSQL_TEST_LOGIN_FILE: path.join(loginDir, 'absent.cnf') } });
      const out = [], err = [];
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
      child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => err.push(d));
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        const stdout = Buffer.concat(out).toString('utf8'), stderr = Buffer.concat(err).toString('utf8');
        // Results before a failing statement are kept (the console shows them, like Workbench).
        const results = xml ? parseMysqlXml(stdout, maxRows) : [];
        if (code === 0) return resolve({ ok: true, results, stdout: batch ? stdout : undefined, error: null });
        if (timedOut) return resolve({ ok: false, results, error: { number: null, index: null, scriptLine: null, message: `${Math.round(timeout / 1000)}초 안에 끝나지 않아 중지했습니다.` } });
        const match = /ERROR (\d+) \(\w+\)(?: at line (\d+))?: (.*)/.exec(stderr);
        const line = match?.[2] ? Number(match[2]) : null;
        resolve({ ok: false, results, error: { number: match ? Number(match[1]) : null, index: line ? line - 1 : null, scriptLine: line, message: match ? match[3].trim() : stderr.trim() || `mysql 종료 코드 ${code}` } });
      });
      child.stdin.on('error', () => {});
      child.stdin.end(script, 'utf8');
    }); } finally { await fs.rm(loginDir, { recursive: true, force: true }); }
  }

  const api = {
    connection: conn,
    /**
     * Run statements in order. Returns { ok, error: { index, line, message, number } } where index
     * is the failing statement. MSSQL runs everything in one transaction when asked.
     */
    async execute(engine, { database, statements, transaction = false }) {
      if (platform !== 'win32') throw new Error('DB 연동은 Windows에서만 지원합니다.');
      if (engine === 'mssql') return mssql({ database: database || 'master', batches: statements, transaction });
      if (engine === 'mysql') {
        // One statement per line, so "ERROR … at line N" is statement N.
        const script = statements.map(s => mysqlOneLine(s).trim().replace(/;+\s*$/, '') + ';').join('\n') + '\n';
        return mysql({ database, script });
      }
      throw new Error('지원하지 않는 DB입니다.');
    },
    /** Run read queries; returns { ok, results: [{ columns, rows, truncated }], error }. */
    async query(engine, { database, sql, maxRows = 1000 }) {
      if (platform !== 'win32') throw new Error('DB 연동은 Windows에서만 지원합니다.');
      const statements = Array.isArray(sql) ? sql : [sql];
      if (engine === 'mssql') return mssql({ database: database || 'master', batches: statements, read: true, maxRows });
      if (engine === 'mysql') return mysql({ database, script: statements.map(s => mysqlOneLine(s).trim().replace(/;+\s*$/, '') + ';').join('\n') + '\n', xml: true, maxRows });
      throw new Error('지원하지 않는 DB입니다.');
    },
    /**
     * Query console (C4). MSSQL: GO batches, returns result sets plus ordered events
     * ({ type: rows|count|message, batch }). MySQL: one statement per line, each followed by a
     * ROW_COUNT() marker on the next line, so statement i is script lines 2i+1 / 2i+2.
     */
    async console(engine, { database, batches, statements, maxRows = 1000, timeoutSeconds = 60 }) {
      if (platform !== 'win32') throw new Error('DB 연동은 Windows에서만 지원합니다.');
      if (engine === 'mssql') return mssql({ database, batches, consoleMode: true, maxRows, timeout: timeoutSeconds });
      if (engine === 'mysql') {
        const script = statements.map(s => `${mysqlOneLine(s).trim().replace(/;+\s*$/, '')};\nSELECT ROW_COUNT() AS ${ROWCOUNT_MARKER};`).join('\n') + '\n';
        return mysql({ database, script, xml: true, maxRows, timeout: timeoutSeconds * 1000 });
      }
      throw new Error('지원하지 않는 DB입니다.');
    },
    /** MySQL only: column names of a row-returning statement (mysql --xml omits them for empty results). */
    async columnNames(engine, { database, sql }) {
      if (engine !== 'mysql') return null;
      const ran = await mysql({ database, script: '', execute: mysqlOneLine(sql).trim().replace(/;+\s*$/, ''), batch: true, timeout: 30_000 });
      if (!ran.ok || !ran.stdout) return null;
      const header = ran.stdout.replace(/\r\n/g, '\n').split('\n')[0];
      return header ? header.split('\t') : null;
    }
  };
  if (!principal) {
    api.withDatabaseAccess = (engine, database, task) => {
      if (engine !== 'mssql') throw new Error('이 DB의 제한 계정 실행은 아직 지원하지 않습니다.');
      return require('./scoped-access.cjs').withMssqlAccess(api, database,
        user => createDbClient({ platform, powershell, locateMysql, connections, principal: user }), task);
    };
    api.assertMssqlServerPolicy = () => require('./scoped-access.cjs').assertMssqlServerPolicy(api);
  }
  return api;
}

const ROWCOUNT_MARKER = '__classtime_rowcount__';

module.exports = { createDbClient, DEFAULT_CONNECTIONS, mysqlOneLine, parseMysqlXml, MSSQL_RUNNER, ROWCOUNT_MARKER };
) { throw 'Invalid ClassTime database principal' }
    $scope = $conn.CreateCommand()
    try {
      $scope.CommandText = "EXECUTE AS USER = '$principal' WITH NO REVERT; SELECT USER_NAME()"
      if ([string]($scope.ExecuteScalar()) -cne $principal) { throw 'ClassTime database principal mismatch' }
    } finally { $scope.Dispose() }
  }
  if ($req['transaction']) { $tx = $conn.BeginTransaction() }
  foreach ($sql in $req['batches']) {
    $index++
    $cmd = $conn.CreateCommand(); $cmd.CommandText = $sql; $cmd.CommandTimeout = $timeout
    if ($tx) { $cmd.Transaction = $tx }
    if ($console) { $cmd.add_StatementCompleted({ param($s, $e) [void]$events.Add(@{ type = 'count'; batch = $index; n = $e.RecordCount }) }) }
    if (-not $req['read']) { [void]$cmd.ExecuteNonQuery(); continue }
    $r = $cmd.ExecuteReader()
    try {
      do {
        $columns = New-Object System.Collections.ArrayList; $types = New-Object System.Collections.ArrayList
        for ($c = 0; $c -lt $r.FieldCount; $c++) { [void]$columns.Add($r.GetName($c)); [void]$types.Add($r.GetDataTypeName($c)) }
        $rows = New-Object System.Collections.ArrayList; $truncated = $false
        # Before reading: SQL Server raises StatementCompleted (the row count) as the last row is read.
        if ($console -and $r.FieldCount -gt 0) { [void]$events.Add(@{ type = 'rows'; batch = $index; set = $result.results.Count }) }
        while ($r.Read()) {
          if ($rows.Count -ge $req['maxRows']) { $truncated = $true; break }
          $row = New-Object object[] $r.FieldCount
          for ($c = 0; $c -lt $r.FieldCount; $c++) {
            if ($r.IsDBNull($c)) { $row[$c] = $null; continue }
            $v = $r.GetValue($c); $t = $types[$c]
            if ($v -is [DateTime]) { $row[$c] = if ($t -eq 'date') { $v.ToString('yyyy-MM-dd', $inv) } else { $v.ToString('yyyy-MM-dd HH:mm:ss', $inv) } }
            elseif ($v -is [DateTimeOffset]) { $row[$c] = $v.ToString('yyyy-MM-dd HH:mm:ss zzz', $inv) }
            elseif ($v -is [TimeSpan]) { $row[$c] = $v.ToString('hh\:mm\:ss', $inv) }
            elseif ($v -is [byte[]]) { $row[$c] = '0x' + [BitConverter]::ToString($v).Replace('-', '') }
            elseif ($v -is [bool]) { $row[$c] = if ($v) { '1' } else { '0' } }
            else { $row[$c] = [Convert]::ToString($v, $inv) }
          }
          [void]$rows.Add($row)
        }
        if ($r.FieldCount -gt 0) {
          [void]$result.results.Add(@{ columns = $columns; rows = $rows; truncated = $truncated })
        }
      } while ($r.NextResult())
    } finally { $r.Close() }
  }
  if ($tx) { $tx.Commit() }
} catch {
  $e = $_.Exception
  while ($e.InnerException -and -not ($e -is [System.Data.SqlClient.SqlException])) { $e = $e.InnerException }
  $sqlError = $e -is [System.Data.SqlClient.SqlException]
  $result.ok = $false
  $result.error = @{ index = $index; message = $e.Message; number = $(if ($sqlError) { $e.Number } else { $null }); line = $(if ($sqlError) { $e.LineNumber } else { $null }) }
  try { if ($tx) { $tx.Rollback() } } catch {}
} finally { $conn.Close() }
if ($console) { $result.events = $events }
# ConvertTo-Json -InputObject (not the pipeline) keeps one-element arrays as arrays and accepts PSObject values.
[IO.File]::WriteAllText($env:CT_RESULT, (ConvertTo-Json -InputObject $result -Depth 10 -Compress), (New-Object Text.UTF8Encoding $false))
`;

/** Put a MySQL statement on one line (outside quotes); newlines inside strings become \n escapes. */
function mysqlOneLine(text) {
  let out = '', quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote !== '`') { out += c + (text[i + 1] ?? ''); i++; continue; }
      if (c === quote) { if (text[i + 1] === quote) { out += c + c; i++; continue; } quote = null; out += c; continue; }
      if (c === '\n') { out += quote === '`' ? ' ' : '\\n'; continue; }
      if (c === '\r') { out += quote === '`' ? '' : '\\r'; continue; }
      out += c; continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; out += c; continue; }
    out += c === '\r' || c === '\n' ? ' ' : c;
  }
  return out;
}

const decodeXml = text => text.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()]);
/** Parse `mysql --xml` output into [{ columns, rows }]. NULL is xsi:nil, never the text "NULL". */
function parseMysqlXml(xml, maxRows = Infinity) {
  const results = [];
  for (const set of xml.matchAll(/<resultset\b([^>]*?)(?:\/>|>([\s\S]*?)<\/resultset>)/g)) {
    const columns = [], rows = []; let truncated = false;
    const statement = decodeXml(/statement="([^"]*)"/.exec(set[1])?.[1] ?? '').replace(/\r\n/g, '\n').trim();
    for (const row of (set[2] || '').matchAll(/<row>([\s\S]*?)<\/row>/g)) {
      const values = [];
      for (const field of row[1].matchAll(/<field name="([^"]*)"(\s+xsi:nil="true")?\s*(?:\/>|>([\s\S]*?)<\/field>)/g)) {
        if (!rows.length) columns.push(decodeXml(field[1]));
        // mysql.exe writes stdout in Windows text mode (LF → CRLF); undo exactly that translation.
        values.push(field[2] ? null : decodeXml(field[3] ?? '').replace(/\r\n/g, '\n'));
      }
      if (rows.length >= maxRows) { truncated = true; break; }
      rows.push(values);
    }
    results.push({ columns, rows, truncated, statement });
  }
  return results;
}

function createDbClient({ platform = process.platform, powershell = runPowerShell, locateMysql = findMysqlClient, connections = {} } = {}) {
  const conn = engine => ({ ...DEFAULT_CONNECTIONS[engine], ...(connections[engine] || {}) });
  let mysqlClient;

  async function mssql({ database = 'master', batches, transaction = false, read = false, maxRows = 1000, consoleMode = false, timeout = null }) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-sql-'));
    try {
      const c = conn('mssql');
      const request = path.join(dir, 'request.json'), result = path.join(dir, 'result.json');
      await fs.writeFile(request, JSON.stringify({ server: c.server, user: c.user, integrated: !!c.integrated, database, batches, transaction, read: read || consoleMode, maxRows, console: consoleMode, timeout }), 'utf8');
      const run = await powershell(MSSQL_RUNNER, { CT_REQUEST: request, CT_RESULT: result, CT_PASSWORD: c.password || '' }, 180_000);
      let parsed;
      try { parsed = JSON.parse((await fs.readFile(result, 'utf8')).replace(/^﻿/, '')); }
      catch { throw new Error(`SQL Server 실행 결과를 읽지 못했습니다. ${run.stderr.trim().split(/\r?\n/)[0] || ''}`.trim()); }
      return { ok: parsed.ok, results: parsed.results || [], events: parsed.events || [], error: parsed.error || null };
    } finally {
      if (!path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('임시 경로 오류');
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  async function mysql({ database = null, script, xml = false, maxRows = 1000, timeout = 180_000, batch = false, execute = null }) {
    mysqlClient ??= await locateMysql();
    if (!mysqlClient) throw new Error('MySQL 클라이언트(mysql.exe)를 찾지 못했습니다. MySQL Server가 설치되어 있는지 확인하세요.');
    const c = conn('mysql');
    const args = ['--no-defaults', '--binary-mode', '--local-infile=0', '--skip-reconnect', '--protocol=TCP', '-h', c.host, '-P', String(c.port), '-u', c.user, '--default-character-set=utf8mb4', '--connect-timeout=10',
      ...(xml ? ['--xml'] : ['-B']), ...(database ? ["-D", database] : []), ...(execute ? ["--column-type-info", "-e", execute] : [])];
    return new Promise((resolve, reject) => {
      const child = spawn(mysqlClient, args, { windowsHide: true, env: { ...inheritedEnvironment(), MYSQL_PWD: c.password || '' } });
      const out = [], err = [];
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
      child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => err.push(d));
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        const stdout = Buffer.concat(out).toString('utf8'), stderr = Buffer.concat(err).toString('utf8');
        // Results before a failing statement are kept (the console shows them, like Workbench).
        const results = xml ? parseMysqlXml(stdout, maxRows) : [];
        if (code === 0) return resolve({ ok: true, results, stdout: batch ? stdout : undefined, error: null });
        if (timedOut) return resolve({ ok: false, results, error: { number: null, index: null, scriptLine: null, message: `${Math.round(timeout / 1000)}초 안에 끝나지 않아 중지했습니다.` } });
        const match = /ERROR (\d+) \(\w+\)(?: at line (\d+))?: (.*)/.exec(stderr);
        const line = match?.[2] ? Number(match[2]) : null;
        resolve({ ok: false, results, error: { number: match ? Number(match[1]) : null, index: line ? line - 1 : null, scriptLine: line, message: match ? match[3].trim() : stderr.trim() || `mysql 종료 코드 ${code}` } });
      });
      child.stdin.on('error', () => {});
      child.stdin.end(script, 'utf8');
    });
  }

  return {
    connection: conn,
    /**
     * Run statements in order. Returns { ok, error: { index, line, message, number } } where index
     * is the failing statement. MSSQL runs everything in one transaction when asked.
     */
    async execute(engine, { database, statements, transaction = false }) {
      if (platform !== 'win32') throw new Error('DB 연동은 Windows에서만 지원합니다.');
      if (engine === 'mssql') return mssql({ database: database || 'master', batches: statements, transaction });
      if (engine === 'mysql') {
        // One statement per line, so "ERROR … at line N" is statement N.
        const script = statements.map(s => mysqlOneLine(s).trim().replace(/;+\s*$/, '') + ';').join('\n') + '\n';
        return mysql({ database, script });
      }
      throw new Error('지원하지 않는 DB입니다.');
    },
    /** Run read queries; returns { ok, results: [{ columns, rows, truncated }], error }. */
    async query(engine, { database, sql, maxRows = 1000 }) {
      if (platform !== 'win32') throw new Error('DB 연동은 Windows에서만 지원합니다.');
      const statements = Array.isArray(sql) ? sql : [sql];
      if (engine === 'mssql') return mssql({ database: database || 'master', batches: statements, read: true, maxRows });
      if (engine === 'mysql') return mysql({ database, script: statements.map(s => mysqlOneLine(s).trim().replace(/;+\s*$/, '') + ';').join('\n') + '\n', xml: true, maxRows });
      throw new Error('지원하지 않는 DB입니다.');
    },
    /**
     * Query console (C4). MSSQL: GO batches, returns result sets plus ordered events
     * ({ type: rows|count|message, batch }). MySQL: one statement per line, each followed by a
     * ROW_COUNT() marker on the next line, so statement i is script lines 2i+1 / 2i+2.
     */
    async console(engine, { database, batches, statements, maxRows = 1000, timeoutSeconds = 60 }) {
      if (platform !== 'win32') throw new Error('DB 연동은 Windows에서만 지원합니다.');
      if (engine === 'mssql') return mssql({ database, batches, consoleMode: true, maxRows, timeout: timeoutSeconds });
      if (engine === 'mysql') {
        const script = statements.map(s => `${mysqlOneLine(s).trim().replace(/;+\s*$/, '')};\nSELECT ROW_COUNT() AS ${ROWCOUNT_MARKER};`).join('\n') + '\n';
        return mysql({ database, script, xml: true, maxRows, timeout: timeoutSeconds * 1000 });
      }
      throw new Error('지원하지 않는 DB입니다.');
    },
    /** MySQL only: column names of a row-returning statement (mysql --xml omits them for empty results). */
    async columnNames(engine, { database, sql }) {
      if (engine !== 'mysql') return null;
      const ran = await mysql({ database, script: '', execute: mysqlOneLine(sql).trim().replace(/;+\s*$/, ''), batch: true, timeout: 30_000 });
      if (!ran.ok || !ran.stdout) return null;
      const header = ran.stdout.replace(/\r\n/g, '\n').split('\n')[0];
      return header ? header.split('\t') : null;
    }
  };
}

const ROWCOUNT_MARKER = '__classtime_rowcount__';

module.exports = { createDbClient, DEFAULT_CONNECTIONS, mysqlOneLine, parseMysqlXml, MSSQL_RUNNER, ROWCOUNT_MARKER };
