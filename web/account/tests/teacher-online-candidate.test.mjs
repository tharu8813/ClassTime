import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveConfig} from '../assets/js/config.mjs';
import {teacherPageMode,probeOnlineTeacher,ONLINE_TEACHER_PROFILE} from '../assets/js/teacher-page-mode.mjs';
import {createTeacherReviewApi} from '../assets/js/teacher-review-api.mjs';
const account='https://account-dev.class-time.app',api='https://api-dev.class-time.app',auth='https://ubwtikzzocuusknonxwp.supabase.co';
const raw={mode:'live',siteUrl:account,apiUrl:api,supabaseUrl:auth,supabasePublishableKey:'sb_publishable_'+ 'x'.repeat(32),features:{teacherReview:ONLINE_TEACHER_PROFILE}};
const config=(changes={})=>resolveConfig({...raw,...changes},{siteRoot:account+'/'});
const health=()=>new Response(null,{status:200,headers:{'X-ClassTime-Classroom':ONLINE_TEACHER_PROFILE}});
test('online teacher profile needs exact actual development origin and explicit settings',()=>{
 assert.equal(teacherPageMode(config(),account),'online');
 for(const v of [config({features:{}}),config({apiUrl:api+'/v1'}),config({siteUrl:account+'/other'}),config({supabaseUrl:'https://other.supabase.co'}),config({supabasePublishableKey:'sb_publishable_classtime_fixture_only'})])
  assert.equal(teacherPageMode(v,account),'disabled');
 assert.equal(teacherPageMode(config(),'https://classtime-account-dev.pages.dev'),'disabled');
});
test('compatibility probe is anonymous and fails closed on legacy response or network error',async()=>{
 const calls=[];
 assert.equal(await probeOnlineTeacher(config(),account,async(u,o)=>{calls.push({u,o});return health();}),true);
 assert.equal(calls[0].u,api+'/v1/health');
 assert.equal(calls[0].o.credentials,'omit');
 assert.equal(calls[0].o.redirect,'error');
 assert.equal(calls[0].o.headers,undefined);
 for(const transport of [async()=>new Response(null,{status:200}),async()=>new Response(null,{status:503}),async()=>{throw Error('offline');}])
  assert.equal(await probeOnlineTeacher(config(),account,transport),false);
 assert.equal(await probeOnlineTeacher(config(),'https://other.invalid',()=>assert.fail('network')),false);
});
test('application adapter checks online contract again before authenticated request and never falls back',async()=>{
 let probes=0,requests=0,ready=false;
 const session={kind:'live',authorizedFetch:async(u,o)=>{
  requests++;assert.equal(u,api+'/v1/multi-teacher/application');
  assert.equal(o.redirect,'error');
  return new Response(JSON.stringify({data:{status:'none'}}));
 }};
 const client=createTeacherReviewApi({auth:session,base:api,onlineConfig:config(),documentOrigin:account,fetchImpl:async()=>{probes++;return ready?health():new Response(null,{status:200});}});
 assert.equal((await client.getStatus()).ok,false);assert.equal(requests,0);
 ready=true;assert.equal((await client.getStatus()).ok,true);assert.equal(requests,1);
 ready=false;assert.equal((await client.request()).ok,false);assert.equal(requests,1);assert.equal(probes,3);
});
