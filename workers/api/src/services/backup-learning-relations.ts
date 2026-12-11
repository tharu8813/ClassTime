import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import { verifyReviewBackupDraftIdentities } from './backup-draft-identities.ts';

const Positive=z.string().regex(/^[1-9][0-9]{0,18}$/)
  .refine(s=>s.length<19||(s.length===19&&s<='9223372036854775807'));
const NonNegative=z.union([z.literal('0'),Positive]);
const Points=z.number().min(0).max(99999999.9999);
const Id=z.object({id:Uuid});
const Scoped=Id.extend({workspace_id:Uuid});
const Cell=z.object({workspace_id:Uuid,enrollment_id:Uuid,problem_id:Uuid});
const Learning=Cell.extend({snapshot_id:Uuid});
const Submission=Learning.extend({id:Uuid,submission_order:Positive});
const Run=Id.extend({submission_id:Uuid,source:z.enum(['teacher_local','trusted_server']),
  grader_user_id:Uuid.nullable(),outcome:z.enum(['completed','failed']),score:Points.nullable(),passed:z.boolean().nullable()});
const rows=<T extends z.ZodType>(schema:T)=>z.array(schema).max(5000);
const Records=z.strictObject({
  draft_lessons:rows(Scoped),
  draft_problems:rows(Scoped),
  publications:rows(Scoped.extend({snapshot_id:Uuid.nullable(),status:z.enum(['offline','scheduled','published']),enrollment_revision:NonNegative})),
  publication_snapshots:rows(Scoped.extend({version_number:Positive,source_draft_revision:Positive,created_by:Uuid})),
  publication_snapshot_problems:rows(z.object({workspace_id:Uuid,snapshot_id:Uuid,problem_id:Uuid,max_points:Points})),
  enrollments:rows(Scoped.extend({publication_id:Uuid,student_id:Uuid})),
  student_progress:rows(Learning.extend({draft_revision:Positive})),
  student_code_versions:rows(Learning.extend({id:Uuid,draft_revision:Positive})),
  problem_attempts:rows(Learning.extend({id:Uuid,reported_score:Points.nullable()})),
  submissions:rows(Submission),
  grading_runs:rows(Run),
  grading_test_results:rows(z.object({grading_run_id:Uuid,test_ref:z.string().min(1).max(100),earned_points:Points,max_points:Points})),
  grades:rows(z.object({id:Positive,submission_id:Uuid,grading_run_id:Uuid.nullable(),source:z.enum(['manual','verified_run']),
    recorded_by:Uuid,score:Points,passed:z.boolean()})),
  student_feedback:rows(Id.extend({submission_id:Uuid,author_id:Uuid})),
  resubmission_requests:rows(Id.extend({submission_id:Uuid,requested_by:Uuid,fulfilled_by:Uuid.nullable(),closed_at:z.string().nullable()})),
  problem_deadlines:rows(z.object({workspace_id:Uuid,publication_id:Uuid,problem_id:Uuid,updated_by:Uuid})),
  enrollment_problem_visibility:rows(Cell.extend({changed_by:Uuid})),
  classroom_announcements:rows(Id.extend({publication_id:Uuid,author_id:Uuid})),
  workspace_versions:rows(Scoped.extend({draft_revision:Positive,created_by:Uuid})),
});
const Source=z.object({workspaceId:Uuid,draftRevision:Positive,recordCount:z.int().min(0).max(10000),records:Records});

function unique<T>(items:T[],key:(item:T)=>string):Map<string,T> {
  const map=new Map(items.map(item=>[key(item),item]));
  if(map.size!==items.length)return invalidBackupSource();
  return map;
}
const cell=(r:{enrollment_id:string;problem_id:string})=>r.enrollment_id+'/'+r.problem_id;
const membership=(r:{snapshot_id:string;problem_id:string})=>r.snapshot_id+'/'+r.problem_id;

/**
 * Internal relational preflight. Captured profile UUIDs are historical
 * evidence only: this function never resolves or creates users, grants,
 * sessions, enrollments or target IDs. No live writes or R2 reads.
 */
