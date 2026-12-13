'use strict';
// Disposable local integration only. The production main/preload do not
// register these channels. Never accept a renderer-supplied endpoint or token.
const {createApiClient}=require('../api-client.cjs');
const {CloudError}=require('../errors.cjs');
const {allowsPackagedCollaboration}=require('../config.cjs');
const {createCollaborationReviewClient}=require('./collaboration-review-client.cjs');
function loopback(value){
 try {
  const u=new URL(value);
  return ['http:','https:'].includes(u.protocol)&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)&&
   !u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/'?u.origin:null;
 }catch{return null;}
}
// Installed online candidate: only a config object produced from the fixed,
// integrity-checked build marker (never env or renderer input) is accepted.
function installedBase(config){
 if(!allowsPackagedCollaboration(config))return null;
 try{const u=new URL(config.apiBaseUrl);return u.protocol==='https:'?u.origin:null;}catch{return null;}
}
function createCollaborationReviewSessionPort({review=false,installed=false,config,auth,fetch,version='0.0.0',now=Date.now}={}){
 const base=installed===true?installedBase(config):loopback(config?.apiBaseUrl);
 const local=installed!==true&&config?.source==='development'&&Boolean(loopback(config?.supabaseUrl));
 if(review!==true||!(local||(installed===true&&base))||!base||
    typeof auth?.captureReviewSession!=='function'||typeof fetch!=='function')return null;
 const bindings=new WeakMap();
 return Object.freeze({
  capture(expectedGeneration){
   if(expectedGeneration!==undefined&&auth.getLoginGeneration?.()!==expectedGeneration)return null;
   const binding=auth.captureReviewSession();
   if(!binding||!binding.isCurrent())return null;
   const api=createApiClient({baseUrl:base,auth:binding,fetch,role:'teacher',version,now});
   // The shared client's network retry is disabled for every review request.
   // The bound auth port also refuses a 401 refresh, including DELETE retries.
   const client=createCollaborationReviewClient({review:true,api:{
    async request(method,path,options){
     if(!binding.isCurrent())throw new CloudError('sync_cancelled');
     const response=await api.request(method,path,{...options,retry:false});
     if(!binding.isCurrent())throw new CloudError('sync_cancelled');
     return response;
    }
   }});
   const session=Object.freeze({client});
   bindings.set(session,binding);
   return session;
  },
  isCurrent(session){return bindings.get(session)?.isCurrent()===true;}
 });
}
module.exports={createCollaborationReviewSessionPort};
