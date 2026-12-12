import { ApiError } from '../errors.ts';
import { buildStorageObjectKey } from '../storage/keys.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';
import { verifyReviewBackupGradingDetails } from './backup-grading-details.ts';
import { prepareReviewWorkspaceVersionManifestRewrites } from './backup-workspace-version-rewrite.ts';

type Rewrite={sourceKey:string;targetKey:string;submissionId:string;gradingRunId:string;
  bytes:Uint8Array;sha256:string;sizeBytes:number};

/** Internal review candidate only. A testRef is a historical result label,
 * not a foreign key into problem_tests. The desktop may grade using current
 * criteria rather than the submitted snapshot; even UUID-shaped labels can
 * be legacy or payload IDs. Preserve them exactly, including in future DB
 * row restoration. Do not claim historical regrading readiness.
 */
export async function prepareReviewGradingDetailManifestRewrites(
  bucket:Pick<R2Bucket,'get'>,workspaceId:string,raw:unknown,allocate?:()=>string,
) {
  const closure=parseReviewBackupClosureSource(workspaceId,raw);
  // Three full inventory passes plus the disjoint optional grading roots
  // and bounded quiz reads (a quiz leaf cannot be a grading root).
  // Keep a conservative 10-object/12MB input limit below 50 R2 reads.
  if(closure.objectCount>10||closure.totalBytes>12_000_000)throw new ApiError('payload_too_large');
  const previous=await prepareReviewWorkspaceVersionManifestRewrites(bucket,workspaceId,closure,allocate);
  const {plan}=previous;
  const ids=new Map(plan.ids.map(x=>[x.kind+'/'+x.sourceId,x.targetId]));
  const byKey=new Map(plan.objects.map(x=>[x.sourceKey,x]));
  const gradingDetailRewrites:Rewrite[]=[];
  let outputBytes=[...previous.rewritten,...previous.publicationRewrites,...previous.workspaceVersionRewrites]
    .reduce((n,r)=>n+r.sizeBytes,0);
  function mapped(kind:'submission'|'gradingRun',sourceId:string):string {
    const target=ids.get(kind+'/'+sourceId);
    if(!target)return invalidBackupSource();
    return target;
  }
  const gradingSummary=await verifyReviewBackupGradingDetails(bucket,workspaceId,closure,async(key,detail)=>{
    const root=byKey.get(key);
    if(!root||root.purpose!=='grading'||!root.requiresManifestRewrite)return invalidBackupSource();
    const submissionId=mapped('submission',detail.submissionId),gradingRunId=mapped('gradingRun',detail.gradingRunId);
    if(root.targetKey!==buildStorageObjectKey({purpose:'grading',submissionId,gradingRunId,objectUuid:root.targetObjectId}))
      return invalidBackupSource();
    const target={...detail,workspaceId:plan.targetWorkspaceId,submissionId,gradingRunId};
    const bytes=new TextEncoder().encode(JSON.stringify(target));
    outputBytes+=bytes.byteLength;
    if(outputBytes>10_000_000)throw new ApiError('payload_too_large');
    const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
    gradingDetailRewrites.push({sourceKey:key,targetKey:root.targetKey,submissionId,gradingRunId,bytes,sha256,sizeBytes:bytes.byteLength});
  });
  if(gradingDetailRewrites.length!==gradingSummary.gradingDetailCount)return invalidBackupSource();
  return {...previous,gradingDetailRewrites,gradingSummary,canRestore:false as const};
}
