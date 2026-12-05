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

test('실제 SQL Server: 제한 사용자는 다른 DB 조회와 REVERT 불가', { skip: process.platform !== 'win32', timeout: 180000 }, async t => {
  const { randomBytes } = require('node:crypto');
  const { createDbClient } = require('../core/db/connection.cjs');
  const { dropDatabase } = require('../core/db/provision.cjs');
  const admin = createDbClient({ connections: { mssql: { integrated: true } } });
  const probe = await admin.query('mssql', { sql: 'SELECT 1' }).catch(() => ({ ok: false }));
  if (!probe.ok) { t.skip('로컬 SQL Server 또는 관리자 로그인 없음'); return; }
  const db = 'classtime_scope_test_' + randomBytes(8).toString('hex');
  const created = await admin.execute('mssql', { database: 'master', statements: ['CREATE DATABASE [' + db + ']'] });
  assert.equal(created.ok, true, JSON.stringify(created.error));
  t.after(async () => { assert.equal((await dropDatabase(admin, 'mssql', db)).ok, true); });
  let principal;
  await admin.withDatabaseAccess('mssql', db, async scoped => {
    const who = await scoped.query('mssql', { database: db, sql: 'SELECT USER_NAME()' });
    assert.equal(who.ok, true, JSON.stringify(who.error));
    principal = who.results[0].rows[0][0];
    assert.match(principal, /^ctdb_[0-9a-f]{24}$/);
    const built = await scoped.execute('mssql', { database: db, statements: ['CREATE TABLE dbo.sample (id INT)', 'INSERT INTO dbo.sample VALUES (1)'] });
    assert.equal(built.ok, true, JSON.stringify(built.error));
    const own = await scoped.query('mssql', { database: db, sql: 'SELECT id FROM dbo.sample' });
    assert.equal(own.results[0].rows[0][0], '1');
    const cross = await scoped.query('mssql', { database: db, sql: 'SELECT name FROM master.sys.databases' });
    assert.equal(cross.ok, false, 'DB 엔진 자체가 다른 DB를 거부해야 함');
    const revert = await scoped.execute('mssql', { database: db, statements: ['REVERT'] });
    assert.equal(revert.ok, false, '권한 복귀 차단');
  });
  const left = await admin.query('mssql', { database: db, sql: "SELECT COUNT(*) FROM sys.database_principals WHERE name = '" + principal + "'" });
  assert.equal(left.results[0].rows[0][0], '0', '임시 사용자 정리');
});
