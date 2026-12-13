// Review-only desktop transport. Not registered in the Electron IPC bridge.
// Inject the existing main-process authenticated API client only after cutover.
'use strict';
const {CloudError}=require('../errors.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validId=v=>typeof v==='string'&&UUID.test(v)&&v!=='00000000-0000-0000-0000-000000000000';
const requireId=v=>{if(!validId(v))throw new CloudError('invalid_request');return v;};
const invalid=()=>new CloudError('upstream_unavailable');
const row=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function createCollaborationReviewClient({api,review=false}={}){
  async function call(method,path,body,signal){
    if(review!==true||typeof api?.request!=='function')throw new CloudError('feature_disabled');
    const res=await api.request(method,'/v1/multi-teacher'+path,{...(body===undefined?{}:{body}),signal});
    if(!row(res?.data))throw invalid();
    return res.data;
  }
  return Object.freeze({
    async courseRoster({workspaceId,cursor=null,signal}={}){
      if(cursor!==null&&!validId(cursor))throw new CloudError('invalid_request');
      const r=await call('POST','/courses/'+requireId(workspaceId)+'/teachers/list',cursor===null?{}:{cursor},signal);
      if(r.status!=='ok'||!Array.isArray(r.items)||r.items.length>50)throw invalid();
      let last=cursor;const seen=new Set();
      const items=r.items.map(x=>{
        if(!row(x)||!validId(x.id)||!validId(x.teacherId)||seen.has(x.teacherId)||(last!==null&&x.id<=last)||
          typeof x.displayName!=='string'||[...x.displayName].length<1||[...x.displayName].length>100||/[\u0000-\u001f\u007f@]/.test(x.displayName)||
          !['pending','accepted'].includes(x.status)||typeof x.eligible!=='boolean'||
          typeof x.createdAt!=='string'||typeof x.expiresAt!=='string'||!Number.isFinite(Date.parse(x.createdAt))||
          !(Date.parse(x.expiresAt)>Date.parse(x.createdAt))||
          (x.status==='pending'?x.respondedAt!==null:typeof x.respondedAt!=='string'||!(Date.parse(x.respondedAt)>=Date.parse(x.createdAt)&&Date.parse(x.respondedAt)<Date.parse(x.expiresAt))))throw invalid();
        last=x.id;seen.add(x.teacherId);
        return {id:x.id,teacherId:x.teacherId,displayName:x.displayName,status:x.status,eligible:x.eligible,createdAt:x.createdAt,expiresAt:x.expiresAt,respondedAt:x.respondedAt};
      });
      if(r.nextCursor!==null&&(!validId(r.nextCursor)||items.length!==50||r.nextCursor!==last))throw invalid();
      return {items,nextCursor:r.nextCursor};
    },
    async searchTeachers({workspaceId,query,signal}={}){
      if(typeof query!=='string')throw new CloudError('invalid_request');
      const text=query.trim();
      if(text.length<2||text.length>80||/[\u0000-\u001f\u007f@]/.test(text))throw new CloudError('invalid_request');
      const r=await call('POST','/courses/'+requireId(workspaceId)+'/teachers/search',{query:text},signal);
      if(r.status!=='ok'||!Array.isArray(r.items)||r.items.length>20)throw invalid();
      const seen=new Set();
      return r.items.map(x=>{
        if(!row(x)||!validId(x.id)||seen.has(x.id)||typeof x.displayName!=='string'||[...x.displayName].length<1||[...x.displayName].length>100||x.displayName.includes('@'))throw invalid();
        seen.add(x.id);
        return {id:x.id,displayName:x.displayName};
      });
    },
    async invite({workspaceId,teacherId,signal}={}){
      const r=await call('POST','/courses/'+requireId(workspaceId)+'/invitations',{teacherId:requireId(teacherId)},signal);
      if(r.status!=='ok'||!validId(r.id))throw invalid();
      return {id:r.id};
    },
    async inbox({signal}={}){
      const r=await call('GET','/invitations',undefined,signal);
      if(r.status!=='ok'||!Array.isArray(r.items)||r.items.length>100)throw invalid();
      const seen=new Set();
      return r.items.map(x=>{
        if(!row(x)||!validId(x.id)||seen.has(x.id)||!validId(x.workspaceId)||!validId(x.inviterId)||
          typeof x.title!=='string'||x.title.length>150||typeof x.createdAt!=='string'||typeof x.expiresAt!=='string'||
          !Number.isFinite(Date.parse(x.createdAt))||!Number.isFinite(Date.parse(x.expiresAt))||
          Date.parse(x.expiresAt)<=Date.parse(x.createdAt))throw invalid();
        seen.add(x.id);
        return {id:x.id,workspaceId:x.workspaceId,inviterId:x.inviterId,title:x.title,createdAt:x.createdAt,expiresAt:x.expiresAt};
      });
    },
    async respond({invitationId,decision,signal}={}){
      if(!['accepted','declined'].includes(decision))throw new CloudError('invalid_request');
      const r=await call('POST','/invitations/'+requireId(invitationId)+'/response',{decision},signal);
      if(r.status!==decision&&r.status!=='expired')throw invalid();
      return {status:r.status};
    },
    async end({invitationId,signal}={}){
      const r=await call('DELETE','/invitations/'+requireId(invitationId),undefined,signal);
      if(!['canceled','revoked'].includes(r.status))throw invalid();
      return {status:r.status};
    }
  });
}
module.exports={createCollaborationReviewClient};
