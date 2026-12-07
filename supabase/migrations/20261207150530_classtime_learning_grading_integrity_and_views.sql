
create function private.learning_context_ok(w uuid,en uuid,pr uuid,s uuid) returns boolean language sql security invoker set search_path='' as $$
 select exists(select 1 from public.enrollments e join public.publication_status p on p.publication_id=e.publication_id
 join public.publication_snapshot_problems sp on sp.snapshot_id=p.snapshot_id and sp.problem_id=pr
 left join public.enrollment_problem_visibility v on v.enrollment_id=e.id and v.problem_id=pr
 where e.id=en and e.workspace_id=w and e.status='active' and p.is_live and p.snapshot_id=s and coalesce(v.visible,true))
$$;
create function private.can_grade_workspace(w uuid,u uuid) returns boolean language sql security invoker set search_path='' as $$
 select exists(select 1 from public.workspaces x join public.billing_accounts a on a.id=x.billing_account_id
 join public.billing_entitlements e on e.billing_account_id=a.id
 where x.id=w and x.deleted_at is null and e.can_write
 and exists(select 1 from public.user_roles r where r.user_id=u and r.role='teacher')
 and ((a.scope='individual' and a.owner_user_id=u) or
 (a.scope='organization' and exists(select 1 from public.organization_members m where m.organization_id=x.organization_id and m.user_id=u and m.role='teacher' and m.revoked_at is null)
 and exists(select 1 from public.licenses l where l.billing_account_id=a.id and l.user_id=u and l.revoked_at is null)
 and (x.created_by=u or exists(select 1 from public.organization_members m where m.organization_id=x.organization_id and m.user_id=u and m.role in ('owner','admin') and m.revoked_at is null)
 or exists(select 1 from public.workspace_shares s where s.workspace_id=w and s.grantee_user_id=u and s.permission='grade' and s.revoked_at is null)))))
$$;
create function private.guard_student_progress() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='UPDATE' then
  if (new.workspace_id,new.enrollment_id,new.problem_id,new.started_at) is distinct from (old.workspace_id,old.enrollment_id,old.problem_id,old.started_at) then raise exception 'Progress identity is immutable'; end if;
  if new.draft_revision<>old.draft_revision+1 then raise exception 'Draft revision conflict'; end if;
  if new.active_seconds<old.active_seconds then raise exception 'Active time cannot decrease'; end if;
 end if;
 if not private.learning_context_ok(new.workspace_id,new.enrollment_id,new.problem_id,new.snapshot_id) then raise exception 'Current visible live problem required'; end if;
 new.updated_at:=now();
 return new;
end $$;
create function private.guard_learning_record() returns trigger language plpgsql security invoker set search_path='' as $$
declare due timestamptz; req uuid; max_score numeric;
begin
 perform 1 from public.student_progress where enrollment_id=new.enrollment_id and problem_id=new.problem_id and snapshot_id=new.snapshot_id for update;
 if not found or not private.learning_context_ok(new.workspace_id,new.enrollment_id,new.problem_id,new.snapshot_id) then raise exception 'Current visible live problem required'; end if;
 if TG_TABLE_NAME='problem_attempts' then
  select max_points into max_score from public.publication_snapshot_problems where snapshot_id=new.snapshot_id and problem_id=new.problem_id;
  if new.reported_score>max_score then raise exception 'Reported score exceeds maximum'; end if;
  new.recorded_at:=now();
 else
  new.submitted_at:=now();
  select d.due_at into due from public.problem_deadlines d join public.enrollments e on e.publication_id=d.publication_id where e.id=new.enrollment_id and d.problem_id=new.problem_id;
  if due is not null and due<now() and not exists(select 1 from public.resubmission_requests r join public.submissions s on s.id=r.submission_id where s.enrollment_id=new.enrollment_id and s.problem_id=new.problem_id and r.closed_at is null and (r.expires_at is null or r.expires_at>now())) then raise exception 'Submission deadline passed'; end if;
 end if;
 return new;
