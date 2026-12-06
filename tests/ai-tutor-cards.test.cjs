'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const chats=require('../core/ai/chats.cjs');
test('reviewed study cards persist only in scoped transcript and not in model history',()=>{
  const owner='student:00000000-0000-4000-8000-000000000001', groupId='00000000-0000-4000-8000-000000000002';
  const item={kind:'hint',groupId,order:0,file:'Main.java',startLine:1,endLine:1,startColumn:1,endColumn:4,source:'int',note:'공개 전 힌트'};
  const entries=chats.tutorCardEntries([item,{...item,order:1,note:'두 번째 힌트'}]);
  assert.equal(entries.length,1);
  const now=Date.now(), doc=chats.upsert(chats.load(null),{owner,id:'chat',workspaceId:'tutor:w:p',user:'힌트',assistant:'자료 준비',entries,now});
  const restored=chats.read(chats.load(JSON.parse(JSON.stringify(doc)),now),owner,'chat');
  assert.deepEqual(restored.messages[1].entries,entries);
  assert.doesNotMatch(JSON.stringify(chats.modelHistory(restored.messages)),/공개 전 힌트/);
  assert.equal(chats.read(doc,'student:00000000-0000-4000-8000-000000000003','chat'),null);
  assert.equal(chats.tutorCardEntries([{...item,order:7}]).length,0);
});

test('multi-hunk comparison persists deletion data separately from its navigation anchor',()=>{
  const groupId='00000000-0000-4000-8000-000000000003';
  const base={kind:'compare',groupId,order:0,file:'Main.java',startLine:2,endLine:2,startColumn:1,endColumn:4,source:'int',note:'인접 코드'};
  const deletion={...base,before:'old',after:'',changeType:'delete',oldLine:2,newLine:2};
  const insertion={...base,order:1,before:'',after:'int',changeType:'insert',oldLine:3,newLine:3};
  const entries=chats.tutorCardEntries([deletion,insertion]);
  assert.equal(entries.length,1);
  assert.deepEqual(entries[0].items.map(x=>[x.changeType,x.before,x.after]),[['delete','old',''],['insert','','int']]);
  assert.equal(chats.tutorCardEntries([{...deletion,after:'int'}]).length,0);
});

test('full student skill list survives chat storage without truncation',()=>{
  const {TOOL_MENTIONS}=require('../core/ai/tutor-tools.cjs');
  const {STUDENT}=require('../core/ai/tool-registry.cjs');
  const names=TOOL_MENTIONS.map(tool=>STUDENT[tool.id]);
  const owner='student:00000000-0000-4000-8000-000000000001';
  const doc=chats.upsert(chats.load(null),{owner,id:'chat-skills',workspaceId:'tutor:w:p',user:'질문',assistant:'답변',entries:[{type:'skill',names,reason:'explicit'}],now:Date.now()});
  assert.deepEqual(chats.read(doc,owner,'chat-skills').messages[1].entries[0].names,names);
});
