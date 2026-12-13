'use strict';
// Offline review artifact integrity only. Never executes JS or SQL, contacts
// a provider, verifies a signature, or authorizes deployment/restoration.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {buildVersionedCandidate}=require('./build-online-migration-review.cjs');
const inventory=require('../docs/backend/ONLINE_RELEASE_SQL.json');
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const STATUS='UNAPPROVED REVIEW ONLY; deploymentAuthorized=false; canRestore=false\n';
const meta=['checkout-commit.txt','STATUS.txt','SHA256SUMS'];
const commitFormat=/^[a-f0-9]{40}$/;
const digestFormat=/^[a-f0-9]{64}$/;
function verifyReviewArtifact(root,kind,expectedCommit,expectedDigest){
  if(!['bundle','sql'].includes(kind)||typeof expectedCommit!=='string'||
     !commitFormat.test(expectedCommit)||/^0+$/.test(expectedCommit)||
     typeof expectedDigest!=='string'||!digestFormat.test(expectedDigest)){
    throw Error('Invalid independent review identity');
  }
  const dir=fs.lstatSync(root);
  if(!dir.isDirectory()||dir.isSymbolicLink())throw Error('Unsafe review directory');
  const names=fs.readdirSync(root);
  const payloads=names.filter(name=>!meta.includes(name));
  if(names.length!==4||payloads.length!==1||!meta.every(name=>names.includes(name)))
    throw Error('Unexpected review artifact files');
  const payload=payloads[0];
  if(!(kind==='bundle'?/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.js$/:/^\d{14}_classtime_online_schema_candidate_rehearsal\.sql$/).test(payload))
    throw Error('Unexpected review artifact payload');
  function read(name,limit){
    const file=path.join(root,name);
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size<1||stat.size>limit)
      throw Error('Unsafe review artifact file');
    const data=fs.readFileSync(file);
    if(data.length!==stat.size||data.length>limit)throw Error('Review artifact changed during read');
    return data;
  }
  const commit=read('checkout-commit.txt',128);
  const status=read('STATUS.txt',256);
  const bytes=read(payload,16*1024*1024);
  if(commit.toString('utf8')!==expectedCommit+'\n'||status.toString('utf8')!==STATUS)
    throw Error('Review identity or status mismatch');
  const digest=sha256(bytes);
  if(digest!==expectedDigest)throw Error('Independent payload digest mismatch');
  const list=read('SHA256SUMS',2048).toString('utf8');
  if(!list.endsWith('\n'))throw Error('Invalid checksum list');
  const lines=list.slice(0,-1).split('\n');
  const expected=new Map([[payload,digest],['checkout-commit.txt',sha256(commit)],['STATUS.txt',sha256(status)]]);
  if(lines.length!==expected.size)throw Error('Invalid checksum list');
  for(const line of lines){
    const entry=/^([a-f0-9]{64})  ([A-Za-z0-9._-]+)$/.exec(line);
    if(!entry||expected.get(entry[2])!==entry[1])throw Error('Review checksum mismatch');
    expected.delete(entry[2]);
  }
  if(expected.size!==0)throw Error('Incomplete checksum list');
  if(kind==='bundle'){
    if(!bytes.includes(Buffer.from(expectedCommit,'ascii')))throw Error('Bundle commit stamp missing');
  }else{
    // Compare the complete bytes, not source markers or a self-reported hash.
    if(!bytes.equals(Buffer.from(buildVersionedCandidate(inventory),'utf8')))
      throw Error('SQL differs from pinned review source');
  }
  return {status:'review_artifact_verified',kind,checkoutCommit:expectedCommit,payloadSha256:digest,deploymentAuthorized:false,canRestore:false};
}
module.exports={verifyReviewArtifact};
if(require.main===module){
  try{
    const [kind,root,commit,digest,...extra]=process.argv.slice(2);
    if(!root||extra.length)throw Error('Invalid arguments');
    console.log(JSON.stringify(verifyReviewArtifact(root,kind,commit,digest)));
  }catch{
    // Avoid echoing untrusted names, contents, paths or credentials.
    console.error('Review artifact verification failed. Supply kind, extracted directory, independent checkout commit and payload SHA-256.');
    process.exitCode=1;
  }
}
