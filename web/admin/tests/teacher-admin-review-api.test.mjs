import test from 'node:test';
import assert from 'node:assert/strict';
import {createAdminTeacherReviewApi,createAdminTeacherReviewSession} from '../assets/teacher-admin-review-api.mjs';
const id='d1000000-0000-4000-8000-000000000001',actor='d1000000-0000-4000-8000-000000000002';
const row={id,applicantId:actor,displayName:'Synthetic teacher',requestedAt:'2026-12-11T00:00:00Z'};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
const ok=data=>({ok:true,data});
test('admin review HTTP contract uses fixed local routes and strips unneeded fields',async()=>{
 const calls=[];const responses=[{challengeId:id,expiresAtMs:300000},{verified:true},{status:'ok',items:[{...row,extra:'not returned'}]},{status:'approved'},{status:'suspended'}];
 const api=createAdminTeacherReviewApi({review:true,base:'http://127.0.0.1:8787',now:()=>1,auth:{kind:'live',authorizedFetch:async(url,options)=>{calls.push({url,options});return json({data:responses.shift()});}}});
 assert.deepEqual(await api.issue(),ok({challengeId:id,expiresAtMs:300000}));
 assert.deepEqual(await api.verify(id,'123456'),ok({verified:true}));
 assert.deepEqual(await api.applications(),ok({items:[row]}));
 assert.deepEqual(await api.decide(id,'approved'),ok({status:'approved'}));
 assert.deepEqual(await api.changeStatus(actor,'suspended'),ok({status:'suspended'}));
 assert.deepEqual(calls.map(c=>c.url),['/email/issue','/email/verify','/applications','/applications/'+id+'/decision','/teachers/'+actor+'/status'].map(p=>'http://127.0.0.1:8787/v1/multi-teacher/admin'+p));
 assert.deepEqual(calls.map(c=>c.options.method),['POST','POST','GET','POST','PATCH']);
 assert.deepEqual(calls.map(c=>c.options.body),['{}',JSON.stringify({challengeId:id,code:'123456'}),undefined,'{"decision":"approved"}','{"status":"suspended"}']);
 for(const c of calls){assert.equal(c.options.redirect,'error');assert.equal(c.options.cache,'no-store');assert.equal(c.options.credentials,'omit');assert.ok(c.options.signal instanceof AbortSignal);}
});
test('disabled or remote origin never calls transport; invalid IDs never enter paths',async()=>{
 let calls=0;const auth={kind:'live',authorizedFetch:async()=>{calls++;return json({});}};
 for(const base of ['https://api-dev.class-time.app','http://localhost.evil.test','http://localhost/path','http://localhost/?x=y','http://localhost/#x','http://u:p@localhost']){
  assert.equal((await createAdminTeacherReviewApi({auth,base,review:true}).issue()).ok,false);
 }
 assert.equal((await createAdminTeacherReviewApi({auth,base:'http://localhost'}).issue()).ok,false);
 const api=createAdminTeacherReviewApi({auth,base:'http://localhost',review:true});
 assert.equal((await api.decide('../evil','approved')).code,'invalid_request');
 assert.equal((await api.changeStatus(actor,'admin')).code,'invalid_request');
 assert.equal((await api.verify(id,'a'.repeat(129))).code,'invalid_request');
 assert.equal(calls,0);
});
test('malformed responses and HTTP proof denials fail closed',async()=>{
 for(const [status,code] of [[401,'unauthorized'],[403,'forbidden'],[429,'rate_limited'],[502,'unavailable']]){
  const api=createAdminTeacherReviewApi({review:true,base:'http://localhost',auth:{kind:'live',authorizedFetch:async()=>json({data:{verified:true}},status)}});
  assert.deepEqual(await api.verify(id,'123456'),{ok:false,code});
 }
 for(const data of [{verified:'true'},{verified:1},{}]){
  const api=createAdminTeacherReviewApi({review:true,base:'http://localhost',auth:{kind:'live',authorizedFetch:async()=>json({data})}});
  assert.equal((await api.verify(id,'123456')).code,'invalid_response');
 }
 for(const items of [[row,row],[{...row,id:'bad'}],[{...row,requestedAt:'bad'}]]){
  const api=createAdminTeacherReviewApi({review:true,base:'http://localhost',auth:{kind:'live',authorizedFetch:async()=>json({data:{status:'ok',items}})}});
  assert.equal((await api.applications()).code,'invalid_response');
 }
});
test('login and server proof gate application listing, decisions and expiry',async()=>{
 let now=1,reads=0,writes=0,denied=false;
 const api={issue:async()=>ok({challengeId:id,expiresAtMs:now+300000}),verify:async(_,code)=>ok({verified:code==='123456'}),
 proof:async()=>ok({expiresAtMs:now+1800000}),
 directory:async()=>{reads++;return denied?{ok:false,code:'forbidden'}:ok({items:writes?[]:[row],nextCursor:null});},
 detail:async()=>ok({teacher:{id,applicationId:id,actions:['approved']},audit:[]}),
 decide:async()=>{writes++;return ok({status:'approved'});}};
 const auth={signInWithPassword:async()=>ok(),signOut:async()=>ok()};
 const s=createAdminTeacherReviewSession({api,auth,now:()=>now});
 assert.equal(await s.refresh(),false);assert.equal(await s.issue(),false);
 assert.equal(await s.signIn('synthetic@example.invalid','fixture'),true);
 assert.equal(await s.apply('approved'),false);assert.equal(reads,0);
 await s.issue();assert.equal(await s.verify('000000'),false);
 assert.equal(reads,0);assert.equal(s.snapshot().verified,false);
 await s.verify('123456');assert.deepEqual(s.snapshot().items,[row]);
 assert.equal(await s.open(actor),false);
 assert.equal(await s.open(id),true);
 assert.equal(await s.apply('approved'),true);assert.equal(writes,1);assert.equal(reads,2);
 denied=true;assert.equal(await s.refresh(),false);assert.equal(s.snapshot().verified,false);assert.deepEqual(s.snapshot().items,[]);
 denied=false;await s.issue();await s.verify('123456');now+=1800000;s.tick();
 assert.equal(s.snapshot().verified,false);assert.equal(await s.refresh(),false);
});
test('logout clears in-flight application list and serializes decisions',async()=>{
 let resolve,reads=0,writes=0;const pending=new Promise(r=>{resolve=r;});
 const auth={signInWithPassword:async()=>ok(),signOut:async()=>ok()};
 const api={issue:async()=>ok({challengeId:id,expiresAtMs:300001}),verify:async()=>ok({verified:true}),
 proof:async()=>ok({expiresAtMs:1800001}),directory:async()=>{reads++;return reads===1?ok({items:[row],nextCursor:null}):pending;},
 detail:async()=>ok({teacher:{id,applicationId:id,actions:['approved']},audit:[]}),decide:async()=>{writes++;return ok({status:'approved'});}};
 const s=createAdminTeacherReviewSession({api,auth,now:()=>1});
 await s.signIn('synthetic@example.invalid','fixture');await s.issue();await s.verify('123456');
 await s.open(id);
 const first=s.apply('approved');assert.equal(await s.apply('approved'),false);
 await s.signOut();resolve(ok({items:[row]}));await first;
 assert.equal(writes,1);assert.equal(s.snapshot().signedIn,false);assert.deepEqual(s.snapshot().items,[]);
});
test('directory paging retains the applied filter and proof loss removes detail and actions',async()=>{
 const calls=[];
 let proof=true;
 const auth={signInWithPassword:async()=>ok(),signOut:async()=>ok()};
 const api={issue:async()=>ok({challengeId:id,expiresAtMs:300001}),verify:async()=>ok({verified:true}),
  proof:async()=>proof?ok({expiresAtMs:1800001}):{ok:false,code:'forbidden'},
  directory:async filters=>{calls.push(filters);return ok({items:[row],nextCursor:filters.cursor?null:actor});},
  detail:async()=>ok({teacher:{id,actions:['revoked']},audit:[]})};
 const s=createAdminTeacherReviewSession({api,auth,now:()=>1});
 await s.signIn('synthetic@example.invalid','fixture');await s.issue();await s.verify('123456');
 assert.equal(await s.search('Synthetic','suspended'),true);
 assert.equal(await s.page('next'),true);
 assert.equal(s.snapshot().previous,true);
 assert.equal(await s.page('previous'),true);
 assert.deepEqual(calls.slice(1),[undefined,actor,undefined].map(cursor=>({query:'Synthetic',status:'suspended',cursor})));
 await s.open(id);
 proof=false;
 assert.equal(await s.checkProof(),false);
 assert.equal(s.snapshot().detail,null);
 assert.deepEqual(s.snapshot().items,[]);
 assert.equal(await s.apply('revoked'),false);
});

