'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mysqlGradingConfig,supportsMysqlContract,assertDedicatedServer,withOfficialMysql}=require('../core/db/official-mysql.cjs');
const {ROWCOUNT_MARKER}=require('../core/db/connection.cjs');
const env={CLASSTIME_GRADING_MYSQL:'1',CLASSTIME_GRADING_MYSQL_ADMIN_PASSWORD:'separate-lab-password'};
const name='ct_grade_'+'a'.repeat(32);
const password='Ct!9'+'b'.repeat(48);
const user='ctdb_'+'c'.repeat(24);
const structure={engine:'mysql',views:[],tables:[{name:'sample',columns:[{name:'id',family:'int',dataType:'int',sqlType:'int',nullable:false,auto:false,hasDefault:false}],primaryKey:['id'],uniques:[],foreignKeys:[]}]};
const problem={files:[{content:'CLASSTIME_DB_NAME CLASSTIME_DB_USER CLASSTIME_DB_PASSWORD'}],externalIde:{database:{engine:'mysql',name:'original_school_db',schema:'CREATE TABLE sample (id INT PRIMARY KEY)',structure,data:{sample:[['1']]}}}};
const result=rows=>({ok:true,results:[{rows,columns:['id']}]});
const publicDenied={query:async()=>({ok:false,error:{number:1045}})};
function clients({existing=false,publicAllowed=false,failRun=false}={}){
  const events=[],admin={
    withDatabaseOperation:async(engine,task)=>{events.push('lock');try{return await task();}finally{events.push('unlock');}},
    query:async(_engine,{sql})=>{
      if(sql==='SHOW DATABASES')return result([['mysql'],['sys'],['information_schema'],['performance_schema'],...(existing?[['school_private']]:[])]);
      if(sql.includes('local_infile')){assert.match(sql,/@@GLOBAL\.skip_networking/);assert.doesNotMatch(sql,/skip_grant_tables/);return result([['0','0']]);}
      if(sql.includes('SCHEMATA'))return result([]);
      return result([['1']]);
    },
    execute:async(_engine,{database,statements})=>{events.push({database,statements});return {ok:true};},
    withDatabaseAccess:async(_engine,database,task)=>{assert.equal(database,name);return task({
      execute:async(_engine,options)=>{events.push(options);return {ok:true};},
      query:async()=>result([['1']]),
      console:async()=>({ok:true,results:[{columns:['id'],rows:[['1']]},{columns:[ROWCOUNT_MARKER],rows:[['1']]}]})
    });},
    withGradingMysqlAccess:async(database,task)=>{assert.equal(database,name);events.push('credential-open');
      try{if(failRun)throw Error('connection failed');return await task(null,{user,password});}
      finally{events.push('credential-closed');}}
  };
  return {events,admin,makeClient:({connections})=>connections.mysql.password==='1234'?(publicAllowed?{query:async()=>result([['1']])}:publicDenied):admin};
}
test('dedicated MySQL is opt-in and rejects legacy connection code',()=>{
  assert.equal(mysqlGradingConfig({}),null);
  assert.throws(()=>mysqlGradingConfig({...env,CLASSTIME_GRADING_MYSQL_ADMIN_PASSWORD:'1234'}),/공용 암호/);
  assert.equal(mysqlGradingConfig(env).host,'127.0.0.1');
  assert.equal(supportsMysqlContract(problem),true);
  assert.equal(supportsMysqlContract({files:[{content:'root:1234'}]}),false);
});
test('dedicated MySQL preflight never modifies an existing DB or accepts a public administrator password',async()=>{
  for(const options of [{existing:true},{publicAllowed:true}]){
    const {events,makeClient}=clients(options);
    await assert.rejects(withOfficialMysql(problem,()=>{throw Error('must not execute')},{env,makeClient,makeName:()=>name}),/전용 MySQL|전용 실습 서버/);
    assert.deepEqual(events,['lock','unlock']);
  }
  await assert.rejects(assertDedicatedServer({query:async()=>result([['mysql']])},{query:async()=>({ok:false,error:{number:2003}})}),/확인하지 못/);
});
test('dedicated MySQL uses only its scratch name and invalidates credentials before checking and cleanup',async()=>{
  const {events,makeClient}=clients();
  let escaped;
  const graded=await withOfficialMysql(problem,async db=>{
    escaped=db;
    await assert.rejects(db.withRun(()=>{}),/준비되지/);
    assert.equal((await db.reset()).ok,true);
    const ran=await db.withRun(async connection=>{
      assert.deepEqual(connection,{database:name,user,password});
      await assert.rejects(db.reset(),/상태 오류/);
      return {exitCode:0,stdout:'ok '+password,stderr:password};
    });
    assert.equal(ran.stdout,'ok [제한 계정 암호]');
    assert.equal(ran.stderr,'[제한 계정 암호]');
    assert.deepEqual((await db.check('SELECT id FROM sample')).rows,[['1']]);
    return 10;
  },{env,makeClient,makeName:()=>name});
  assert.equal(graded,10);
  assert.ok(events.includes('credential-closed'));
  assert.ok(events.some(e=>e.statements?.some(s=>s.includes('DROP DATABASE')&&s.includes(name))));
  assert.ok(!JSON.stringify(events).includes('original_school_db'));
  assert.equal(events.at(-1),'unlock');
  await assert.rejects(escaped.reset(),/상태 오류/);
});
test('dedicated MySQL cleanup runs after failure',async()=>{
  const {events,makeClient}=clients({failRun:true});
  await assert.rejects(withOfficialMysql(problem,async db=>{await db.reset();await db.withRun(()=>{});},{env,makeClient,makeName:()=>name}),/connection failed/);
  assert.ok(events.some(e=>e.statements?.some(s=>s.includes('DROP DATABASE')&&s.includes(name))));
  assert.equal(events.at(-1),'unlock');
});
// Real integration is only allowed against an explicitly configured empty lab server.
test('real dedicated MySQL scratch DB grants temporary access only to the exercise DB',{skip:process.platform!=='win32'||process.env.CLASSTIME_GRADING_MYSQL!=='1',timeout:240000},async()=>{
  const {createDbClient}=require('../core/db/connection.cjs');
  let old;
  await withOfficialMysql(problem,async db=>{
    assert.equal((await db.reset()).ok,true);
    await db.withRun(async credentials=>{
      old=credentials;
      const scoped=createDbClient({connections:{mysql:{host:'127.0.0.1',port:3306,user:credentials.user,password:credentials.password}}});
      assert.equal((await scoped.execute('mysql',{database:credentials.database,statements:['INSERT INTO sample VALUES (2)']})).ok,true);
      assert.equal((await scoped.query('mysql',{database:credentials.database,sql:'SELECT User FROM mysql.user'})).ok,false);
      return {stdout:'ok',exitCode:0};
    });
    const locked=createDbClient({connections:{mysql:{host:'127.0.0.1',port:3306,user:old.user,password:old.password}}});
    assert.equal((await locked.query('mysql',{sql:'SELECT 1'})).ok,false);
    assert.deepEqual((await db.check('SELECT id FROM sample ORDER BY id')).rows,[['1'],['2']]);
  });
  const admin=createDbClient({connections:{mysql:mysqlGradingConfig()}});
  const left=await admin.query('mysql',{sql:'SHOW DATABASES'});
  assert.ok(!left.results[0].rows.some(row=>row[0]===old.database));
});

test('dedicated MySQL preflight rejects enabled local infile or disabled TCP',async()=>{
  for(const flags of [['1','0'],['0','1'],['0',null]]){
    const admin={query:async(_engine,{sql})=>sql==='SHOW DATABASES'?result([['mysql']]):result([flags])};
    await assert.rejects(assertDedicatedServer(admin,publicDenied),/local_infile/);
  }
});
