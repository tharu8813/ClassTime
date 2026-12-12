import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';
import { prepareReviewGradingDetailManifestRewrites } from './backup-grading-detail-rewrite.ts';

const Id=Uuid.refine(s=>s===s.toLowerCase());
const AccountRow=z.object({id:Id});
const rows=<T extends z.ZodType>(schema:T)=>z.array(schema).max(5000);
const Source=z.object({
  draftSource:z.object({draft:z.object({workspace:z.object({id:Id,organizationId:z.null()})})}),
  records:z.object({
    publication_snapshots:rows(z.object({created_by:Id})),
    enrollments:rows(z.object({student_id:Id})),
    grading_runs:rows(z.object({grader_user_id:Id.nullable()})),
    grades:rows(z.object({recorded_by:Id})),
    student_feedback:rows(z.object({author_id:Id})),
    resubmission_requests:rows(z.object({requested_by:Id})),
    problem_deadlines:rows(z.object({updated_by:Id})),
    enrollment_problem_visibility:rows(z.object({changed_by:Id})),
    classroom_announcements:rows(z.object({author_id:Id})),
    workspace_versions:rows(z.object({created_by:Id})),
  }),
});
const Context=z.strictObject({actorId:Id,sessionId:Id,targetBillingAccountId:Id});
type Context=z.infer<typeof Context>;
const Role=z.enum(['teacher','student']);
type Role=z.infer<typeof Role>;
const ByteCount=z.string().regex(/^(0|[1-9][0-9]{0,29})$/);
const Evidence=z.strictObject({
  format:z.literal('classtime.review.restore-target-evidence.v1'),
  actorId:Id,sessionId:Id,sourceWorkspaceId:Id,targetWorkspaceId:Id,
  targetBillingAccountId:Id,
  sessionLive:z.boolean(),sourceOwner:z.boolean(),sourceEdit:z.boolean(),
  sourcePersonal:z.boolean(),targetPersonal:z.boolean(),targetBillingOwnerId:Id,
  targetBillingWritable:z.boolean(),
  accounts:z.array(AccountRow.extend({active:z.boolean(),roles:z.array(Role).max(2),teacherApproved:z.boolean()}).strict()).max(10001),
  targetIds:z.array(z.strictObject({id:Id,available:z.boolean()})).max(20000),
  targetKeys:z.array(z.strictObject({key:z.string().max(1024),registryAvailable:z.boolean()})).max(5000),
  quota:z.strictObject({accountLimitBytes:ByteCount,accountUsedBytes:ByteCount,workspaceUsedBytes:ByteCount,
    workspaceLimitBytes:ByteCount.nullable(),fileLimitBytes:ByteCount.nullable()}),
});
type Request={
  actorId:string;sessionId:string;sourceWorkspaceId:string;targetWorkspaceId:string;targetBillingAccountId:string;
  accountIds:string[];targetIds:string[];targetKeys:string[];
};

/** Trust boundary: implement this reader using a server-owned, current DB
 * snapshot, NOT client JSON, archive data, JWT role claims or cached results.
 * The reader is intentionally injected for this review-only contract; no
 * production reader or authorization endpoint is installed in this stage. */
export type ReadReviewRestoreTargetEvidence=(request:Request)=>Promise<unknown>;

function exact<T>(items:T[],expected:string[],key:(x:T)=>string) {
  const map=new Map(items.map(x=>[key(x),x]));
  if(map.size!==items.length||map.size!==expected.length||expected.some(x=>!map.has(x)))
    return invalidBackupSource();
  return map;
}

/** Same-account, personal-workspace-only candidate. Historical attribution
 * is not authority. No account substitution, role/grant restoration, join
 * code or active enrollment is authorized; a future transaction must apply
 * offline/disabled publication and fresh enrollment review independently.
 * A successful snapshot is not a lock or a reservation. */