test('restore review allowlists metadata and rejects mismatched details',async()=>{
  const item={jobId:id,sourceId:actor,targetId:id,phase:'inspect_put',createdAt:null,lastEventAt:null,
    expiresAt:row.requestedAt,expired:true,reservedBytes:'9007199254740993',heldBytes:'9007199254740993',objectCount:3,createdCount:2,
    pendingPuts:1,conditionFailures:0};
  const calls=[];
  const api=createAdminTeacherReviewApi({review:true,base:'http://localhost',auth:{kind:'live',
    authorizedFetch:async(url,options)=>{
      assert.equal(options.cache,'no-store');calls.push(options.method);
      return json({data:url.endsWith('/list')?{items:[{...item,writeToken:'hidden'}],nextCursor:null}:item});
    }}});
  assert.deepEqual(await api.restores({phase:'inspect_put'}),ok({items:[item],nextCursor:null}));
  assert.deepEqual(await api.restore(id),ok(item));
  assert.equal((await api.restore(actor)).code,'invalid_response');
  assert.equal((await api.restore('../x')).code,'invalid_request');
  assert.deepEqual(calls,['POST','GET','GET']);
});
test('restore capacity distinguishes released and still held bytes without precision loss',async()=>{
  const item={jobId:id,sourceId:actor,targetId:id,phase:'expired_held',createdAt:null,lastEventAt:null,
    expiresAt:row.requestedAt,expired:true,reservedBytes:'9007199254740993',heldBytes:'9007199254740993',
    objectCount:3,createdCount:0,pendingPuts:0,conditionFailures:0};
  let current=item;
  const api=createAdminTeacherReviewApi({review:true,base:'http://localhost',auth:{kind:'live',
    authorizedFetch:async()=>json({data:current})}});
  assert.deepEqual(await api.restore(id),ok(item));
  current={...item,phase:'inspect_release',heldBytes:'0'};
  assert.deepEqual(await api.restore(id),ok(current));
  for(const invalid of [{...item,heldBytes:'0'},{...item,heldBytes:9007199254740992},
    {...item,phase:'restored'},{...item,heldBytes:undefined}]){
    current=invalid;
    assert.equal((await api.restore(id)).code,'invalid_response');
  }
});
test('restore review clears pending results on logout and rejects off-page jobs',async()=>{
  let finish;
  const pending=new Promise(resolve=>{finish=resolve;});
  const s=createAdminTeacherReviewSession({now:()=>1,auth:{signInWithPassword:async()=>ok(),signOut:async()=>ok()},
    api:{issue:async()=>ok({challengeId:id,expiresAtMs:100}),verify:async()=>ok({verified:true}),
      proof:async()=>ok({expiresAtMs:200}),directory:async()=>ok({items:[],nextCursor:null}),
      restores:async()=>ok({items:[{jobId:id}],nextCursor:null}),restore:()=>pending}});
  assert.equal(await s.loadRestores(),false);
  await s.signIn();await s.issue();await s.verify('123456');
  assert.equal(await s.loadRestores('inspect_put'),true);
  assert.equal(await s.inspectRestore(actor),false);
  const late=s.inspectRestore(id);
  await s.signOut();finish(ok({jobId:id}));
  assert.equal(await late,false);
  assert.equal(s.snapshot().selected,null);assert.equal(s.snapshot().recovery,null);
});
