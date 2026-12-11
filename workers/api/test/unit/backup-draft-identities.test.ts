import { describe,expect,it } from 'vitest';
import { verifyReviewBackupDraftIdentities } from '../../src/services/backup-draft-identities.ts';

const id=(n:number)=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0');
const ws=id(1),lesson=id(2),problem=id(3),snap=id(4);
const deletedAt='2026-12-01T00:00:00+00:00';
function fixture(){
  const row={workspace_id:ws,problem_id:problem,snapshot_id:snap};
  return {status:'ok',format:'classtime.review.learning-source.v1',workspaceId:ws,draftRevision:'1',
    draftSource:{status:'ok',format:'classtime.review.draft-source.v1',workspaceId:ws,draftRevision:'1',
      draft:{workspace:{id:ws},lessons:[] as {id:string}[],problems:[] as {id:string;lessonId:string}[],
        projectNodes:[{problemId:problem}],tests:[{problemId:problem}],privateMaterials:[{problemId:problem}],problemLibraries:[{problemId:problem}]}},
    records:{draft_lessons:[{id:lesson,workspace_id:ws,deleted_at:deletedAt as string|null}],
      draft_problems:[{id:problem,workspace_id:ws,lesson_id:lesson,deleted_at:deletedAt as string|null,grading_version:'9007199254740993'}],
      publication_snapshots:[{id:snap,workspace_id:ws}],publication_snapshot_problems:[{...row}],
      student_progress:[{...row}],student_code_versions:[{...row}],problem_attempts:[{...row}],submissions:[{...row}],
      problem_deadlines:[{...row}],enrollment_problem_visibility:[{...row}]}};
}
describe('backup draft parent identity closure',()=>{
  it('retains deleted parent records and historical children',()=>{
    expect(verifyReviewBackupDraftIdentities(ws,fixture())).toEqual({draftRevision:'1',lessonCount:1,problemCount:1,
      deletedLessonCount:1,deletedProblemCount:1,deletedAncestorProblemCount:0});
  });
  it('preserves an independently live problem under a deleted ancestor',()=>{
    const f=fixture();f.records.draft_problems[0]!.deleted_at=null;
    f.draftSource.draft.problems.push({id:problem,lessonId:lesson});
    expect(verifyReviewBackupDraftIdentities(ws,f)).toMatchObject({deletedLessonCount:1,deletedProblemCount:0,deletedAncestorProblemCount:1});
  });
  it('rejects missing parents, foreign scope, duplicate rows and revived tombstones',()=>{
    for(const mutate of [
      (f:ReturnType<typeof fixture>)=>{f.records.draft_lessons=[];},
      (f:ReturnType<typeof fixture>)=>{f.records.draft_problems=[];},
      (f:ReturnType<typeof fixture>)=>{f.records.draft_lessons[0]!.workspace_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.draft_problems.push(f.records.draft_problems[0]!);},
      (f:ReturnType<typeof fixture>)=>{f.draftSource.draft.lessons.push({id:lesson});},
      (f:ReturnType<typeof fixture>)=>{f.records.draft_problems[0]!.deleted_at=null;},
      (f:ReturnType<typeof fixture>)=>{f.records.draft_problems[0]!.grading_version='9223372036854775808';},
      (f:ReturnType<typeof fixture>)=>{f.draftSource.draft.tests[0]!.problemId=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.publication_snapshot_problems=[];},
      (f:ReturnType<typeof fixture>)=>{f.records.submissions[0]!.snapshot_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.problem_deadlines[0]!.problem_id=id(99);},
    ]){
      const f=fixture();mutate(f);
      expect(()=>verifyReviewBackupDraftIdentities(ws,f)).toThrow();
    }
  });
});