export async function prepareReviewRestoreTargetPreflight(
  bucket:Pick<R2Bucket,'get'>,workspaceId:string,raw:unknown,
  context:Context,readCurrent:ReadReviewRestoreTargetEvidence,allocate?:()=>string,
) {
  const c=Context.safeParse(context);
  if(!c.success)return invalidBackupSource();
  const closure=parseReviewBackupClosureSource(workspaceId,raw);
  const source=Source.safeParse(closure.learningSource);
  if(!source.success||source.data.draftSource.draft.workspace.id!==workspaceId)return invalidBackupSource();
  const r=source.data.records;
  const roles=new Map<string,Set<Role>>();
  function requireRole(id:string|null,role:Role) {
    if(id===null)return;
    const set=roles.get(id)??new Set<Role>();set.add(role);roles.set(id,set);
  }
  for(const e of r.enrollments)requireRole(e.student_id,'student');
  for(const id of [...r.publication_snapshots.map(x=>x.created_by),...r.grading_runs.map(x=>x.grader_user_id),
    ...r.grades.map(x=>x.recorded_by),...r.student_feedback.map(x=>x.author_id),
    ...r.resubmission_requests.map(x=>x.requested_by),...r.problem_deadlines.map(x=>x.updated_by),
    ...r.enrollment_problem_visibility.map(x=>x.changed_by),...r.classroom_announcements.map(x=>x.author_id),
    ...r.workspace_versions.map(x=>x.created_by)])requireRole(id,'teacher');
  const historicalCount=roles.size;
  requireRole(c.data.actorId,'teacher');
  const previous=await prepareReviewGradingDetailManifestRewrites(bucket,workspaceId,closure,allocate);
  const {plan}=previous;
  if(historicalCount!==plan.unresolvedAccountReferenceCount)return invalidBackupSource();
  const request:Request={...c.data,sourceWorkspaceId:workspaceId,targetWorkspaceId:plan.targetWorkspaceId,
    accountIds:[...roles.keys()].sort(),targetIds:plan.ids.map(x=>x.targetId).sort(),
    targetKeys:plan.objects.map(x=>x.targetKey).sort()};
  if(request.targetIds.length>20000||request.accountIds.length>10001)return invalidBackupSource();
  // Prevent target collisions with the actor (even if absent from history),
  // referenced accounts, or the current target billing/session identifiers.
  const forbidden=new Set([...request.accountIds,c.data.targetBillingAccountId,c.data.sessionId]);
  if(request.targetIds.some(id=>forbidden.has(id)))return invalidBackupSource();
  // Do not allow a reader to mutate the independently derived expectations.
  const response=Evidence.safeParse(await readCurrent(structuredClone(request)));
  if(!response.success)return invalidBackupSource();
  const e=response.data;
  if(e.actorId!==request.actorId||e.sessionId!==request.sessionId||e.sourceWorkspaceId!==request.sourceWorkspaceId||
    e.targetWorkspaceId!==request.targetWorkspaceId||e.targetBillingAccountId!==request.targetBillingAccountId)
    return invalidBackupSource();
  if(!e.sessionLive||!e.sourceOwner||!e.sourceEdit||!e.sourcePersonal||!e.targetPersonal||
    e.targetBillingOwnerId!==c.data.actorId||!e.targetBillingWritable)throw new ApiError('state_conflict');
  const accounts=exact(e.accounts,request.accountIds,x=>x.id);
  for(const [id,required] of roles){
    const a=accounts.get(id)!;
    if(!a.active||new Set(a.roles).size!==a.roles.length||[...required].some(role=>!a.roles.includes(role))||
      (required.has('teacher')&&!a.teacherApproved))return invalidBackupSource();
  }
  const ids=exact(e.targetIds,request.targetIds,x=>x.id);
  const keys=exact(e.targetKeys,request.targetKeys,x=>x.key);
  if([...ids.values()].some(x=>!x.available)||[...keys.values()].some(x=>!x.registryAvailable))return invalidBackupSource();
  // Count each target object once. Manifest roots use their new actual
  // byte lengths, while verified raw leaves retain original sizes. No
  // cross-workspace deduplication or credit for deleting the source.
  const rewrites=[...previous.rewritten,...previous.publicationRewrites,...previous.workspaceVersionRewrites,...previous.gradingDetailRewrites];
  const rewritten= new Map(rewrites.map(x=>[x.sourceKey,x]));
  const leaves=new Map(previous.unchangedStudentFiles.map(x=>[x.sourceKey,x]));
  if(rewritten.size!==rewrites.length||leaves.size!==previous.unchangedStudentFiles.length)return invalidBackupSource();
  let required=0n,largest=0n;
  for(const o of plan.objects){
    const rewrite=rewritten.get(o.sourceKey),leaf=leaves.get(o.sourceKey);
    if(rewrite&&leaf)return invalidBackupSource();
    let size:number;
    if(rewrite){
      if(!o.requiresManifestRewrite||rewrite.targetKey!==o.targetKey||rewrite.sizeBytes!==rewrite.bytes.byteLength)
        return invalidBackupSource();
      size=rewrite.sizeBytes;rewritten.delete(o.sourceKey);
    }else if(leaf){
      if(o.purpose!=='student_draft'||leaf.targetKey!==o.targetKey||leaf.sizeBytes!==o.sourceSizeBytes||leaf.sha256!==o.sourceSha256)
        return invalidBackupSource();
      size=leaf.sizeBytes;leaves.delete(o.sourceKey);
    }else{
      if(o.requiresManifestRewrite)return invalidBackupSource();
      size=o.sourceSizeBytes;
    }
    if(!Number.isSafeInteger(size)||size<0||size>10_000_000)return invalidBackupSource();
    const bytes=BigInt(size);required+=bytes;if(bytes>largest)largest=bytes;
  }
  if(rewritten.size||leaves.size)return invalidBackupSource();
  const q=e.quota,used=BigInt(q.accountUsedBytes),limit=BigInt(q.accountLimitBytes),workspaceUsed=BigInt(q.workspaceUsedBytes);
  if(workspaceUsed>used)return invalidBackupSource();
  if(required>0n&&(used+required>limit||(q.workspaceLimitBytes!==null&&workspaceUsed+required>BigInt(q.workspaceLimitBytes))))
    throw new ApiError('quota_exceeded');
  if(q.fileLimitBytes!==null&&largest>BigInt(q.fileLimitBytes))throw new ApiError('payload_too_large');
  return {...previous,verifiedAccounts:request.accountIds,storageQuota:{requiredBytes:required.toString(),largestObjectBytes:largest.toString(),
    accountUsedBytes:q.accountUsedBytes,accountLimitBytes:q.accountLimitBytes,workspaceUsedBytes:q.workspaceUsedBytes,
    workspaceLimitBytes:q.workspaceLimitBytes,fileLimitBytes:q.fileLimitBytes},targetPreflight:{
    historicalAccountCount:historicalCount,checkedAccountCount:accounts.size,checkedTargetIdCount:ids.size,
    checkedRegistryKeyCount:keys.size,accountPolicy:'same_account_only' as const,
    publicationPolicy:'offline_join_disabled' as const,enrollmentPolicy:'fresh_review_required' as const,
    requiresTransactionalRecheck:true as const,requiresBucketCollisionCheck:true as const,
  },canRestore:false as const};
}
