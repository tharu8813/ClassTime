import test from 'node:test';
import assert from 'node:assert/strict';
import { createTeacherReviewApi, createTeacherApplicationSession } from '../assets/js/teacher-review-api.mjs';

const id='d1000000-0000-4000-8000-000000000001';
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
const none={status:'none'};
const pending={status:'pending',id,teacherStatus:null};
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};

test('review HTTP candidate uses fixed loopback path, existing authorized transport and empty request body',async()=>{
  const calls=[];
  const auth={kind:'live',authorizedFetch:async(url,options)=>{
    calls.push({url,options});
    return json({data:options.method==='GET'?pending:{status:'pending',id}});
  }};
  const api=createTeacherReviewApi({auth,base:'http://127.0.0.1:8787',review:true});
  assert.deepEqual(await api.getStatus(),{ok:true,data:pending});
  assert.deepEqual(await api.request(),{ok:true,data:{status:'pending',id}});
  assert.equal(calls.length,2);
  for(const call of calls){
    assert.equal(call.url,'http://127.0.0.1:8787/v1/multi-teacher/application');
    assert.equal(call.options.cache,'no-store');
    assert.equal(call.options.redirect,'error');
    assert.equal(call.options.credentials,'omit');
    assert.ok(call.options.signal instanceof AbortSignal);
  }
  assert.equal(calls[0].options.body,undefined);
  assert.equal(calls[1].options.body,'{}');
});
test('review HTTP candidate denies remote origins, unexpected URL components and default activation',async()=>{
  let calls=0;
  const auth={kind:'live',authorizedFetch:()=>{calls++;throw Error('unexpected request');}};
  for(const base of ['https://api-dev.class-time.app','https://localhost.evil.example','http://localhost/path','http://localhost/?query=1','http://localhost/#hash','http://a:b@localhost','file:///tmp','http://127.0.0.2']){
    const api=createTeacherReviewApi({auth,base,review:true});
    assert.deepEqual(await api.request(),{ok:false,code:'unavailable'});
  }
  assert.equal((await createTeacherReviewApi({auth,base:'http://localhost:8787'}).getStatus()).ok,false);
  assert.equal(calls,0);
});
test('HTTP failures, malformed bodies and denied sessions never imply approval',async()=>{
  for(const [status,code] of [[401,'unauthorized'],[403,'forbidden'],[404,'unavailable'],[409,'state_conflict'],[429,'rate_limited'],[500,'unavailable']]){
    const api=createTeacherReviewApi({review:true,base:'http://localhost',auth:{kind:'live',authorizedFetch:async()=>json({data:{status:'approved',id,teacherStatus:'active'}},status)}});
    assert.deepEqual(await api.getStatus(),{ok:false,code});
  }
  for(const body of [{data:{status:'approved',id}}, {data:{status:'pending',id:'bad'}},{}]){
    const api=createTeacherReviewApi({review:true,base:'http://localhost',auth:{kind:'live',authorizedFetch:async()=>json(body)}});
    assert.equal((await api.getStatus()).code,'invalid_response');
    assert.equal((await api.request()).code,'invalid_response');
  }
});
test('controller serializes writes and rechecks authoritative status even on conflict',async()=>{
  let writes=0, reads=0;
  const wait=deferred();
  const api={getStatus:async()=>({ok:true,data:++reads===1?none:pending}),request:async()=>{writes++;return wait.promise;}};
  const session=createTeacherApplicationSession(api);
  await session.start();
  assert.equal(session.snapshot().view.canApply,true);
  const first=session.request();
  assert.equal(await session.request(),false);
  assert.equal(await session.refresh(),false);
  assert.equal(session.snapshot().busy,true);
  wait.resolve({ok:false,code:'state_conflict'});
  await first;
  assert.equal(writes,1);
  assert.equal(reads,2);
  assert.equal(session.snapshot().view.state,'pending');
  assert.equal(session.snapshot().error,'state_conflict');
});
test('logout invalidates in-flight read and write results across sessions',async()=>{
  const old=deferred(), write=deferred();
  let reads=0;
  const session=createTeacherApplicationSession({getStatus:()=>++reads===1?old.promise:Promise.resolve({ok:true,data:none}),request:()=>write.promise});
  const first=session.start();
  session.stop();
  await session.start();
  old.resolve({ok:true,data:{status:'approved',id,teacherStatus:'active'}});
  await first;
  assert.equal(session.snapshot().view.state,'none');
  const previousWrite=session.request();
  session.stop();
  await session.start();
  write.resolve({ok:true,data:{status:'pending',id}});
  await previousWrite;
  assert.equal(session.snapshot().view.state,'none');
  assert.equal(reads,3);
});


test('legacy singleton status is preserved without a fabricated application ID and never permits self-application',async()=>{
  const {applicationView}=await import('../assets/js/teacher-preview.mjs');
  for(const teacherStatus of ['active','awaiting_review','revoked']){
    const data={status:'legacy_owner',teacherStatus};
    const api=createTeacherReviewApi({review:true,base:'http://localhost',auth:{kind:'live',authorizedFetch:async()=>json({data})}});
    assert.deepEqual(await api.getStatus(),{ok:true,data});
    const view=applicationView(data);
    assert.equal(view.state,'legacy_'+teacherStatus);
    assert.equal(view.canApply,false);
  }
  for(const data of [{status:'legacy_owner',teacherStatus:'pending'},{status:'legacy_owner',teacherStatus:'active',id},{status:'legacy_owner',teacherStatus:null}]){
    const api=createTeacherReviewApi({review:true,base:'http://localhost',auth:{kind:'live',authorizedFetch:async()=>json({data})}});
    assert.equal((await api.getStatus()).code,'invalid_response');
    assert.equal(applicationView(data).canApply,false);
  }
});
