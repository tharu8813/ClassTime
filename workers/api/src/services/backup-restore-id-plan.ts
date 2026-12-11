import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { buildStorageObjectKey } from '../storage/keys.ts';
import { uuidToOpaqueId } from '../storage/opaque-id.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';
import { verifyReviewBackupLearningRelations } from './backup-learning-relations.ts';

const CanonicalUuid=Uuid.refine(s=>s===s.toLowerCase());
const Row=z.object({id:CanonicalUuid});
const rows=<T extends z.ZodType>(schema:T)=>z.array(schema).max(5000);
const Account=CanonicalUuid;
const Source=z.object({
  draftSource:z.object({draft:z.object({
    projectNodes:rows(Row),tests:rows(Row),libraries:rows(Row),
  })}),
  records:z.object({
    draft_lessons:rows(Row),draft_problems:rows(Row),
    publications:rows(Row),publication_snapshots:rows(Row.extend({created_by:Account})),
    enrollments:rows(Row.extend({student_id:Account})),
    student_code_versions:rows(Row),problem_attempts:rows(Row),
    submissions:rows(Row.extend({submission_order:z.string()})),
    grading_runs:rows(Row.extend({grader_user_id:Account.nullable()})),
    grades:rows(z.object({id:z.string(),recorded_by:Account})),
    student_feedback:rows(Row.extend({author_id:Account})),
    resubmission_requests:rows(Row.extend({requested_by:Account})),
    problem_deadlines:rows(z.object({updated_by:Account})),
    enrollment_problem_visibility:rows(z.object({changed_by:Account})),
    classroom_announcements:rows(Row.extend({author_id:Account})),
    workspace_versions:rows(Row.extend({created_by:Account})),
  }),
});

export const RESTORE_ID_KINDS=[
  'workspace','lesson','problem','projectNode','test','library','publication','snapshot',
  'enrollment','studentVersion','attempt','submission','gradingRun','feedback',
  'resubmission','announcement','workspaceVersion','storageObject',
] as const;
type IdKind=typeof RESTORE_ID_KINDS[number];
type IdEntry={kind:IdKind;sourceId:string;targetId:string};
type ObjectEntry={
  sourceKey:string;targetKey:string;sourceObjectId:string;targetObjectId:string;
  sourceOpaqueId:string;targetOpaqueId:string;
  purpose:ReturnType<typeof parseReviewBackupClosureSource>['objects'][number]['purpose'];
  sourceSha256:string;sourceSizeBytes:number;requiresManifestRewrite:boolean;
};

const numericOrder=(a:string,b:string)=>BigInt(a)<BigInt(b)?-1:BigInt(a)>BigInt(b)?1:0;

/**
 * Internal allocation candidate, never a restore authorization or a write.
 * Generate fresh typed IDs only for captured course rows and registry objects.
 * Embedded historical IDs, target uniqueness against the live DB, source
 * authentication, manifest rewriting and account resolution are later gates.
 * The plan must be persisted and reused by a future durable restore job;
 * generating another plan is intentionally not an idempotent retry.
 */
