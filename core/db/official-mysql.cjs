'use strict';
// Optional dedicated school lab server. Do not rewrite arbitrary submitted source or
// run it using the competition root credentials. This is limited isolation, not a
// network sandbox; the operator must use a PC without private data or other services.
const {randomBytes}=require('node:crypto');
const {createDbClient}=require('./connection.cjs');
const {databaseExists,provisionDatabase,dropDatabase}=require('./provision.cjs');
const {runConsole}=require('./console.cjs');
const {withDatabaseOperation}=require('./operation-lock.cjs');
const {COMPETITION}=require('./env-check.cjs');
const ENV_KEYS=['CLASSTIME_DB_NAME','CLASSTIME_DB_USER','CLASSTIME_DB_PASSWORD'];
const SYSTEM=new Set(['mysql','sys','information_schema','performance_schema']);
function mysqlGradingConfig(env=process.env){
  if(env.CLASSTIME_GRADING_MYSQL!=='1')return null;
  const password=env.CLASSTIME_GRADING_MYSQL_ADMIN_PASSWORD;
  if(typeof password!=='string'||password.length<16||password===COMPETITION.mysql.password)
    throw Error('전용 MySQL 실습 서버의 별도 관리자 암호(16자 이상)를 준비하세요. 대회 공용 암호는 사용할 수 없습니다.');
  return {host:'127.0.0.1',port:3306,user:'root',password};
}
function supportsMysqlContract(problem){
  const sources=(problem?.files||[]).map(file=>typeof file.content==='string'?file.content:'').join('\n');
  return ENV_KEYS.every(key=>sources.includes(key));
}
async function assertDedicatedServer(admin,publicClient){
  const probe=await publicClient.query('mysql',{sql:'SELECT 1'});
  if(probe?.ok||probe?.error?.number!==1045)
    throw Error('대회 공용 MySQL 관리자 계정이 거부되는지 확인하지 못했습니다. 전용 실습 서버 설정을 확인하세요.');
  const result=await admin.query('mysql',{sql:'SHOW DATABASES',maxRows:1000});
  const set=result?.results?.[0];
  if(!result?.ok||!Array.isArray(set?.rows)||set.truncated||!set.rows.some(row=>row[0]==='mysql')||
      set.rows.some(row=>row.length!==1||!SYSTEM.has(row[0])))
    throw Error('공식 DB 채점은 개인/기존 수업 DB가 없는 전용 MySQL 서버에서만 지원합니다. 기존 DB는 삭제하지 않습니다.');
  // TCP is disabled by MySQL in skip-grant-tables mode; the public-password
  // denial above separately confirms that authentication is enforced.
  const policy=await admin.query('mysql',{sql:'SELECT @@GLOBAL.local_infile, @@GLOBAL.skip_networking'});
  const flags=policy?.results?.[0]?.rows?.[0];
  if(!policy?.ok||!flags||flags.length!==2||flags.some(v=>String(v)!=='0'))
    throw Error('전용 MySQL 서버에서 local_infile을 끄고 인증이 활성화된 TCP 연결을 사용하세요.');
}
async function withOfficialMysql(problem,task,{env=process.env,makeClient=createDbClient,makeName=()=> 'ct_grade_'+randomBytes(16).toString('hex')}={}){
  const config=mysqlGradingConfig(env),definition=problem?.externalIde?.database;
  if(!config||definition?.engine!=='mysql'||!supportsMysqlContract(problem)||!definition.structure?.tables?.length)
    throw Error('전용 MySQL 공식 채점 설정 또는 교사 제공 연결 코드가 없습니다. 기존 제출은 별도 실습 PC에서 검증하세요.');
  const admin=makeClient({connections:{mysql:config}});
  const publicClient=makeClient({connections:{mysql:{...config,password:COMPETITION.mysql.password}}});
  return withScratchGrading({engine:'mysql',definition,admin,preflight:()=>assertDedicatedServer(admin,publicClient),
    withAccess:(database,run)=>admin.withGradingMysqlAccess(database,run),makeName},task);
}
async function withScratchGrading({engine,definition,admin,preflight,withAccess,makeName=()=> 'ct_grade_'+randomBytes(16).toString('hex')},task){
  return withDatabaseOperation(admin,engine,async()=>{
    await preflight();
    const name=makeName();
    if(!/^ct_grade_[0-9a-f]{32}$/.test(name)||await databaseExists(admin,engine,name))
      throw Error('새 임시 채점 DB를 안전하게 할당하지 못했습니다.');
    let owned=false,ready=false,running=false,closed=false,accessUncertain=false;
    const db={
      engine,officialScratch:true,
      async reset(){
        if(closed||running||accessUncertain)throw Error('임시 채점 DB 상태 오류');
        ready=false;
        const replacing=owned;owned=false;
        const result=await provisionDatabase(admin,{...definition,name,replaceExisting:replacing});
        owned=result.ok===true;ready=owned;return result;
      },
      async withRun(run){
        if(closed||!ready||running)throw Error('임시 채점 DB가 준비되지 않았습니다.');
        if(typeof withAccess!=='function')throw Error('제한 계정 실행 경로가 없습니다.');
        running=true;
        try{
          return await withAccess(name,async(_scoped,credentials)=>{
            const result=await run({database:name,user:credentials.user,password:credentials.password});
            // This credential expires at the end of this execution, and should not be
            // stored in gradebook output even when a submission prints it.
            const scrub=value=>typeof value==='string'?value.split(credentials.password).join('[제한 계정 암호]'):value;
            return {...result,stdout:scrub(result.stdout),stderr:scrub(result.stderr),error:scrub(result.error)};
          });
        }catch(error){accessUncertain=true;throw error;}
        finally{running=false;}
      },
      async check(sql){
        if(closed||!ready||running||accessUncertain)throw Error('임시 채점 DB 상태 오류');
        const result=await runConsole(admin,{engine,database:name,script:String(sql??''),maxRows:5000});
        const rows=result.items?.filter(item=>item.type==='rows').pop();
        return result.ok&&rows?{ok:true,columns:rows.columns,rows:rows.rows,truncated:rows.truncated}:
          {ok:false,message:result.error?.message||'임시 DB 검사 쿼리 오류'};
      }
    };
    try{return await task(Object.freeze(db));}
    finally{
      closed=true;
      if(owned){
        // SQL Server DROP DATABASE forcibly disconnects sessions. Do not do that
        // if the temporary login could not be proven disabled and retired.
        if(engine==='mssql'&&accessUncertain)throw Error('임시 SQL Server 로그인 정리를 확인하지 못했습니다. 전용 서버에서 '+name+'을 확인하세요.');
        const result=await dropDatabase(admin,engine,name);
        if(!result.ok)throw Error('임시 채점 DB를 정리하지 못했습니다. 전용 서버에서 '+name+'을 확인하세요.');
      }
    }
  });
}
module.exports={mysqlGradingConfig,supportsMysqlContract,assertDedicatedServer,withOfficialMysql,withScratchGrading};
