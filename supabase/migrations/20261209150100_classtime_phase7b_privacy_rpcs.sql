-- Phase 7B: privacy / account deletion request & self-service data export summary RPCs.
-- All functions run as security definer with empty search_path and are executable only by service_role.
-- Never executes immediate auth.users hard delete; records workflow items in public.privacy_requests.

create function api.create_deletion_request(
 p_actor_id uuid,
 p_request_id uuid,
 p_enqueue_email boolean default false
)
returns table(
 replayed boolean,
 id uuid,
 kind text,
 status text,
 resolution_code text,
 created_at timestamptz,
 updated_at timestamptz,
 resolved_at timestamptz
)
language plpgsql
security definer
set search_path=''
as $$
declare
 v_existing public.privacy_requests%rowtype;
 v_created public.privacy_requests%rowtype;
begin
 if p_actor_id is null or p_request_id is null then
  raise exception 'Invalid privacy request';
 end if;

 if not exists(select 1 from public.profiles p where p.id = p_actor_id) then
  raise exception 'Profile missing';
 end if;

 perform pg_advisory_xact_lock(hashtextextended('privacy_deletion:' || p_actor_id::text, 0));

 select * into v_existing
 from public.privacy_requests pr
 where pr.subject_user_id = p_actor_id
   and pr.request_id = p_request_id;

 if found then
  if v_existing.kind <> 'deletion' then
   raise exception 'Idempotency parameter mismatch';
  end if;
  return query
  select true, v_existing.id, v_existing.kind, v_existing.status, v_existing.resolution_code, v_existing.created_at, v_existing.updated_at, v_existing.resolved_at;
  return;
 end if;

 if exists(
  select 1
  from public.privacy_requests pr
  where pr.subject_user_id = p_actor_id
    and pr.kind = 'deletion'
    and pr.status in ('received', 'verified', 'processing')
 ) then
  raise exception 'Active deletion request already exists';
 end if;

 insert into public.privacy_requests(subject_user_id, request_id, kind)
 values (p_actor_id, p_request_id, 'deletion')
 returning * into v_created;

 insert into public.audit_logs(actor_user_id, actor_kind, action, target_type, target_id, result, details)
 values (
  p_actor_id,
  'user',
  'privacy.deletion_request.create',
  'privacy_request',
  v_created.id::text,
  'success',
  jsonb_build_object('reason_code', 'user_requested')
 );

 if coalesce(p_enqueue_email, false) then
  insert into public.email_deliveries(recipient_user_id, template_code, request_id, related_entity_id)
  values (p_actor_id, 'account_deletion_received', p_request_id, v_created.id)
  on conflict (request_id) do nothing;
 end if;

 return query
 select false, v_created.id, v_created.kind, v_created.status, v_created.resolution_code, v_created.created_at, v_created.updated_at, v_created.resolved_at;
end
$$;

revoke all on function api.create_deletion_request(uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function api.create_deletion_request(uuid, uuid, boolean) to service_role;
comment on function api.create_deletion_request(uuid, uuid, boolean) is 'Backend only (grade R). Idempotently creates a deletion request for p_actor_id in public.privacy_requests, logs audit_logs, and optionally enqueues account_deletion_received in email_deliveries.';

create function api.get_my_privacy_export_summary(p_actor_id uuid)
returns table(
 owned_workspace_count bigint,
 enrollment_count bigint,
 submission_count bigint,
 storage_object_count bigint,
 storage_total_bytes bigint,
 open_privacy_request_count bigint
)
language sql
stable
security definer
set search_path=''
as $$
 select
  (select count(*) from public.workspaces w where p_actor_id is not null and w.created_by = p_actor_id and w.deleted_at is null),
  (select count(*) from public.enrollments e where p_actor_id is not null and e.student_id = p_actor_id),
  (select count(*) from public.submissions s join public.enrollments e on e.id = s.enrollment_id where p_actor_id is not null and e.student_id = p_actor_id),
  (select count(*) from public.storage_objects so join public.billing_accounts ba on ba.id = so.billing_account_id where p_actor_id is not null and ba.owner_user_id = p_actor_id and so.status in ('reserved', 'ready')),
  coalesce((select sum(coalesce(so.size_bytes, so.reserved_bytes)) from public.storage_objects so join public.billing_accounts ba on ba.id = so.billing_account_id where p_actor_id is not null and ba.owner_user_id = p_actor_id and so.status in ('reserved', 'ready')), 0)::bigint,
  (select count(*) from public.privacy_requests pr where p_actor_id is not null and pr.subject_user_id = p_actor_id and pr.status in ('received', 'verified', 'processing'))
$$;

revoke all on function api.get_my_privacy_export_summary(uuid) from public, anon, authenticated, service_role;
grant execute on function api.get_my_privacy_export_summary(uuid) to service_role;
comment on function api.get_my_privacy_export_summary(uuid) is 'Backend only (grade R). Returns self-service personal data counts strictly scoped to p_actor_id.';
