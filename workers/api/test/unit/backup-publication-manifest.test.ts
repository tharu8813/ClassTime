import { describe,expect,it } from 'vitest';
import type { WorkspaceDraft } from '../../../../packages/api-contract/src/index.ts';
import { buildSnapshotManifests } from '../../src/services/publications.ts';
import { verifyReviewBackupPublicationManifests } from '../../src/services/backup-publication-manifest.ts';
import { buildStorageObjectKey } from '../../src/storage/keys.ts';

const id=(n:number)=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0');
const workspaceId=id(1),snapshotId=id(2),lessonId=id(3),problemId=id(4);
const hash='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const draft={
  workspace:{id:workspaceId,title:'Synthetic',description:'',settings:{},sourceSchemaVersion:3,draftRevision:7},
  lessons:[{id:lessonId}],problems:[{id:problemId,lessonId,gradingVersion:2,assessmentMode:'learning'}],
  projectNodes:[{id:id(5),problemId,nodeType:'file',path:'main.py',objectRequestId:id(11),sha256:hash,sizeBytes:3},
    {id:id(6),problemId,nodeType:'folder',path:'src',objectRequestId:null,sha256:null,sizeBytes:null}],
  libraries:[{id:id(7),name:'helper.jar',purpose:'classpath',objectRequestId:id(12),sha256:hash,sizeBytes:3}],
  problemLibraries:[{problemId,libraryId:id(7)}],
  privateMaterials:[{problemId,answerObjectRequestId:id(13),answerSha256:hash,teacherNotes:'synthetic'}],
  tests:[{id:id(8),problemId,visibility:'hidden',officialOnly:true,objectRequestId:id(14),sha256:hash,sizeBytes:3},
    {id:id(9),problemId,visibility:'public',officialOnly:false,config:{expected:'abc'}}],
} as unknown as WorkspaceDraft;
type Manifest=Record<string,any>;
async function fixture(mutate?:(student:Manifest,teacher:Manifest)=>void) {
  const built=await buildSnapshotManifests(draft,snapshotId);
  expect(built.studentDependencyRequestIds).toEqual([id(11),id(12)]);
  expect(built.privateDependencyRequestIds).toEqual([id(13),id(14)]);
  const student=JSON.parse(new TextDecoder().decode(built.studentBytes));
  const teacher=JSON.parse(new TextDecoder().decode(built.privateBytes));
  mutate?.(student,teacher);
  const encode=async(m:Manifest)=>{
    const bytes=new TextEncoder().encode(JSON.stringify(m));
    const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
    return {bytes,sha256,sizeBytes:bytes.byteLength};
  };
  const a=await encode(student),b=await encode(teacher);
  const leafBytes=new TextEncoder().encode('abc');
  const make=(purpose:Parameters<typeof buildStorageObjectKey>[0]['purpose'],n:number,data:{sha256:string;sizeBytes:number})=>({
    purpose,objectRequestId:id(n),key:buildStorageObjectKey({purpose,workspaceId,snapshotId,objectUuid:id(n)}),
    sha256:data.sha256,sizeBytes:data.sizeBytes,
  });
  const studentRoot=make('publication_student',21,a),privateRoot=make('publication_private',22,b);
  const leaves=[make('workspace_file',11,{sha256:hash,sizeBytes:3}),make('library',12,{sha256:hash,sizeBytes:3}),
    make('private_material',13,{sha256:hash,sizeBytes:3}),make('test',14,{sha256:hash,sizeBytes:3})];
  const objects=[privateRoot,...leaves,studentRoot];
  const source={status:'ok',format:'classtime.review.backup-closure-source.v1',workspaceId,draftRevision:'8',
    learningSource:{status:'ok',format:'classtime.review.learning-source.v1',workspaceId,draftRevision:'8',
      records:{publication_snapshots:[{id:snapshotId,workspace_id:workspaceId,source_draft_revision:'7',sealed_at:'2026-01-01',
        student_manifest_key:studentRoot.key,student_manifest_sha256:a.sha256,private_manifest_key:privateRoot.key,private_manifest_sha256:b.sha256}],
        publication_snapshot_problems:[{workspace_id:workspaceId,snapshot_id:snapshotId,problem_id:problemId,grading_version:'2'}]}},
    objects,objectCount:objects.length,totalBytes:objects.reduce((n,o)=>n+o.sizeBytes,0),dependencyCount:4,
    dependencies:leaves.map((o,i)=>({parent:i<2?studentRoot.key:privateRoot.key,child:o.key}))};
  const contents=new Map<string,Uint8Array>([[studentRoot.key,a.bytes],[privateRoot.key,b.bytes],...leaves.map(o=>[o.key,leafBytes] as const)]);
  const reads:string[]=[];
  const bucket={async get(key:string){reads.push(key);const bytes=contents.get(key);if(!bytes)return null;
    return {size:bytes.byteLength,body:new Response(new Uint8Array(bytes)).body} as unknown as R2ObjectBody;
  }} as Pick<R2Bucket,'get'>;
  return {source,bucket,reads,contents,studentRoot,privateRoot,leaves};
}
describe('review publication manifest reconciliation',()=>{
  it('verifies actual builder output, including private materials and hidden tests',async()=>{
    const f=await fixture();
    expect(await verifyReviewBackupPublicationManifests(f.bucket,workspaceId,f.source)).toEqual({
      draftRevision:'8',objectCount:6,publicationManifestCount:2,publicationFileReferenceCount:4,
    });
    expect(new Set(f.reads).size).toBe(6);
    expect(f.reads).toHaveLength(6);
  });
  it('rejects private references not pinned by the publication even if present elsewhere',async()=>{
    const f=await fixture();
    f.source.dependencies=f.source.dependencies.filter(e=>e.parent!==f.privateRoot.key);
    f.source.dependencyCount=f.source.dependencies.length;
    await expect(verifyReviewBackupPublicationManifests(f.bucket,workspaceId,f.source)).rejects.toMatchObject({code:'state_conflict'});
  });
  it('rejects wrong snapshot identities, revisions, problem sets and private data in public manifests',async()=>{
    for(const mutate of [
      (s:Manifest)=>{s.meta.snapshotId=id(99);},
      (s:Manifest)=>{s.meta.sourceDraftRevision=8;},
      (s:Manifest)=>{s.problems[0].gradingVersion=3;},
      (s:Manifest)=>{s.problems[0].lessonId=id(99);},
      (s:Manifest)=>{s.problems[0].settings={teacherNotes:'synthetic'};},
      (s:Manifest)=>{s.tests[0].visibility='hidden';},
      (s:Manifest)=>{s.projectNodes[0].objectId=null;},
      (s:Manifest)=>{s.projectNodes[0].sha256='0'.repeat(64);},
      (_s:Manifest,p:Manifest)=>{p.hiddenTests[0].problemId=id(99);},
      (_s:Manifest,p:Manifest)=>{p.hiddenTests[0].visibility='public';p.hiddenTests[0].officialOnly=false;},
      (_s:Manifest,p:Manifest)=>{p.privateMaterials[0].answerObjectRequestId=id(11);},
    ]){
      const f=await fixture(mutate);
      await expect(verifyReviewBackupPublicationManifests(f.bucket,workspaceId,f.source)).rejects.toMatchObject({code:'state_conflict'});
    }
  });
  it('rejects extra edges, corrupted bytes and missing sealed roots',async()=>{
    const a=await fixture();a.source.dependencies.push({parent:a.studentRoot.key,child:a.leaves[2]!.key});a.source.dependencyCount++;
    await expect(verifyReviewBackupPublicationManifests(a.bucket,workspaceId,a.source)).rejects.toMatchObject({code:'state_conflict'});
    const b=await fixture();b.contents.set(b.leaves[0]!.key,new TextEncoder().encode('abd'));
    await expect(verifyReviewBackupPublicationManifests(b.bucket,workspaceId,b.source)).rejects.toMatchObject({code:'state_conflict'});
    const c=await fixture();c.source.learningSource.records.publication_snapshots=[];
    await expect(verifyReviewBackupPublicationManifests(c.bucket,workspaceId,c.source)).rejects.toMatchObject({code:'state_conflict'});
    expect(c.reads).toEqual([]);
  });
});
