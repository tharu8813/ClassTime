import { describe, expect, it } from 'vitest';
import entry, { createOnlineEntry } from '../../src/online-entry.ts';
import defaultEntry from '../../src/index.ts';
import type { AppDeps } from '../../src/deps.ts';
const commit='a'.repeat(40);
const createBoundEntry=(overrides:Partial<AppDeps>={})=>createOnlineEntry(overrides,commit);
const approval='d1000000-0000-4000-8000-000000000001';
const project='https://ubwtikzzocuusknonxwp.supabase.co';
const secret='01'.repeat(32);
const base={
 BUILD_COMMIT:commit,ONLINE_PROMOTION_APPROVAL_ID:approval,SUPABASE_URL:project,
 REVIEW_ADMIN_CHALLENGE_SECRET:secret,MIN_CLIENT_VERSION:'2.0.1',
 SUPABASE_SECRET_KEY:'synthetic-db-key',RATE_LIMIT_PROMOTION:{limit:async()=>({success:true})},
} as unknown as Env;
const ctx={waitUntil(){},passThroughOnException(){}} as unknown as ExecutionContext;
type Incoming=Request<unknown,IncomingRequestCfProperties>;
const req=(path='/v1/health',init?:RequestInit)=>new Request('https://api.example.invalid'+path,init) as unknown as Incoming;
const blocked=async(r:Response)=>{
 expect(r.status).toBe(503);
 expect(r.headers.has('X-ClassTime-Classroom')).toBe(false);
 expect(r.headers.get('Cache-Control')).toBe('no-store');
};
describe('online Worker approval boundary',()=>{
 it('missing/invalid secret, commit, project, approval or limiter never reaches the DB',async()=>{
  let calls=0;
  const handler=createBoundEntry({fetch:async()=>{calls++;return Response.json(true);}});
  for(const changes of [
    {REVIEW_ADMIN_CHALLENGE_SECRET:undefined},{REVIEW_ADMIN_CHALLENGE_SECRET:'0'.repeat(64)},
    {REVIEW_ADMIN_CHALLENGE_SECRET:'AB'.repeat(32)},{REVIEW_ADMIN_CHALLENGE_SECRET:'01'.repeat(31)},
    {BUILD_COMMIT:'dev'},{BUILD_COMMIT:'0'.repeat(40)},{BUILD_COMMIT:'A'.repeat(40)},
    {SUPABASE_URL:'https://other.invalid'},{SUPABASE_URL:project+'/path'},
    {ONLINE_PROMOTION_APPROVAL_ID:undefined},{ONLINE_PROMOTION_APPROVAL_ID:'bad'},
    {ONLINE_PROMOTION_APPROVAL_ID:'00000000-0000-0000-0000-000000000000'},
    {RATE_LIMIT_PROMOTION:undefined},{RATE_LIMIT_PROMOTION:{limit:async()=>{throw Error('unavailable');}}},
  ]){
    await blocked(await handler.fetch(req(),{...base,...changes} as unknown as Env,ctx));
  }
  expect(calls).toBe(0);
  const limited=await handler.fetch(req(),{...base,RATE_LIMIT_PROMOTION:{limit:async()=>({success:false})}} as unknown as Env,ctx);
  expect(limited.status).toBe(429);expect(calls).toBe(0);
 });
 it('requires a fresh literal true from the exact server RPC for every request',async()=>{
  let value:unknown=true;const calls:unknown[]=[];
  const handler=createBoundEntry({fetch:async(input,init)=>{
    expect(String(input)).toBe(project+'/rest/v1/rpc/multi_teacher_promotion_allowed');
    expect(init?.method).toBe('POST');expect(init?.redirect).toBe('manual');
    const headers=new Headers(init?.headers);
    expect(headers.get('Content-Profile')).toBe('api');expect(headers.get('apikey')).toBe('synthetic-db-key');
    expect(headers.get('Authorization')).toBeNull();
    const body=JSON.parse(String(init?.body));calls.push(body);
    expect(body).toEqual({p_deployment_commit:commit,p_approval_id:approval});
    return Response.json(value);
  }});
  const r=await handler.fetch(req('/v1/health',{headers:{'X-Approval-Id':'ignored','X-ClassTime-Classroom':'ignored'}}),base,ctx);
  expect(r.status).toBe(200);expect(r.headers.get('X-ClassTime-Classroom')).toBe('private-multi-teacher-v1');
  expect(r.headers.get('X-ClassTime-Admin-Auth')).toBe('disabled');
  value=false;
  await blocked(await handler.fetch(req(),base,ctx));
  await blocked(await handler.fetch(req('/v1/multi-teacher/application'),base,ctx));
  await blocked(await handler.fetch(req('/v1/multi-teacher/application',{method:'OPTIONS'}),base,ctx));
  for(const invalid of [null,'true',1,{allowed:true},[true]]){
    value=invalid;await blocked(await handler.fetch(req(),base,ctx));
  }
  expect(calls).toHaveLength(9);
  value=true;
  expect((await handler.fetch(req('/v1/multi-teacher/application'),base,ctx)).status).toBe(401);
  expect((await defaultEntry.fetch(req(),base,ctx)).headers.has('X-ClassTime-Classroom')).toBe(false);
 });
 it('fails closed on missing DB key, unavailable RPC, invalid JSON and redirects',async()=>{
  for(const fetch of [
    async()=>new Response(null,{status:404}),
    async()=>new Response(null,{status:503}),
    async()=>new Response('not-json'),
    async()=>new Response(null,{status:302,headers:{Location:'https://other.invalid'}}),
    async()=>{throw Error('synthetic timeout');},
  ]){
    await blocked(await createBoundEntry({fetch}).fetch(req(),base,ctx));
  }
  const handler=createBoundEntry({fetch:async()=>{throw Error('must not fetch');}});
  await blocked(await handler.fetch(req(),{...base,SUPABASE_SECRET_KEY:undefined},ctx));
 });
 it('cannot activate an unstamped or differently stamped bundle by changing environment variables',async()=>{
  let calls=0;
  const fetch=async()=>{calls++;return Response.json(true);};
  for(const built of ['unbound','b'.repeat(40),'0'.repeat(40),'A'.repeat(40)]){
    await blocked(await createOnlineEntry({fetch},built).fetch(req(),base,ctx));
  }
  await blocked(await entry.fetch(req(),base,ctx));
  expect(calls).toBe(0);
  const handler=createOnlineEntry({fetch},commit);
  expect((await handler.fetch(req(),base,ctx)).status).toBe(200);
  await blocked(await handler.fetch(req(),{...base,BUILD_COMMIT:'b'.repeat(40)},ctx));
  expect(calls).toBe(1);
 });
 it('default unconfigured entry does not advertise readiness',async()=>{
  await blocked(await entry.fetch(req(),{BUILD_COMMIT:'dev'} as Env,ctx));
 });
});

describe('online candidate scheduled boundary',()=>{
 it('does not start any job or read provider bindings even for a stale trigger',()=>{
  const env=new Proxy({} as Env,{get(){throw Error('Unexpected environment access');}});
  const execution={waitUntil(){throw Error('Unexpected scheduled job');}} as unknown as ExecutionContext;
  const controller={scheduledTime:0,cron:'*/5 * * * *',noRetry(){}} as ScheduledController;
  expect(()=>entry.scheduled(controller,env,execution)).not.toThrow();
 });
});
