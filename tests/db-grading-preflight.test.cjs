'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {validateDatabaseReference,captureDatabaseEnvironment}=require('../core/db/grading-preflight.cjs');
const structure={engine:'mysql',views:[],tables:[{name:'t',columns:[{name:'x',dataType:'int',family:'int',sqlType:'int',nullable:false}],primaryKey:['x'],uniques:[],foreignKeys:[]}]};
const definition={engine:'mysql',name:'real_database',schema:'CREATE TABLE t (x INT PRIMARY KEY)',structure,data:{t:[['1']]}};
function fake({failSeed=false,failCreate=false,failDrop=false}={}){
 const calls=[];
 return {calls,execute:async(engine,req)=>{calls.push(req);const sql=req.statements.join(';');
 if(failCreate&&sql.startsWith('CREATE DATABASE'))return {ok:false,error:{message:'collision'}};
 if(failSeed&&sql.startsWith('INSERT'))return {ok:false,error:{message:'seed'}};
 if(failDrop&&sql.startsWith('DROP DATABASE'))return {ok:false};
 return {ok:true};},query:async(engine,req)=>{calls.push(req);return {ok:true,results:[{columns:['n'],rows:[['1']]}]};}};
}
test('DB 사전 검증은 신규 임시 DB만 만들고 복원 후 삭제한다',async()=>{
 const client=fake();const result=await validateDatabaseReference(client,definition,{readStructure:async()=>structure});
 assert.equal(result.status,'passed');assert.equal(result.scope,'schema-and-seed');assert.deepEqual(result.rowCounts,[['t',1]]);
 const create=client.calls[0].statements[0];assert.match(create,/^CREATE DATABASE `classtime_grade_[a-f0-9]{24}`/);
 const name=create.match(/classtime_grade_[a-f0-9]{24}/)[0];
 assert.match(client.calls.at(-1).statements[0],new RegExp('DROP DATABASE IF EXISTS `'+name+'`'));
 assert.ok(!JSON.stringify(client.calls).includes(definition.name));assert.equal(client.calls.filter(c=>c.database===name).length,3);
});
test('생성 실패는 다른 DB를 삭제하지 않고 복원 실패도 자신의 임시 DB만 정리한다',async()=>{
 const collision=fake({failCreate:true});await assert.rejects(validateDatabaseReference(collision,definition,{readStructure:async()=>structure}),/만들지 못/);assert.equal(collision.calls.length,1);
 const seed=fake({failSeed:true});await assert.rejects(validateDatabaseReference(seed,definition,{readStructure:async()=>structure}),/복원 실패/);assert.match(seed.calls.at(-1).statements[0],/^DROP DATABASE/);
 const drop=fake({failDrop:true});await assert.rejects(validateDatabaseReference(drop,definition,{readStructure:async()=>structure}),/정리 실패/);
 const drift=fake();await assert.rejects(validateDatabaseReference(drift,definition,{readStructure:async()=>({...structure,tables:[]})}),/구조가/);assert.match(drift.calls.at(-1).statements[0],/^DROP DATABASE/);
});
test('DB 환경 증거는 연결 비밀번호나 DB 이름 대신 서버 설정과 정의 해시를 기록한다',async()=>{
 const calls=[],client={query:async(engine,req)=>{calls.push(req);return {ok:true,results:[{columns:['version','collation'],rows:[['8.4','utf8mb4_0900_ai_ci']]}]};}};
 const a=await captureDatabaseEnvironment(client,definition),b=await captureDatabaseEnvironment(client,{...definition,data:{t:[['2']]}});
 assert.notEqual(a.definitionHash,b.definitionHash);assert.equal(a.settings.version,'8.4');assert.ok(!JSON.stringify(a).includes(definition.name));assert.ok(calls.every(c=>c.database===null&&c.sql.startsWith('SELECT')));
});
