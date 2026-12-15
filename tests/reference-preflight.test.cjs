'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { referencePlan, validateReferences, runWithBudget } = require('../core/reference-preflight.cjs');
function fixture() {
  const w=createWorkspace();
  w.lessons=[{id:'l',title:'수업',settings:{},problems:[{id:'p',title:'문제',description:'',type:'console',points:10,files:[{id:'f',path:'Main.java',content:'starter',readOnly:false}],referenceCode:{f:'teacher'},assessmentMode:'assignment',
    tests:[{id:'t',type:'console',weight:1,required:true,input:'',expectedOutput:'answer'},{id:'hidden',type:'console',weight:1,required:true,officialOnly:true,input:'',expectedOutput:'secret'}]}]}];
  return normalizeWorkspace(w);
}
const result=(tests,changed=false)=>({passed:true,available:true,score:10,runtime:{language:'java',version:'21'},details:tests.map(t=>({id:t.id,passed:true,stdout:changed?'different':t.expectedOutput,exitCode:0,stage:'run'}))});
test('배포 전 교사 원본·비공개 테스트를 두 번 검증하고 시작 코드를 변경하지 않는다',async()=>{
  const w=fixture(),calls=[];
  const report=await validateReferences(w,{run:async({problem,files})=>{calls.push(files[0].content);assert.equal(problem.tests[1].officialOnly,true);return result(problem.tests);}});
  assert.deepEqual(calls,['teacher','teacher']);assert.equal(w.lessons[0].problems[0].files[0].content,'starter');
  assert.equal(report.issues.length,0);assert.equal(report.results[0].runs,2);
});
test('반복 결과 불일치·필수 테스트 실패·실행 환경 장애를 배포 차단 이슈로 분류한다',async()=>{
  const w=fixture();let n=0;
  const drift=await validateReferences(w,{run:async({problem})=>result(problem.tests,++n===2)});
  assert.match(drift.issues[0].message,/비결정적/);
  const failed=await validateReferences(w,{run:async({problem})=>({...result(problem.tests),passed:false})});
  assert.match(failed.issues[0].message,/통과 기준/);
  const broken=await validateReferences(w,{run:async()=>({available:false,infrastructure:true})});
  assert.match(broken.issues[0].message,/환경/);
});
test('필수 테스트 실패 이슈는 통과하지 못한 테스트 번호와 빈 예상 출력을 알려 준다',async()=>{
  const w=fixture();w.lessons[0].problems[0].tests[1].expectedOutput='';
  const report=await validateReferences(w,{run:async({problem})=>{const r=result(problem.tests);r.details[1].passed=false;r.passed=false;return r;}});
  assert.match(report.issues[0].message,/통과하지 못한 테스트: 2번\(예상 출력이 비어 있음\)$/);
});
test('완성 코드가 없는 기존 문제는 제외하고 외부 IDE는 반복 검증한다',async()=>{
  const w=fixture(),p=w.lessons[0].problems[0];delete p.referenceCode;
  assert.equal(referencePlan(w).skipped[0].reason,'교사 완성 코드 없음');
  p.referenceCode={f:'teacher'};p.externalIde={enabled:true};
  let runs=0;
  const r=await validateReferences(w,{run:async({external,problem})=>{assert.equal(external,true);runs++;return result(problem.tests);}});
  assert.equal(r.results[0].status,'passed');assert.equal(runs,2);assert.equal(r.skipped.length,0);
});

test('DB 문제는 별도 임시 복원 경로를 사용하고 완성 코드 자동 실행을 하지 않는다',async()=>{
  const w=fixture(),p=w.lessons[0].problems[0];p.externalIde={enabled:true,database:{engine:'mysql',name:'real'}};
  let checks=0;
  const report=await validateReferences(w,{run:async()=>assert.fail('실제 DB 연결 코드 실행 금지'),validateDatabase:async(def,options)=>{
    checks++;assert.equal(def.name,'real');assert.equal(options.tests.length,2);
    return {status:'passed',scope:'schema-and-seed'};
  }});
  assert.equal(checks,1);assert.equal(report.databases[0].status,'passed');assert.equal(report.results.length,0);assert.match(report.skipped[0].reason,/별도 교사 확인/);
  const failed=await validateReferences(w,{validateDatabase:async()=>{throw Error('seed failed');}});
  assert.match(failed.issues[0].message,/seed failed/);
});

test('멈춘 완성 코드 실행은 시간 초과 오류로 끝나고 실행에 중단 신호를 보낸다',async()=>{
  let aborted=false;
  const hang=({signal})=>new Promise(()=>{signal.addEventListener('abort',()=>{aborted=true;});});
  await assert.rejects(runWithBudget(hang,{},20),/실행 시간 초과/);
  assert.equal(aborted,true);
  assert.deepEqual(await runWithBudget(async()=>({ok:true}),{},1000),{ok:true});
  const stop=new AbortController();
  const pending=runWithBudget(()=>new Promise(()=>{}),{signal:stop.signal},60_000);
  stop.abort();
  await assert.rejects(pending,/취소/);
});
