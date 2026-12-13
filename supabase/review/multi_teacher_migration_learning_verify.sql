-- CI-only temporary verifier, never installed in an application schema.
create function pg_temp.verify_migration_learning() returns void
language plpgsql security invoker as $verify$
declare f migration_learning_fixture%rowtype; h jsonb; other uuid;
begin
 select * into strict f from migration_learning_fixture;
 select grantee_user_id into strict other from public.workspace_shares where workspace_id=f.workspace;
 if api.get_my_submission(f.student,f.enrollment,f.submission) is distinct from f.student_detail
 or api.get_workspace_submission_detail(f.actor,f.workspace,f.submission) is distinct from f.teacher_detail
 or api.get_workspace_gradebook(f.actor,f.workspace) is distinct from f.gradebook then
   raise exception 'Legacy learning API results changed after bootstrap';
 end if;
 select jsonb_agg(to_jsonb(x) order by x.id) into h from api.list_student_code_versions(f.student,f.enrollment,f.problem) x;
 if h is distinct from f.code_versions then raise exception 'Legacy code version history changed'; end if;
 if (select count(*) from api.get_storage_object_for_actor(f.student,f.draft_request,false))<>1
 or (select count(*) from api.get_storage_object_for_actor(f.student,f.submission_request,false))<>1
 or (select count(*) from api.get_storage_object_for_actor(f.actor,f.submission_request,false))<>1
 or exists(select 1 from api.get_storage_object_for_actor(other,f.submission_request,false))
 or exists(select 1 from api.get_storage_object_for_actor(other,f.draft_request,false))
 then raise exception 'Legacy learning storage scope changed'; end if;
 begin
   perform api.get_workspace_submission_detail(other,f.workspace,f.submission);
   raise exception 'Unapproved legacy teacher read submission';
 exception when raise_exception then if sqlerrm<>'Authorized grader required' then raise; end if; end;
 begin
   perform api.get_workspace_gradebook(other,f.workspace);
   raise exception 'Unapproved legacy teacher read gradebook';
 exception when raise_exception then if sqlerrm<>'Authorized grader required' then raise; end if; end;
 begin
   perform api.get_my_submission(other,f.enrollment,f.submission);
   raise exception 'Unapproved teacher impersonated student';
 exception when raise_exception then if sqlerrm<>'Enrollment missing' then raise; end if; end;
 raise notice 'PASS: preserved learning detail, grades, code versions, storage scopes and hidden test exclusion after explicit legacy owner transition';
end $verify$;
