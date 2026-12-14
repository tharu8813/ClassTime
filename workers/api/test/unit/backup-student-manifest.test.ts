import { describe,expect,it } from 'vitest';
import { verifyReviewBackupStudentManifests } from '../../src/services/backup-student-manifest.ts';
import { uuidToOpaqueId } from '../../src/storage/opaque-id.ts';
import { buildStorageObjectKey } from '../../src/storage/keys.ts';

const workspaceId='11111111-1111-4111-8111-111111111111';
const enrollmentId='22222222-2222-4222-8222-222222222222';
const problemId='33333333-3333-4333-8333-333333333333';
const snapshotId='44444444-4444-4444-8444-444444444444';
const submissionId='55555555-5555-4555-8555-555555555555';
const childId='66666666-6666-4666-8666-666666666666';
const manifestId='77777777-7777-4777-8777-777777777777';
const otherId='88888888-8888-4888-8888-888888888888';
const scope={workspaceId,enrollmentId,problemId,submissionId};
const childKey=buildStorageObjectKey({...scope,purpose:'student_draft',objectUuid:childId});
const rootKey=buildStorageObjectKey({...scope,purpose:'submission',objectUuid:manifestId});
const shaAbc='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const file={fileId:'f1',path:'Main.java',origin:'starter',objectId:uuidToOpaqueId(childId),sha256:shaAbc,sizeBytes:3,encoding:'utf-8'};
const manifest={format:'classtime.manifest',version:1,kind:'submission',workspaceId,enrollmentId,problemId,snapshotId,files:[file]};
async function fixture(body:unknown=manifest,mode:'submission'|'student_draft'='submission') {
  const key=mode==='submission'?rootKey:buildStorageObjectKey({...scope,purpose:'student_draft',objectUuid:manifestId});
  const data=typeof body==='string'?body:JSON.stringify(body);
  const bytes=new TextEncoder().encode(data);
  const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
  const root={key,objectRequestId:manifestId,purpose:mode,sha256:hash,sizeBytes:bytes.byteLength};
  const child={key:childKey,objectRequestId:childId,purpose:'student_draft',sha256:shaAbc,sizeBytes:3};
  const row={workspace_id:workspaceId,enrollment_id:enrollmentId,problem_id:problemId,snapshot_id:snapshotId};
  const source={
    status:'ok',format:'classtime.review.backup-closure-source.v1',workspaceId,draftRevision:'1',
    learningSource:{status:'ok',format:'classtime.review.learning-source.v1',workspaceId,draftRevision:'1',
      records:{student_progress:mode==='student_draft'?[{...row,draft_object_key:key,draft_sha256:hash,draft_size_bytes:String(bytes.byteLength)}]:[],
        student_code_versions:[] as Array<typeof row & {id:string;draft_revision:string;object_key:string}>,
        submissions:mode==='submission'?[{...row,id:submissionId,manifest_object_key:key,manifest_sha256:hash,size_bytes:String(bytes.byteLength)}]:[]}},
    objects:[root,child],objectCount:2,totalBytes:bytes.byteLength+3,dependencyCount:1,
    dependencies:[{parent:key,child:childKey}],
  };
  const reads:string[]=[];
  const contents=new Map<string,string>([[key,data],[childKey,'abc']]);
  const bucket={async get(k:string) {
    reads.push(k);
    const text=contents.get(k);
    if(text===undefined)return null;
    return {size:new TextEncoder().encode(text).byteLength,body:new Response(text).body} as unknown as R2ObjectBody;
  }} as Pick<R2Bucket,'get'>;
  return {source,bucket,reads,contents,key};
}
describe('student backup manifest reconciliation',()=>{
  it('verifies actual submission bytes, matching metadata and deduplicated edges',async()=>{
    const f=await fixture({...manifest,files:[file,{...file,fileId:'f2',path:'Other.java'}]});
    expect(await verifyReviewBackupStudentManifests(f.bucket,workspaceId,f.source)).toEqual({
      draftRevision:'1',objectCount:2,studentManifestCount:1,studentFileReferenceCount:2,studentHistoryRecordCount:0,
    });
    expect(f.reads).toEqual([rootKey,childKey]);
  });
  it('verifies a student draft root, not the raw source file as a manifest',async()=>{
    const f=await fixture({...manifest,kind:'student_draft'},'student_draft');
    expect(await verifyReviewBackupStudentManifests(f.bucket,workspaceId,f.source)).toMatchObject({
      studentManifestCount:1,studentFileReferenceCount:1,
    });
    expect(f.reads).toEqual([f.key,childKey]);
  });
  it('validates history-only roots and deduplicates repeated immutable draft references',async()=>{
    const f=await fixture({...manifest,kind:'student_draft'},'student_draft');
    const rows=f.source.learningSource.records;
    const row={id:otherId,workspace_id:workspaceId,enrollment_id:enrollmentId,problem_id:problemId,snapshot_id:snapshotId,
      draft_revision:'9007199254740993',object_key:f.key};
    rows.student_code_versions=[row,{...row,id:submissionId,draft_revision:'9007199254740994'}];
    expect(await verifyReviewBackupStudentManifests(f.bucket,workspaceId,f.source)).toMatchObject({
      studentManifestCount:1,studentFileReferenceCount:1,studentHistoryRecordCount:2,
    });
    expect(f.reads).toEqual([f.key,childKey]);
    rows.student_progress=[];
    f.reads.length=0;
    expect(await verifyReviewBackupStudentManifests(f.bucket,workspaceId,f.source)).toMatchObject({
      studentManifestCount:1,studentHistoryRecordCount:2,
    });
    expect(f.reads).toEqual([f.key,childKey]);
  });
  it('rejects conflicting, missing, duplicate or unsupported history roots',async()=>{
    for(const changes of [
      {snapshot_id:otherId},{enrollment_id:otherId},{object_key:'missing'},{draft_revision:'9223372036854775808'},
    ]){
      const f=await fixture({...manifest,kind:'student_draft'},'student_draft');
      f.source.learningSource.records.student_code_versions=[{id:otherId,workspace_id:workspaceId,enrollment_id:enrollmentId,
        problem_id:problemId,snapshot_id:snapshotId,draft_revision:'2',object_key:f.key,...changes}];
      await expect(verifyReviewBackupStudentManifests(f.bucket,workspaceId,f.source)).rejects.toMatchObject({code:'state_conflict'});
    }
    const f=await fixture({...manifest,kind:'student_draft'},'student_draft');
    const row={id:otherId,workspace_id:workspaceId,enrollment_id:enrollmentId,problem_id:problemId,
      snapshot_id:snapshotId,draft_revision:'2',object_key:f.key};
    f.source.learningSource.records.student_code_versions=[row,{...row,id:submissionId}];
    await expect(verifyReviewBackupStudentManifests(f.bucket,workspaceId,f.source)).rejects.toMatchObject({code:'state_conflict'});
    const unsupported=await fixture({...manifest,kind:'student_draft'},'student_draft');
    const versionKey=buildStorageObjectKey({...scope,purpose:'student_version',objectUuid:manifestId});
    const original=unsupported.source.objects[0]!;
    const payload={...unsupported.source,objects:[{...original,purpose:'student_version',key:versionKey},unsupported.source.objects[1]!],
      dependencies:[{parent:versionKey,child:childKey}],
      learningSource:{...unsupported.source.learningSource,records:{
        ...unsupported.source.learningSource.records,student_progress:[],
        student_code_versions:[{...row,object_key:versionKey}],
      }}};
    await expect(verifyReviewBackupStudentManifests(unsupported.bucket,workspaceId,payload)).rejects.toMatchObject({code:'state_conflict'});
    expect(unsupported.reads).toEqual([]);

  });
  it('rejects malformed or mismatched manifests even when their registry hash matches',async()=>{
    for(const body of [
      'not-json',{...manifest,version:2},{...manifest,kind:'student_draft'},
      {...manifest,snapshotId:otherId},{...manifest,enrollmentId:otherId},
      {...manifest,problemId:otherId},{...manifest,workspaceId:otherId},
      {...manifest,files:[]},{...manifest,files:[{...file,objectId:uuidToOpaqueId(otherId)}]},
      {...manifest,files:[{...file,sha256:'0'.repeat(64)}]},
      {...manifest,files:[{...file,sizeBytes:4}]},
      {...manifest,files:[file,{...file,path:'Duplicate.java'}]},
      {...manifest,files:[{...file,objectId:null}]},
    ]){
      const f=await fixture(body);
      await expect(verifyReviewBackupStudentManifests(f.bucket,workspaceId,f.source)).rejects.toMatchObject({code:'state_conflict'});
    }
  });
  it('rejects missing edges, unrelated roots, and corrupt file bytes',async()=>{
    const a=await fixture();
    a.source.dependencies=[];a.source.dependencyCount=0;
    await expect(verifyReviewBackupStudentManifests(a.bucket,workspaceId,a.source)).rejects.toMatchObject({code:'state_conflict'});
    const b=await fixture();
    b.source.learningSource.records.submissions=[];
    await expect(verifyReviewBackupStudentManifests(b.bucket,workspaceId,b.source)).rejects.toMatchObject({code:'state_conflict'});
    expect(b.reads).toEqual([]);
    const c=await fixture();
    c.contents.set(childKey,'abd');
    await expect(verifyReviewBackupStudentManifests(c.bucket,workspaceId,c.source)).rejects.toMatchObject({code:'state_conflict'});
    const d=await fixture();
    d.contents.delete(childKey);
    await expect(verifyReviewBackupStudentManifests(d.bucket,workspaceId,d.source)).rejects.toMatchObject({code:'state_conflict'});
  });
  it('rejects cross-enrollment child scopes even with matching registry edges',async()=>{
    const f=await fixture();
    const key=buildStorageObjectKey({...scope,enrollmentId:otherId,purpose:'student_draft',objectUuid:childId});
    f.source.objects[1]!.key=key;
    f.source.dependencies[0]!.child=key;
    f.contents.set(key,'abc');
    await expect(verifyReviewBackupStudentManifests(f.bucket,workspaceId,f.source)).rejects.toMatchObject({code:'state_conflict'});
  });
});
