import test from 'node:test';
import assert from 'node:assert/strict';
import {createAdminLocalAuth} from '../assets/teacher-admin-local-auth.mjs';
import {createAdminTeacherReviewApi,createAdminTeacherReviewSession} from '../assets/teacher-admin-review-api.mjs';
const base='http://127.0.0.1:4178',key=['sb','publishable','TESTONLY'].join('_');
const config={teacherReview:'local',apiBaseUrl:base,authBaseUrl:base,publishableKey:key};
const endpoint=base+'/v1/multi-teacher/admin/applications';
const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
const creds={email:'review@example.invalid',password:'synthetic'};
test('local administrator auth denies non-loopback and mismatched origins before any network request',()=>{
 for(const options of [{documentOrigin:'https://admin.example.invalid'},{config:{...config,teacherReview:'disabled'}},{config:{...config,authBaseUrl:'https://example.supabase.co'}},{config:{...config,apiBaseUrl:base+'/path'}},{config:{...config,publishableKey:['sb','secret','TESTONLY'].join('_')}}]){
  assert.equal(createAdminLocalAuth({config,documentOrigin:base,fetchImpl:()=>assert.fail('network'),...options}),null);
 }
});
test('password login retains bearer only in adapter, rejects arbitrary routes, expires without refresh',async()=>{
 let now=1000;const calls=[];
 const auth=createAdminLocalAuth({config,documentOrigin:base,now:()=>now,fetchImpl:async(url,opts)=>{calls.push({url,opts});return url.includes('/auth/v1/token?')?json({access_token:'synthetic-token',expires_in:60,refresh_token:'discarded'}):json({data:{status:'ok',items:[]}});}});
 assert.equal((await auth.authorizedFetch(endpoint)).status,401);
 assert.deepEqual(await auth.signInWithPassword(creds),{ok:true});
 assert.equal(calls[0].url,base+'/auth/v1/token?grant_type=password');
 assert.equal(calls[0].opts.headers.apikey,key);
 assert.deepEqual(JSON.parse(calls[0].opts.body),creds);
 assert.equal((await auth.authorizedFetch(endpoint)).status,200);
 assert.equal(calls[1].opts.headers.get('Authorization'),'Bearer synthetic-token');
 assert.equal(calls[1].opts.redirect,'error');
 for(const url of [base+'/v1/me','https://example.invalid/v1/multi-teacher/admin/applications',endpoint+'?x=1'])await assert.rejects(auth.authorizedFetch(url));
 now+=60000;
 assert.equal((await auth.authorizedFetch(endpoint)).status,401);
 assert.equal(calls.length,2);
});
test('logout drops delayed responses and does not expose refresh tokens',async()=>{
 let release,entered;const waiting=new Promise(r=>{release=r;}),started=new Promise(r=>{entered=r;});
 const auth=createAdminLocalAuth({config,documentOrigin:base,fetchImpl:async(url)=>{
 if(url.includes('/token?'))return json({access_token:'synthetic-token',expires_in:60});
 if(url.includes('/logout?'))return new Response(null,{status:204});
 entered();await waiting;return json({data:{status:'ok',items:[]}});
 }});
 await auth.signInWithPassword(creds);
 const task=auth.authorizedFetch(endpoint);await started;
 assert.deepEqual(await auth.signOut(),{ok:true});release();
 assert.equal((await task).status,401);
 assert.equal((await auth.authorizedFetch(endpoint)).status,401);
});
test('local auth, proof session and approval controller compose without provider email',async()=>{
 const id='d1000000-0000-4000-8000-000000000001';let proof=false,approved=false;
 const now=()=>1000;
 const auth=createAdminLocalAuth({config,documentOrigin:base,now,fetchImpl:async(url,opts)=>{
 if(url.includes('/token?'))return json({access_token:'synthetic-token',expires_in:3600});
 assert.equal(opts.headers.get('Authorization'),'Bearer synthetic-token');
 if(url.endsWith('/email/issue'))return json({data:{challengeId:id,expiresAtMs:now()+300000}});
 if(url.endsWith('/email/verify')){proof=JSON.parse(opts.body).code==='123456';return json({data:{verified:proof}});}
 if(!proof)return json({},403);
 if(url.endsWith('/email/status'))return json({data:{status:'ok',expiresAtMs:now()+1800000}});
 if(url.endsWith('/teachers/'+id))return json({data:{status:'ok',teacher:{id,displayName:'Synthetic',status:'pending',applicationId:id,requestedAt:'2026-12-11T00:00:00Z',decidedAt:null,statusChangedAt:null,actions:['approved','rejected']},audit:[]}});
 if(url.endsWith('/decision')){approved=true;return json({data:{status:'approved'}});}
 return json({data:{status:'ok',nextCursor:null,items:approved?[]:[{id,displayName:'Synthetic',status:'pending'}]}});
 }});
 const api=createAdminTeacherReviewApi({auth,base,review:true,now});
 const session=createAdminTeacherReviewSession({auth,api,now});
 assert.equal(await session.signIn(creds.email,creds.password),true);
 assert.equal(await session.apply('approved'),false);
 assert.equal(await session.issue(),true);
 assert.equal(await session.verify('000000'),false);
 assert.equal(await session.verify('123456'),true);
 assert.equal(session.snapshot().items.length,1);
 assert.equal(await session.open(id),true);
 assert.equal(await session.apply('approved'),true);
 assert.equal(session.snapshot().items.length,0);
});

test('local restore routes permit only list POST and job GET after login',async()=>{
 const paths=[];
 const auth=createAdminLocalAuth({config,documentOrigin:base,fetchImpl:async(url,options)=>{
   if(url.includes('/token?'))return json({access_token:'synthetic',expires_in:60});
   paths.push([new URL(url).pathname,options.method]);
   return json({data:{items:[],nextCursor:null}});
 }});
 const api=createAdminTeacherReviewApi({review:true,base,auth});
 const prefix='/v1/multi-teacher/admin/restores/',job='a0000000-0000-4000-8000-000000000001';
 assert.equal((await api.restores({})).code,'unauthorized');
 await auth.signInWithPassword(creds);
 assert.equal((await api.restores({})).ok,true);
 await auth.authorizedFetch(base+prefix+job,{method:'GET'});
 for(const [path,method] of [['list','GET'],[job,'POST'],[job,'DELETE'],[job+'/release','POST'],['list?x=1','POST']])
   await assert.rejects(auth.authorizedFetch(base+prefix+path,{method}));
 assert.deepEqual(paths,[[prefix+'list','POST'],[prefix+job,'GET']]);
});
