'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {traceIntegerSnippet,normalizeTutorDiagnostics}=require('../core/ai/tutor-visuals.cjs');
test('integer visualization computes bounded values without running code',()=>{
  assert.deepEqual(traceIntegerSnippet('int a = 1;\nint b = a + 2;\na++;','java'),[
    {line:1,values:{a:1}},{line:2,values:{a:1,b:3}},{line:3,values:{a:2,b:3}}
  ]);
  assert.deepEqual(traceIntegerSnippet('a = 3\nb = a * 2','python').at(-1).values,{a:3,b:6});
  for(const source of ['int a = 1;\na = f();','int a = 2147483647;\na++;','int a = 1;\nwhile(a < 4) {}','int a = 1;\na = b;','int a = 01;\na++;','int a = 3;\na = a / 2;','int a = 1;\na = a--1;']) assert.equal(traceIntegerSnippet(source,'java'),null,source);
});
test('diagnostics are bounded to known source locations and strip unsafe messages',()=>{
  const files=[{path:'Main.java',content:'int a;\nint b;'}];
  const result=normalizeTutorDiagnostics([{file:'Other.java',line:1,message:'bad'},{file:'Main.java',line:99,message:'bad'},{file:'Main.java',line:2,message:'unknown variable',runtime:true}],files);
  assert.deepEqual(result,[{file:'Main.java',line:2,severity:'error',runtime:true,message:'unknown variable'}]);
});

test('comparison uses the real preceding snapshot and validates both ranges',()=>{
  const {compareStudentSnippet}=require('../core/ai/tutor-visuals.cjs');
  const {codeFocus}=require('../core/ai/tutor-guard.cjs');
  const old=[{path:'Main.java',content:'int n = 1;\nint m = n;'}], now=[{path:'Main.java',content:'int n = 2;\nint m = n;'}];
  const result=compareStudentSnippet(old,now,'Main.java',codeFocus);
  assert.equal(result.before,'int n = 1;'); assert.equal(result.focus.source,'int n = 2;');
  assert.equal(compareStudentSnippet(undefined,now,'Main.java',codeFocus),null);
  assert.equal(compareStudentSnippet(now,now,'Main.java',codeFocus),null);
});

test('comparison supports separated hunks and deletion anchors without fabricated after code',()=>{
  const {compareStudentChanges}=require('../core/ai/tutor-visuals.cjs');
  const {codeFocus}=require('../core/ai/tutor-guard.cjs');
  const path='Main.java';
  const old=[{path,content:'int a = 1;\nint b = 2;\nint c = 3;\nint d = 4;\nint e = 5;'}];
  const now=[{path,content:'int a = 7;\nint b = 2;\nint d = 4;\nint e = 8;'}];
  const changes=compareStudentChanges(old,now,path,codeFocus);
  assert.deepEqual(changes.map(c=>[c.changeType,c.before,c.after]),[
    ['replace','int a = 1;','int a = 7;'],['delete','int c = 3;',''],['replace','int e = 5;','int e = 8;']
  ]);
  assert.equal(changes[1].focus.source,'int d = 4;');
  assert.equal(changes[1].oldLine,3);
  assert.equal(compareStudentChanges(old,now,path,()=>null).length,0);
  assert.equal(compareStudentChanges(old,[{path,content:''}],path,codeFocus).length,0);
  assert.equal(compareStudentChanges([{path,content:Array(301).fill('x').join('\n')}],now,path,codeFocus).length,0);
});
