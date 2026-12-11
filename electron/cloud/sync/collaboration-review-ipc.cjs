'use strict';
// Candidate registration: caller MUST supply guardTeacherIpc and an immutable
// session-bound transport (not the mutable global auth client). Not mounted.
const {randomUUID}=require('node:crypto');
const {CloudError,messageFor}=require('../errors.cjs');
const CHANNELS=Object.freeze({
 session:'cloud:workspace-collaboration-session',
 invite:'cloud:workspace-collaboration-invite',
 inbox:'cloud:workspace-collaboration-inbox',
 roster:'cloud:workspace-collaboration-roster',
 search:'cloud:workspace-collaboration-search',
 respond:'cloud:workspace-collaboration-respond',
 end:'cloud:workspace-collaboration-end'
});
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id=v=>typeof v==='string'&&UUID.test(v)&&v!=='00000000-0000-0000-0000-000000000000';
function validate(payload,keys){
 if(payload===undefined&&keys.length===0)return {};
 if(!payload||Object.getPrototypeOf(payload)!==Object.prototype||Object.keys(payload).length!==keys.length||keys.some(k=>!Object.hasOwn(payload,k)))throw new CloudError('invalid_request');
 return payload;
}
function registerCollaborationReviewHandlers(ipc,{review=false,sessionPort}={}){
 if(review!==true)return false;
 if(typeof sessionPort?.capture!=='function'||typeof sessionPort?.isCurrent!=='function')throw new TypeError('Bound review session port required');
 let busy=false;
 // One current opaque lease per trusted webContents. Neither an account ID nor
 // any authentication credential leaves the main process. A new lease replaces
 // the previous one, even if the same account is still signed in.
 const leases=new WeakMap();
 ipc.handle(CHANNELS.session,async(event,payload)=>{
  try{
   const {loginGeneration}=validate(payload,['loginGeneration']);
   if(!Number.isSafeInteger(loginGeneration)||loginGeneration<0)throw new CloudError('invalid_request');
   if(busy)throw new CloudError('busy');
   leases.delete(event.sender);
   const session=sessionPort.capture(loginGeneration);
   if(!session?.client||!sessionPort.isCurrent(session))throw new CloudError('unauthorized');
   const reviewSessionId=randomUUID();
   leases.set(event.sender,{reviewSessionId,session});
   return {ok:true,reviewSessionId};
  }catch(e){
   const code=e instanceof CloudError?e.code:'internal';
   return {ok:false,error:{code,message:messageFor(code)}};
  }
 });
 function bind(channel,keys,run){
  ipc.handle(channel,async(event,payload)=>{
   try{
    const {reviewSessionId,...args}=validate(payload,['reviewSessionId',...keys]);
    if(!id(reviewSessionId))throw new CloudError('invalid_request');
    const lease=leases.get(event.sender);
    if(!lease||lease.reviewSessionId!==reviewSessionId||!sessionPort.isCurrent(lease.session))throw new CloudError('sync_cancelled');
    if(busy)throw new CloudError('busy');
    const session=lease.session;
    busy=true;
    try{
      const result=await run(session.client,args);
      if(leases.get(event.sender)!==lease||!sessionPort.isCurrent(session))throw new CloudError('sync_cancelled');
      return {ok:true,...result};
    }finally{busy=false;}
   }catch(e){
    const code=e instanceof CloudError?e.code:'internal';
    return {ok:false,error:{code,message:messageFor(code)}};
   }
  });
 }
 bind(CHANNELS.invite,['workspaceId','teacherId'],async(c,p)=>{
  if(!id(p.workspaceId)||!id(p.teacherId))throw new CloudError('invalid_request');
  return {invitation:await c.invite(p)};
 });
 bind(CHANNELS.inbox,[],async(c)=>({items:await c.inbox()}));
 bind(CHANNELS.roster,['workspaceId','cursor'],async(c,p)=>{
  if(!id(p.workspaceId)||(p.cursor!==null&&!id(p.cursor)))throw new CloudError('invalid_request');
  return await c.courseRoster(p);
 });
 bind(CHANNELS.search,['workspaceId','query'],async(c,p)=>{
  if(!id(p.workspaceId)||typeof p.query!=='string'||p.query.trim().length<2||p.query.trim().length>80||/[\u0000-\u001f\u007f@]/.test(p.query))throw new CloudError('invalid_request');
  return {items:await c.searchTeachers({workspaceId:p.workspaceId,query:p.query.trim()})};
 });
 bind(CHANNELS.respond,['invitationId','decision'],async(c,p)=>{
  if(!id(p.invitationId)||!['accepted','declined'].includes(p.decision))throw new CloudError('invalid_request');
  return await c.respond(p);
 });
 bind(CHANNELS.end,['invitationId'],async(c,p)=>{
  if(!id(p.invitationId))throw new CloudError('invalid_request');
  return await c.end(p);
 });
 return true;
}
module.exports={CHANNELS,registerCollaborationReviewHandlers};
