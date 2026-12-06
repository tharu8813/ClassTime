'use strict';
// Only newly marked host metadata is eligible for automatic reclamation. Never
// sweep arbitrary ct-* directories, projects, caches, or the student's work.
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {readRegularFile}=require('./file-security.cjs');
const MARKER='owner.json';
const NAMES=new Set([MARKER,'request.json','status.json','cancel']);
const VALID=/^ct-(?:host|ai-host)-[A-Za-z0-9]{6}$/;
const GRACE=24*60*60*1000;
async function createHostMetadata(prefix,root=os.tmpdir()){
  if(!['ct-host-','ct-ai-host-'].includes(prefix))throw Error('임시 실행 폴더 이름 오류');
  const dir=await fs.mkdtemp(path.join(root,prefix));
  try{
    const marker=await fs.open(path.join(dir,MARKER),'wx',0o600);
    try{await marker.writeFile(JSON.stringify({version:1,pid:process.pid,createdAt:Date.now()}));await marker.sync();}
    finally{await marker.close();}
    return dir;
  }catch(error){await fs.rm(dir,{recursive:true,force:true});throw error;}
}
// PID reuse is conservative: any live/inaccessible PID preserves the folder.
function processGone(pid){
  try{process.kill(pid,0);return false;}catch(error){return error.code==='ESRCH';}
}
async function inspectMetadata(dir,{now=Date.now(),gone=processGone}={}){
  const info=await fs.lstat(dir);
  if(!info.isDirectory()||info.isSymbolicLink()||!VALID.test(path.basename(dir)))return null;
  const marker=JSON.parse((await readRegularFile(path.join(dir,MARKER),4096)).toString('utf8'));
  if(marker.version!==1||!Number.isSafeInteger(marker.pid)||marker.pid<=0||marker.pid>0xffffffff||
    !Number.isSafeInteger(marker.createdAt)||marker.createdAt<=0||now-marker.createdAt<GRACE||!gone(marker.pid))return null;
  const entries=await fs.readdir(dir,{withFileTypes:true});
  // A recovery journal, live helper lock, or any unknown entry is a reason
  // to leave the entire directory alone. Do not follow links or hardlinks.
  for(const entry of entries){
    if(!NAMES.has(entry.name)||!entry.isFile()||entry.isSymbolicLink())return null;
    const stat=await fs.lstat(path.join(dir,entry.name));
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)return null;
  }
  if(!entries.some(entry=>entry.name===MARKER))return null;
  // A missing status or unconfirmed Job drain can mean a helper is still
  // shutting down. Only reclaim explicitly completed executions.
  if(!entries.some(entry=>entry.name==='status.json'))return null;
  const status=JSON.parse((await readRegularFile(path.join(dir,'status.json'),65536)).toString('utf8').replace(/^\uFEFF/,''));
  if(status.created!==true||status.jobDrained!==true)return null;
  return {entries:entries.map(entry=>entry.name),dev:info.dev,ino:info.ino};
}
async function recoverHostMetadata({root=os.tmpdir(),now=Date.now(),gone=processGone}={}){
  const canonical=await fs.realpath(root);
  const outcome={removed:0,retained:0};
  for(const entry of await fs.readdir(canonical,{withFileTypes:true})){
    if(!VALID.test(entry.name)||!entry.isDirectory()||entry.isSymbolicLink())continue;
    const dir=path.join(canonical,entry.name);
    try{
      const first=await inspectMetadata(dir,{now,gone});
      if(!first){outcome.retained++;continue;}
      // Repeat the checks before removing, and unlink only known regular
      // files. Never perform recursive deletion during startup recovery.
      const last=await inspectMetadata(dir,{now,gone});
      if(!last||first.dev!==last.dev||first.ino!==last.ino||
        JSON.stringify(first.entries)!==JSON.stringify(last.entries)){outcome.retained++;continue;}
      for(const name of last.entries.filter(name=>name!==MARKER))await fs.unlink(path.join(dir,name));
      await fs.unlink(path.join(dir,MARKER));
      await fs.rmdir(dir);
      outcome.removed++;
    }catch{outcome.retained++;}
  }
  return outcome;
}
module.exports={createHostMetadata,recoverHostMetadata,inspectMetadata,GRACE};
