import test from 'node:test';
import assert from 'node:assert/strict';
import {createAdminLocalAuth,createAdminOnlineAuth} from '../assets/teacher-admin-local-auth.mjs';
import {createAdminTeacherReviewApi,createAdminTeacherReviewSession} from '../assets/teacher-admin-review-api.mjs';
import {ONLINE_ADMIN_ENDPOINTS,ONLINE_ADMIN_PROFILE,probeOnlineAdmin} from '../assets/teacher-admin-online-profile.mjs';
const {admin,api,auth}=ONLINE_ADMIN_ENDPOINTS;
const config={teacherReview:ONLINE_ADMIN_PROFILE,apiBaseUrl:api,authBaseUrl:auth,publishableKey:'sb_publishable_'+'x'.repeat(32)};
const creds={email:'review@example.invalid',password:'synthetic'};
const health=(ready)=>new Response(null,{headers:{'X-ClassTime-Classroom':ONLINE_ADMIN_PROFILE,'X-ClassTime-Admin-Auth':ready?'ready':'disabled'}});
test('online admin exact origin and current disabled mail never send a password',async()=>{
 const calls=[];
 const fetchImpl=async(url,options)=>{calls.push({url,options});return health(false);};
 for(const invalid of [{...config,teacherReview:'local'},{...config,apiBaseUrl:api+'/path'},{...config,authBaseUrl:'https://other.invalid'}]){
  assert.equal(createAdminOnlineAuth({config:invalid,documentOrigin:admin,fetchImpl}),null);
 }
 assert.equal(createAdminOnlineAuth({config,documentOrigin:'https://other.invalid',fetchImpl}),null);
 assert.equal(createAdminLocalAuth({config,documentOrigin:admin,fetchImpl}),null);
 assert.equal(await probeOnlineAdmin(config,admin,fetchImpl),false);
 const client=createAdminOnlineAuth({config,documentOrigin:admin,fetchImpl});
 assert.equal((await client.signInWithPassword(creds)).ok,false);
 assert.equal(calls.length,2);
 for(const call of calls){
  assert.equal(call.url,api+'/v1/health');assert.equal(call.options.headers,undefined);
  assert.equal(call.options.body,undefined);assert.equal(call.options.redirect,'error');
 }
});
test('synthetic readiness permits only fixed auth and admin routes, and loss blocks bearer',async()=>{
 let ready=true;const calls=[];
 const fetchImpl=async(url,options)=>{
  calls.push({url,options});
  if(url.endsWith('/v1/health'))return health(ready);
  if(url.startsWith(auth+'/auth/v1/token?'))return Response.json({access_token:'synthetic-token',expires_in:60});
  if(url.startsWith(auth+'/auth/v1/logout?'))return new Response(null,{status:204});
  return Response.json({data:{status:'ok',items:[],nextCursor:null}});
 };
 const client=createAdminOnlineAuth({config,documentOrigin:admin,fetchImpl,now:()=>1000});
 const adapter=createAdminTeacherReviewApi({auth:client,base:api,onlineConfig:config,documentOrigin:admin,now:()=>1000});
 const session=createAdminTeacherReviewSession({auth:client,api:adapter,now:()=>1000});
 assert.equal(await session.signIn(creds.email,creds.password),true);
 assert.equal(calls[1].url,auth+'/auth/v1/token?grant_type=password');
 assert.equal(await session.apply('approved'),false);
 assert.equal((await adapter.directory({})).ok,true);
 assert.equal(calls.at(-1).options.headers.get('Authorization'),'Bearer synthetic-token');
 await assert.rejects(client.authorizedFetch(api+'/v1/multi-teacher/admin/teachers/list',{method:'DELETE'}));
 await assert.rejects(client.authorizedFetch(auth+'/v1/multi-teacher/admin/applications'));
 ready=false;
 assert.equal((await adapter.directory({})).ok,false);
 assert.equal(calls.at(-1).url,api+'/v1/health');
 assert.equal(calls.at(-1).options.headers,undefined);
 assert.equal(await session.signOut(),true);
 assert.equal(calls.at(-1).url,auth+'/auth/v1/logout?scope=local');
});
