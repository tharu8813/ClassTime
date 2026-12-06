'use strict';
// Dedicated SQL Server TCP lab only. No change to instance authentication settings,
// built-in logins, or existing databases; legacy Shared Memory/sa submissions stay pending.
const {randomBytes}=require('node:crypto');
const {createDbClient}=require('./connection.cjs');
const {COMPETITION}=require('./env-check.cjs');
const {quoteIdent,quoteText}=require('./sql-script.cjs');
const {assertMssqlDatabasePolicy,assertMssqlServerPolicy,assertNoMssqlSessions}=require('./scoped-access.cjs');
const {withScratchGrading,supportsMysqlContract}=require('./official-mysql.cjs');
const SYSTEM=new Set(['master','model','msdb','tempdb']);
function mssqlGradingConfig(env=process.env){
  if(env.CLASSTIME_GRADING_MSSQL!=='1')return null;
  const password=env.CLASSTIME_GRADING_MSSQL_ADMIN_PASSWORD;
  if(typeof password!=='string'||password.length<16||password===COMPETITION.mssql.password)
    throw Error('전용 SQL Server 실습 서버의 별도 관리자 암호(16자 이상)를 준비하세요.');
  return {server:'127.0.0.1,1433',user:'sa',password,integrated:false};
}
async function assertDedicatedMssqlServer(admin,publicClient,windowsClient){
  for(const [client,errors] of [[publicClient,[18456]],[windowsClient,[18456,18452]]]){
    const probe=await client.query('mssql',{database:'master',sql:'SELECT 1'});
    if(probe?.ok||!errors.includes(probe?.error?.number))
      throw Error('공용 sa 암호 또는 현재 Windows 계정의 SQL Server 인증이 거부되는지 확인하지 못했습니다. 전용 실습 서버 설정을 확인하세요.');
  }
  const catalog=await admin.query('mssql',{database:'master',sql:'SELECT name FROM sys.databases',maxRows:1000});
  const rows=catalog?.results?.[0]?.rows;
  if(!catalog?.ok||!Array.isArray(rows)||catalog.results[0].truncated||!rows.some(r=>r[0]==='master')||
      rows.some(r=>r.length!==1||!SYSTEM.has(r[0])))
    throw Error('공식 DB 채점은 기존 사용자 DB가 없는 전용 SQL Server에서만 지원합니다.');
  await assertMssqlServerPolicy(admin);
  await assertNoMssqlSessions(admin);
  const policy=await admin.query('mssql',{database:'master',sql:
    "SELECT IS_SRVROLEMEMBER('sysadmin'), (SELECT COUNT(*) FROM sys.configurations WHERE name IN ('xp_cmdshell','Ole Automation Procedures','Ad Hoc Distributed Queries','clr enabled','external scripts enabled') AND value_in_use <> 0), (SELECT COUNT(*) FROM sys.server_principals WHERE name LIKE N'ctdb[_]%')"});
  const flags=policy?.results?.[0]?.rows?.[0];
  if(!policy?.ok||!flags||flags.length!==3||String(flags[0])!=='1'||flags.slice(1).some(v=>String(v)!=='0'))
    throw Error('전용 SQL Server 관리자 권한, 외부 실행 설정 또는 잔여 채점 로그인을 확인하세요.');
}
function requireOk(result,step){
  if(!result?.ok)throw Error('SQL Server 임시 로그인 '+step+' 실패. 전용 서버 설정을 확인하세요.');
  return result;
}
async function withMssqlLogin(admin,database,open,task,{makeUser=()=> 'ctdb_'+randomBytes(12).toString('hex'),makePassword=()=> 'Ct!9'+randomBytes(24).toString('hex')}={}){
  if(!/^ct_grade_[0-9a-f]{32}$/.test(database))throw Error('임시 채점 DB 이름 오류');
  await assertMssqlDatabasePolicy(admin,database);
  const user=makeUser(),password=makePassword();
  if(!/^ctdb_[0-9a-f]{24}$/.test(user)||!/^Ct!9[0-9a-f]{48}$/.test(password))throw Error('임시 로그인 생성 오류');
  const ident=quoteIdent('mssql',user),literal=quoteText('mssql',user);
  const existing=requireOk(await admin.query('mssql',{database:'master',sql:'SELECT name FROM sys.server_principals WHERE name = '+literal}),'중복 확인');
  if(!Array.isArray(existing.results?.[0]?.rows)||existing.results[0].rows.length)throw Error('임시 로그인 이름 충돌');
  let created=false,dbUser=false;
  try{
    requireOk(await admin.execute('mssql',{database:'master',statements:[
      'CREATE LOGIN '+ident+' WITH PASSWORD = '+quoteText('mssql',password)+', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF, DEFAULT_DATABASE = '+quoteIdent('mssql',database)
    ]}),'생성');
    created=true;
    requireOk(await admin.execute('mssql',{database:'master',statements:['DENY VIEW ANY DATABASE TO '+ident]}),'서버 메타데이터 제한');
    requireOk(await admin.execute('mssql',{database,transaction:true,statements:[
      'CREATE USER '+ident+' FOR LOGIN '+ident+' WITH DEFAULT_SCHEMA = dbo',
      'GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::dbo TO '+ident
    ]}),'DB 권한 부여');
    dbUser=true;
    const credentials=Object.freeze({user,password});
    const probe=requireOk(await open(credentials).query('mssql',{database,sql:
      "SELECT ORIGINAL_LOGIN(), USER_NAME(), DB_NAME(), IS_SRVROLEMEMBER('sysadmin'), IS_MEMBER('db_owner'), HAS_PERMS_BY_NAME(NULL,NULL,'CONTROL SERVER'), HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','CONTROL'), HAS_PERMS_BY_NAME('dbo','SCHEMA','SELECT'), HAS_PERMS_BY_NAME('dbo','SCHEMA','INSERT')"}),'실제 로그인 확인');
    const row=probe.results?.[0]?.rows?.[0];
    if(!row||row.length!==9||row[0]!==user||row[1]!==user||row[2]!==database||row.slice(3,7).some(v=>String(v)!=='0')||row.slice(7).some(v=>String(v)!=='1'))
      throw Error('SQL Server 임시 로그인 권한이 예상과 다릅니다.');
    return await task(null,credentials);
  }finally{
    if(created){
      requireOk(await admin.execute('mssql',{database:'master',statements:['ALTER LOGIN '+ident+' DISABLE']}),'비활성화');
      const remaining=requireOk(await admin.query('mssql',{database:'master',sql:'SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE original_login_name = '+literal}),'남은 연결 확인');
      if(String(remaining.results?.[0]?.rows?.[0]?.[0])!=='0')throw Error('임시 SQL Server 연결이 남아 있습니다. 전용 실습 서버의 로그인 및 DB를 보존합니다.');
      if(dbUser)requireOk(await admin.execute('mssql',{database,statements:['DROP USER '+ident]}),'DB 사용자 제거');
      requireOk(await admin.execute('mssql',{database:'master',statements:['DROP LOGIN '+ident]}),'삭제');
    }
  }
}
async function withOfficialMssql(problem,task,{env=process.env,makeClient=createDbClient,makeName}={}){
  const config=mssqlGradingConfig(env),definition=problem?.externalIde?.database;
  if(!config||definition?.engine!=='mssql'||!supportsMysqlContract(problem)||!definition.structure?.tables?.length)
    throw Error('전용 SQL Server 공식 채점 설정 또는 교사 제공 연결 코드가 없습니다.');
  const admin=makeClient({connections:{mssql:config}});
  const publicClient=makeClient({connections:{mssql:{...config,password:COMPETITION.mssql.password}}});
  const windowsClient=makeClient({connections:{mssql:{...config,integrated:true,password:''}}});
  const open=credentials=>makeClient({connections:{mssql:{...config,...credentials}},mssqlGradingScoped:true});
  return withScratchGrading({engine:'mssql',definition,admin,preflight:()=>assertDedicatedMssqlServer(admin,publicClient,windowsClient),
    withAccess:(database,run)=>withMssqlLogin(admin,database,open,run),makeName},task);
}
module.exports={mssqlGradingConfig,assertDedicatedMssqlServer,withMssqlLogin,withOfficialMssql};
