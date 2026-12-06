'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { createDistribution, readDistribution, decodePackage, encodePackage } = require('../core/package-engine.cjs');
const { newSession, availability, checkMode } = require('../core/learning.cjs');
const { verifySubmission } = require('../core/gradebook.cjs');
const { projectAssessment, assessmentIssue, assertPublicAssessment } = require('../core/assessment-policy.cjs');
function fixture(mode) {
  const w = createWorkspace('평가 수업');
  w.lessons.push({ id:'lesson', title:'수업', settings:{}, problems:[
    { id:'p', title:'문제', description:'', type:'console', points:10, assessmentMode:mode, aiHelp:true, aiTutorGuidance:'지도', teacherNotes:'TEACHER_SECRET',
      files:[{id:'f',path:'Main.java',content:'starter',readOnly:false}], referenceCode:{f:'REFERENCE_SECRET'}, tests:[
        {id:'public',type:'console',weight:1,required:true,input:'public',expectedOutput:'public'},
        {id:'private',type:'console',weight:1,required:true,input:'HIDDEN_INPUT',expectedOutput:'HIDDEN_OUTPUT',officialOnly:true}]}
  ] });
  return normalizeWorkspace(w);
}
test('과제 배포에는 공개 테스트만 들어가고 원본으로는 모든 테스트를 공식 채점한다', async () => {
  const authority=fixture('assignment'), encoded=await createDistribution(authority);
  const decoded=await decodePackage(encoded.buffer,'classtime.distribution');
  const json=decoded.entries.get('workspace/workspace.json').toString();
  for(const secret of ['HIDDEN_INPUT','HIDDEN_OUTPUT','TEACHER_SECRET','REFERENCE_SECRET']) assert.ok(!json.includes(secret));
  const {workspace,distribution}=await readDistribution(encoded.buffer);
  assert.deepEqual(workspace.lessons[0].problems[0].tests.map(t=>t.id),['public']);
  assert.equal(authority.lessons[0].problems[0].tests.length,2);
  const session=newSession({id:'s',name:'학생',className:'1',number:'1'},workspace,distribution); session.codes.f='answer';
  const result=await verifySubmission({id:'s1',manifest:{metadata:{distributionId:distribution.id}},session},authority,{judge:async({tests})=>{
    assert.deepEqual(tests.map(t=>t.id),['public','private']); return {available:true,score:10,passed:true};
  }});
  assert.equal(result.score,10);
});
test('평가에서는 학생 확인과 AI를 비활성화하고 교사 테스트를 보존한다',async()=>{
  const authority=fixture('assessment'),{workspace,distribution}=await readDistribution((await createDistribution(authority)).buffer);
  const p=workspace.lessons[0].problems[0];
  assert.equal(p.tests.length,0);assert.equal(p.aiHelp,undefined);assert.equal(p.aiTutorGuidance,undefined);
  assert.equal(authority.lessons[0].problems[0].tests.length,2);
  const session=newSession({id:'s',name:'학생',className:'1',number:'1'},workspace,distribution);
  assert.equal(availability(session,'p').canCheck,false);assert.throws(()=>checkMode(session,'p'),/평가/);
});
test('비공개 테스트가 남은 학습 모드는 배포 거부, 미리보기에서도 제거',async()=>{
  const authority=fixture('learning'),p=authority.lessons[0].problems[0];
  assert.match(assessmentIssue(p),/비공개/);await assert.rejects(createDistribution(authority),/비공개/);
  assert.throws(()=>assertPublicAssessment(p),/비공개/);
  assert.deepEqual(projectAssessment(structuredClone(p)).tests.map(t=>t.id),['public']);
  assert.equal(p.tests.length,2);delete p.tests[1].officialOnly;
  assert.equal((await readDistribution((await createDistribution(authority)).buffer)).workspace.lessons[0].problems[0].tests.length,2);
});
test('비공개 플래그가 포함된 배포 파일을 읽을 때 거부한다',async()=>{
  const authority=fixture('assignment'),p=authority.lessons[0].problems[0];p.teacherNotes='';delete p.referenceCode;
  const encoded=await encodePackage('classtime.distribution',[{path:'workspace/workspace.json',data:JSON.stringify(authority)},{path:'source/f.java',data:'starter'}],{workspaceId:authority.id,contentVersion:1});
  await assert.rejects(readDistribution(encoded.buffer),/비공개/);
});

test('모든 공개 경로가 교사 메모·완성 코드·비공개 테스트를 같은 정책으로 제거한다',()=>{
 const {projectPublicProblem,assertPublicProblem}=require('../core/assessment-policy.cjs');
 const original=fixture('assignment').lessons[0].problems[0];
 const projected=projectPublicProblem(structuredClone(original));
 assert.doesNotThrow(()=>assertPublicProblem(projected));
 for(const secret of ['HIDDEN_INPUT','HIDDEN_OUTPUT','TEACHER_SECRET','REFERENCE_SECRET']) assert.ok(!JSON.stringify(projected).includes(secret));
 assert.equal(original.tests.length,2);
});

test('기존 학습 공개 테스트와 교사 허용 AI는 유지하고 본인 확인은 교사 원본 선택으로만 적용한다',async()=>{
 const {requiresIdentityConfirmation}=require('../core/assessment-policy.cjs');
 const learning=fixture('learning');delete learning.lessons[0].problems[0].tests[1].officialOnly;
 const old=await readDistribution((await createDistribution(learning)).buffer);
 assert.equal(old.workspace.lessons[0].problems[0].tests.length,2);
 assert.equal(old.workspace.lessons[0].problems[0].aiHelp,true);
 assert.equal(old.workspace.lessons[0].problems[0].aiTutorGuidance,'지도');
 assert.equal(requiresIdentityConfirmation(learning),false);
 const assessment=fixture('assessment');assert.equal(requiresIdentityConfirmation(assessment),false);
 assessment.lessons[0].problems[0].requireIdentityConfirmation=true;
 const normalized=normalizeWorkspace(assessment);
 assert.equal(requiresIdentityConfirmation(normalized),true);
 const student=await readDistribution((await createDistribution(normalized)).buffer);
 assert.equal(student.workspace.lessons[0].problems[0].requireIdentityConfirmation,undefined);
 assert.equal(requiresIdentityConfirmation(student.workspace),false);
 assert.equal(student.workspace.lessons[0].problems[0].tests.length,0);
 normalized.lessons[0].problems[0].assessmentMode='assignment';
 assert.equal(normalizeWorkspace(normalized).lessons[0].problems[0].requireIdentityConfirmation,undefined);
});
