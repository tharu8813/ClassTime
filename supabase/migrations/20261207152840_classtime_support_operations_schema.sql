
create table public.support_tickets(
 id uuid primary key default gen_random_uuid(),
 requester_id uuid not null references public.profiles(id) on delete restrict,
 billing_account_id uuid references public.billing_accounts(id) on delete restrict,
 request_id uuid not null,
 category text not null check(category in ('question','bug','feature','billing','account','security','other')),
 subject text not null check(length(btrim(subject)) between 1 and 200),
 status text not null default 'open' check(status in ('open','in_progress','waiting_user','resolved','closed')),
 plan_code text not null default 'free' references public.plans(code),
 priority smallint not null default 0 check(priority between 0 and 2),
 assigned_admin_id uuid references public.profiles(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 resolved_at timestamptz,
 closed_at timestamptz,
 unique(requester_id,request_id),
 check((status in ('resolved','closed'))=(resolved_at is not null)),
 check((status='closed')=(closed_at is not null))
);
create index support_tickets_queue_idx on public.support_tickets(priority desc,created_at) where status in ('open','in_progress');
create index support_tickets_requester_idx on public.support_tickets(requester_id,created_at desc);
create index support_tickets_billing_idx on public.support_tickets(billing_account_id);
create index support_tickets_admin_idx on public.support_tickets(assigned_admin_id);
create table public.support_messages(
 id uuid primary key default gen_random_uuid(),
 ticket_id uuid not null references public.support_tickets(id) on delete restrict,
 request_id uuid not null,
 sender_kind text not null check(sender_kind in ('requester','admin','ai','system')),
 sender_user_id uuid references public.profiles(id) on delete restrict,
 visibility text not null default 'customer' check(visibility in ('customer','internal')),
 body text not null check(length(btrim(body)) between 1 and 20000),
 ai_model text check(length(ai_model)<=120),
 created_at timestamptz not null default now(),
 unique(ticket_id,request_id),
 check((sender_kind in ('requester','admin'))=(sender_user_id is not null)),
 check(sender_kind<>'requester' or visibility='customer'),
 check((sender_kind='ai')=(ai_model is not null))
);
create index support_messages_ticket_idx on public.support_messages(ticket_id,created_at);
create index support_messages_sender_idx on public.support_messages(sender_user_id);
create table public.support_ticket_events(
 id bigint generated always as identity primary key,
 ticket_id uuid not null references public.support_tickets(id) on delete restrict,
 old_status text,
 new_status text not null,
 old_admin_id uuid references public.profiles(id) on delete restrict,
 new_admin_id uuid references public.profiles(id) on delete restrict,
 created_at timestamptz not null default now()
);
create index support_events_ticket_idx on public.support_ticket_events(ticket_id,id);
create index support_events_old_admin_idx on public.support_ticket_events(old_admin_id);
create index support_events_new_admin_idx on public.support_ticket_events(new_admin_id);
create table public.help_articles(
 id uuid primary key default gen_random_uuid(),
 slug text not null check(slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
 locale text not null default 'ko-KR' check(length(locale) between 2 and 16),
 category text not null check(length(category) between 1 and 80),
 title text not null check(length(btrim(title)) between 1 and 200),
 body text not null check(length(btrim(body)) between 1 and 60000),
 status text not null default 'draft' check(status in ('draft','published','archived')),
 updated_by uuid not null references public.profiles(id) on delete restrict,
 updated_at timestamptz not null default now(),
 published_at timestamptz,
 unique(slug,locale),
 check(status<>'published' or published_at is not null)
);
create index help_articles_actor_idx on public.help_articles(updated_by);
create table public.service_announcements(
 id uuid primary key default gen_random_uuid(),
 title text not null check(length(btrim(title)) between 1 and 200),
 body text not null check(length(btrim(body)) between 1 and 30000),
 audience text not null default 'all' check(audience in ('all','student','teacher','institution')),
 kind text not null check(kind in ('general','release','maintenance','security')),
 status text not null default 'draft' check(status in ('draft','published','withdrawn')),
 starts_at timestamptz not null default now(),
 ends_at timestamptz,
 updated_by uuid not null references public.profiles(id) on delete restrict,
 updated_at timestamptz not null default now(),
 check(ends_at is null or ends_at>starts_at)
);
create index service_announcements_actor_idx on public.service_announcements(updated_by);
create table public.service_components(
 code text primary key check(code ~ '^[a-z][a-z0-9_]{1,63}$'),
 name text not null,
 status text not null default 'unknown' check(status in ('unknown','operational','degraded','outage','maintenance')),
 observed_at timestamptz,
 check(status='unknown' or observed_at is not null)
);
insert into public.service_components(code,name) values
 ('api','ClassTime API'),('auth','Supabase Auth'),('database','Supabase Database'),('storage','Cloudflare R2'),('email','Resend'),('payment','Payment Gateway');
create table public.service_incidents(
 id uuid primary key default gen_random_uuid(),
 component_code text not null references public.service_components(code),
 title text not null check(length(btrim(title)) between 1 and 200),
 severity text not null check(severity in ('minor','major','critical')),
 status text not null default 'investigating' check(status in ('investigating','identified','monitoring','resolved')),
 public_visible boolean not null default false,
 opened_by uuid not null references public.profiles(id) on delete restrict,
 opened_at timestamptz not null default now(),
 resolved_at timestamptz,
 check((status='resolved')=(resolved_at is not null))
);
create index service_incidents_component_idx on public.service_incidents(component_code,status);
create index service_incidents_actor_idx on public.service_incidents(opened_by);
create table public.service_incident_updates(
 id uuid primary key default gen_random_uuid(),
 incident_id uuid not null references public.service_incidents(id) on delete restrict,
 author_id uuid not null references public.profiles(id) on delete restrict,
 body text not null check(length(btrim(body)) between 1 and 10000),
 public_visible boolean not null default false,
 created_at timestamptz not null default now()
);
create index incident_updates_incident_idx on public.service_incident_updates(incident_id,created_at);
create index incident_updates_author_idx on public.service_incident_updates(author_id);
create table public.service_feature_flags(
 code text primary key check(code ~ '^[a-z][a-z0-9_]{1,63}$'),
 description text not null,
 enabled boolean not null default false,
 updated_by uuid references public.profiles(id) on delete restrict,
 updated_at timestamptz not null default now()
);
insert into public.service_feature_flags(code,description) values
 ('maintenance_mode','서비스 유지보수 모드'),('ai_support','AI 고객 지원'),('email_dispatch','이메일 발송'),('payment_checkout','실제 결제 시작'),('automatic_storage_cleanup','자동 R2 파일 정리');
create index service_flags_actor_idx on public.service_feature_flags(updated_by);
comment on table public.service_feature_flags is 'All initial switches disabled. Backend must enforce flags; this table alone does not activate or disable external services.';
create table public.service_usage_samples(
 id uuid primary key default gen_random_uuid(),
 component_code text not null references public.service_components(code),
 metric text not null check(length(metric) between 1 and 100),
 unit text not null check(length(unit) between 1 and 40),
 period_start timestamptz not null,
 period_end timestamptz not null,
 amount numeric(24,6) not null check(amount>=0),
 source text not null check(source in ('provider','estimate','internal')),
 collected_at timestamptz not null default now(),
 unique(component_code,metric,unit,period_start,period_end,source),
 check(period_end>period_start)
);
create index usage_samples_component_period_idx on public.service_usage_samples(component_code,period_start,period_end);
create table public.service_usage_budgets(
 id uuid primary key default gen_random_uuid(),
 component_code text not null references public.service_components(code),
 metric text not null check(length(metric) between 1 and 100),
 unit text not null check(length(unit) between 1 and 40),
 period_start timestamptz not null,
 period_end timestamptz not null,
 source text not null check(source in ('provider','estimate','internal')),
 limit_amount numeric(24,6) not null check(limit_amount>0),
 warning_percent integer not null default 80 check(warning_percent between 1 and 100),
 updated_by uuid not null references public.profiles(id) on delete restrict,
 unique(component_code,metric,unit,period_start,period_end,source),
 check(period_end>period_start)
);
create index usage_budgets_actor_idx on public.service_usage_budgets(updated_by);
create table public.email_deliveries(
 id uuid primary key default gen_random_uuid(),
 recipient_user_id uuid not null references public.profiles(id) on delete restrict,
 template_code text not null check(template_code ~ '^[a-z][a-z0-9_]{1,79}$'),
 request_id uuid not null unique,
 related_entity_id uuid,
 provider text not null default 'resend',
 provider_message_id text check(length(provider_message_id) between 1 and 255),
 status text not null default 'queued' check(status in ('queued','sending','sent','delivered','failed','bounced','cancelled')),
 attempt_count integer not null default 0 check(attempt_count>=0),
 next_attempt_at timestamptz,
 lease_until timestamptz,
 last_error_code text check(length(last_error_code)<=100),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 sent_at timestamptz,
 unique(provider,provider_message_id),
 check((status='sending')=(lease_until is not null)),
 check(status not in ('sent','delivered','bounced') or (provider_message_id is not null and sent_at is not null))
);
create index email_deliveries_queue_idx on public.email_deliveries(status,next_attempt_at);
create index email_deliveries_recipient_idx on public.email_deliveries(recipient_user_id);
comment on table public.email_deliveries is 'Template and user reference only; backend resolves verified email, authorization, consent and content. Never store API key, password reset token, raw email body, or SMTP credentials here.';
create table public.automation_runs(
 id uuid primary key default gen_random_uuid(),
 job_code text not null check(job_code ~ '^[a-z][a-z0-9_]{1,79}$'),
 idempotency_key text not null check(length(idempotency_key) between 1 and 255),
 attempt_number integer not null default 1 check(attempt_number>0),
 status text not null default 'running' check(status in ('running','succeeded','failed','cancelled')),
 started_at timestamptz not null default now(),
 lease_until timestamptz not null,
 finished_at timestamptz,
 processed_count bigint not null default 0 check(processed_count>=0),
 error_code text check(length(error_code)<=100),
 unique(job_code,idempotency_key,attempt_number),
 check(lease_until>started_at),
 check((status='running')=(finished_at is null))
);
create unique index automation_one_running_or_success on public.automation_runs(job_code,idempotency_key) where status in ('running','succeeded');
create index automation_runs_status_idx on public.automation_runs(status,lease_until);
create table public.audit_logs(
 id bigint generated always as identity primary key,
 actor_user_id uuid references public.profiles(id) on delete restrict,
 actor_kind text not null check(actor_kind in ('user','admin','system')),
 action text not null check(length(action) between 1 and 100),
 target_type text not null check(length(target_type) between 1 and 100),
 target_id text check(length(target_id)<=255),
 result text not null check(result in ('success','denied','failure')),
 request_id uuid,
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object' and octet_length(details::text)<=8192),
 created_at timestamptz not null default now(),
 check((actor_kind='system')=(actor_user_id is null))
);
create index audit_logs_actor_idx on public.audit_logs(actor_user_id,created_at desc);
create index audit_logs_action_idx on public.audit_logs(action,created_at desc);
comment on table public.audit_logs is 'Append-only for normal backend role. Store redacted structured metadata only, never secrets or student source code. Retention/anonymization requires dedicated privacy policy.';
do $$ declare t text; begin
 foreach t in array array['support_tickets','support_messages','support_ticket_events','help_articles','service_announcements','service_components','service_incidents','service_incident_updates','service_feature_flags','service_usage_samples','service_usage_budgets','email_deliveries','automation_runs','audit_logs'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update on public.%I to service_role',t);
 end loop;
end $$;
revoke update on public.support_messages,public.support_ticket_events,public.service_incident_updates,public.audit_logs from service_role;
revoke all on sequence public.support_ticket_events_id_seq,public.audit_logs_id_seq from public,anon,authenticated;
grant usage,select on sequence public.support_ticket_events_id_seq,public.audit_logs_id_seq to service_role;
