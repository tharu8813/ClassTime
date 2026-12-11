import { describe,expect,it,vi } from 'vitest';
import { createApp } from '../../src/app.ts';
import { createMultiTeacherReviewRoutes } from '../../src/routes/multi-teacher-review.ts';
import { makeTestApp,bearer } from '../helpers/app.ts';
import { validClaims,nowSeconds,TEST_USER_ID,TEST_SESSION_ID } from '../helpers/tokens.ts';
import { ADMIN_EMAIL_CODE_TTL_MS } from '../../src/auth/admin-email-challenge.ts';

const prefix='/v1/multi-teacher';
const id='10000000-0000-4000-8000-000000000003';
const revision='10000000-0000-4000-8000-000000000004';
const other='10000000-0000-4000-8000-000000000005';
type Row=Record<string,unknown>;
async function fixture(enabled=true,live=true){
  const calls:Row[]=[];
  let reply:Row={status:'none'};
  let sentCode='';
  let savedDigest='';
  let proof=false;
  let denied=false;
  const send=vi.fn(async(input:{recipient:string;code:string;challengeId:string})=>{
    expect(input.recipient).toBe('admin@example.invalid');sentCode=input.code;return true;
  });
  const app=await makeTestApp({
    liveSession:{isLive:async()=>live},
    fetch:async(input,init)=>{
      const path=new URL(String(input)).pathname;
      const args=JSON.parse(String(init?.body)) as Row;
      calls.push(args);
      expect(args.p_actor_id).toBe(TEST_USER_ID);
      expect(args.p_session_id).toBe(TEST_SESSION_ID);
      if(path==='/rest/v1/rpc/review_teacher_bridge'){
        if(args.p_action==='decide'&&!proof) return Response.json({status:'denied'});
        return Response.json(reply);
      }
      expect(path).toBe('/rest/v1/rpc/review_admin_challenge_bridge');
      if(denied)return Response.json({status:'denied'});
      const binding={actorId:TEST_USER_ID,sessionId:TEST_SESSION_ID,challengeId:id,emailRevision:revision,expiresAtMs:Date.now()+ADMIN_EMAIL_CODE_TTL_MS-1000};
      switch(args.p_action){
        case 'authorize':return Response.json({status:'authorized'});
        case 'reserve':
          reservation=binding;
          return Response.json({status:'reserved',...reservation,recipient:'admin@example.invalid'});
        case 'finish':
          savedDigest=String(args.p_digest);
          return Response.json({status:'delivered'});
        case 'read':
          return Response.json(savedDigest?{status:'delivered',...reservation,digest:savedDigest}:{status:'unavailable'});
        case 'consume':
          if(args.p_match===true&&args.p_digest===savedDigest){savedDigest='';proof=true;return Response.json({status:'verified'});}
          return Response.json({status:'incorrect'});
        default:throw new Error('Unexpected RPC');
      }
    },
  },undefined,overrides=>{
    const app=createApp(overrides);
    app.route('/',createMultiTeacherReviewRoutes({enabled,secretHex:'01'.repeat(32),send}));
    return app;
  });
  let reservation:Row={};
  const now=nowSeconds();
  const token=await app.signer.sign(validClaims({iat:now,is_anonymous:false,amr:[{method:'password',timestamp:now-1}]}));
  const request=(path:string,method='GET',body?:unknown)=>app.request(prefix+path,{
    method,headers:{...bearer(token),...(body===undefined?{}:{'Content-Type':'application/json','Content-Length':String(new TextEncoder().encode(JSON.stringify(body)).byteLength)})},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),
  });
  return {app,request,token,calls,send,code:()=>sentCode,reply:(r:Row)=>{reply=r;},deny:()=>{denied=true;}};
}
describe('multi-teacher candidate HTTP routes (disposable test app only)',()=>{
  it('production createApp does not expose any candidate path',async()=>{
    const app=await makeTestApp();
    expect(app.app.routes.some(r=>r.path.startsWith(prefix))).toBe(false);
    const res=await app.request(prefix+'/application');
    expect(res.status).toBe(404);
  });
  it('disabled candidate performs no privileged calls or sends',async()=>{
    const f=await fixture(false);
    expect((await f.request('/application','POST',{})).status).toBe(404);
    expect(f.calls).toHaveLength(0);expect(f.send).not.toHaveBeenCalled();
  });
  it('requires signed token and a live session',async()=>{
    const f=await fixture(true,false);
    expect((await f.app.request(prefix+'/application')).status).toBe(401);
    expect((await f.request('/application')).status).toBe(401);
    expect(f.calls).toHaveLength(0);
  });
  it('retains global missing-length rejection without privileged effects',async()=>{
    const f=await fixture();
    const res=await f.app.request(prefix+'/application',{
      method:'POST',headers:{...bearer(f.token),'Content-Type':'application/json'},body:'{}',
    });
    expect(res.status).toBe(411);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(f.calls).toHaveLength(0);
    expect(f.send).not.toHaveBeenCalled();
  });
  it('validates strict input, never trusts supplied actor identity',async()=>{
    const f=await fixture();
    expect((await f.request('/application','POST',{actorId:other})).status).toBe(400);
    expect((await f.request('/courses/not-a-uuid/invitations','POST',{teacherId:other})).status).toBe(400);
    expect(f.calls).toHaveLength(0);
    f.reply({status:'pending',id});
    const res=await f.request('/application','POST',{});
    expect(res.status).toBe(200);expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({data:{status:'pending',id}});
    expect(f.calls[0]).toMatchObject({p_actor_id:TEST_USER_ID,p_session_id:TEST_SESSION_ID,p_action:'request'});
  });
  it('passes admin proof gate before approval and keeps OTP and digest out of responses',async()=>{
    const f=await fixture();
    const path='/admin/applications/'+id+'/decision';
    expect((await f.request(path,'POST',{decision:'approved'})).status).toBe(403);
    const issued=await f.request('/admin/email/issue','POST',{});
    expect(issued.status).toBe(200);
    const body=await issued.json();
    expect(body).toEqual({data:{challengeId:id,expiresAtMs:expect.any(Number)}});
    expect(f.send).toHaveBeenCalledTimes(1);
    const wrong=f.code()==='000000'?'000001':'000000';
    const bad=await f.request('/admin/email/verify','POST',{challengeId:id,code:wrong});
    expect(await bad.json()).toEqual({data:{verified:false}});
    const good=await f.request('/admin/email/verify','POST',{challengeId:id,code:f.code()});
    expect(await good.json()).toEqual({data:{verified:true}});
    const replay=await f.request('/admin/email/verify','POST',{challengeId:id,code:f.code()});
    expect(await replay.json()).toEqual({data:{verified:false}});
    f.reply({status:'approved'});
    const approved=await f.request(path,'POST',{decision:'approved'});
    expect(approved.status).toBe(200);
    expect(await approved.json()).toEqual({data:{status:'approved'}});
  });
  it('rejects revoked administrator authorization without issuing mail',async()=>{
    const f=await fixture();f.deny();
    expect((await f.request('/admin/email/issue','POST',{})).status).toBe(403);
    expect(f.send).not.toHaveBeenCalled();
  });
  it('passes course and invitee ids only as scoped targets',async()=>{
    const f=await fixture();f.reply({status:'ok',id});
    const res=await f.request('/courses/'+id+'/invitations','POST',{teacherId:other});
    expect(res.status).toBe(200);
    expect(f.calls[0]).toMatchObject({p_action:'invite',p_entity_id:id,p_target_id:other});
    f.reply({status:'unavailable'});
    expect((await f.request('/invitations/'+id+'/response','POST',{decision:'accepted'})).status).toBe(404);
  });
  it('teacher discovery requires narrow query and returns only bounded public identity fields',async()=>{
    const f=await fixture(); const path='/courses/'+id+'/teachers/search';
    for(const body of [{query:'x'},{query:'a@b'},{query:'x'.repeat(81)},{query:'Review',actorId:other}])
      expect((await f.request(path,'POST',body)).status).toBe(400);
    expect(f.calls).toHaveLength(0);
    f.reply({status:'ok',items:[{id:other,display_name:'Review Teacher',email:'hidden@example.invalid'}]});
    const r=await f.request(path,'POST',{query:' Review '});
    expect(r.status).toBe(200);
    expect(r.headers.get('Cache-Control')).toBe('no-store');
    expect(await r.json()).toEqual({data:{status:'ok',items:[{id:other,displayName:'Review Teacher'}]}});
    expect(f.calls[0]).toMatchObject({p_action:'search_teachers',p_entity_id:id,p_target_id:null,p_value:'Review'});
    f.reply({status:'denied'});
    expect((await f.request(path,'POST',{query:'Review'})).status).toBe(403);
    for(const items of [[{id:TEST_USER_ID,display_name:'Self'}],[{id:other,display_name:'hidden@example.invalid'}],Array(21).fill({id:other,display_name:'Review'}),[{id:other,display_name:'Review'},{id:other,display_name:'Review'}]]){
      f.reply({status:'ok',items});expect((await f.request(path,'POST',{query:'Review'})).status).toBe(502);
    }
  });

  it('course roster is owner-scoped, validates cursor and exposes only safe membership fields',async()=>{
    const f=await fixture();const path='/courses/'+id+'/teachers/list';
    const created='2026-12-01T00:00:00Z',expires='2026-12-08T00:00:00Z',accepted='2026-12-02T00:00:00Z';
    const row={id,invitee_id:other,display_name:'Review Teacher',status:'accepted',eligible:true,created_at:created,expires_at:expires,responded_at:accepted,email:'hidden@example.invalid'};
    for(const body of [{cursor:'bad'},{actorId:other},{cursor:null}]) expect((await f.request(path,'POST',body)).status).toBe(400);
    expect(f.calls).toHaveLength(0);
    f.reply({status:'ok',items:[row],nextCursor:null});
    const r=await f.request(path,'POST',{});
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({data:{status:'ok',items:[{id,teacherId:other,displayName:'Review Teacher',status:'accepted',eligible:true,createdAt:created,expiresAt:expires,respondedAt:accepted}],nextCursor:null}});
    expect(f.calls[0]).toMatchObject({p_action:'course_roster',p_entity_id:id,p_value:null});
    f.reply({status:'ok',items:[],nextCursor:null});
    expect((await f.request(path,'POST',{cursor:id})).status).toBe(200);
    expect(f.calls[1]).toMatchObject({p_action:'course_roster',p_value:id});
    f.reply({status:'denied'});
    expect((await f.request(path,'POST',{})).status).toBe(403);
    for(const bad of [{items:[row],nextCursor:id},{items:[{...row,status:'pending'}],nextCursor:null},{items:[{...row,eligible:'true'}],nextCursor:null},{items:[row,row],nextCursor:null}]){
      f.reply({status:'ok',...bad});expect((await f.request(path,'POST',{})).status).toBe(502);
    }
  });

});
