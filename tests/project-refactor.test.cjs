'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const file=(id,path,content)=>({id,path,content,readOnly:false});
test('Java 패키지 및 클래스 변경은 시작/완성 코드, 명시 import와 실행/채점 클래스 참조를 갱신한다',async()=>{
  const {planProjectRefactor}=await import('../src/shared/project-refactor.mjs');
  const p={files:[file('a','old/Thing.java','package old; public class Thing { public Thing() {} }'),file('b','app/Main.java','package app; import old.Thing; class Main { Thing t = new Thing(); String text = "Thing"; /* Thing */ }')],
    projectFolders:['old','app'],settings:{mainClass:'old.Thing'},tests:[{type:'method',className:'old.Thing'}],referenceCode:{a:'package old; public class Thing {}',b:'package app; import old.Thing; class Main { Thing t; }'}};
  const plan=planProjectRefactor(p,{kind:'file',id:'a',path:'old/Thing.java'},'app/Item.java','java');
  assert.equal(plan.files[0].path,'app/Item.java');
  assert.match(plan.files[0].content,/package app; public class Item \{ public Item/);
  assert.match(plan.files[1].content,/import app.Item; class Main \{ Item t = new Item/);
  assert.match(plan.files[1].content,/"Thing"; \/\* Thing \*\//);
  assert.match(plan.referenceCode.a,/class Item/);
  assert.equal(plan.settings.mainClass,'app.Item');
  assert.equal(plan.tests[0].className,'app.Item');
  assert.equal(p.files[0].path,'old/Thing.java');
});
test('C# 폼 이름 변경 시 디자이너 및 리소스 파일과 타입/생성자를 함께 변경한다',async()=>{
  const {planProjectRefactor}=await import('../src/shared/project-refactor.mjs');
  const p={files:[file('a','Forms/Form1.cs','namespace App.Forms { public partial class Form1 { public Form1() {} } }'),file('b','Forms/Form1.Designer.cs','namespace App.Forms { partial class Form1 {} }'),file('c','Forms/Form1.resx','<root/>')],tests:[{type:'gui',form:'App.Forms.Form1'}]};
  const plan=planProjectRefactor(p,{kind:'file',id:'a',path:'Forms/Form1.cs'},'Views/Screen.cs','csharp');
  assert.deepEqual(plan.files.map(f=>f.path),['Views/Screen.cs','Views/Screen.Designer.cs','Views/Screen.resx']);
  assert.match(plan.files[0].content,/namespace App.Views.*class Screen.*public Screen/);
  assert.match(plan.files[1].content,/namespace App.Views.*class Screen/);
  assert.equal(plan.tests[0].form,'App.Views.Screen');
});
test('Python 모듈 이름 변경은 절대 import를 갱신하고 기존 로컬 별칭을 유지한다',async()=>{
  const {planProjectRefactor}=await import('../src/shared/project-refactor.mjs');
  const p={files:[file('a','helper.py','def run(): pass'),file('b','main.py','import helper\nhelper.run()\n# import helper\n')],tests:[]};
  const plan=planProjectRefactor(p,{kind:'file',id:'a',path:'helper.py'},'utility.py','python');
  assert.equal(plan.files[1].content,'import utility as helper\nhelper.run()\n# import helper\n');
});
test('드롭은 동일 부모, 자기 자신, 자기 하위 폴더를 차단하고 루트 및 다른 폴더를 허용한다', async()=>{
  const {canDropProjectItem}=await import('../src/shared/project-move.mjs');
  const dir={kind:'folder',path:'a/b'};
  assert.equal(canDropProjectItem(dir,'a'),false);
  assert.equal(canDropProjectItem(dir,'a/b/c'),false);
  assert.equal(canDropProjectItem(dir,'a/b'),false);
  assert.equal(canDropProjectItem(dir,''),true);
  assert.equal(canDropProjectItem(dir,'x'),true);
});

test('required GUI control metadata follows moved C# form without changing original',async()=>{
  const {planProjectRefactor}=await import('../src/shared/project-refactor.mjs');
  const form={...file('f','Forms/Form1.cs','namespace App.Forms { public class Form1 {} }'),guiForm:{className:'App.Forms.Form1',controls:[{name:'submit',type:'Button'}]}};
  const p={files:[form],tests:[{type:'gui',form:'App.Forms.Form1'}]};
  const plan=planProjectRefactor(p,{kind:'file',id:'f',path:form.path},'Views/Screen.cs','csharp');
  assert.equal(plan.files[0].guiForm.className,'App.Views.Screen');
  assert.deepEqual(plan.files[0].guiForm.controls,form.guiForm.controls);
  assert.equal(plan.tests[0].form,'App.Views.Screen');
  assert.equal(form.guiForm.className,'App.Forms.Form1');
});
test('Java refactoring replaces an existing Unicode package declaration instead of duplicating it',async()=>{
  const {planProjectRefactor}=await import('../src/shared/project-refactor.mjs');
  const p={files:[file('a','학교/Main.java','package 학교; public class Main {}')],settings:{mainClass:'학교.Main'},tests:[]};
  const plan=planProjectRefactor(p,{kind:'file',id:'a',path:'학교/Main.java'},'수업/Main.java','java');
  assert.equal(plan.files[0].content,'package 수업; public class Main {}');
  assert.equal(plan.settings.mainClass,'수업.Main');
});
