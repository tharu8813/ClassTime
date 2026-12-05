'use strict';
// SQL supplied by students or lesson definitions must not execute as a server administrator.
const { randomBytes } = require('node:crypto');
const { assertProblemDatabase } = require('./provision.cjs');
const { quoteIdent, quoteText } = require('./sql-script.cjs');
const busy = new Set();
function requireOk(result, operation) {
  if (!result?.ok) throw new Error('DB 보안 계정 ' + operation + ' 실패. 관리자 권한 및 DB 설정을 확인하세요.');
  return result;
}
function restrictedFacade(client, engine, database) {
  const facade = {};
  for (const method of ['execute', 'query', 'console', 'columnNames']) {
    facade[method] = (requestedEngine, options) => {
      if (requestedEngine !== engine || options?.database !== database) throw new Error('다른 DB로의 연결을 차단했습니다.');
      return client[method](engine, options);
    };
  }
  return Object.freeze(facade);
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
    const principal = 'ctdb_' + randomBytes(12).toString('hex');
    const ident = quoteIdent('mssql', principal);
    // No login, server role, db_owner, or impersonation grant. Objects use dbo schema ownership.
    requireOk(await admin.execute('mssql', { database, statements: [
      'CREATE USER ' + ident + ' WITHOUT LOGIN WITH DEFAULT_SCHEMA = dbo',
      'GRANT CREATE TABLE, CREATE VIEW TO ' + ident,
      'GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, ALTER, VIEW DEFINITION ON SCHEMA::dbo TO ' + ident
    ], transaction: true }), '생성');
    try {
      return await task(restrictedFacade(open(principal), 'mssql', database));
    } finally {
      requireOk(await admin.execute('mssql', { database, statements: ['DROP USER ' + ident] }), '정리');
    }
  } finally { busy.delete(key); }
}
// The real client always installs withDatabaseAccess. In-memory unit test clients have no
// server credentials. MySQL is intentionally not switched to a new privilege policy yet.
function withDatabaseAccess(client, engine, database, task) {
  return engine === 'mssql' && typeof client.withDatabaseAccess === 'function'
    ? client.withDatabaseAccess(engine, database, task) : task(client);
}
module.exports = { withMssqlAccess, withDatabaseAccess, restrictedFacade, assertMssqlServerPolicy, assertMssqlDatabasePolicy };