export function verifyReviewBackupLearningRelations(workspaceId:string,raw:unknown) {
  const draft=verifyReviewBackupDraftIdentities(workspaceId,raw);
  const parsed=Source.safeParse(raw);
  if(!parsed.success)return invalidBackupSource();
  const s=parsed.data,r=s.records;
  if(s.workspaceId!==workspaceId||s.draftRevision!==draft.draftRevision||
    s.recordCount!==Object.values(r).reduce((n,list)=>n+list.length,0))return invalidBackupSource();

  const snapshots=unique(r.publication_snapshots,x=>x.id);
  unique(r.publication_snapshots,x=>x.version_number);
  for(const x of snapshots.values())if(BigInt(x.source_draft_revision)>BigInt(s.draftRevision))return invalidBackupSource();
  const members=unique(r.publication_snapshot_problems,membership);
  const publications=unique(r.publications,x=>x.id);
  if(publications.size>1)return invalidBackupSource();
  for(const p of publications.values()) {
    if(p.workspace_id!==workspaceId||(p.snapshot_id!==null&&!snapshots.has(p.snapshot_id))||
      (p.status!=='offline'&&p.snapshot_id===null))return invalidBackupSource();
  }
  const enrollments=unique(r.enrollments,x=>x.id);
  unique(r.enrollments,x=>x.publication_id+'/'+x.student_id);
  for(const e of enrollments.values())if(e.workspace_id!==workspaceId||!publications.has(e.publication_id))return invalidBackupSource();

  const progress=unique(r.student_progress,cell);
  for(const p of progress.values())if(!enrollments.has(p.enrollment_id))return invalidBackupSource();
  const versions=unique(r.student_code_versions,x=>x.id);
  unique(r.student_code_versions,x=>cell(x)+'/'+x.draft_revision);
  const attempts=unique(r.problem_attempts,x=>x.id);
  const submissions=unique(r.submissions,x=>x.id);
  unique(r.submissions,x=>x.submission_order);
  for(const group of [versions.values(),attempts.values(),submissions.values()])
    for(const x of group)if(!progress.has(cell(x)))return invalidBackupSource();
  // The progress row may point at a newer snapshot. Each historical row
  // retains its own snapshot membership, already checked by draft preflight.
  for(const v of versions.values())if(BigInt(v.draft_revision)>BigInt(progress.get(cell(v))!.draft_revision))return invalidBackupSource();
  for(const a of attempts.values())if(a.reported_score!==null&&a.reported_score>members.get(membership(a))!.max_points)return invalidBackupSource();

  const maxPoints=(submissionId:string)=>{
    const sub=submissions.get(submissionId);
    if(!sub)return invalidBackupSource();
    return members.get(membership(sub))!.max_points;
  };
  const runs=unique(r.grading_runs,x=>x.id);
  for(const run of runs.values()) {
    const max=maxPoints(run.submission_id);
    if((run.source==='teacher_local'&&run.grader_user_id===null)||
      (run.outcome==='completed'?(run.score===null||run.score>max||run.passed===null):(run.score!==null||run.passed!==null)))
      return invalidBackupSource();
  }
  unique(r.grading_test_results,x=>x.grading_run_id+'/'+x.test_ref);
  for(const t of r.grading_test_results)if(!runs.has(t.grading_run_id)||t.earned_points>t.max_points)return invalidBackupSource();
  const grades=unique(r.grades,x=>x.id);
  for(const g of grades.values()) {
    if(g.score>maxPoints(g.submission_id))return invalidBackupSource();
    if(g.source==='manual') {
      if(g.grading_run_id!==null)return invalidBackupSource();
    } else {
      const run=g.grading_run_id===null?undefined:runs.get(g.grading_run_id);
      if(!run||run.submission_id!==g.submission_id||run.outcome!=='completed'||
        run.score!==g.score||run.passed!==g.passed)return invalidBackupSource();
    }
  }
  unique(r.student_feedback,x=>x.id);
  for(const f of r.student_feedback)if(!submissions.has(f.submission_id))return invalidBackupSource();
  unique(r.resubmission_requests,x=>x.id);
  unique(r.resubmission_requests.filter(x=>x.fulfilled_by!==null),x=>x.fulfilled_by!);
  unique(r.resubmission_requests.filter(x=>x.closed_at===null),x=>x.submission_id);
  for(const request of r.resubmission_requests) {
    const original=submissions.get(request.submission_id);
    if(!original)return invalidBackupSource();
    if(request.fulfilled_by!==null) {
      const fulfilled=submissions.get(request.fulfilled_by);
      if(!fulfilled||cell(fulfilled)!==cell(original)||request.closed_at===null||
        BigInt(fulfilled.submission_order)<=BigInt(original.submission_order))return invalidBackupSource();
    }
  }
  unique(r.problem_deadlines,x=>x.publication_id+'/'+x.problem_id);
  for(const d of r.problem_deadlines)if(!publications.has(d.publication_id))return invalidBackupSource();
  unique(r.enrollment_problem_visibility,cell);
  for(const v of r.enrollment_problem_visibility)if(!enrollments.has(v.enrollment_id))return invalidBackupSource();
  unique(r.classroom_announcements,x=>x.id);
  for(const a of r.classroom_announcements)if(!publications.has(a.publication_id))return invalidBackupSource();
  unique(r.workspace_versions,x=>x.id);
  unique(r.workspace_versions,x=>x.draft_revision);
  for(const v of r.workspace_versions)if(v.workspace_id!==workspaceId||BigInt(v.draft_revision)>BigInt(s.draftRevision))return invalidBackupSource();

  // Count distinct external account references without returning IDs or
  // assuming a historical account is currently eligible for access.
  const accounts=new Set<string>();
  for(const id of [...r.publication_snapshots.map(x=>x.created_by),...r.enrollments.map(x=>x.student_id),
    ...r.grading_runs.map(x=>x.grader_user_id),...r.grades.map(x=>x.recorded_by),...r.student_feedback.map(x=>x.author_id),
    ...r.resubmission_requests.map(x=>x.requested_by),...r.problem_deadlines.map(x=>x.updated_by),
    ...r.enrollment_problem_visibility.map(x=>x.changed_by),...r.classroom_announcements.map(x=>x.author_id),
    ...r.workspace_versions.map(x=>x.created_by)])if(id!==null)accounts.add(id);
  return {...draft,recordCount:s.recordCount,publicationCount:publications.size,enrollmentCount:enrollments.size,
    progressCount:progress.size,submissionCount:submissions.size,gradingRunCount:runs.size,gradeCount:grades.size,
    externalAccountReferenceCount:accounts.size};
}
