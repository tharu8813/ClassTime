'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {verifyReviewArtifact}=require('../scripts/verify-online-review-artifact.cjs');
const {buildVersionedCandidate}=require('../scripts/build-online-migration-review.cjs');
const inventory=require('../docs/backend/ONLINE_RELEASE_SQL.json');
const commit='a'.repeat(40);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture(t,kind='bundle'){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'classtime-review-artifact-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const name=kind==='bundle'?'online-entry.js':'20261213000000_classtime_online_schema_candidate_rehearsal.sql';
  const file=path.join(dir,name);
  const data=kind==='bundle'?'// synthetic stamped bundle '+commit+'\n':buildVersionedCandidate(inventory);
  fs.writeFileSync(file,data);
  fs.writeFileSync(path.join(dir,'checkout-commit.txt'),commit+'\n');
  fs.writeFileSync(path.join(dir,'STATUS.txt'),'UNAPPROVED REVIEW ONLY; deploymentAuthorized=false; canRestore=false\n');
  const checksums=()=>fs.writeFileSync(path.join(dir,'SHA256SUMS'),
    [name,'checkout-commit.txt','STATUS.txt'].map(n=>sha(fs.readFileSync(path.join(dir,n)))+'  '+n+'\n').join(''));
  checksums();
  return {dir,file,name,checksums,digest:sha(data),kind};
}
test('exact bundle and pinned SQL artifact are independently checked without authorizing deployment',t=>{
  for(const kind of ['bundle','sql']){
    const x=fixture(t,kind);
    assert.deepEqual(verifyReviewArtifact(x.dir,kind,commit,x.digest),{
      status:'review_artifact_verified',kind,checkoutCommit:commit,payloadSha256:x.digest,deploymentAuthorized:false,canRestore:false
    });
  }
});
test('modified payload with rewritten self-checksums cannot replace independent digest',t=>{
  const x=fixture(t);
  fs.appendFileSync(x.file,'// changed\n');
  x.checksums();
  assert.throws(()=>verifyReviewArtifact(x.dir,x.kind,commit,x.digest),/Independent payload digest/);
});
test('SQL with self-consistent new digest must still match all pinned source bytes',t=>{
  const x=fixture(t,'sql');
  fs.appendFileSync(x.file,'-- changed\n');
  x.checksums();
  assert.throws(()=>verifyReviewArtifact(x.dir,x.kind,commit,sha(fs.readFileSync(x.file))),/SQL differs/);
});
test('wrong checkout, missing stamp and altered status fail closed',t=>{
  const x=fixture(t);
  assert.throws(()=>verifyReviewArtifact(x.dir,x.kind,'b'.repeat(40),x.digest),/identity/);
  fs.writeFileSync(x.file,'// no stamp\n');x.checksums();
  assert.throws(()=>verifyReviewArtifact(x.dir,x.kind,commit,sha(fs.readFileSync(x.file))),/stamp missing/);
  fs.writeFileSync(path.join(x.dir,'STATUS.txt'),'approved\n');x.checksums();
  assert.throws(()=>verifyReviewArtifact(x.dir,x.kind,commit,sha(fs.readFileSync(x.file))),/status mismatch/);
});
test('duplicate, traversal, missing and unexpected checksum/file entries are denied',t=>{
  const x=fixture(t);
  const list=path.join(x.dir,'SHA256SUMS');
  const original=fs.readFileSync(list,'utf8');
  for(const changed of [
    original.replace('checkout-commit.txt',x.name),
    original.replace(x.name,'../'+x.name),
    original.split('\n').slice(1).join('\n'),
    original.replace(x.digest,'0'.repeat(64)),
  ]){
    fs.writeFileSync(list,changed);
    assert.throws(()=>verifyReviewArtifact(x.dir,x.kind,commit,x.digest),/checksum/);
  }
  fs.writeFileSync(list,original);
  fs.writeFileSync(path.join(x.dir,'extra.js'),'unexpected');
  assert.throws(()=>verifyReviewArtifact(x.dir,x.kind,commit,x.digest),/Unexpected review artifact files/);
});
test('payload directory and unsafe symlink directory fail closed',t=>{
  const x=fixture(t);
  fs.unlinkSync(x.file);fs.mkdirSync(x.file);
  assert.throws(()=>verifyReviewArtifact(x.dir,x.kind,commit,x.digest),/Unsafe review artifact file/);
  const parent=fs.mkdtempSync(path.join(os.tmpdir(),'classtime-review-link-'));
  t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
  const link=path.join(parent,'link');
  fs.symlinkSync(x.dir,link,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>verifyReviewArtifact(link,x.kind,commit,x.digest),/Unsafe review directory/);
});
