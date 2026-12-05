'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { referencePlan, validateReferences } = require('../core/reference-preflight.cjs');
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
test('완성 코드가 없는 기존 문제와 외부 IDE 문제는 자동 검증 제외 사유를 기록한다',async()=>{
  const w=fixture(),p=w.lessons[0].problems[0];delete p.referenceCode;
  assert.equal(referencePlan(w).skipped[0].reason,'교사 완성 코드 없음');
  p.referenceCode={f:'teacher'};p.externalIde={enabled:true};
  const r=await validateReferences(w,{run:async()=>assert.fail('외부 IDE 자동 검증 금지')});
  assert.equal(r.results.length,0);assert.match(r.skipped[0].reason,/외부 IDE/);
});
