'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mssqlGradingConfig,assertDedicatedMssqlServer,withMssqlLogin,withOfficialMssql}=require('../core/db/official-mssql.cjs');
const {withScratchGrading}=require('../core/db/official-mysql.cjs');
const env={CLASSTIME_GRADING_MSSQL:'1',CLASSTIME_GRADING_MSSQL_ADMIN_PASSWORD:'Separate-Grade-Password-99'};
const name='ct_grade_'+'a'.repeat(32),user='ctdb_'+'b'.repeat(24),password='Ct!9'+'c'.repeat(48);
const ok=rows=>({ok:true,results:[{rows,columns:[]}]});
const rejected={query:async()=>({ok:false,error:{number:18456}})};
function adminMock({existing=false,unsafe=false,active=false,collision=false,failDeny=false}={}){
  const calls=[];
  const admin={
    query:async(_engine,{sql})=>{
      if(sql.includes('SELECT name FROM sys.databases'))return ok([['master'],['model'],['msdb'],['tempdb'],...(existing?[['private']]:[])]);
      if(sql.includes('xp_cmdshell'))return ok([['1',unsafe?'1':'0','0']]);
      if(sql.includes('cross db ownership chaining'))return ok([['0']]);
      if(sql.includes('is_trustworthy_on'))return ok([['0','0']]);
      if(sql.includes('original_login_name'))return ok([[active?'1':'0']]);
      if(sql.includes('dm_exec_sessions'))return ok([['1','0']]);
      if(sql.includes('sys.server_principals'))return ok(collision?[[user]]:[]);
      if(sql.includes('DB_ID')||sql.includes('sys.databases WHERE name'))return ok([]);
      return ok([['1']]);
    },
    execute:async(_engine,options)=>{calls.push(options);
      if(failDeny&&options.statements[0].startsWith('DENY VIEW'))return {ok:false};
      return {ok:true};
    }
  };
  return {admin,calls};
}
test('SQL Server dedicated grading is opt-in, never accepts the competition password',()=>{
  assert.equal(mssqlGradingConfig({}),null);
  assert.throws(()=>mssqlGradingConfig({...env,CLASSTIME_GRADING_MSSQL_ADMIN_PASSWORD:'1234'}),/관리자 암호/);
  assert.deepEqual(mssqlGradingConfig(env),{server:'127.0.0.1,1433',user:'sa',password:env.CLASSTIME_GRADING_MSSQL_ADMIN_PASSWORD,integrated:false});
});
test('SQL Server preflight rejects usable public/Windows logins and non-empty/unsafe servers',async()=>{
  const allowed={query:async()=>ok([['1']])};
  for(const [options,a,b] of [[{},allowed,rejected],[{},rejected,allowed],[{existing:true},rejected,rejected],[{unsafe:true},rejected,rejected]]){
    const {admin,calls}=adminMock(options);
    await assert.rejects(assertDedicatedMssqlServer(admin,a,b),/전용/);
    assert.deepEqual(calls,[]);
  }
  await assertDedicatedMssqlServer(adminMock().admin,rejected,rejected);
});
const open=()=>({query:async()=>ok([[user,user,name,'0','0','0','0','1','1']])});
const generated={makeUser:()=>user,makePassword:()=>password};
test('temporary SQL Server login receives DML only, is disabled before deletion and never deletes a name collision',async()=>{
  const {admin,calls}=adminMock();
  const answer=await withMssqlLogin(admin,name,open,async(_client,credentials)=>{
    assert.deepEqual(credentials,{user,password});
    return 42;
  },generated);
  assert.equal(answer,42);
  const statements=calls.flatMap(c=>c.statements);
  assert.match(statements[0],/^CREATE LOGIN/);
  assert.ok(statements.some(s=>s==='GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::dbo TO ['+user+']'));
  assert.ok(!statements.some(s=>/ADD MEMBER|GRANT CONTROL|ALTER SERVER ROLE/.test(s)));
  assert.deepEqual(statements.slice(-3),['ALTER LOGIN ['+user+'] DISABLE','DROP USER ['+user+']','DROP LOGIN ['+user+']']);
  const collision=adminMock({collision:true});
  await assert.rejects(withMssqlLogin(collision.admin,name,open,()=>{},generated),/충돌/);
  assert.deepEqual(collision.calls,[]);
});
test('temporary SQL login is retired on setup failure, but active sessions prevent destructive cleanup',async()=>{
  const denied=adminMock({failDeny:true});
  await assert.rejects(withMssqlLogin(denied.admin,name,open,()=>{},generated),/메타데이터 제한/);
  assert.ok(denied.calls.some(c=>c.statements[0]==='DROP LOGIN ['+user+']'));
  const active=adminMock({active:true});
  await assert.rejects(withMssqlLogin(active.admin,name,open,()=>42,generated),/연결이 남아/);
  assert.equal(active.calls.at(-1).statements[0],'ALTER LOGIN ['+user+'] DISABLE');
  const privileged=adminMock();
  await assert.rejects(withMssqlLogin(privileged.admin,name,()=>({query:async()=>ok([[user,user,name,'1','0','1','0','1','1']])}),()=>{throw Error('must not execute');},generated),/권한이 예상/);
});
test('real dedicated SQL Server grants DML without server privileges and retires the login', {skip:process.platform!=='win32'||process.env.CLASSTIME_GRADING_MSSQL!=='1',timeout:240000},async()=>{
  const {createDbClient}=require('../core/db/connection.cjs');
  const config=mssqlGradingConfig();
  const structure={engine:'mssql',views:[],tables:[{name:'sample',columns:[{name:'id',family:'int',dataType:'int',sqlType:'int',nullable:false,auto:false,hasDefault:false}],primaryKey:['id'],uniques:[],foreignKeys:[]}]};
  const problem={files:[{content:'CLASSTIME_DB_NAME CLASSTIME_DB_USER CLASSTIME_DB_PASSWORD'}],externalIde:{database:{engine:'mssql',name:'original_school_db',schema:'CREATE TABLE sample (id INT PRIMARY KEY)',structure,data:{sample:[['1']]}}}};
  let old;
  await withOfficialMssql(problem,async db=>{
    const reset=await db.reset();assert.equal(reset.ok,true,JSON.stringify(reset));
    await db.withRun(async credentials=>{
      old=credentials;
      const scoped=createDbClient({connections:{mssql:{...config,user:credentials.user,password:credentials.password}},mssqlGradingScoped:true});
      assert.equal((await scoped.execute('mssql',{database:credentials.database,statements:['INSERT INTO sample VALUES (2)']})).ok,true);
      assert.equal((await scoped.execute('mssql',{database:credentials.database,statements:['CREATE TABLE forbidden (id INT)']})).ok,false);
      return {exitCode:0,stdout:'ok'};
    });
    const expired=createDbClient({connections:{mssql:{...config,user:old.user,password:old.password}},mssqlGradingScoped:true});
    assert.equal((await expired.query('mssql',{database:old.database,sql:'SELECT 1'})).ok,false);
    assert.deepEqual((await db.check('SELECT id FROM sample ORDER BY id')).rows,[['1'],['2']]);
  });
  const admin=createDbClient({connections:{mssql:config}});
  assert.deepEqual((await admin.query('mssql',{database:'master',sql:"SELECT name FROM sys.server_principals WHERE name = N'"+old.user+"'"})).results[0].rows,[]);
  assert.deepEqual((await admin.query('mssql',{database:'master',sql:"SELECT name FROM sys.databases WHERE name = N'"+old.database+"'"})).results[0].rows,[]);
});