end $$;
create function private.guard_grading_record() returns trigger language plpgsql security invoker set search_path='' as $$
declare s public.submissions%rowtype; mx numeric; r public.grading_runs%rowtype;
begin
 select * into s from public.submissions where id=new.submission_id;
 if not found then raise exception 'Submission missing'; end if;
 select max_points into mx from public.publication_snapshot_problems where snapshot_id=s.snapshot_id and problem_id=s.problem_id;
 if new.score>mx then raise exception 'Score exceeds published maximum'; end if;
 if TG_TABLE_NAME='grading_runs' then
  if new.grader_user_id is not null and not private.can_grade_workspace(s.workspace_id,new.grader_user_id) then raise exception 'Authorized grader required'; end if;
  new.graded_at:=now();
 else
  if not private.can_grade_workspace(s.workspace_id,new.recorded_by) then raise exception 'Authorized grader required'; end if;
  if new.source='verified_run' then
   select * into r from public.grading_runs where id=new.grading_run_id and submission_id=s.id;
   if not found or r.outcome<>'completed' or r.score is distinct from new.score or r.passed is distinct from new.passed then raise exception 'Grade must match completed grading run'; end if;
  end if;
  new.recorded_at:=now();
 end if;
 return new;
end $$;
create function private.guard_feedback_request() returns trigger language plpgsql security invoker set search_path='' as $$
declare s public.submissions%rowtype; f public.submissions%rowtype;
begin
 select * into s from public.submissions where id=new.submission_id;
 if not found then raise exception 'Submission missing'; end if;
 if TG_TABLE_NAME='student_feedback' then
  if not private.can_grade_workspace(s.workspace_id,new.author_id) then raise exception 'Authorized grader required'; end if;
 else
  if TG_OP='UPDATE' and (new.id,new.submission_id,new.requested_by,new.requested_at) is distinct from (old.id,old.submission_id,old.requested_by,old.requested_at) then raise exception 'Resubmission request identity is immutable'; end if;
  if TG_OP='INSERT' and not private.can_grade_workspace(s.workspace_id,new.requested_by) then raise exception 'Authorized grader required'; end if;
  if new.fulfilled_by is not null then
   select * into f from public.submissions where id=new.fulfilled_by;
   if not found or (f.workspace_id,f.enrollment_id,f.problem_id) is distinct from (s.workspace_id,s.enrollment_id,s.problem_id) or f.id=s.id or f.submitted_at<new.requested_at then raise exception 'Invalid replacement submission'; end if;
  end if;
 end if;
 return new;
end $$;
create function private.complete_resubmission() returns trigger language plpgsql security invoker set search_path='' as $$
declare req uuid;
begin
 select r.id into req from public.resubmission_requests r join public.submissions s on s.id=r.submission_id
 where s.enrollment_id=new.enrollment_id and s.problem_id=new.problem_id and s.id<>new.id and r.closed_at is null and r.requested_at<=new.submitted_at and (r.expires_at is null or r.expires_at>now()) order by r.requested_at desc,r.id limit 1 for update of r;
 if found then update public.resubmission_requests set fulfilled_by=new.id,closed_at=now() where id=req; end if;
 return new;
end $$;
create function private.guard_presence() returns trigger language plpgsql security invoker set search_path='' as $$
declare s uuid;
begin
 select p.snapshot_id into s from public.enrollments e join public.publication_status p on p.publication_id=e.publication_id where e.id=new.enrollment_id and e.workspace_id=new.workspace_id and e.status='active' and p.is_live;
 if not found or (new.current_problem_id is not null and not private.learning_context_ok(new.workspace_id,new.enrollment_id,new.current_problem_id,s)) then raise exception 'Active live enrollment required'; end if;
 new.last_seen_at:=now(); return new;
end $$;
create function private.guard_classroom_teacher_record() returns trigger language plpgsql security invoker set search_path='' as $$
declare w uuid; u uuid;
begin
 select workspace_id into w from public.publications where id=new.publication_id;
 if TG_TABLE_NAME='problem_deadlines' then u:=new.updated_by; if w is distinct from new.workspace_id then raise exception 'Workspace mismatch'; end if;
 else u:=new.author_id; end if;
 if not private.can_grade_workspace(w,u) then raise exception 'Authorized teacher required'; end if;
 return new;
