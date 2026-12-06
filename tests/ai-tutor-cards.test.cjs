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
