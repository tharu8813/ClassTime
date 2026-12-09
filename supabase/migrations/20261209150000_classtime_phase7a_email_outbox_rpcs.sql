-- Phase 7A (M-10): Essential email outbox RPCs, suppression list, webhook event log, and automation_runs helpers.
-- Never store raw email addresses, reset tokens, or email body content in public tables.

create table public.email_suppressions (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  reason text not null check (reason in ('bounced', 'complained', 'manual')),
  source_delivery_id uuid references public.email_deliveries(id) on delete set null,
  suppressed_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.email_suppressions is 'User IDs suppressed from email delivery after hard bounce, spam complaint, or manual opt-out. Never store raw email addresses.';

create table public.email_webhook_events (
  provider text not null default 'resend' check (provider = 'resend'),
  event_id text not null check (length(event_id) between 1 and 255),
  event_type text not null check (length(event_type) between 1 and 100),
  provider_message_id text check (length(provider_message_id) between 1 and 255),
  payload_sha256 text not null check (payload_sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'processed' check (status in ('processed', 'ignored')),
  received_at timestamptz not null default now(),
  primary key (provider, event_id)
);

create index email_webhook_events_msg_idx
  on public.email_webhook_events(provider_message_id)
  where provider_message_id is not null;

comment on table public.email_webhook_events is 'Idempotent log of verified Resend webhook events (payload hash only, no raw body or email addresses).';

do $$ declare t text; begin
  foreach t in array array['email_suppressions', 'email_webhook_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update on public.%I to service_role', t);
  end loop;
end $$;
revoke update on public.email_webhook_events from service_role;

create function api.enqueue_email_delivery(
  p_recipient_user_id uuid,
  p_template_code text,
  p_request_id uuid,
  p_related_entity_id uuid default null,
  p_next_attempt_at timestamptz default null
) returns table (
  delivery_id uuid,
  status text,
  already_existed boolean
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_existing public.email_deliveries%rowtype;
  v_id uuid;
begin
  if p_recipient_user_id is null or p_request_id is null or p_template_code is null then
    raise exception 'Recipient, template_code, and request_id required';
  end if;

  if p_template_code in ('signup_confirm', 'password_reset', 'email_change') then
    raise exception 'Auth email managed by Supabase Auth';
  end if;

  if p_template_code not in (
    'security_alert',
    'service_notice',
    'account_deletion_received',
    'lesson_published',
    'feedback_posted',
    'resubmission_requested'
  ) then
    raise exception 'Email template disabled';
  end if;

  select * into v_existing
  from public.email_deliveries d
  where d.request_id = p_request_id;

  if found then
    if v_existing.recipient_user_id is distinct from p_recipient_user_id
       or v_existing.template_code is distinct from p_template_code then
      raise exception 'Idempotency parameter mismatch';
    end if;
    return query select v_existing.id, v_existing.status, true;
    return;
  end if;

  if exists (select 1 from public.email_suppressions s where s.user_id = p_recipient_user_id) then
    return query select null::uuid, 'suppressed'::text, false;
    return;
  end if;

  insert into public.email_deliveries (
    recipient_user_id,
    template_code,
    request_id,
    related_entity_id,
    provider,
    status,
    next_attempt_at
  ) values (
    p_recipient_user_id,
    p_template_code,
    p_request_id,
    p_related_entity_id,
    'resend',
    'queued',
    p_next_attempt_at
  )
  on conflict (request_id) do nothing
  returning id into v_id;

  if v_id is null then
    select * into v_existing
    from public.email_deliveries d
    where d.request_id = p_request_id;

    if v_existing.recipient_user_id is distinct from p_recipient_user_id
       or v_existing.template_code is distinct from p_template_code then
      raise exception 'Idempotency parameter mismatch';
    end if;
    return query select v_existing.id, v_existing.status, true;
    return;
  end if;

  return query select v_id, 'queued'::text, false;
end
$$;

create function api.lease_email_deliveries(
  p_limit integer default 20,
  p_lease_seconds integer default 120,
  p_max_attempts integer default 5,
  p_allow_non_critical boolean default true
) returns table (
  id uuid,
  recipient_user_id uuid,
  template_code text,
  request_id uuid,
  related_entity_id uuid,
  attempt_count integer,
  lease_until timestamptz,
  created_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_lease_until timestamptz;
begin
  if p_limit < 1 or p_limit > 100 then
    raise exception 'Limit out of range';
  end if;
  if p_lease_seconds < 30 or p_lease_seconds > 600 then
    raise exception 'Lease duration out of range';
  end if;
  if p_max_attempts < 1 or p_max_attempts > 10 then
    raise exception 'Max attempts out of range';
  end if;

  if not exists (
    select 1 from public.service_feature_flags f
    where f.code = 'email_dispatch' and f.enabled = true
  ) then
    return;
  end if;

  -- Step 1: Reclaim expired leases on unsent rows (sending -> failed, clears lease_until).
  update public.email_deliveries d
  set status = 'failed',
      last_error_code = 'lease_expired',
      next_attempt_at = case when d.attempt_count < p_max_attempts then now() else null end
  where d.status = 'sending'
    and d.lease_until <= now()
    and d.provider_message_id is null;

  -- Step 2: Cancel queued/failed rows for suppressed recipients.
  update public.email_deliveries d
  set status = 'cancelled',
      last_error_code = 'recipient_suppressed',
      next_attempt_at = null
  where d.status in ('queued', 'failed')
    and d.provider_message_id is null
    and exists (
      select 1 from public.email_suppressions s where s.user_id = d.recipient_user_id
    );

  v_lease_until := now() + make_interval(secs => p_lease_seconds);

  -- Step 3: Lock and lease eligible rows (critical templates prioritized; billing templates excluded).
  return query
  with eligible as (
    select d.id
    from public.email_deliveries d
    where d.status in ('queued', 'failed')
      and d.provider_message_id is null
      and d.attempt_count < p_max_attempts
      and (d.next_attempt_at is null or d.next_attempt_at <= now())
      and d.template_code in (
        'security_alert',
        'service_notice',
        'account_deletion_received',
        'lesson_published',
        'feedback_posted',
        'resubmission_requested'
      )
      and (
        p_allow_non_critical
        or d.template_code in ('security_alert', 'account_deletion_received')
      )
    order by
      case when d.template_code in ('security_alert', 'account_deletion_received') then 0 else 1 end,
      d.created_at asc
    limit p_limit
    for update skip locked
  )
  update public.email_deliveries d
  set status = 'sending',
      lease_until = v_lease_until
  from eligible e
  where d.id = e.id
  returning
    d.id,
    d.recipient_user_id,
    d.template_code,
    d.request_id,
    d.related_entity_id,
    d.attempt_count,
    d.lease_until,
    d.created_at;
end
$$;

create function api.complete_email_delivery(
  p_delivery_id uuid,
  p_outcome text,
  p_provider_message_id text default null,
  p_error_code text default null,
  p_next_attempt_at timestamptz default null
) returns table (
  id uuid,
  status text,
  attempt_count integer,
  next_attempt_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.email_deliveries%rowtype;
begin
  if p_outcome not in ('sent', 'retry', 'failed', 'cancelled') then
    raise exception 'Invalid delivery outcome';
  end if;

  if p_outcome = 'sent' then
    if p_provider_message_id is null or length(btrim(p_provider_message_id)) = 0 then
      raise exception 'Provider message id required';
    end if;
    update public.email_deliveries d
    set status = 'sent',
        provider_message_id = p_provider_message_id,
        last_error_code = null,
        next_attempt_at = null
    where d.id = p_delivery_id
      and d.status = 'sending'
    returning * into v_row;
  elsif p_outcome = 'retry' then
    update public.email_deliveries d
    set status = 'failed',
        last_error_code = left(coalesce(nullif(btrim(p_error_code), ''), 'retryable_error'), 100),
        next_attempt_at = coalesce(p_next_attempt_at, now() + interval '1 minute')
    where d.id = p_delivery_id
      and d.status = 'sending'
    returning * into v_row;
  elsif p_outcome = 'failed' then
    update public.email_deliveries d
    set status = 'failed',
        last_error_code = left(coalesce(nullif(btrim(p_error_code), ''), 'permanent_error'), 100),
        next_attempt_at = null
    where d.id = p_delivery_id
      and d.status = 'sending'
    returning * into v_row;
  else
    -- sending -> failed -> cancelled satisfies guard_email_delivery transitions.
    update public.email_deliveries d
    set status = 'failed',
        last_error_code = left(coalesce(nullif(btrim(p_error_code), ''), 'cancelled'), 100),
        next_attempt_at = null
    where d.id = p_delivery_id
      and d.status = 'sending'
    returning * into v_row;

    if found then
      update public.email_deliveries d
      set status = 'cancelled',
          last_error_code = left(coalesce(nullif(btrim(p_error_code), ''), 'cancelled'), 100),
          next_attempt_at = null
      where d.id = p_delivery_id
        and d.status = 'failed'
      returning * into v_row;
    end if;
  end if;

  if v_row.id is null then
    raise exception 'Delivery lease not active';
  end if;

  return query select v_row.id, v_row.status, v_row.attempt_count, v_row.next_attempt_at;
end
$$;

create function api.apply_resend_webhook(
  p_event_id text,
  p_event_type text,
  p_provider_message_id text,
  p_payload_sha256 text
) returns table (
  duplicate boolean,
  applied boolean,
  delivery_status text
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_delivery public.email_deliveries%rowtype;
  v_event_status text := 'ignored';
  v_applied boolean := false;
  v_new_status text := null;
begin
  if p_event_id is null or length(btrim(p_event_id)) = 0 then
    raise exception 'Webhook event_id required';
  end if;
  if p_payload_sha256 is null or p_payload_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid payload sha256';
  end if;

  if exists (
    select 1 from public.email_webhook_events e
    where e.provider = 'resend' and e.event_id = p_event_id
  ) then
    return query select true, false, null::text;
    return;
  end if;

  if p_provider_message_id is not null and length(btrim(p_provider_message_id)) > 0 then
    select * into v_delivery
    from public.email_deliveries d
    where d.provider = 'resend'
      and d.provider_message_id = p_provider_message_id
    for update;
  end if;

  if v_delivery.id is not null then
    v_new_status := v_delivery.status;

    if p_event_type = 'email.delivered' then
      if v_delivery.status = 'sent' then
        update public.email_deliveries d
        set status = 'delivered',
            last_error_code = null
        where d.id = v_delivery.id;
        v_new_status := 'delivered';
        v_applied := true;
        v_event_status := 'processed';
      end if;
    elsif p_event_type in ('email.bounced', 'email.complained') then
      if v_delivery.status = 'sent' then
        update public.email_deliveries d
        set status = 'bounced',
            last_error_code = case when p_event_type = 'email.complained' then 'complained' else 'bounced' end
        where d.id = v_delivery.id;
        v_new_status := 'bounced';
        v_applied := true;
      end if;

      insert into public.email_suppressions (user_id, reason, source_delivery_id)
      values (
        v_delivery.recipient_user_id,
        case when p_event_type = 'email.complained' then 'complained' else 'bounced' end,
        v_delivery.id
      )
      on conflict (user_id) do update
      set reason = excluded.reason,
          source_delivery_id = excluded.source_delivery_id,
          updated_at = now();

      v_event_status := 'processed';
      v_applied := true;
    end if;
  end if;

  insert into public.email_webhook_events (
    provider,
    event_id,
    event_type,
    provider_message_id,
    payload_sha256,
    status
  ) values (
    'resend',
    p_event_id,
    left(coalesce(nullif(btrim(p_event_type), ''), 'unknown'), 100),
    nullif(btrim(p_provider_message_id), ''),
    p_payload_sha256,
    v_event_status
  )
  on conflict (provider, event_id) do nothing;

  return query select false, v_applied, v_new_status;
end
$$;

create function api.start_automation_run(
  p_job_code text,
  p_idempotency_key text,
  p_lease_seconds integer default 240
) returns table (
  acquired boolean,
  run_id uuid,
  attempt_number integer
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_attempt integer;
  v_run_id uuid;
begin
  if p_lease_seconds < 30 or p_lease_seconds > 1800 then
    raise exception 'Lease duration out of range';
  end if;

  update public.automation_runs r
  set status = 'failed',
      error_code = 'lease_expired'
  where r.job_code = p_job_code
    and r.idempotency_key = p_idempotency_key
    and r.status = 'running'
    and r.lease_until <= now();

  if exists (
    select 1 from public.automation_runs r
    where r.job_code = p_job_code
      and r.idempotency_key = p_idempotency_key
      and r.status in ('running', 'succeeded')
  ) then
    return query select false, null::uuid, 0;
    return;
  end if;

  select 1 + coalesce(max(r.attempt_number), 0) into v_attempt
  from public.automation_runs r
  where r.job_code = p_job_code
    and r.idempotency_key = p_idempotency_key;

  insert into public.automation_runs (
    job_code,
    idempotency_key,
    attempt_number,
    status,
    lease_until
  ) values (
    p_job_code,
    p_idempotency_key,
    v_attempt,
    'running',
    now() + make_interval(secs => p_lease_seconds)
  )
  returning id into v_run_id;

  return query select true, v_run_id, v_attempt;
end
$$;

create function api.finish_automation_run(
  p_run_id uuid,
  p_status text,
  p_processed_count bigint default 0,
  p_error_code text default null
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_status not in ('succeeded', 'failed', 'cancelled') then
    raise exception 'Invalid automation finish status';
  end if;

  update public.automation_runs r
  set status = p_status,
      processed_count = greatest(r.processed_count, coalesce(p_processed_count, 0)),
      error_code = case when p_status = 'succeeded' then null else left(coalesce(p_error_code, 'job_failed'), 100) end
  where r.id = p_run_id
    and r.status = 'running';

  if not found then
    raise exception 'Active automation run not found';
  end if;
end
$$;

create function api.get_email_daily_usage(
  p_day_start timestamptz,
  p_day_end timestamptz
) returns table (
  sent_today bigint
)
language sql
security invoker
set search_path = ''
as $$
  select count(*)::bigint as sent_today
  from public.email_deliveries d
  where d.sent_at is not null
    and d.sent_at >= p_day_start
    and d.sent_at < p_day_end;
$$;

create function api.record_email_usage_sample(
  p_day_start timestamptz,
  p_day_end timestamptz,
  p_amount numeric
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into public.service_usage_samples (
    component_code,
    metric,
    unit,
    period_start,
    period_end,
    amount,
    source
  ) values (
    'email',
    'emails_sent',
    'count',
    p_day_start,
    p_day_end,
    greatest(coalesce(p_amount, 0), 0),
    'internal'
  )
  on conflict (component_code, metric, unit, period_start, period_end, source) do update
  set amount = excluded.amount,
      collected_at = now();
end
$$;

do $$ declare sig text; begin
  foreach sig in array array[
    'api.enqueue_email_delivery(uuid, text, uuid, uuid, timestamptz)',
    'api.lease_email_deliveries(integer, integer, integer, boolean)',
    'api.complete_email_delivery(uuid, text, text, text, timestamptz)',
    'api.apply_resend_webhook(text, text, text, text)',
    'api.start_automation_run(text, text, integer)',
    'api.finish_automation_run(uuid, text, bigint, text)',
    'api.get_email_daily_usage(timestamptz, timestamptz)',
    'api.record_email_usage_sample(timestamptz, timestamptz, numeric)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', sig);
    execute format('grant execute on function %s to service_role', sig);
  end loop;
end $$;
