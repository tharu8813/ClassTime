-- Phase 7B privacy requests & self-service export summary regression.
-- All fixtures are rolled back. Synthetic UUIDs only (no real names, no emails).
do $$
declare
 u uuid;
 o uuid;
 req1 uuid := gen_random_uuid();
 req2 uuid := gen_random_uuid();
 req3 uuid := gen_random_uuid();
 r record;
 r_replay record;
 s record;
begin
 begin
  insert into auth.users(id) values(gen_random_uuid()) returning id into u;
  insert into auth.users(id) values(gen_random_uuid()) returning id into o;

  -- Clients (authenticated / anon) cannot execute Phase 7B api functions or read privacy_requests.
  execute 'set local role authenticated';
  begin
   perform api.create_deletion_request(u, req1, false);
   raise exception 'authenticated executed api.create_deletion_request';
  exception when insufficient_privilege then null;
  end;
  begin
   perform api.get_my_privacy_export_summary(u);
   raise exception 'authenticated executed api.get_my_privacy_export_summary';
  exception when insufficient_privilege then null;
  end;
  begin
   perform count(*) from public.privacy_requests;
   raise exception 'authenticated selected privacy_requests';
  exception when insufficient_privilege then null;
  end;
  execute 'reset role';

  execute 'set local role anon';
  begin
   perform api.create_deletion_request(u, req1, false);
   raise exception 'anon executed api.create_deletion_request';
  exception when insufficient_privilege then null;
  end;
  execute 'reset role';

  -- service_role: create deletion request, audit log, idempotent replay, duplicate active guard.
  execute 'set local role service_role';

  select * into r from api.create_deletion_request(u, req1, true);
  if r.replayed is distinct from false or r.kind <> 'deletion' or r.status <> 'received' then
   raise exception 'Unexpected create_deletion_request result';
  end if;

  if not exists(
   select 1 from public.audit_logs a
   where a.actor_user_id = u
     and a.action = 'privacy.deletion_request.create'
     and a.target_type = 'privacy_request'
     and a.target_id = r.id::text
  ) then
   raise exception 'Missing audit_logs record for deletion request';
  end if;

  if not exists(
   select 1 from public.email_deliveries ed
   where ed.recipient_user_id = u
     and ed.template_code = 'account_deletion_received'
     and ed.request_id = req1
     and ed.related_entity_id = r.id
  ) then
   raise exception 'Missing email_deliveries outbox record';
  end if;

  -- Idempotent replay with same request_id returns replayed=true and identical id.
  select * into r_replay from api.create_deletion_request(u, req1, true);
  if r_replay.replayed is distinct from true or r_replay.id <> r.id then
   raise exception 'Deletion request replay mismatch';
  end if;

  -- Second request with different request_id while active must fail.
  begin
   perform api.create_deletion_request(u, req2, false);
   raise exception 'Duplicate active deletion request accepted';
  exception when raise_exception then
   if sqlerrm <> 'Active deletion request already exists' then raise; end if;
  end;

  -- Other user can create their own deletion request and export summary is isolated.
  perform api.create_deletion_request(o, req3, false);
  select * into s from api.get_my_privacy_export_summary(u);
  if s.open_privacy_request_count <> 1 then
   raise exception 'Expected 1 open privacy request for u, got %', s.open_privacy_request_count;
  end if;

  execute 'reset role';
  raise exception using errcode='ZX001', message='rollback fixture';
 exception when sqlstate 'ZX001' then null;
 end;
end $$;

select 'privacy requests regression passed' as result;
