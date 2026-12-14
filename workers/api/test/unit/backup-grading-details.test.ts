import { describe,expect,it } from 'vitest';
import { verifyReviewBackupGradingDetails } from '../../src/services/backup-grading-details.ts';
import { buildStorageObjectKey } from '../../src/storage/keys.ts';

const id=(n:number)=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0');
const workspaceId=id(1),submissionId=id(2),gradingRunId=id(3),objectId=id(4);
const key=buildStorageObjectKey({purpose:'grading',submissionId,gradingRunId,objectUuid:objectId});
const test={testRef:'hidden-test',visibility:'hidden',outcome:'passed',earnedPoints:2.5,maxPoints:3,durationMs:'9007199254740993'};
const manifest={format:'classtime.review.grading-detail.v1',workspaceId,submissionId,gradingRunId,
  outcome:'completed',score:2.5,passed:true,engineVersion:'synthetic-v1',tests:[test]};
async function fixture(body:unknown=manifest) {
  const text=typeof body==='string'?body:JSON.stringify(body);
  const bytes=new TextEncoder().encode(text);
  const sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
  const source={status:'ok',format:'classtime.review.backup-closure-source.v1',workspaceId,draftRevision:'1',
    learningSource:{status:'ok',format:'classtime.review.learning-source.v1',workspaceId,draftRevision:'1',
      records:{submissions:[{id:submissionId,workspace_id:workspaceId}],
        grading_runs:[{id:gradingRunId,submission_id:submissionId,outcome:'completed',score:2.5,passed:true,
          engine_version:'synthetic-v1',details_object_key:key as string|null,details_sha256:sha as string|null}],
        grading_test_results:[{grading_run_id:gradingRunId,test_ref:test.testRef,visibility:test.visibility,
          outcome:test.outcome,earned_points:test.earnedPoints,max_points:test.maxPoints,duration_ms:test.durationMs}]}},
    objects:[{key,objectRequestId:objectId,purpose:'grading',sha256:sha,sizeBytes:bytes.byteLength}],
    objectCount:1,totalBytes:bytes.byteLength,dependencyCount:0,dependencies:[] as {parent:string;child:string}[]};
  const reads:string[]=[];
  const contents=new Map([[key,text]]);
  const bucket={async get(k:string){
    reads.push(k);const value=contents.get(k);if(value===undefined)return null;
    return {size:new TextEncoder().encode(value).byteLength,body:new Response(value).body} as unknown as R2ObjectBody;
  }} as Pick<R2Bucket,'get'>;
  return {source,bucket,reads,contents};
}
describe('review grading detail reconciliation',()=>{
  it('matches exact private detail and decimal duration against captured rows',async()=>{
    const f=await fixture();
    expect(await verifyReviewBackupGradingDetails(f.bucket,workspaceId,f.source)).toEqual({
      draftRevision:'1',gradingRunCount:1,gradingTestCount:1,gradingDetailCount:1,detailTestCount:1,
    });
    expect(f.reads).toEqual([key]);
  });
  it('accepts DB-only grading and never invents an optional detail object',async()=>{
    const f=await fixture();const r=f.source.learningSource.records.grading_runs[0]!;
    r.details_object_key=null;r.details_sha256=null;
    f.source.objects=[];f.source.objectCount=0;f.source.totalBytes=0;
    expect(await verifyReviewBackupGradingDetails(f.bucket,workspaceId,f.source)).toMatchObject({
      gradingRunCount:1,gradingTestCount:1,gradingDetailCount:0,detailTestCount:0,
    });
    expect(f.reads).toEqual([]);
  });
  it('rejects unknown format, foreign identity, mismatched results, duplicates and raw logs',async()=>{
    for(const body of ['invalid JSON',{...manifest,format:'legacy'},{...manifest,workspaceId:id(99)},
      {...manifest,gradingRunId:id(99)},{...manifest,submissionId:id(99)},{...manifest,score:2},
      {...manifest,engineVersion:'other'},{...manifest,tests:[]},{...manifest,tests:[test,test]},
      {...manifest,tests:[{...test,visibility:'public'}]},{...manifest,tests:[{...test,durationMs:'9007199254740992'}]},
      {...manifest,tests:[{...test,earnedPoints:3}]},{...manifest,stdout:'synthetic raw output'}]){
      const f=await fixture(body);
      await expect(verifyReviewBackupGradingDetails(f.bucket,workspaceId,f.source)).rejects.toMatchObject({code:'state_conflict'});
    }
  });
  it('rejects invalid registry/row bindings before reads',async()=>{
    for(const mutate of [
      (f:Awaited<ReturnType<typeof fixture>>)=>{f.source.learningSource.records.submissions=[];},
      (f:Awaited<ReturnType<typeof fixture>>)=>{f.source.learningSource.records.grading_runs[0]!.id=id(99);},
      (f:Awaited<ReturnType<typeof fixture>>)=>{f.source.learningSource.records.grading_runs[0]!.details_sha256=null;},
      (f:Awaited<ReturnType<typeof fixture>>)=>{f.source.learningSource.records.grading_runs=[];},
      (f:Awaited<ReturnType<typeof fixture>>)=>{f.source.learningSource.records.grading_test_results.push(f.source.learningSource.records.grading_test_results[0]!);},
    ]){
      const f=await fixture();mutate(f);
      await expect(verifyReviewBackupGradingDetails(f.bucket,workspaceId,f.source)).rejects.toMatchObject({code:'state_conflict'});
      expect(f.reads).toEqual([]);
    }
  });
  it('rejects missing or tampered detail bytes',async()=>{
    const a=await fixture();a.contents.delete(key);
    const b=await fixture();b.contents.set(key,'x'.repeat(b.contents.get(key)!.length));
    for(const f of [a,b])await expect(verifyReviewBackupGradingDetails(f.bucket,workspaceId,f.source)).rejects.toMatchObject({code:'state_conflict'});
  });
});
