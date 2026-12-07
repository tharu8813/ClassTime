
alter table public.publication_snapshot_problems add column max_points numeric(12,4) not null default 10 check(max_points>0 and max_points<=10000);
alter table public.publication_snapshot_problems add column attempt_limit integer not null default 10 check(attempt_limit between 0 and 1000);
create function private.capture_snapshot_learning_settings() returns trigger language plpgsql security invoker set search_path='' as $$
declare n numeric; lim text;
begin
 select p.points,coalesce(p.settings->>'attemptLimit',l.settings->>'attemptLimit',w.settings->>'attemptLimit','10') into n,lim
 from public.problems p join public.lessons l on l.id=p.lesson_id join public.workspaces w on w.id=p.workspace_id
 where p.id=new.problem_id and p.workspace_id=new.workspace_id;
 if not found then raise exception 'Problem missing'; end if;
 new.max_points:=n; new.attempt_limit:=lim::integer;
 return new;
end $$;
revoke all on function private.capture_snapshot_learning_settings() from public,anon,authenticated;
grant execute on function private.capture_snapshot_learning_settings() to service_role;
create trigger capture_snapshot_learning_settings before insert on public.publication_snapshot_problems for each row execute function private.capture_snapshot_learning_settings();

create table public.student_progress(
 workspace_id uuid not null,
 enrollment_id uuid not null,
 problem_id uuid not null,
 snapshot_id uuid not null,
 state text not null default 'in_progress' check(state in ('not_started','in_progress','locally_passed','completed')),
 draft_revision bigint not null default 1 check(draft_revision>0),
 draft_object_key text,
 draft_sha256 text check(draft_sha256 ~ '^[0-9a-f]{64}$'),
 draft_size_bytes bigint check(draft_size_bytes>=0),
 active_seconds bigint not null default 0 check(active_seconds>=0),
 started_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 primary key(enrollment_id,problem_id),
 unique(workspace_id,enrollment_id,problem_id),
 foreign key(workspace_id,enrollment_id) references public.enrollments(workspace_id,id) on delete restrict,
 foreign key(workspace_id,problem_id) references public.problems(workspace_id,id) on delete restrict,
 foreign key(workspace_id,snapshot_id) references public.publication_snapshots(workspace_id,id) on delete restrict,
 foreign key(snapshot_id,problem_id) references public.publication_snapshot_problems(snapshot_id,problem_id) on delete restrict,
 check((draft_object_key is null)=(draft_sha256 is null) and (draft_object_key is null)=(draft_size_bytes is null)),
 check(draft_object_key is null or starts_with(draft_object_key,'student-progress/'||workspace_id::text||'/'||enrollment_id::text||'/'||problem_id::text||'/'))
);
create index student_progress_problem_idx on public.student_progress(workspace_id,problem_id);
create index student_progress_snapshot_idx on public.student_progress(snapshot_id,problem_id);
comment on table public.student_progress is 'Stable enrollment/problem identity, optimistic draft revision, client-reported active seconds and local learning state; never authoritative grading.';
create table public.problem_attempts(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 enrollment_id uuid not null,
 problem_id uuid not null,
 snapshot_id uuid not null,
 request_id uuid not null,
 outcome text not null check(outcome in ('passed','failed','compile_error','runtime_error','validation_error','cancelled')),
 counted boolean not null default true,
 reported_score numeric(12,4) check(reported_score>=0),
 duration_ms bigint check(duration_ms>=0),
 recorded_at timestamptz not null default now(),
 unique(enrollment_id,request_id),
 foreign key(workspace_id,enrollment_id,problem_id) references public.student_progress(workspace_id,enrollment_id,problem_id) on delete restrict,
 foreign key(workspace_id,snapshot_id) references public.publication_snapshots(workspace_id,id) on delete restrict,
 foreign key(snapshot_id,problem_id) references public.publication_snapshot_problems(snapshot_id,problem_id) on delete restrict,
 check(outcome not in ('validation_error','cancelled') or not counted)
);
create index attempts_progress_idx on public.problem_attempts(enrollment_id,problem_id,recorded_at);
create index attempts_snapshot_idx on public.problem_attempts(snapshot_id,problem_id);
create table public.submissions(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 enrollment_id uuid not null,
 problem_id uuid not null,
 snapshot_id uuid not null,
 request_id uuid not null,
 manifest_object_key text not null,
 manifest_sha256 text not null check(manifest_sha256 ~ '^[0-9a-f]{64}$'),
 size_bytes bigint not null check(size_bytes>=0),
 submitted_at timestamptz not null default now(),
 unique(enrollment_id,request_id),
 unique(id,workspace_id,enrollment_id,problem_id),
 foreign key(workspace_id,enrollment_id,problem_id) references public.student_progress(workspace_id,enrollment_id,problem_id) on delete restrict,
 foreign key(workspace_id,snapshot_id) references public.publication_snapshots(workspace_id,id) on delete restrict,
 foreign key(snapshot_id,problem_id) references public.publication_snapshot_problems(snapshot_id,problem_id) on delete restrict,
 check(starts_with(manifest_object_key,'submissions/'||workspace_id::text||'/'||enrollment_id::text||'/'||problem_id::text||'/'||id::text||'/'))
);
create index submissions_progress_time_idx on public.submissions(enrollment_id,problem_id,submitted_at desc,id);
create index submissions_snapshot_idx on public.submissions(snapshot_id,problem_id);
create table public.grading_runs(
 id uuid primary key default gen_random_uuid(),
 submission_id uuid not null references public.submissions(id) on delete restrict,
 request_id uuid not null unique,
 source text not null check(source in ('teacher_local','trusted_server')),
 grader_user_id uuid references public.profiles(id) on delete restrict,
 outcome text not null check(outcome in ('completed','failed')),
 score numeric(12,4) check(score>=0),
 passed boolean,
 engine_version text not null check(length(engine_version) between 1 and 100),
 details_object_key text,
 details_sha256 text check(details_sha256 ~ '^[0-9a-f]{64}$'),
 graded_at timestamptz not null default now(),
 unique(id,submission_id),
 check(source<>'teacher_local' or grader_user_id is not null),
 check((outcome='completed' and score is not null and passed is not null) or (outcome='failed' and score is null and passed is null)),
 check((details_object_key is null)=(details_sha256 is null)),
 check(details_object_key is null or starts_with(details_object_key,'grading/'||submission_id::text||'/'||id::text||'/private/'))
);
create index grading_runs_submission_idx on public.grading_runs(submission_id,graded_at desc);
create index grading_runs_grader_idx on public.grading_runs(grader_user_id);
create table public.grading_test_results(
 grading_run_id uuid not null references public.grading_runs(id) on delete restrict,
 test_ref text not null check(length(test_ref) between 1 and 100),
 visibility text not null check(visibility in ('public','hidden')),
 outcome text not null check(outcome in ('passed','failed','skipped','error')),
 earned_points numeric(12,4) not null default 0 check(earned_points>=0),
 max_points numeric(12,4) not null check(max_points>=0 and earned_points<=max_points),
 duration_ms bigint check(duration_ms>=0),
 primary key(grading_run_id,test_ref)
);
comment on table public.grading_test_results is 'Trusted evaluator records results from immutable private manifest; hidden test details never returned to student API.';
create table public.grades(
 id bigint generated always as identity primary key,
 submission_id uuid not null references public.submissions(id) on delete restrict,
 grading_run_id uuid,
 source text not null check(source in ('manual','verified_run')),
 recorded_by uuid not null references public.profiles(id) on delete restrict,
 score numeric(12,4) not null check(score>=0),
 passed boolean not null,
 reason text not null default '' check(length(reason)<=2000),
 recorded_at timestamptz not null default now(),
 foreign key(grading_run_id,submission_id) references public.grading_runs(id,submission_id) on delete restrict,
 check((source='verified_run')=(grading_run_id is not null))
);
create index grades_submission_idx on public.grades(submission_id,id desc);
create index grades_run_idx on public.grades(grading_run_id,submission_id);
create index grades_actor_idx on public.grades(recorded_by);
create table public.student_feedback(
 id uuid primary key default gen_random_uuid(),
 submission_id uuid not null references public.submissions(id) on delete restrict,
 author_id uuid not null references public.profiles(id) on delete restrict,
 body text not null check(length(btrim(body)) between 1 and 20000),
 file_path text check(length(file_path) between 1 and 240),
 line_start integer check(line_start>0),
 line_end integer check(line_end>=line_start),
 created_at timestamptz not null default now(),
 check((file_path is null)=(line_start is null)),
 check(line_end is null or line_start is not null)
);
create index student_feedback_submission_idx on public.student_feedback(submission_id,created_at);
create index student_feedback_author_idx on public.student_feedback(author_id);
create table public.resubmission_requests(
 id uuid primary key default gen_random_uuid(),
 submission_id uuid not null references public.submissions(id) on delete restrict,
 requested_by uuid not null references public.profiles(id) on delete restrict,
 message text not null default '' check(length(message)<=20000),
 requested_at timestamptz not null default now(),
 expires_at timestamptz,
 fulfilled_by uuid unique references public.submissions(id) on delete restrict,
 closed_at timestamptz,
 check(expires_at is null or expires_at>requested_at),
 check(fulfilled_by is null or closed_at is not null)
);
create unique index one_open_resubmission_per_submission on public.resubmission_requests(submission_id) where closed_at is null;
create index resubmission_actor_idx on public.resubmission_requests(requested_by);
create table public.problem_deadlines(
 workspace_id uuid not null,
 publication_id uuid not null,
 problem_id uuid not null,
 due_at timestamptz not null,
 updated_by uuid not null references public.profiles(id) on delete restrict,
 updated_at timestamptz not null default now(),
 primary key(publication_id,problem_id),
 foreign key(workspace_id,publication_id) references public.publications(workspace_id,id) on delete restrict,
 foreign key(workspace_id,problem_id) references public.problems(workspace_id,id) on delete restrict
);
create index problem_deadlines_problem_idx on public.problem_deadlines(workspace_id,problem_id);
create index problem_deadlines_actor_idx on public.problem_deadlines(updated_by);
create table public.student_presence(
 enrollment_id uuid primary key,
 workspace_id uuid not null,
 current_problem_id uuid,
 last_seen_at timestamptz not null default now(),
 foreign key(workspace_id,enrollment_id) references public.enrollments(workspace_id,id) on delete restrict,
 foreign key(workspace_id,current_problem_id) references public.problems(workspace_id,id) on delete restrict
);
create index student_presence_problem_idx on public.student_presence(workspace_id,current_problem_id);
create table public.classroom_announcements(
 id uuid primary key default gen_random_uuid(),
 publication_id uuid not null references public.publications(id) on delete restrict,
 author_id uuid not null references public.profiles(id) on delete restrict,
 title text not null check(length(btrim(title)) between 1 and 150),
 body text not null check(length(btrim(body)) between 1 and 20000),
 created_at timestamptz not null default now(),
 withdrawn_at timestamptz
);
create index classroom_announcements_pub_idx on public.classroom_announcements(publication_id,created_at desc);
create index classroom_announcements_author_idx on public.classroom_announcements(author_id);
do $$ declare t text; begin
 foreach t in array array['student_progress','problem_attempts','submissions','grading_runs','grading_test_results','grades','student_feedback','resubmission_requests','problem_deadlines','student_presence','classroom_announcements'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.%I to service_role',t);
 end loop;
end $$;
revoke all on sequence public.grades_id_seq from public,anon,authenticated;
grant usage,select on sequence public.grades_id_seq to service_role;
revoke update,delete on public.problem_attempts,public.submissions,public.grading_runs,public.grading_test_results,public.grades,public.student_feedback from service_role;
