'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withMysqlAccess, prepareMysqlReset, releaseMysqlAccess, identity, grantDatabase, RIGHTS } = require('../core/db/mysql-scoped.cjs');
const { quoteIdent } = require('../core/db/sql-script.cjs');
const emptyRegistry={read:async()=>null};
const ok = (...rows) => ({ ok: true, results: rows.map(row => ({ rows: [row] })) });
function fakeAdmin({ foreign = false, unsafe = false, extraGrant = false, active = false, managed = false } = {}) {
  const calls = [], id = identity('school_db');
  const account = quoteIdent('mysql', id.user) + '@' + quoteIdent('mysql', '127.0.0.1');
  return { calls, id, query: async (_e, { sql }) => {
    if (typeof sql === 'string' && sql.includes('partial_revokes')) return ok(['0','','0','1']);
    if (typeof sql === 'string' && sql.includes('SELECT VERSION()')) return ok(['8.0.36','12345678-1234-1234-1234-123456789abc','1']);
    if (typeof sql === 'string' && sql.includes('USER_ATTRIBUTES')) return foreign ? ok(['{}']) : managed ? ok([JSON.stringify({classtimeScope:id.marker})]) : { ok: true, results: [{ rows: [] }] };
    if (typeof sql === 'string' && sql.includes('PROCESSLIST')) return ok([active ? '1' : '0']);
    if (Array.isArray(sql)) return ok([unsafe ? '1' : '0'], ['0'], ['0'], ['0']);
    if (sql.startsWith('SHOW GRANTS')) return { ok: true, results: [{ rows: [
      ['GRANT USAGE ON *.* TO ' + account],
      ['GRANT ' + RIGHTS.join(', ') + ' ON ' + grantDatabase('school_db', false) + '.* TO ' + account],
      ...(extraGrant ? [['GRANT FILE ON *.* TO ' + account]] : [])
    ] }] };
    throw Error('Unexpected query');
  }, execute: async (_e,p) => { calls.push(...p.statements); return ok(); } };
}
test('MySQL: exact DB scope, random login, password rotation and lock even after task failure', async () => {
  const admin = fakeAdmin();
  let credential;
  await assert.rejects(withMysqlAccess(admin, 'school_db', c => { credential = c; return {
    query: async () => ok([c.user + '@' + c.host, 'NONE'])
  }; }, async scoped => {
    assert.throws(() => scoped.query('mysql', { database: 'schoolXdb' }), /다른 DB/);
    throw Error('test query failure');
  }, {registry:emptyRegistry}), /test query failure/);
  assert.match(credential.user, /^ctdb_[0-9a-f]{24}$/);
  assert.ok(admin.calls.some(s => s.startsWith('GRANT SELECT') && s.includes('school\\_db')));
  assert.match(admin.calls.at(-1), /ACCOUNT LOCK$/);
  assert.ok(!admin.calls.at(-1).includes(credential.password));
});
test('MySQL: 외부 계정, 위험한 저장 개체, 추가 권한, 남은 연결은 실행하지 않음', async () => {
  for (const option of ['foreign','unsafe','extraGrant','active']) {
    const admin = fakeAdmin({ [option]: true });
    await assert.rejects(withMysqlAccess(admin, 'school_db', () => { throw Error('must not open'); }, () => {},{registry:emptyRegistry}), /외부 MySQL 계정|저장 프로그램|예상 밖|이전 MySQL/);
    assert.equal(admin.calls.some(s => s.endsWith('ACCOUNT UNLOCK')), false);
    if (option === 'foreign') assert.equal(admin.calls.length, 0);
    else assert.match(admin.calls.at(-1), /ACCOUNT LOCK$/);
  }
});
test('실제 MySQL: 다른 DB 거부, 밑줄 와일드카드 방지 및 잠긴 DEFINER 뷰 유지', { skip: process.platform !== 'win32', timeout: 180000 }, async t => {
  const { randomBytes } = require('node:crypto');
  const { createDbClient } = require('../core/db/connection.cjs');
  const { dropDatabase } = require('../core/db/provision.cjs');
  const admin = createDbClient();
  const probe = await admin.query('mysql', { sql: 'SELECT 1' }).catch(() => ({ ok: false }));
  if (!probe.ok) { t.skip('로컬 MySQL 또는 관리자 로그인 없음'); return; }
  const suffix = randomBytes(6).toString('hex'), db = 'ct_scope_' + suffix, other = 'ctXscopeX' + suffix;
  for (const name of [db,other]) {
    assert.equal((await admin.execute('mysql', { statements: ['CREATE DATABASE ' + quoteIdent('mysql', name)] })).ok, true);
    t.after(async () => { assert.equal((await dropDatabase(admin,'mysql',name)).ok,true); });
  }
  assert.equal((await admin.execute('mysql', { database: other, statements: ['CREATE TABLE private_sample (id INT)', 'INSERT INTO private_sample VALUES (1)'] })).ok,true);
  let actualUser;
  await admin.withDatabaseAccess('mysql',db, async scoped => {
    const who=await scoped.query('mysql',{database:db,sql:'SELECT CURRENT_USER()'});actualUser=who.results[0].rows[0][0].split('@')[0];
    const built = await scoped.execute('mysql', { database: db, statements: ['CREATE TABLE sample (id INT)', 'INSERT INTO sample VALUES (1)', 'CREATE VIEW sample_view AS SELECT id FROM sample'] });
    assert.equal(built.ok,true,JSON.stringify(built.error));
    const cross = await scoped.query('mysql', { database: db, sql: 'SELECT id FROM ' + quoteIdent('mysql', other) + '.private_sample' });
    assert.equal(cross.ok,false,'서버가 범위 밖 DB를 거부해야 함');
  });
  const locked = await admin.query('mysql', { sql: "SELECT account_locked FROM mysql.user WHERE User = '" + actualUser + "' AND Host = '127.0.0.1'" });
  assert.equal(locked.results[0].rows[0][0],'Y');
  await admin.withDatabaseAccess('mysql',db,async scoped => {
    const got = await scoped.query('mysql', { database: db, sql: 'SELECT id FROM sample_view' });
    assert.equal(got.ok,true,JSON.stringify(got.error)); assert.equal(got.results[0].rows[0][0],'1');
  });
});

test('MySQL crash recovery locks the managed account before destructive reset and rejects active sessions',async()=>{
  const active=fakeAdmin({managed:true,active:true});
  await assert.rejects(prepareMysqlReset(active,'school_db',{registry:emptyRegistry}),/이전 MySQL/);
  await assert.rejects(releaseMysqlAccess(active,'school_db',{registry:emptyRegistry}),/이전 MySQL/);
  assert.ok(active.calls.every(sql=>sql.endsWith('ACCOUNT LOCK')));
  const foreign=fakeAdmin({foreign:true});
  await assert.rejects(prepareMysqlReset(foreign,'school_db',{registry:emptyRegistry}),/외부 MySQL 계정/);
  assert.equal(foreign.calls.length,0);
  const owned=fakeAdmin({managed:true});
  await prepareMysqlReset(owned,'school_db',{registry:emptyRegistry});
  await releaseMysqlAccess(owned,'school_db',{registry:emptyRegistry});
  assert.match(owned.calls.at(-1),/^DROP USER/);
});
