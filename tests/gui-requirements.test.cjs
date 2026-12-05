'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const { createWorkspace }=require('../core/workspace.cjs');
const { applyAction }=require('../core/ai/agent.cjs');
const { focusProblem }=require('../core/ai/scope.cjs');
const { guiForms, missingControls, guiRegistrationIssues, registerScenarioControls }=require('../core/gui-requirements.mjs');
const action=(op,data,ids={})=>({op,data:JSON.stringify(data),...ids});
function example() {
  return { title:'로그인',type:'console',settings:{language:'csharp'},externalIde:{enabled:true,projectName:'LoginApp',csharp:{projectType:'windows-forms'}},
    files:[{id:'f',path:'LoginForm.cs',content:'namespace LoginApp { public partial class LoginForm : Form {} }',readOnly:false},
      {id:'d',path:'LoginForm.Designer.cs',content:'namespace LoginApp { partial class LoginForm {} }',readOnly:false}],
    referenceCode:{'LoginForm.Designer.cs':'private System.Windows.Forms.TextBox txtUserId; private TextBox txtPassword; private Button btnLogin;'},
    tests:[{type:'gui',form:'LoginForm',steps:[{action:'set',target:'txtUserId',value:'user01'},{action:'set',target:'txtPassword',value:'user01!'},{action:'click',target:'btnLogin',value:''},{action:'message',target:'',value:'환영합니다'}]}] };
}
function create(data) {
  let w=createWorkspace('GUI');
  w=applyAction(w,action('create_lesson',{title:'수업'})).workspace;
  return applyAction(w,action('create_problem',data,{lessonId:w.lessons[0].id})).workspace;
}
test('AI 테스트 생성은 기준 코드의 실제 컨트롤 선언을 필수 컨트롤로 등록한다',()=>{
  let w=create(example()),p=w.lessons[0].problems[0];
  assert.deepEqual(p.files[0].guiForm,{className:'LoginApp.LoginForm',controls:[{name:'txtUserId',type:'TextBox'},{name:'txtPassword',type:'TextBox'},{name:'btnLogin',type:'Button'}]});
  assert.equal(p.tests[0].form,'LoginApp.LoginForm');
  assert.deepEqual(guiRegistrationIssues(p),[]);
  assert.deepEqual(focusProblem(p,['files']).files[0].guiForm,p.files[0].guiForm);
  assert.equal(focusProblem(p,['tests']).files,undefined);
  const file=p.files[0];
  w=applyAction(w,action('update_problem',{files:p.files.map(({path,content,readOnly})=>({path,content,readOnly}))},{problemId:p.id})).workspace;
  p=w.lessons[0].problems[0];
  assert.equal(p.files[0].id,file.id);
  assert.deepEqual(p.files[0].guiForm,file.guiForm);
});
test('기존 문제 복구는 미등록 대상을 표시하되 이름만 보고 타입을 추측하지 않는다',()=>{
  const p=example();p.referenceCode={d:p.referenceCode['LoginForm.Designer.cs']};
  p.tests[0].steps.push({action:'click',target:'btnUnknown',value:''});
  assert.deepEqual(missingControls(p,guiForms(p)[0]),[{name:'txtUserId',type:'TextBox'},{name:'txtPassword',type:'TextBox'},{name:'btnLogin',type:'Button'},{name:'btnUnknown',type:''}]);
  assert.equal(p.files[0].guiForm,undefined);
  assert.throws(()=>registerScenarioControls(structuredClone(p)),/btnUnknown/);
  const bad=example();bad.tests[0].steps.push({action:'click',target:'btnUnknown'});
  assert.throws(()=>create(bad),/btnUnknown/);
  bad.files[0].guiForm={className:'LoginApp.LoginForm',controls:[{name:'btnUnknown',type:'Button'}]};
  assert.equal(create(bad).lessons[0].problems[0].files[0].guiForm.controls.length,4);
});
test('다른 폼과 모호한 클래스 이름을 사용하지 않는다',()=>{
  const p=example();p.referenceCode={};
  p.files.push({id:'other',path:'Other.cs',content:'namespace Other { class LoginForm : Form { Button btnLogin; } }',readOnly:false});
  assert.throws(()=>registerScenarioControls(p),/보호된 폼/);
  p.tests[0].form='LoginApp.LoginForm';
  assert.equal(missingControls(p,guiForms(p)[0]).find(c=>c.name==='btnLogin').type,'');
});
