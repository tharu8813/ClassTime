import { describe,expect,it } from 'vitest';
import { parseReviewWorkspaceVersionManifest,verifyReviewBackupWorkspaceVersions } from '../../src/services/workspace-version-source.ts';
import { buildStorageObjectKey } from '../../src/storage/keys.ts';

const id=(n:number)=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0');
const workspaceId=id(1),lessonId=id(2),problemId=id(3),versionId=id(4),objectId=id(5);
const sha='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const revision='9007199254740993';
const leaf={objectRequestId:objectId,purpose:'private_material',sha256:sha,sizeBytes:3,
  key:buildStorageObjectKey({purpose:'private_material',workspaceId,objectUuid:objectId})};
function manifest(){
  return {format:'classtime.review.workspace-version.v1',workspaceId,draftRevision:revision,
    source:{status:'ok',format:'classtime.review.draft-source.v1',workspaceId,draftRevision:revision,
      draft:{workspace:{id:workspaceId,draftRevision:revision,title:'Synthetic'},
        lessons:[{id:lessonId}],problems:[{id:problemId,lessonId,gradingVersion:revision}],
        projectNodes:[],tests:[],libraries:[],problemLibraries:[],
        privateMaterials:[{problemId,answerObjectRequestId:objectId,answerSha256:sha}]},
      objects:[{...leaf}],objectCount:1,totalBytes:3}};
}
async function fixture(text=JSON.stringify(manifest())) {
  const bytes=new TextEncoder().encode(text);
  const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
  const root={key:buildStorageObjectKey({purpose:'workspace_version',workspaceId,objectUuid:versionId}),objectRequestId:versionId,
    purpose:'workspace_version',sha256:digest,sizeBytes:bytes.byteLength};
  const source={status:'ok',format:'classtime.review.backup-closure-source.v1',workspaceId,draftRevision:revision,
    learningSource:{status:'ok',format:'classtime.review.learning-source.v1',workspaceId,draftRevision:revision,
      records:{workspace_versions:[{id:id(6),workspace_id:workspaceId,draft_revision:revision,object_key:root.key}]}},
    objects:[root,leaf],objectCount:2,totalBytes:root.sizeBytes+3,dependencyCount:1,dependencies:[{parent:root.key,child:leaf.key}]};
  const contents=new Map([[root.key,text],[leaf.key,'abc']]);
  const reads:string[]=[];
  const bucket={async get(key:string){reads.push(key);const value=contents.get(key);if(value===undefined)return null;
    return {size:new TextEncoder().encode(value).byteLength,body:new Response(value).body} as unknown as R2ObjectBody;
  }} as Pick<R2Bucket,'get'>;
  return {source,contents,reads,bucket};
}
describe('review workspace version source',()=>{
  it('preserves exact decimal revisions and private file references',()=>{
    expect(parseReviewWorkspaceVersionManifest(workspaceId,revision,JSON.stringify(manifest()))).toMatchObject({
      draftRevision:revision,objectCount:1,draft:{problems:[{gradingVersion:revision}]},
    });
  });
  it('rejects missing and extraneous references, wrong identities and legacy stubs',()=>{
    const a=manifest();a.source.objects=[];a.source.objectCount=0;a.source.totalBytes=0;
    const b=manifest();b.source.draft.privateMaterials=[];
    const c=manifest();c.source.draft.problems[0]!.lessonId=id(99);
    for(const value of [a,b,c,{...manifest(),workspaceId:id(99)},{...manifest(),draftRevision:'1'},
      {format:'classtime.manifest',version:1,kind:'workspace_version',workspaceId,revision:1}]) {
      expect(()=>parseReviewWorkspaceVersionManifest(workspaceId,revision,JSON.stringify(value))).toThrow();
    }
  });
  it('verifies historical root bytes and exact dependency edges',async()=>{
    const f=await fixture();
    expect(await verifyReviewBackupWorkspaceVersions(f.bucket,workspaceId,f.source)).toEqual({
      draftRevision:revision,workspaceVersionCount:1,versionFileReferenceCount:1,
    });
    expect(f.reads).toHaveLength(2);
  });
  it('rejects missing edge, missing bytes, same-size corruption and old stubs',async()=>{
    const a=await fixture();a.source.dependencies=[];a.source.dependencyCount=0;
    const b=await fixture();b.contents.delete(leaf.key);
    const c=await fixture();c.contents.set(leaf.key,'abd');
    const d=await fixture(JSON.stringify({format:'classtime.manifest',version:1,kind:'workspace_version',workspaceId,revision:1}));
    for(const f of [a,b,c,d])await expect(verifyReviewBackupWorkspaceVersions(f.bucket,workspaceId,f.source)).rejects.toMatchObject({code:'state_conflict'});
  });
});
