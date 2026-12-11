-- REVIEW ONLY. Apply in disposable CI after the multi-teacher scope/session gate.
-- Durable receipts contain no duplicate grade text or response payload. They are
-- inaccessible to browser roles and to direct service_role queries.
create table private.review_manual_grade_receipts (
  actor_id uuid not null,
  workspace_id uuid not null,
  submission_id uuid not null,
  request_id uuid not null,
  body_hash bytea not null check (octet_length(body_hash)=32),
  grade_id bigint not null unique references public.grades(id) on delete cascade,
  primary key (actor_id,workspace_id,submission_id,request_id)
);
alter table private.review_manual_grade_receipts enable row level security;
revoke all on private.review_manual_grade_receipts from public,anon,authenticated,service_role;

create function api.review_record_manual_grade(
  p_actor_id uuid,p_session_id uuid,p_workspace_id uuid,p_submission_id uuid,
  p_request_id uuid,p_score numeric,p_passed boolean,p_reason text
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  receipt private.review_manual_grade_receipts%rowtype;
  body_hash bytea;
  result_row jsonb;
begin
  if p_request_id is null or p_score is null or p_passed is null or
     length(btrim(coalesce(p_reason,'')))=0 then
    return jsonb_build_object('status','invalid');
  end if;
  if not private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'grade') then
    return jsonb_build_object('status','denied');
  end if;

  -- Serialize the same actor + resource + key across Worker instances.
  -- Hash collisions only serialize unrelated requests; the full tuple is
  -- still compared by the receipt primary key.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'review-manual-grade:'||p_actor_id::text||':'||p_workspace_id::text||':'||
    p_submission_id::text||':'||p_request_id::text,0));
  -- Check current permission again after any lock wait, even on replay.
  if not private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'grade') or
     not exists(select 1 from public.submissions s where s.id=p_submission_id and s.workspace_id=p_workspace_id) then
    return jsonb_build_object('status','denied');
  end if;
  body_hash:=pg_catalog.sha256(pg_catalog.convert_to(jsonb_build_array(p_score,p_passed,p_reason)::text,'UTF8'));
  select r.* into receipt from private.review_manual_grade_receipts r
    where r.actor_id=p_actor_id and r.workspace_id=p_workspace_id
      and r.submission_id=p_submission_id and r.request_id=p_request_id;
  if found then
    if receipt.body_hash is distinct from body_hash then
      return jsonb_build_object('status','conflict');
    end if;
    select jsonb_build_object('id',g.id,'submission_id',g.submission_id,
      'grading_run_id',g.grading_run_id,'source',g.source,'recorded_by',g.recorded_by,
      'score',g.score,'max_points',sp.max_points,'passed',g.passed,
      'reason',g.reason,'recorded_at',g.recorded_at) into result_row
    from public.grades g join public.submissions s on s.id=g.submission_id
      join public.publication_snapshot_problems sp on sp.snapshot_id=s.snapshot_id and sp.problem_id=s.problem_id
    where g.id=receipt.grade_id and g.submission_id=p_submission_id and g.recorded_by=p_actor_id;
    if result_row is null then raise exception 'Submission missing'; end if;
    return jsonb_build_object('status','replayed','grade',result_row);
  end if;
  -- Existing business RPC enforces grade bounds and writes the audit event.
  -- Both the grade and its receipt commit or roll back together.
  select to_jsonb(g) into strict result_row from api.record_manual_grade(
    p_actor_id,p_workspace_id,p_submission_id,p_score,p_passed,p_reason) g;
  insert into private.review_manual_grade_receipts(actor_id,workspace_id,submission_id,request_id,body_hash,grade_id)
    values(p_actor_id,p_workspace_id,p_submission_id,p_request_id,body_hash,(result_row->>'id')::bigint);
  return jsonb_build_object('status','created','grade',result_row);
end $$;
revoke all on function api.review_record_manual_grade(uuid,uuid,uuid,uuid,uuid,numeric,boolean,text)
  from public,anon,authenticated,service_role;
grant execute on function api.review_record_manual_grade(uuid,uuid,uuid,uuid,uuid,numeric,boolean,text)
  to service_role;
