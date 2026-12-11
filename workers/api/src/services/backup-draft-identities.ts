import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { invalidBackupSource } from './backup-draft-source.ts';

const Revision=z.string().regex(/^[1-9][0-9]{0,18}$/)
  .refine(s=>s.length<19||(s.length===19&&s<='9223372036854775807'));
const Deletion=z.string().datetime({offset:true}).nullable();
const Lesson=z.object({id:Uuid,workspace_id:Uuid,deleted_at:Deletion});
const Problem=z.object({id:Uuid,workspace_id:Uuid,lesson_id:Uuid,deleted_at:Deletion,grading_version:Revision});
const Child=z.object({problemId:Uuid});
const ScopedProblem=z.object({workspace_id:Uuid,problem_id:Uuid});
const SnapshotProblem=ScopedProblem.extend({snapshot_id:Uuid});
const Source=z.object({
  status:z.literal('ok'),format:z.literal('classtime.review.learning-source.v1'),
  workspaceId:Uuid,draftRevision:Revision,
  draftSource:z.object({
    status:z.literal('ok'),format:z.literal('classtime.review.draft-source.v1'),
    workspaceId:Uuid,draftRevision:Revision,
    draft:z.object({
      workspace:z.object({id:Uuid}),
      lessons:z.array(z.object({id:Uuid})).max(5000),
      problems:z.array(z.object({id:Uuid,lessonId:Uuid})).max(5000),
      projectNodes:z.array(Child).max(10000),
      tests:z.array(Child).max(10000),
      privateMaterials:z.array(Child).max(10000),
      problemLibraries:z.array(Child).max(10000),
    }),
  }),
  records:z.object({
    draft_lessons:z.array(Lesson).max(5000),
    draft_problems:z.array(Problem).max(5000),
    publication_snapshots:z.array(z.object({id:Uuid,workspace_id:Uuid})).max(5000),
    publication_snapshot_problems:z.array(SnapshotProblem).max(5000),
    student_progress:z.array(SnapshotProblem).max(5000),
    student_code_versions:z.array(SnapshotProblem).max(5000),
    problem_attempts:z.array(SnapshotProblem).max(5000),
    submissions:z.array(SnapshotProblem).max(5000),
    problem_deadlines:z.array(ScopedProblem).max(5000),
    enrollment_problem_visibility:z.array(ScopedProblem).max(5000),
  }),
});
function index<T extends {id:string}>(rows:T[]) {
  const map=new Map(rows.map(r=>[r.id,r]));
  if(map.size!==rows.length) return invalidBackupSource();
  return map;
}
/** Internal backup parent identity check. No live authorization or restore IDs
 * are created from these records. A child of a deleted lesson retains its
 * own deletion marker; never implicitly revive or delete it. */
export function verifyReviewBackupDraftIdentities(workspaceId:string,raw:unknown) {
  const parsed=Source.safeParse(raw);
  if(!parsed.success) return invalidBackupSource();
  const s=parsed.data,r=s.records,d=s.draftSource.draft;
  if(s.workspaceId!==workspaceId||s.draftSource.workspaceId!==workspaceId||
    d.workspace.id!==workspaceId||s.draftRevision!==s.draftSource.draftRevision) return invalidBackupSource();
  const lessons=index(r.draft_lessons),problems=index(r.draft_problems),snapshots=index(r.publication_snapshots);
  const activeLessons=index(d.lessons),activeProblems=index(d.problems);
  for(const l of lessons.values()) {
    if(l.workspace_id!==workspaceId||activeLessons.has(l.id)!==(l.deleted_at===null)) return invalidBackupSource();
  }
  for(const l of activeLessons.values()) if(!lessons.has(l.id)) return invalidBackupSource();
  let deletedAncestorProblemCount=0;
  for(const p of problems.values()) {
    const lesson=lessons.get(p.lesson_id);
    const active=activeProblems.get(p.id);
    if(p.workspace_id!==workspaceId||!lesson||Boolean(active)!==(p.deleted_at===null)||
      (active&&active.lessonId!==p.lesson_id)) return invalidBackupSource();
    if(lesson.deleted_at!==null&&p.deleted_at===null) deletedAncestorProblemCount++;
  }
  for(const p of activeProblems.values()) if(!problems.has(p.id)) return invalidBackupSource();
  for(const rows of [d.projectNodes,d.tests,d.privateMaterials,d.problemLibraries])
    for(const child of rows) if(!problems.has(child.problemId)) return invalidBackupSource();
  for(const snap of snapshots.values()) if(snap.workspace_id!==workspaceId) return invalidBackupSource();
  const memberships=new Set<string>();
  for(const row of r.publication_snapshot_problems) {
    const key=row.snapshot_id+'/'+row.problem_id;
    if(row.workspace_id!==workspaceId||!snapshots.has(row.snapshot_id)||
      !problems.has(row.problem_id)||memberships.has(key)) return invalidBackupSource();
    memberships.add(key);
  }
  for(const rows of [r.student_progress,r.student_code_versions,r.problem_attempts,r.submissions])
    for(const row of rows) if(row.workspace_id!==workspaceId||!memberships.has(row.snapshot_id+'/'+row.problem_id))
      return invalidBackupSource();
  for(const rows of [r.problem_deadlines,r.enrollment_problem_visibility])
    for(const row of rows) if(row.workspace_id!==workspaceId||!problems.has(row.problem_id)) return invalidBackupSource();
  return {draftRevision:s.draftRevision,lessonCount:lessons.size,problemCount:problems.size,
    deletedLessonCount:lessons.size-activeLessons.size,deletedProblemCount:problems.size-activeProblems.size,
    deletedAncestorProblemCount};
}
