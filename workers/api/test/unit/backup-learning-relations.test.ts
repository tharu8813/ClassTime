import { describe,expect,it } from 'vitest';
import { verifyReviewBackupLearningRelations } from '../../src/services/backup-learning-relations.ts';

const id=(n:number)=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0');
const ws=id(1),lesson=id(2),problem=id(3),oldSnap=id(4),newSnap=id(5),publication=id(6),
  enrollment=id(7),student=id(8),teacher=id(9),submission=id(10),run=id(11),later=id(12);
function fixture(){
  const scope={workspace_id:ws},cell={...scope,enrollment_id:enrollment,problem_id:problem};
  const old={...cell,snapshot_id:oldSnap},current={...cell,snapshot_id:newSnap};
  const records={
    draft_lessons:[{id:lesson,...scope,deleted_at:null}],
    draft_problems:[{id:problem,...scope,lesson_id:lesson,deleted_at:null,grading_version:'2'}],
    publications:[{id:publication,...scope,snapshot_id:newSnap,status:'published',enrollment_revision:'1'}],
    publication_snapshots:[{id:oldSnap,...scope,version_number:'1',source_draft_revision:'1',created_by:teacher},
      {id:newSnap,...scope,version_number:'2',source_draft_revision:'2',created_by:teacher}],
    publication_snapshot_problems:[{...scope,problem_id:problem,snapshot_id:oldSnap,max_points:10},
      {...scope,problem_id:problem,snapshot_id:newSnap,max_points:20}],
    enrollments:[{id:enrollment,...scope,publication_id:publication,student_id:student}],
    student_progress:[{...current,draft_revision:'9007199254740994'}],
    student_code_versions:[{id:id(13),...old,draft_revision:'9007199254740993'}],
    problem_attempts:[{id:id(14),...old,reported_score:9}],
    submissions:[{id:submission,...old,submission_order:'9007199254740993'},{id:later,...current,submission_order:'9007199254740994'}],
    grading_runs:[{id:run,submission_id:submission,source:'teacher_local',grader_user_id:teacher,outcome:'completed',score:9,passed:true}],
    grading_test_results:[{grading_run_id:run,test_ref:'synthetic',earned_points:9,max_points:10}],
    grades:[{id:'9007199254740993',submission_id:submission,grading_run_id:run as string|null,source:'verified_run',recorded_by:teacher,score:9,passed:true}],
    student_feedback:[{id:id(15),submission_id:submission,author_id:teacher}],
    resubmission_requests:[{id:id(16),submission_id:submission,requested_by:teacher,fulfilled_by:later,closed_at:'2026-12-01T00:00:00Z'}],
    problem_deadlines:[{...scope,publication_id:publication,problem_id:problem,updated_by:teacher}],
    enrollment_problem_visibility:[{...cell,changed_by:teacher}],
    classroom_announcements:[{id:id(17),publication_id:publication,author_id:teacher}],
    workspace_versions:[{id:id(18),...scope,draft_revision:'1',created_by:teacher}],
  };
  return {status:'ok',format:'classtime.review.learning-source.v1',workspaceId:ws,draftRevision:'2',
    draftSource:{status:'ok',format:'classtime.review.draft-source.v1',workspaceId:ws,draftRevision:'2',
      draft:{workspace:{id:ws},lessons:[{id:lesson}],problems:[{id:problem,lessonId:lesson}],
        projectNodes:[],tests:[],privateMaterials:[],problemLibraries:[]}},
    records,recordCount:Object.values(records).reduce((n,rows)=>n+rows.length,0)};
}
describe('review learning relation preflight',()=>{
  it('retains historical snapshots and bigint order without creating account authority',()=>{
    const f=fixture();
    expect(verifyReviewBackupLearningRelations(ws,f)).toMatchObject({
      draftRevision:'2',publicationCount:1,enrollmentCount:1,progressCount:1,submissionCount:2,
      gradingRunCount:1,gradeCount:1,externalAccountReferenceCount:2,recordCount:f.recordCount,
    });
  });
  it('rejects inconsistent foreign keys, history order and grading relationships',()=>{
    for(const mutate of [
      (f:ReturnType<typeof fixture>)=>{f.records.publications[0]!.snapshot_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.enrollments[0]!.publication_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.student_progress[0]!.enrollment_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.student_code_versions[0]!.draft_revision='9007199254740995';},
      (f:ReturnType<typeof fixture>)=>{f.records.problem_attempts[0]!.reported_score=11;},
      (f:ReturnType<typeof fixture>)=>{f.records.submissions[0]!.submission_order=f.records.submissions[1]!.submission_order;},
      (f:ReturnType<typeof fixture>)=>{f.records.grading_runs[0]!.score=11;},
      (f:ReturnType<typeof fixture>)=>{f.records.grading_test_results[0]!.grading_run_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.grades[0]!.submission_id=later;},
      (f:ReturnType<typeof fixture>)=>{f.records.grades[0]!.score=8;},
      (f:ReturnType<typeof fixture>)=>{f.records.grades[0]!.source='manual';},
      (f:ReturnType<typeof fixture>)=>{f.records.student_feedback[0]!.submission_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.resubmission_requests[0]!.fulfilled_by=submission;},
      (f:ReturnType<typeof fixture>)=>{f.records.problem_deadlines[0]!.publication_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.enrollment_problem_visibility[0]!.enrollment_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.classroom_announcements[0]!.publication_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.workspace_versions[0]!.draft_revision='3';},
      (f:ReturnType<typeof fixture>)=>{f.records.grades.push(f.records.grades[0]!);},
    ]){
      const f=fixture();mutate(f);
      f.recordCount=Object.values(f.records).reduce((n,rows)=>n+rows.length,0);
      expect(()=>verifyReviewBackupLearningRelations(ws,f)).toThrow();
    }
  });
  it('rejects a wrong record count and unexpected authority relation',()=>{
    const f=fixture();f.recordCount++;
    expect(()=>verifyReviewBackupLearningRelations(ws,f)).toThrow();
    const g=fixture();
    const invalid={...g,records:{...g.records,user_roles:[]}};
    expect(()=>verifyReviewBackupLearningRelations(ws,invalid)).toThrow();
  });
});
