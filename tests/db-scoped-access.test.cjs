'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withMssqlAccess } = require('../core/db/scoped-access.cjs');
const { runConsole } = require('../core/db/console.cjs');
const { MSSQL_RUNNER } = require('../core/db/connection.cjs');
const ok = (...rows) => ({ ok: true, results: rows.map(row => ({ rows: [row] })) });
function adminClient(calls, flags = ['0','0']) {
  return {
    query: async (_engine, p) => p.sql.includes('sys.configurations') ? ok(['0']) : ok(flags),
    execute: async (_engine, p) => { calls.push(p); return ok(); }
  };
}
test('MSSQL: 로그인 없는 사용자만 제한 DB에 사용하며 실패해도 제거', async () => {
  const calls = [], admin = adminClient(calls);
  await assert.rejects(withMssqlAccess(admin, 'school', principal => ({
    query: async () => ok([principal])
  }), async scoped => {
    assert.match((await scoped.query('mssql', { database: 'school', sql: 'SELECT 1' })).results[0].rows[0][0], /^ctdb_/);
    assert.throws(() => scoped.query('mssql', { database: 'master' }), /다른 DB/);
    throw Error('query failed');
  }), /query failed/);
  assert.match(calls[0].statements.join(' '), /WITHOUT LOGIN/);
  assert.doesNotMatch(calls[0].statements.join(' '), /db_owner|sysadmin/i);
  assert.match(calls.at(-1).statements[0], /^DROP USER/);
  assert.match(MSSQL_RUNNER, /WITH NO REVERT/);
  assert.match(MSSQL_RUNNER, /SELECT USER_NAME/);
});
test('위험한 SQL Server 설정 또는 권한 설정 실패 시 SQL 실행 안 함', async () => {
  const calls = [];
  await assert.rejects(withMssqlAccess(adminClient(calls, ['1','0']), 'school',
    () => { throw Error('must not open'); }, () => {}), /TRUSTWORTHY/);
  assert.equal(calls.length, 0);
  const bad = { ...adminClient(calls), execute: async () => ({ ok: false }) };
  await assert.rejects(withMssqlAccess(bad, 'school', () => { throw Error('must not open'); }, () => {}), /생성 실패/);
});
test('제한 계정 실패는 관리자 SQL 실행으로 폴백하지 않음', async () => {
  const client = {
    withDatabaseAccess: async () => { throw Error('restricted access failed'); },
    console: async () => { throw Error('admin query must never run'); }
  };
  await assert.rejects(runConsole(client, { engine: 'mssql', database: 'school', script: 'SELECT 1' }), /restricted access failed/);
});
