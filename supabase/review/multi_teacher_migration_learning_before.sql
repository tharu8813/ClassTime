-- CI only: populate the existing restored course through legacy RPCs before
-- the candidate DDL and full legacy fingerprint. All data is synthetic.
create temporary table migration_learning_fixture(
 actor uuid, student uuid, enrollment uuid, workspace uuid, problem uuid,
 submission uuid, draft_request uuid, submission_request uuid,
 student_detail jsonb, teacher_detail jsonb, gradebook jsonb, code_versions jsonb
) on commit drop;
do $seed$
declare a uuid; s uuid; e uuid; w uuid; p uuid; snap uuid;
 d uuid:=gen_random_uuid(); m uuid:=gen_random_uuid(); sub uuid:=gen_random_uuid();
 dh text:=repeat('d',64); mh text:=repeat('e',64); r record; detail jsonb; staff jsonb;
 book jsonb; history jsonb; run jsonb; rr uuid;
begin
 if current_database()<>'classtime_recovery_fixture' then raise exception 'Wrong learning migration database'; end if;
 select owner_id into strict a from private.classroom_owner;
 select id,workspace_id,student_id into strict e,w,s from public.enrollments where status='blocked';
 select snapshot_id into strict snap from public.publication_status where workspace_id=w;
 select problem_id into strict p from public.publication_snapshot_problems where snapshot_id=snap;
 perform * from api.update_enrollment_status(a,w,e,'active');
 perform * from api.reserve_storage_object(s,d,'student_draft',20,dh,w,null,'student-progress/'||w||'/'||e||'/'||p||'/'||d);
 perform * from api.complete_storage_object(s,d,20,dh);
 select * into strict r from api.upsert_student_progress(s,e,p,snap,0,'in_progress',30,d,null,true);
 if r.conflict or r.draft_revision<>1 then raise exception 'Legacy draft fixture failed'; end if;
 -- A stale replay must not create a second version or advance revision.
 select * into strict r from api.upsert_student_progress(s,e,p,snap,0,'in_progress',30,d,null,true);
 if r.conflict is distinct from true or r.draft_revision<>1
 or (select count(*) from public.student_code_versions v where v.enrollment_id=e and v.problem_id=p)<>1
 then raise exception 'Legacy code history duplicate/revision regression'; end if;
 perform * from api.record_problem_attempt(s,e,p,snap,gen_random_uuid(),'passed',false,10,100);
 perform * from api.reserve_storage_object(s,m,'submission',20,mh,w,null,'submissions/'||w||'/'||e||'/'||p||'/'||sub||'/'||m);
 perform * from api.complete_storage_object(s,m,20,mh);
 select * into strict r from api.submit(s,e,p,snap,gen_random_uuid(),m,mh,20,array[d]);
 if r.id is distinct from sub then raise exception 'Legacy submission fixture failed'; end if;
 run:=api.record_grading_run(a,w,sub,gen_random_uuid(),'completed',10,true,'migration-fixture',null,
 '[{"testRef":"fixture-public","visibility":"public","outcome":"passed","earnedPoints":5,"maxPoints":5},{"testRef":"fixture-hidden","visibility":"hidden","outcome":"passed","earnedPoints":5,"maxPoints":5}]'::jsonb,true);
 -- grades.score is numeric(12,4); compare numeric values, not JSON text.
 if jsonb_typeof(run->'officialGrade'->'score') is distinct from 'number'
 or (run->'officialGrade'->>'score')::numeric is distinct from 10::numeric
 or run->'officialGrade'->>'source' is distinct from 'verified_run'
 or run->'officialGrade'->>'passed' is distinct from 'true'
 then raise exception 'Legacy grading fixture failed (official grade type/value/source/pass)'; end if;
 if (select count(*) from public.grades g where g.submission_id=sub and g.source='verified_run' and g.score=10 and g.passed)<>1
 then raise exception 'Verified grade not persisted'; end if;
 perform * from api.record_manual_grade(a,w,sub,9,true,'Synthetic migration review');
 perform * from api.create_student_feedback(a,w,sub,'Synthetic feedback','main.py',1,2);
 select id into strict rr from api.create_resubmission_request(a,w,sub,'Synthetic resubmission',null);
 perform * from api.close_resubmission_request(a,w,sub,rr);
 detail:=api.get_my_submission(s,e,sub);
 staff:=api.get_workspace_submission_detail(a,w,sub);
 book:=api.get_workspace_gradebook(a,w);
 select jsonb_agg(to_jsonb(x) order by x.id) into history from api.list_student_code_versions(s,e,p) x;
 if jsonb_array_length(history) is distinct from 1 then raise exception 'Legacy code history missing'; end if;
 if (detail->'officialGrade'->>'score')::numeric is distinct from 9::numeric
 or detail->'officialGrade'->>'source' is distinct from 'manual'
 then raise exception 'Legacy current manual grade mismatch'; end if;
 if jsonb_array_length(detail->'publicTests') is distinct from 1
 or detail->'publicTests'->0->>'testRef' is distinct from 'fixture-public'
 then raise exception 'Legacy student public/hidden test boundary mismatch'; end if;
 if jsonb_array_length(staff->'grades') is distinct from 2
 or jsonb_array_length(staff->'gradingRuns'->0->'tests') is distinct from 2
 then raise exception 'Legacy staff grade/run history missing'; end if;
 if jsonb_array_length(detail->'feedback') is distinct from 1
 or jsonb_array_length(detail->'resubmissionRequests') is distinct from 1
 or detail->'resubmissionRequests'->0->>'closedAt' is null
 then raise exception 'Legacy feedback/resubmission history missing'; end if;
 if not exists(select 1 from public.storage_object_dependencies where parent_key=(select object_key from public.storage_objects where request_id=m) and child_key=(select object_key from public.storage_objects where request_id=d))
 then raise exception 'Legacy submission dependency missing'; end if;
 insert into migration_learning_fixture values(a,s,e,w,p,sub,d,m,detail,staff,book,history);
 perform * from api.update_enrollment_status(a,w,e,'blocked');
end $seed$;
grant select on migration_learning_fixture to service_role;
select 'PASS: populated legacy draft, code version, attempt, submission, grading, grades, feedback and resubmission fixtures' as result;
