'use strict';
// The teacher's DDL and seed data are restored into a newly created disposable database.
// Never run the reference application or the grading query here: its connection string may
// target the real competition database. CREATE without DROP ensures a name collision is safe.
const {randomBytes,createHash}=require('node:crypto');
const {checkSchemaScript,checkConsoleScript,quoteIdent}=require('./sql-script.cjs');
const {introspect,insertStatements,dropDatabase}=require('./provision.cjs');
function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(value && typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
const digest=value=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const sortBy=(items,key)=>[...items].sort((a,b)=>{const x=key(a),y=key(b);return x<y?-1:x>y?1:0;});
function structureShape(structure){
  return {engine:structure.engine,views:[...(structure.views||[])].sort(),tables:sortBy((structure.tables||[]).map(table=>({
    name:table.name,columns:table.columns.map(c=>({name:c.name,dataType:c.dataType,family:c.family,sqlType:c.sqlType,nullable:!!c.nullable,auto:!!c.auto,computed:!!c.computed,hasDefault:!!c.hasDefault,length:c.length??null,precision:c.precision??null,scale:c.scale??null,byteLength:!!c.byteLength,unsigned:!!c.unsigned,boolean:!!c.boolean,enumValues:c.enumValues||[]})),
    primaryKey:table.primaryKey||[],uniques:sortBy(table.uniques||[],JSON.stringify),foreignKeys:sortBy((table.foreignKeys||[]).map(({columns,refTable,refColumns})=>({columns,refTable,refColumns})),JSON.stringify)
  })),t=>t.name)};
}
async function validateDatabaseReference(client,definition,{tests=[],signal,readStructure=introspect}={}){
  const engine=definition?.engine;
  if(!['mysql','mssql'].includes(engine))throw Error('지원하지 않는 DB 환경');
  if(!definition.name||!definition.structure?.tables?.length)throw Error('DB 이름과 구조 확인을 먼저 완료하세요.');
  const checked=checkSchemaScript(engine,definition.schema);
  if(checked.errors.length)throw Error('DB 정의 오류: '+checked.errors[0].message);
  for(const test of tests.filter(t=>t.database)){
    const result=checkConsoleScript(engine,test.database.query);
    if(result.errors.length)throw Error('DB 검사 쿼리 형식 오류: '+result.errors[0].message);
  }
  const {validateDatabase,insertionOrder}=await import('./data.mjs');
  const initial=validateDatabase(definition.structure,definition.data||{},engine);
  if(initial.errors.length)throw Error('초기 데이터 오류: '+initial.errors[0].message);
  const checkCancel=()=>{if(signal?.aborted)throw Error('배포 전 DB 검증을 취소했습니다.');};
  checkCancel();
  const name='classtime_grade_'+randomBytes(12).toString('hex');
  const master=engine==='mssql'?'master':null;
  const created=await client.execute(engine,{database:master,statements:[`CREATE DATABASE ${quoteIdent(engine,name)}${engine==='mysql'?' DEFAULT CHARACTER SET utf8mb4':''}`]});
  if(!created.ok)throw Error('임시 검증 DB를 만들지 못했습니다: '+(created.error?.message||''));
  try{
    checkCancel();
    const ddl=await client.execute(engine,{database:name,statements:checked.statements.map(s=>s.text),transaction:engine==='mssql'});
    if(!ddl.ok)throw Error('임시 DB 구조 복원 실패: '+(ddl.error?.message||''));
    const actual=await readStructure(client,engine,name,definition.schema);
    if(digest(structureShape(actual))!==digest(structureShape(definition.structure)))throw Error('실제 DB 구조가 저장된 교사 구조와 다릅니다. 구조 확인을 다시 실행하세요.');
    checkCancel();
    const inserts=insertStatements(engine,actual,initial.data,insertionOrder);
    if(inserts.length){
      const seeded=await client.execute(engine,{database:name,statements:inserts.map(s=>s.text),transaction:engine==='mssql'});
      if(!seeded.ok)throw Error('임시 DB 초기 데이터 복원 실패: '+(seeded.error?.message||''));
    }
    const counts=await client.query(engine,{database:name,sql:actual.tables.map(t=>`SELECT COUNT(*) AS n FROM ${quoteIdent(engine,t.name)}`)});
    if(!counts.ok||counts.results?.length!==actual.tables.length)throw Error('임시 DB 복원 행 수 확인 실패');
    const rowCounts=actual.tables.map((t,i)=>[t.name,Number(counts.results[i]?.rows?.[0]?.[0])]);
    if(rowCounts.some(([table,count])=>!Number.isSafeInteger(count)||count<(initial.data[table]?.length||0)))throw Error('초기 데이터 복원 행 수 불일치');
    checkCancel();
    return {status:'passed',scope:'schema-and-seed',definitionHash:digest({engine,schema:definition.schema,structure:structureShape(actual),data:initial.data}),rowCounts};
  }finally{
    const removed=await dropDatabase(client,engine,name);
    if(!removed?.ok)throw Error('임시 검증 DB 정리 실패: '+name+' (교사 관리자 확인 필요)');
  }
}
async function captureDatabaseEnvironment(client,definition){
  const engine=definition?.engine;
  if(!['mysql','mssql'].includes(engine))throw Error('지원하지 않는 DB 환경');
  const sql=engine==='mysql'
    ? 'SELECT VERSION() AS version, @@global.sql_mode AS sqlMode, @@global.time_zone AS timeZone, @@system_time_zone AS systemTimeZone, @@global.character_set_server AS charset, @@global.collation_server AS collation, @@lower_case_table_names AS lowerCaseTableNames'
    : "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128)) AS version, CAST(SERVERPROPERTY('Collation') AS nvarchar(128)) AS collation, CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS edition, compatibility_level AS compatibilityLevel FROM sys.databases WHERE name = 'model'";
  const result=await client.query(engine,{database:engine==='mssql'?'master':null,sql,maxRows:1});
  const row=result.results?.[0];
  if(!result.ok||!row?.columns?.length||row.rows?.length!==1||row.rows[0].length!==row.columns.length||!row.rows[0][0])throw Error('DB 서버 버전 및 설정 확인 실패');
  const settings=Object.fromEntries(row.columns.map((key,i)=>[key,row.rows[0][i]]));
  return {engine,settings,definitionHash:digest({engine,schema:definition.schema||'',structure:definition.structure||null,data:definition.data||{}})};
}
module.exports={validateDatabaseReference,captureDatabaseEnvironment,structureShape,digest};
