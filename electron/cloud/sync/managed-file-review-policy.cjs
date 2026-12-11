'use strict';
// Review-only entry guard, not a filesystem DRM mechanism. A file already
// exported or copied outside ClassTime cannot be remotely erased.
const fs=require('node:fs');
const path=require('node:path');
const {WorkspaceStore}=require('../../../core/workspace-store.cjs');
const {accountIdHash}=require('./cache.cjs');
const {createWorkspaceClient}=require('./workspace-client.cjs');
const {CloudError}=require('../errors.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function inside(root,target){
 const relative=path.relative(root,target);
 return relative===''||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep));
}
function createManagedFileReviewPolicy({review=false,userData,auth,api}={}){
 if(review!==true)return null;
 if(!userData||typeof auth?.getAccountId!=='function'||typeof auth?.getLoginGeneration!=='function'||!api)throw new TypeError('Review account guard required');
 const root=path.resolve(userData,'cloud-workspaces');
 const workspaceClient=createWorkspaceClient({api});
 function inspect(filename){
  const target=fs.realpathSync.native(path.resolve(filename));
  const stat=fs.statSync(target,{bigint:true});
  if(!stat.isFile()||stat.nlink>1n)throw new CloudError('invalid_request');
  let canonicalRoot=root;
  try{canonicalRoot=fs.realpathSync.native(root);}catch(e){if(e.code!=='ENOENT')throw e;}
  const managed=inside(root,path.resolve(filename))||inside(canonicalRoot,target);
  const store=new WorkspaceStore(target,{readOnly:true});
  let link;
  try{link=store.getCloudLink();}finally{store.close();}
  return {target,managed,canonicalRoot,link,identity:[stat.dev,stat.ino,stat.birthtimeNs].join(':')};
 }
 // Do not expose cloud titles/paths via a global recent list, even for the
 // current account. Its authoritative cloud list is the navigation surface.
 function recentVisible(record){
  if(record?.source==='cloud'||record?.cloudWorkspaceId)return false;
  try{const info=inspect(record.path);return !info.managed&&!info.link;}catch{return false;}
 }
 async function authorize(filename){
  const info=inspect(filename);
  if(!info.managed&&!info.link)return Object.freeze({assertCurrent(){}});
  const account=auth.getAccountId(),generation=auth.getLoginGeneration();
  if(!account)throw new CloudError('unauthorized');
  const hash=accountIdHash(account);
  if(!info.link||info.link.accountIdHash!==hash||!UUID.test(info.link.cloudWorkspaceId))throw new CloudError('account_mismatch');
  if(info.managed&&!inside(path.join(info.canonicalRoot,hash),info.target))throw new CloudError('account_mismatch');
  const assertCurrent=()=>{
   if(auth.getAccountId()!==account||auth.getLoginGeneration()!==generation)throw new CloudError('sync_cancelled');
  };
  const checkFile=()=>{
   assertCurrent();
   const next=inspect(filename);
   if(next.target!==info.target||next.identity!==info.identity||next.link?.accountIdHash!==hash||
      next.link?.cloudWorkspaceId!==info.link.cloudWorkspaceId)throw new CloudError('sync_cancelled');
  };
  const verify=async()=>{
   checkFile();
   const remote=await workspaceClient.getWorkspace({workspaceId:info.link.cloudWorkspaceId});
   checkFile();
   if(remote.workspace?.id!==info.link.cloudWorkspaceId||remote.workspace.deletedAt)throw new CloudError('not_found');
  };
  await verify();
  return Object.freeze({assertCurrent,checkFile,verify});
 }
 return Object.freeze({recentVisible,authorize});
}
module.exports={createManagedFileReviewPolicy};
