'use strict';
// Review registration is deliberately not a production feature flag.
const {createCollaborationReviewSessionPort}=require('./collaboration-review-session.cjs');
const {registerCollaborationReviewHandlers}=require('./collaboration-review-ipc.cjs');
const {createManagedFileReviewPolicy}=require('./managed-file-review-policy.cjs');
function loopback(value){
 try{
  const u=new URL(value);
  return ['http:','https:'].includes(u.protocol)&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)&&
    !u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/'?u.origin:null;
 }catch{return null;}
}
function allowsLocalCollaborationReview({packaged=true,role,env={},config}={}){
 return packaged===false&&role==='teacher'&&env.CLASSTIME_MULTI_TEACHER_REVIEW==='1'&&
  config?.source==='development'&&config.invalid!==true&&config.authConfigured===true&&config.apiConfigured===true&&
  Boolean(loopback(config.apiBaseUrl)&&loopback(config.supabaseUrl))&&
  (!config.webAccountUrl||Boolean(loopback(config.webAccountUrl)));
}
function registerLocalCollaborationReview({ipc,workspaceApi,services,userData,fetch,version,isolatedProfile=false,...gate}={}){
 if(isolatedProfile!==true||!allowsLocalCollaborationReview({...gate,config:services?.config})||!services?.api)return false;
 const sessionPort=createCollaborationReviewSessionPort({review:true,config:services.config,auth:services.auth,fetch,version});
 if(!sessionPort)return false;
 const policy=createManagedFileReviewPolicy({review:true,userData,auth:services.auth,api:services.api});
 workspaceApi.setCloudReviewPolicy(policy);
 return registerCollaborationReviewHandlers(ipc,{review:true,sessionPort});
}
module.exports={allowsLocalCollaborationReview,registerLocalCollaborationReview};