export function buildReviewRestoreIdPlan(workspaceId:string,raw:unknown,allocate:()=>string=()=>crypto.randomUUID()) {
  if(!CanonicalUuid.safeParse(workspaceId).success)return invalidBackupSource();
  const closure=parseReviewBackupClosureSource(workspaceId,raw);
  const summary=verifyReviewBackupLearningRelations(workspaceId,closure.learningSource);
  const parsed=Source.safeParse(closure.learningSource);
  if(!parsed.success)return invalidBackupSource();
  const r=parsed.data.records,d=parsed.data.draftSource.draft;
  const accounts=new Set<string>();
  for(const id of [...r.publication_snapshots.map(x=>x.created_by),...r.enrollments.map(x=>x.student_id),
    ...r.grading_runs.map(x=>x.grader_user_id),...r.grades.map(x=>x.recorded_by),...r.student_feedback.map(x=>x.author_id),
    ...r.resubmission_requests.map(x=>x.requested_by),...r.problem_deadlines.map(x=>x.updated_by),
    ...r.enrollment_problem_visibility.map(x=>x.changed_by),...r.classroom_announcements.map(x=>x.author_id),
    ...r.workspace_versions.map(x=>x.created_by)])if(id!==null)accounts.add(id);
  if(accounts.size!==summary.externalAccountReferenceCount)return invalidBackupSource();
  const groups:Record<IdKind,string[]>={
    workspace:[workspaceId],lesson:r.draft_lessons.map(x=>x.id),problem:r.draft_problems.map(x=>x.id),
    projectNode:d.projectNodes.map(x=>x.id),test:d.tests.map(x=>x.id),library:d.libraries.map(x=>x.id),
    publication:r.publications.map(x=>x.id),snapshot:r.publication_snapshots.map(x=>x.id),
    enrollment:r.enrollments.map(x=>x.id),studentVersion:r.student_code_versions.map(x=>x.id),
    attempt:r.problem_attempts.map(x=>x.id),submission:r.submissions.map(x=>x.id),gradingRun:r.grading_runs.map(x=>x.id),
    feedback:r.student_feedback.map(x=>x.id),resubmission:r.resubmission_requests.map(x=>x.id),
    announcement:r.classroom_announcements.map(x=>x.id),workspaceVersion:r.workspace_versions.map(x=>x.id),
    storageObject:closure.objects.map(x=>x.objectRequestId),
  };
  const forbidden=new Set([...accounts,...Object.values(groups).flat()]);
  const allocated=new Set<string>();
  const ids:IdEntry[]=[];
  const maps=new Map<IdKind,Map<string,string>>();
  for(const kind of RESTORE_ID_KINDS) {
    const sourceIds=groups[kind];
    if(new Set(sourceIds).size!==sourceIds.length)return invalidBackupSource();
    const map=new Map<string,string>();
    for(const sourceId of [...sourceIds].sort()) {
      if(!CanonicalUuid.safeParse(sourceId).success)return invalidBackupSource();
      const targetId=allocate();
      if(!CanonicalUuid.safeParse(targetId).success||forbidden.has(targetId)||allocated.has(targetId))
        return invalidBackupSource();
      allocated.add(targetId);map.set(sourceId,targetId);ids.push({kind,sourceId,targetId});
    }
    maps.set(kind,map);
  }
  function mapped(kind:IdKind,sourceId:string|undefined) {
    const target=sourceId===undefined?undefined:maps.get(kind)?.get(sourceId);
    if(target===undefined)return invalidBackupSource();
    return target;
  }
  const targetWorkspaceId=mapped('workspace',workspaceId);
  const objects:ObjectEntry[]=[];
  const keys=new Map<string,string>();
  const targetKeys=new Set<string>();
  const sourceKeys=new Set(closure.objects.map(o=>o.key));
  for(const o of closure.objects) {
    const p=o.key.split('/');
    const objectUuid=mapped('storageObject',o.objectRequestId);
    let targetKey:string;
    let requiresManifestRewrite=true;
    switch(o.purpose) {
      case 'workspace_file':case 'private_material':case 'test':case 'library':
        requiresManifestRewrite=false;
        targetKey=buildStorageObjectKey({purpose:o.purpose,workspaceId:targetWorkspaceId,objectUuid});break;
      case 'workspace_version':
        targetKey=buildStorageObjectKey({purpose:o.purpose,workspaceId:targetWorkspaceId,objectUuid});break;
      case 'publication_student':case 'publication_private':
        targetKey=buildStorageObjectKey({purpose:o.purpose,workspaceId:targetWorkspaceId,snapshotId:mapped('snapshot',p[2]),objectUuid});break;
      case 'student_draft':
        targetKey=buildStorageObjectKey({purpose:o.purpose,workspaceId:targetWorkspaceId,
          enrollmentId:mapped('enrollment',p[2]),problemId:mapped('problem',p[3]),objectUuid});
        // A draft leaf may be raw student code. Classify only after manifest
        // reconciliation; conservatively mark all such objects for review.
        break;
      case 'submission':
        targetKey=buildStorageObjectKey({purpose:o.purpose,workspaceId:targetWorkspaceId,
          enrollmentId:mapped('enrollment',p[2]),problemId:mapped('problem',p[3]),submissionId:mapped('submission',p[4]),objectUuid});break;
      case 'grading':
        targetKey=buildStorageObjectKey({purpose:o.purpose,submissionId:mapped('submission',p[1]),
          gradingRunId:mapped('gradingRun',p[2]),objectUuid});break;
      case 'student_version':return invalidBackupSource();
    }
    if(targetKeys.has(targetKey)||sourceKeys.has(targetKey))return invalidBackupSource();
    targetKeys.add(targetKey);keys.set(o.key,targetKey);
    objects.push({sourceKey:o.key,targetKey,sourceObjectId:o.objectRequestId,targetObjectId:objectUuid,
      sourceOpaqueId:uuidToOpaqueId(o.objectRequestId),targetOpaqueId:uuidToOpaqueId(objectUuid),
      purpose:o.purpose,sourceSha256:o.sha256,sourceSizeBytes:o.sizeBytes,requiresManifestRewrite});
  }
  const dependencies=closure.dependencies.map(e=>{
    const parent=keys.get(e.parent),child=keys.get(e.child);
    if(parent===undefined||child===undefined)return invalidBackupSource();
    return {parent,child};
  });
  // DB-generated numeric identities cannot be allocated by the Worker.
  // Record the exact source order for future target-side inserts.
  return {format:'classtime.review.restore-id-plan.v1' as const,
    sourceWorkspaceId:workspaceId,targetWorkspaceId,draftRevision:closure.draftRevision,
    ids,objects,dependencies,
    submissionInsertOrder:[...r.submissions].sort((a,b)=>numericOrder(a.submission_order,b.submission_order))
      .map(x=>({sourceOrder:x.submission_order,targetSubmissionId:mapped('submission',x.id)})),
    gradeInsertOrder:r.grades.map(x=>x.id).sort(numericOrder),
    unresolvedAccountReferenceCount:accounts.size,canRestore:false as const};
}
