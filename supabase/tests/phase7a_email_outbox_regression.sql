-- Phase 7A regression tests for M-10 email outbox RPCs, suppression, webhook deduplication, and automation_runs.
-- All fixtures are rolled back via ZX001. Synthetic UUIDs only (no real emails or PII).

do $$
declare
  u1 uuid;
  u2 uuid;
  req1 uuid := gen_random_uuid();
  req2 uuid := gen_random_uuid();
  req3 uuid := gen_random_uuid();
  req4 uuid := gen_random_uuid();
  r record;
  n integer;
  v_delivery_id uuid;
  v_run_id uuid;
begin
  begin
    insert into auth.users(id) values (gen_random_uuid()) returning id into u1;
    insert into auth.users(id) values (gen_random_uuid()) returning id into u2;

    -- Clients (authenticated / anon) cannot execute Phase 7A RPCs or read internal tables.
    execute 'set local role authenticated';
    begin
      perform api.lease_email_deliveries(10, 120, 5, true);
      raise exception 'authenticated executed api.lease_email_deliveries';
    exception when insufficient_privilege then null;
    end;
    begin
      perform * from public.email_suppressions;
      raise exception 'authenticated selected public.email_suppressions';
    exception when insufficient_privilege then null;
    end;
    execute 'reset role';

    execute 'set local role service_role';

    -- 1. Deferred billing and Auth-managed templates are rejected.
    begin
      perform api.enqueue_email_delivery(u1, 'trial_ending', gen_random_uuid(), null, null);
      raise exception 'Deferred billing template accepted';
    exception when raise_exception then
      if sqlerrm <> 'Email template disabled' then raise; end if;
    end;

    begin
      perform api.enqueue_email_delivery(u1, 'password_reset', gen_random_uuid(), null, null);
      raise exception 'Auth-managed template accepted';
    exception when raise_exception then
      if sqlerrm <> 'Auth email managed by Supabase Auth' then raise; end if;
    end;

    -- 2. Enqueue is idempotent on request_id and rejects parameter mismatch.
    select * into r from api.enqueue_email_delivery(u1, 'security_alert', req1, null, null);
    if r.status <> 'queued' or r.already_existed then
      raise exception 'Expected queued new delivery';
    end if;
    v_delivery_id := r.delivery_id;

    select * into r from api.enqueue_email_delivery(u1, 'security_alert', req1, null, null);
    if not r.already_existed or r.delivery_id <> v_delivery_id then
      raise exception 'Expected idempotent replay for same request_id';
    end if;

    begin
      perform api.enqueue_email_delivery(u1, 'service_notice', req1, null, null);
      raise exception 'Idempotency mismatch accepted';
    exception when raise_exception then
      if sqlerrm <> 'Idempotency parameter mismatch' then raise; end if;
    end;

    -- 3. When email_dispatch is disabled, lease returns 0 rows.
    update public.service_feature_flags set enabled = false where code = 'email_dispatch';
    select count(*) into n from api.lease_email_deliveries(10, 120, 5, true);
    if n <> 0 then
      raise exception 'Leased % rows while email_dispatch=false', n;
    end if;

    -- 4. Enable email_dispatch and test lease + attempt increment + non-critical budget filter.
    update public.service_feature_flags set enabled = true where code = 'email_dispatch';
    perform api.enqueue_email_delivery(u2, 'lesson_published', req2, null, null);

    -- Non-critical disabled -> only security_alert leased.
    select count(*) into n from api.lease_email_deliveries(10, 120, 5, false);
    if n <> 1 then
      raise exception 'Expected 1 critical lease, got %', n;
    end if;

    -- Simulate expired lease and verify reclaim + re-lease increments attempt_count to 2.
    update public.email_deliveries set lease_until = now() - interval '1 minute' where id = v_delivery_id;
    select * into r from api.lease_email_deliveries(10, 120, 5, true) where id = v_delivery_id;
    if r.attempt_count <> 2 then
      raise exception 'Expected attempt_count=2 after reclaim, got %', r.attempt_count;
    end if;

    -- Complete delivery as sent, then process delivered webhook + duplicate webhook.
    perform api.complete_email_delivery(v_delivery_id, 'sent', 're_msg_001', null, null);
    select * into r from api.apply_resend_webhook('evt_001', 'email.delivered', 're_msg_001', repeat('a', 64));
    if r.duplicate or not r.applied or r.delivery_status <> 'delivered' then
      raise exception 'Webhook delivered transition failed';
    end if;

    select * into r from api.apply_resend_webhook('evt_001', 'email.delivered', 're_msg_001', repeat('a', 64));
    if not r.duplicate or r.applied then
      raise exception 'Duplicate webhook event was not ignored';
    end if;

    -- 5. Bounce webhook suppresses recipient and blocks future enqueue.
    select * into r from api.enqueue_email_delivery(u2, 'service_notice', req3, null, null);
    select * into r from api.lease_email_deliveries(10, 120, 5, true) where id = r.delivery_id;
    perform api.complete_email_delivery(r.id, 'sent', 're_msg_002', null, null);
    select * into r from api.apply_resend_webhook('evt_002', 'email.bounced', 're_msg_002', repeat('b', 64));
    if r.delivery_status <> 'bounced' then
      raise exception 'Bounce status not recorded';
    end if;

    select * into r from api.enqueue_email_delivery(u2, 'security_alert', req4, null, null);
    if r.status <> 'suppressed' or r.delivery_id is not null then
      raise exception 'Suppressed user was allowed to enqueue';
    end if;

    -- 6. automation_runs start/duplicate/finish lifecycle.
    select * into r from api.start_automation_run('email_dispatch', 'email_dispatch:2026-12-09T00:00', 240);
    if not r.acquired or r.attempt_number <> 1 then
      raise exception 'Failed to acquire automation run';
    end if;
    v_run_id := r.run_id;

    select * into r from api.start_automation_run('email_dispatch', 'email_dispatch:2026-12-09T00:00', 240);
    if r.acquired then
      raise exception 'Duplicate active automation run acquired';
    end if;

    perform api.finish_automation_run(v_run_id, 'succeeded', 3, null);
    select * into r from api.start_automation_run('email_dispatch', 'email_dispatch:2026-12-09T00:00', 240);
    if r.acquired then
      raise exception 'Succeeded automation run window re-acquired';
    end if;

    execute 'reset role';
    raise exception using errcode = 'ZX001', message = 'rollback fixture';
  exception when sqlstate 'ZX001' then null;
  end;
end $$;
