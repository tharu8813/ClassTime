'use strict';
// Candidate registration: caller MUST supply guardTeacherIpc and an immutable
// session-bound transport (not the mutable global auth client). Not mounted.
const {CloudError,messageFor}=require('../errors.cjs');
const CHANNELS=Object.freeze({
 invite:'cloud:workspace-collaboration-invite',
 inbox:'cloud:workspace-collaboration-inbox',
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
 function bind(channel,keys,run){
  ipc.handle(channel,async(_event,payload)=>{
   try{
    const args=validate(payload,keys);
    if(busy)throw new CloudError('busy');
    const session=sessionPort.capture();
    if(!session?.client||!sessionPort.isCurrent(session))throw new CloudError('unauthorized');
    busy=true;
    try{
      const result=await run(session.client,args);
      if(!sessionPort.isCurrent(session))throw new CloudError('sync_cancelled');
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
