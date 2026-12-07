
alter table public.submissions add column submission_order bigint generated always as identity;
alter table public.submissions add constraint submissions_order_unique unique(submission_order);
revoke all on sequence public.submissions_submission_order_seq from public,anon,authenticated;
grant usage,select on sequence public.submissions_submission_order_seq to service_role;
create or replace view public.current_official_grades with(security_invoker=true) as
select distinct on(s.enrollment_id,s.problem_id) s.workspace_id,s.enrollment_id,s.problem_id,s.id as submission_id,s.snapshot_id,g.id as grade_id,g.score,sp.max_points,g.passed,g.source,g.recorded_by,g.recorded_at
from public.submissions s join public.grades g on g.submission_id=s.id join public.publication_snapshot_problems sp on sp.snapshot_id=s.snapshot_id and sp.problem_id=s.problem_id
order by s.enrollment_id,s.problem_id,s.submission_order desc,g.id desc;