end $$;
revoke all on function private.learning_context_ok(uuid,uuid,uuid,uuid),private.can_grade_workspace(uuid,uuid),private.guard_student_progress(),private.guard_learning_record(),private.guard_grading_record(),private.guard_feedback_request(),private.complete_resubmission(),private.guard_presence(),private.guard_classroom_teacher_record() from public,anon,authenticated;
grant execute on function private.learning_context_ok(uuid,uuid,uuid,uuid),private.can_grade_workspace(uuid,uuid),private.guard_student_progress(),private.guard_learning_record(),private.guard_grading_record(),private.guard_feedback_request(),private.complete_resubmission(),private.guard_presence(),private.guard_classroom_teacher_record() to service_role;
create trigger guard_student_progress before insert or update on public.student_progress for each row execute function private.guard_student_progress();
create trigger guard_problem_attempt before insert on public.problem_attempts for each row execute function private.guard_learning_record();
create trigger guard_submission before insert on public.submissions for each row execute function private.guard_learning_record();
create trigger complete_resubmission after insert on public.submissions for each row execute function private.complete_resubmission();
create trigger guard_grading_run before insert on public.grading_runs for each row execute function private.guard_grading_record();
create trigger guard_grade before insert on public.grades for each row execute function private.guard_grading_record();
create trigger guard_feedback before insert on public.student_feedback for each row execute function private.guard_feedback_request();
create trigger guard_resubmission before insert or update on public.resubmission_requests for each row execute function private.guard_feedback_request();
create trigger guard_presence before insert or update on public.student_presence for each row execute function private.guard_presence();
create trigger guard_deadline before insert or update on public.problem_deadlines for each row execute function private.guard_classroom_teacher_record();
create trigger guard_announcement before insert or update on public.classroom_announcements for each row execute function private.guard_classroom_teacher_record();

create view public.current_official_grades with(security_invoker=true) as
select distinct on(s.enrollment_id,s.problem_id) s.workspace_id,s.enrollment_id,s.problem_id,s.id as submission_id,s.snapshot_id,g.id as grade_id,g.score,sp.max_points,g.passed,g.source,g.recorded_by,g.recorded_at
from public.submissions s join public.grades g on g.submission_id=s.id join public.publication_snapshot_problems sp on sp.snapshot_id=s.snapshot_id and sp.problem_id=s.problem_id
order by s.enrollment_id,s.problem_id,s.submitted_at desc,s.id desc,g.id desc;
comment on view public.current_official_grades is 'Latest graded submission wins; latest grade event on it wins. New ungraded submissions retain prior official grade until grading. Scores use original submitted snapshot.';
create view public.student_problem_summary with(security_invoker=true) as
select e.workspace_id,e.id as enrollment_id,e.student_id,p.snapshot_id,sp.problem_id,sp.max_points as current_max_points,sp.attempt_limit,
 coalesce(x.state,'not_started') as learning_state,x.draft_revision,coalesce(x.active_seconds,0) as reported_active_seconds,
 coalesce(a.attempts,0) as attempts,coalesce(a.counted_attempts,0) as counted_attempts,
 g.grade_id,g.score as official_score,g.max_points as official_max_points,g.passed as official_passed,g.snapshot_id as graded_snapshot_id
from public.enrollments e join public.publications p on p.id=e.publication_id join public.publication_snapshot_problems sp on sp.snapshot_id=p.snapshot_id
left join public.enrollment_problem_visibility v on v.enrollment_id=e.id and v.problem_id=sp.problem_id
left join public.student_progress x on x.enrollment_id=e.id and x.problem_id=sp.problem_id
left join public.current_official_grades g on g.enrollment_id=e.id and g.problem_id=sp.problem_id
left join lateral (select count(*) attempts,count(*) filter(where a.counted) counted_attempts from public.problem_attempts a where a.enrollment_id=e.id and a.problem_id=sp.problem_id) a on true
where coalesce(v.visible,true);
create view public.student_grade_summary with(security_invoker=true) as
select workspace_id,enrollment_id,student_id,count(*) as visible_problems,count(*) filter(where learning_state in ('locally_passed','completed') or grade_id is not null) as completed_or_graded_problems,
 count(grade_id) as graded_problems,count(*) filter(where official_passed) as officially_passed_problems,
 coalesce(sum(official_score),0) as official_score_total,coalesce(sum(official_max_points),0) as graded_max_points_total,
 sum(current_max_points) as current_max_points_total,sum(reported_active_seconds) as reported_active_seconds,sum(counted_attempts) as counted_attempts
from public.student_problem_summary group by workspace_id,enrollment_id,student_id;
revoke all on public.current_official_grades,public.student_problem_summary,public.student_grade_summary from public,anon,authenticated;
grant select on public.current_official_grades,public.student_problem_summary,public.student_grade_summary to service_role;
