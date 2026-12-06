'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withMssqlAccess, recoverMssqlAccess, runRestricted, MARKER } = require('../core/db/scoped-access.cjs');
const { runConsole } = require('../core/db/console.cjs');
const { MSSQL_RUNNER } = require('../core/db/connection.cjs');
const ok = (...rows) => ({ ok: true, results: rows.map(row => ({ rows: [row] })) });
function adminClient(calls, flags = ['0','0'], { sessions = ['1','0'], marked = [] } = {}) {
  return {
    query: async (_engine, p) => p.sql.includes('sys.configurations') ? ok(['0']) : p.sql.includes('dm_exec_sessions') ? ok(sessions) : p.sql.includes('extended_properties') ? {ok:true,results:[{rows:marked}]} : ok(flags),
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
  assert.match(calls.at(-1).statements[0], /DROP USER \[ctdb_/);
  assert.match(calls[0].statements.join(' '), /sp_addextendedproperty/);
  assert.match(calls.at(-1).statements[0], /ClassTime\.Scope\.v1/);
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

test('실제 SQL Server: 제한 사용자는 다른 DB 데이터 조회와 REVERT 불가', { skip: process.env.CLASSTIME_CI_NO_LOCAL_DB === '1' || process.platform !== 'win32', timeout: 180000 }, async t => {
  const { randomBytes } = require('node:crypto');
  const { createDbClient } = require('../core/db/connection.cjs');
  const { dropDatabase } = require('../core/db/provision.cjs');
  const admin = createDbClient({ connections: { mssql: { integrated: true } } });
  const probe = await admin.query('mssql', { sql: 'SELECT 1' }).catch(() => ({ ok: false }));
  if (!probe.ok) { t.skip('로컬 SQL Server 또는 관리자 로그인 없음'); return; }
  const db = 'classtime_scope_test_' + randomBytes(8).toString('hex');
  const other = 'classtime_scope_other_' + randomBytes(8).toString('hex');
  const created = await admin.execute('mssql', { database: 'master', statements: ['CREATE DATABASE [' + db + ']', 'CREATE DATABASE [' + other + ']'] });
  assert.equal(created.ok, true, JSON.stringify(created.error));
  t.after(async () => {
    assert.equal((await dropDatabase(admin, 'mssql', db)).ok, true);
    assert.equal((await dropDatabase(admin, 'mssql', other)).ok, true);
  });
  const plantedOther = await admin.execute('mssql', { database: other, statements: [
    'CREATE TABLE dbo.secret (v NVARCHAR(20))',
    "INSERT INTO dbo.secret VALUES (N'top-secret')"
  ] });
  assert.equal(plantedOther.ok, true, JSON.stringify(plantedOther.error));
  const abandoned = 'ctdb_' + randomBytes(12).toString('hex');
  const foreign = 'ctdb_' + randomBytes(12).toString('hex');
  const planted = await admin.execute('mssql', { database: db, transaction: true, statements: [
    'CREATE USER [' + abandoned + '] WITHOUT LOGIN WITH DEFAULT_SCHEMA = dbo',
    "EXEC sys.sp_addextendedproperty @name=N'" + MARKER + "', @value=N'" + abandoned + "', @level0type=N'USER', @level0name=N'" + abandoned + "'",
    'CREATE USER [' + foreign + '] WITHOUT LOGIN WITH DEFAULT_SCHEMA = dbo'
  ] });
  assert.equal(planted.ok,true,JSON.stringify(planted.error));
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
    const cross = await scoped.query('mssql', { database: db, sql: 'SELECT v FROM [' + other + '].dbo.secret' });
    assert.equal(cross.ok, false, 'DB 엔진 자체가 다른 DB의 데이터를 거부해야 함');
    // master.sys.databases is public catalogue metadata (VIEW ANY DATABASE is granted to public
    // by default); it does not grant data access. The security boundary is table access above.
    const role = await scoped.query('mssql', { database: db, sql: "SELECT IS_SRVROLEMEMBER('sysadmin')" });
    assert.equal(role.results[0].rows[0][0], '0', '제한 계정이 서버 관리자 역할을 받으면 안 됨');
    const revert = await scoped.execute('mssql', { database: db, statements: ['REVERT'] });
    assert.equal(revert.ok, false, '권한 복귀 차단');
  });
  const left = await admin.query('mssql', { database: db, sql: "SELECT COUNT(*) FROM sys.database_principals WHERE name = '" + principal + "'" });
  assert.equal(left.results[0].rows[0][0], '0', '임시 사용자 정리');
  const recovered = await admin.query('mssql', {database:db,sql:"SELECT name FROM sys.database_principals WHERE name IN (N'"+abandoned+"',N'"+foreign+"')"});
  assert.equal(recovered.ok,true,JSON.stringify(recovered.error));
  assert.deepEqual(recovered.results[0].rows,[[foreign]],'표시된 계정만 복구하고 외부 계정은 유지');
});

test('MSSQL recovery removes only marked loginless principals, transactionally',async()=>{
  const name='ctdb_'+ 'a'.repeat(24), calls=[];
  const admin=adminClient(calls,['0','0'],{marked:[[name,'S','0','dbo',name]]});
  assert.equal(await recoverMssqlAccess(admin,'school'),1);
  assert.equal(calls.length,1);
  assert.equal(calls[0].transaction,true);
  assert.match(calls[0].statements[0],/authentication_type = 0/);
  assert.match(calls[0].statements[0],new RegExp('DROP USER \\['+name+'\\]'));
  assert.match(calls[0].statements[0],/ClassTime\.Scope\.v1/);
  for(const options of [{sessions:['1','1']},{sessions:['0','0']},{marked:[[name,'S','1','dbo',name]]},{marked:[[name,'S','0','dbo','wrong']]}]){
    const failed=[];
    await assert.rejects(recoverMssqlAccess(adminClient(failed,['0','0'],options),'school'),/남아 있습니다|관리자 권한|소유권/);
    assert.equal(failed.length,0);
  }
});
test('scoped DB facade expires and drains outstanding operations before cleanup',async()=>{
  let escaped,finish,start;
  const started=new Promise(resolve=>{start=resolve});
  const pending=new Promise(resolve=>{finish=resolve});
  let complete=false;
  const ran=runRestricted({query:()=>pending},'mysql','school',scoped=>{
    escaped=scoped;scoped.query('mysql',{database:'school'});start();return 42;
  }).then(value=>{complete=true;return value});
  await started;await new Promise(resolve=>setImmediate(resolve));
  assert.equal(complete,false);
  assert.throws(()=>escaped.query('mysql',{database:'school'}),/종료되었습니다/);
  finish({ok:true});
  assert.equal(await ran,42);
});
