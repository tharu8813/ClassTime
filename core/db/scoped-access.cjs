'use strict';
// SQL supplied by students or lesson definitions must not execute as a server administrator.
const { randomBytes } = require('node:crypto');
const { assertProblemDatabase } = require('./provision.cjs');
const { quoteIdent, quoteText } = require('./sql-script.cjs');
const busy = new Set();
const MARKER = 'ClassTime.Scope.v1';
const PRINCIPAL = /^ctdb_[0-9a-f]{24}$/;
function requireOk(result, operation) {
  if (!result?.ok) throw new Error('DB 보안 계정 ' + operation + ' 실패. 관리자 권한 및 DB 설정을 확인하세요.');
  return result;
}
function restrictedFacade(client, engine, database, lifetime = null) {
  const facade = {};
  for (const method of ['execute', 'query', 'console', 'columnNames']) {
    facade[method] = (requestedEngine, options) => {
      if (requestedEngine !== engine || options?.database !== database) throw new Error('다른 DB로의 연결을 차단했습니다.');
      if (lifetime && !lifetime.active) throw new Error('DB 제한 계정 사용이 종료되었습니다.');
      const result = client[method](engine, options);
      if (lifetime && result && typeof result.then === 'function') {
        const pending = Promise.resolve(result);
        lifetime.pending.add(pending);
        pending.then(() => lifetime.pending.delete(pending), () => lifetime.pending.delete(pending));
      }
      return result;
    };
  }
  return Object.freeze(facade);
}
async function runRestricted(client, engine, database, task) {
  const lifetime = { active: true, pending: new Set() };
  try { return await task(restrictedFacade(client, engine, database, lifetime)); }
  finally {
    lifetime.active = false;
    // Never retire a principal while a previously initiated SQL call is still in flight.
    await Promise.allSettled([...lifetime.pending]);
  }
}
async function assertNoMssqlSessions(admin) {
  // sysadmin can see all server sessions, unlike an ordinary login which only sees its own.
  const result = requireOk(await admin.query('mssql', { database: 'master', sql:
    "SELECT IS_SRVROLEMEMBER('sysadmin'), COUNT(*) FROM sys.dm_exec_sessions WHERE session_id <> @@SPID AND (program_name LIKE N'ClassTime.Scoped.%' OR program_name = N'ClassTime.DatabaseAdmin.v1')" }), '남은 연결 확인');
  const row = result.results?.[0]?.rows?.[0];
  if (!row || row.length !== 2 || String(row[0]) !== '1')
    throw new Error('SQL Server의 모든 세션을 확인할 관리자 권한이 필요합니다.');
  if (String(row[1]) !== '0') throw new Error('이전 SQL Server ClassTime 연결이 남아 있습니다. 해당 연결이 종료된 뒤 다시 시도하세요.');
}
function ownedPrincipalPredicate(principal) {
  if (!PRINCIPAL.test(principal)) throw new Error('DB 보안 계정 이름 오류');
  const literal = quoteText('mssql', principal);
  return "p.name = " + literal + " AND p.type = 'S' AND p.authentication_type = 0 AND p.default_schema_name = N'dbo'" +
    " AND ep.class = 4 AND ep.minor_id = 0 AND ep.name = N'" + MARKER + "' AND CONVERT(nvarchar(128), ep.value) = " + literal;
}
const principalJoin = ' FROM sys.database_principals p JOIN sys.extended_properties ep ON ep.class = 4 AND ep.major_id = p.principal_id ';
function dropOwnedPrincipal(principal) {
  return 'IF NOT EXISTS (SELECT 1' + principalJoin + 'WHERE ' + ownedPrincipalPredicate(principal) +
    ") THROW 51000, N'ClassTime principal ownership could not be verified', 1; DROP USER " + quoteIdent('mssql', principal);
}
async function recoverMssqlAccess(admin, database) {
  assertProblemDatabase('mssql', database);
  await assertNoMssqlSessions(admin);
  const marked = requireOk(await admin.query('mssql', { database, maxRows: 1001,
    sql: "SELECT p.name, p.type, p.authentication_type, p.default_schema_name, CONVERT(nvarchar(128),ep.value)" +
      principalJoin + "WHERE ep.minor_id = 0 AND ep.name = N'" + MARKER + "'" }), '잔여 계정 확인');
  const set = marked.results?.[0], rows = set?.rows;
  if (!Array.isArray(rows) || set.truncated || rows.length > 1000) throw new Error('SQL Server 잔여 계정 목록을 확인할 수 없습니다.');
  const principals = new Set();
  for (const row of rows) {
    const [name, type, auth, schema, marker] = row;
    if (row.length !== 5 || typeof name !== 'string' || !PRINCIPAL.test(name) || type !== 'S' || String(auth) !== '0' ||
        schema !== 'dbo' || marker !== name || principals.has(name))
      throw new Error('SQL Server 제한 계정 소유권을 확인할 수 없습니다. 자동 삭제하지 않습니다.');
    principals.add(name);
  }
  if (principals.size) requireOk(await admin.execute('mssql', { database, transaction: true,
    statements: [...principals].map(dropOwnedPrincipal) }), '잔여 계정 정리');
  return principals.size;
}
async function assertMssqlServerPolicy(admin) {
  const config = requireOk(await admin.query('mssql', { database: 'master',
    sql: "SELECT value_in_use FROM sys.configurations WHERE name = 'cross db ownership chaining'" }), '서버 설정 확인');
  if (String(config.results?.[0]?.rows?.[0]?.[0]) !== '0') {
    throw new Error('SQL Server의 DB 간 소유권 체인을 끄고 다시 시도하세요.');
  }
}
async function assertMssqlDatabasePolicy(admin, database) {
  assertProblemDatabase('mssql', database);
  await assertMssqlServerPolicy(admin);
  const flags = requireOk(await admin.query('mssql', { database: 'master',
    sql: 'SELECT is_trustworthy_on, is_db_chaining_on FROM sys.databases WHERE name = ' + quoteText('mssql', database) }), '격리 설정 확인');
  const row = flags.results?.[0]?.rows?.[0];
  if (!row || row.length !== 2 || row.some(v => String(v) !== '0'))
    throw new Error('SQL Server TRUSTWORTHY 또는 DB 간 소유권 체인이 켜져 있거나 확인할 수 없습니다. 제한 계정 실행을 중단합니다.');
}
async function withMssqlAccess(admin, database, open, task) {
  assertProblemDatabase('mssql', database);
  const key = database.toLowerCase();
  if (busy.has(key)) throw new Error('다른 DB 보안 작업이 진행 중입니다.');
  busy.add(key);
  try {
    await assertMssqlDatabasePolicy(admin, database);
    await recoverMssqlAccess(admin, database);
    const principal = 'ctdb_' + randomBytes(12).toString('hex');
    const ident = quoteIdent('mssql', principal);
    // No login, server role, db_owner, or impersonation grant. Objects use dbo schema ownership.
    requireOk(await admin.execute('mssql', { database, statements: [
      'CREATE USER ' + ident + ' WITHOUT LOGIN WITH DEFAULT_SCHEMA = dbo',
      "EXEC sys.sp_addextendedproperty @name=N'" + MARKER + "', @value=" + quoteText('mssql', principal) + ", @level0type=N'USER', @level0name=" + quoteText('mssql', principal),
      'GRANT CREATE TABLE, CREATE VIEW TO ' + ident,
      'GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, ALTER, VIEW DEFINITION ON SCHEMA::dbo TO ' + ident
    ], transaction: true }), '생성');
    try {
      return await runRestricted(open(principal), 'mssql', database, task);
    } finally {
      await assertNoMssqlSessions(admin);
      requireOk(await admin.execute('mssql', { database, statements: [dropOwnedPrincipal(principal)], transaction: true }), '정리');
    }
  } finally { busy.delete(key); }
}
// The real client always installs withDatabaseAccess. In-memory unit test clients have no
// server credentials. Both real engines must establish a scoped principal.
function withDatabaseAccess(client, engine, database, task) {
  return typeof client.withDatabaseAccess === 'function'
    ? client.withDatabaseAccess(engine, database, task) : task(client);
}
module.exports = { withMssqlAccess, withDatabaseAccess, restrictedFacade, runRestricted, assertMssqlServerPolicy, assertMssqlDatabasePolicy, assertNoMssqlSessions, recoverMssqlAccess, MARKER };
