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
    if (typeof sql === 'string' && sql.includes('partial_revokes')) { assert.match(sql, /@@GLOBAL\.skip_networking/); assert.doesNotMatch(sql, /skip_grant_tables/); return ok(['0','','0','1']); }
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
test('실제 MySQL: 다른 DB 거부, 밑줄 와일드카드 방지 및 잠긴 DEFINER 뷰 유지', { skip: process.env.CLASSTIME_CI_NO_LOCAL_DB === '1' || process.platform !== 'win32', timeout: 180000 }, async t => {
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

const serverId='12345678-1234-1234-1234-123456789abc';
function fakeLegacy({version='8.0.16',attributes='0',lost=false,collision=false}={}){
  const calls=[],records=new Map();
  let user=null,exists=false,granted=false,locked=true;
  const registry={
    read:async(server,db)=>records.get(server+':'+db)||null,
    record:async(server,db,user)=>{assert.ok(!records.has(server+':'+db));records.set(server+':'+db,{user});},
    remove:async(server,db,user)=>{assert.equal(records.get(server+':'+db).user,user);records.delete(server+':'+db);}
  };
  const admin={
    query:async(_e,{sql})=>{
      if(typeof sql==='string'&&sql.includes('partial_revokes')){assert.match(sql,/@@GLOBAL\.skip_networking/);assert.doesNotMatch(sql,/skip_grant_tables/);return ok(['0','','0','1']);}
      if(typeof sql==='string'&&sql.includes('SELECT VERSION()'))return ok([version,serverId,attributes]);
      if(typeof sql==='string'&&sql.includes('FROM mysql.user')){
        const queried=/User = '([^']+)'/.exec(sql)[1];
        return {ok:true,results:[{rows:exists||collision?[[queried]]:[]}]};
      }
      if(typeof sql==='string'&&sql.includes('FROM mysql.db'))return {ok:true,results:[{rows:lost?[['ctdb_'+'e'.repeat(24),'127.0.0.1']]:granted?[[user,'127.0.0.1']]:[]}]};
      if(typeof sql==='string'&&sql.includes('PROCESSLIST'))return ok(['0']);
      if(Array.isArray(sql))return ok(['0'],['0'],['0'],['0']);
      if(sql.startsWith('SHOW GRANTS')){
        const account=quoteIdent('mysql',user)+'@'+quoteIdent('mysql','127.0.0.1');
        return {ok:true,results:[{rows:[['GRANT USAGE ON *.* TO '+account],['GRANT '+RIGHTS.join(', ')+' ON '+grantDatabase('school_db',false)+'.* TO '+account]]}]};
      }
      throw Error('unexpected '+sql);
    },
    execute:async(_engine,{statements})=>{
      for(const sql of statements){
        calls.push(sql);
        if(sql.startsWith('CREATE USER')){assert.doesNotMatch(sql,/ATTRIBUTE/);user=/'(ctdb_[0-9a-f]{24})'/.exec(sql)[1];exists=true;locked=true;}
        if(sql.startsWith('GRANT SELECT'))granted=true;
        if(sql.endsWith('ACCOUNT UNLOCK'))locked=false;
        if(sql.endsWith('ACCOUNT LOCK'))locked=true;
        if(sql.startsWith('DROP USER')){exists=false;granted=false;}
      }
      return ok();
    }
  };
  return {calls,records,registry,admin,state:()=>({user,exists,granted,locked})};
}
test('MySQL 8.0.16 legacy registry preserves a locked view definer and reuses only its recorded identity',async()=>{
  const f=fakeLegacy(), opts={registry:f.registry};
  const opened=c=>({query:async()=>ok([c.user+'@'+c.host,'NONE'])});
  await withMysqlAccess(f.admin,'school_db',opened,()=>42,opts);
  const first=f.state().user;
  assert.match(first,/^ctdb_[0-9a-f]{24}$/);
  assert.equal(f.state().locked,true);
  assert.equal(f.records.get(serverId+':school_db').user,first);
  await withMysqlAccess(f.admin,'school_db',opened,()=>42,opts);
  assert.equal(f.calls.filter(s=>s.startsWith('CREATE USER')).length,1);
  await prepareMysqlReset(f.admin,'school_db',opts);
  await releaseMysqlAccess(f.admin,'school_db',opts);
  assert.equal(f.records.size,0);
  assert.equal(f.state().exists,false);
});
test('legacy ownership loss, random-name collision and unsupported missing capability do not mutate accounts',async()=>{
  for(const options of [{lost:true},{collision:true},{version:'8.0.36'}]){
    const f=fakeLegacy(options);
    await assert.rejects(withMysqlAccess(f.admin,'school_db',()=>{throw Error('must not open');},()=>{}, {registry:f.registry}),/잔여 권한|외부 MySQL 계정|소유권 기능/);
    assert.deepEqual(f.calls,[]);
  }
});
test('legacy registry persists no password and rejects tampering or duplicate records',async t=>{
  const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
  const {createLegacyRegistry}=require('../core/db/mysql-legacy-registry.cjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ct-legacy-account-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const registry=createLegacyRegistry(root),user='ctdb_'+'a'.repeat(24);
  assert.equal(await registry.read(serverId,'school_db'),null);
  await registry.record(serverId,'school_db',user);
  assert.deepEqual(await createLegacyRegistry(root).read(serverId,'school_db'),{version:1,server:serverId,database:'school_db',user});
  await assert.rejects(registry.record(serverId,'school_db','ctdb_'+'b'.repeat(24)),{code:'EEXIST'});
  assert.equal(await registry.read(serverId,'other_db'),null);
  await assert.rejects(registry.remove(serverId,'school_db','ctdb_'+'b'.repeat(24)),/변경/);
  const [file]=await fs.readdir(root);
  await fs.writeFile(path.join(root,file),JSON.stringify({version:1,server:serverId,database:'other_db',user}));
  await assert.rejects(registry.read(serverId,'school_db'),/소유 기록/);
});

test('MySQL policy rejects disabled TCP networking, mandatory roles and unreadable flags before account mutation', async () => {
  for (const flags of [['0','','1','1'], ['0','required_role','0','1'], ['0','','unknown','1'], ['0','','0','3']]) {
    const admin = fakeAdmin();
    admin.query = async () => ok(flags);
    await assert.rejects(prepareMysqlReset(admin,'school_db',{registry:emptyRegistry}), /권한 설정/);
    assert.deepEqual(admin.calls, []);
  }
  const admin = fakeAdmin();
  admin.query = async () => ({ok:false,error:{number:1193,message:'do not expose raw server error'}});
  await assert.rejects(prepareMysqlReset(admin,'school_db',{registry:emptyRegistry}), error => /1193/.test(error.message) && !error.message.includes('do not expose'));
  assert.deepEqual(admin.calls, []);
});
