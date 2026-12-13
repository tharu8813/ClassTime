-- REVIEW ONLY. After shared_email_quota_retry_guard.sql, inside its savepoint.
-- Provisioning a real account binding or dedicated collector is a separate approval.
-- No role creation, API exposure, credential storage, provider call or scheduled job.
create table private.review_email_usage_source (
 singleton boolean primary key default true check(singleton),
 account_label text not null check(account_label ~ '^[A-Za-z0-9_-]{1,100}$'),
 environment_label text not null check(environment_label ~ '^[A-Za-z0-9_-]{1,100}$'),
 credential_sha256 text not null check(credential_sha256 ~ '^[0-9a-f]{64}$')
);
create table private.review_email_usage_refresh (
 singleton boolean primary key default true check(singleton),
 generation uuid not null,
 started_at timestamptz not null
);
alter table private.review_email_usage_source enable row level security;
alter table private.review_email_usage_refresh enable row level security;
revoke all on private.review_email_usage_source,private.review_email_usage_refresh from public,anon,authenticated,service_role;

-- Changing the trusted binding invalidates both outstanding work and old samples.
create function private.review_email_usage_source_changed()
returns trigger language plpgsql security invoker set search_path='' as $source$
begin
 perform pg_advisory_xact_lock(27495,11902);
 delete from private.review_email_usage_refresh;
 delete from private.review_email_account_usage;
 return null;
end $source$;
revoke all on function private.review_email_usage_source_changed() from public,anon,authenticated,service_role;
create trigger review_email_usage_source_changed
 after insert or update or delete or truncate on private.review_email_usage_source
 for each statement execute function private.review_email_usage_source_changed();

-- A committed begin closes the permit gate before any external read.
-- The owner-only collector must use separate committed transactions.
create function private.review_begin_email_usage(a text,e text,h text)
returns uuid language plpgsql security invoker set search_path='' as $begin$
declare g uuid;
begin
 perform pg_advisory_xact_lock(27495,11902);
 delete from private.review_email_usage_refresh;
 delete from private.review_email_account_usage;
 if not exists(select 1 from private.review_email_usage_source
  where singleton and account_label=a and environment_label=e and credential_sha256=h)
 then return null; end if;
 g:=gen_random_uuid();
 insert into private.review_email_usage_refresh(generation,started_at)
 values(g,clock_timestamp());
 return g;
end $begin$;

-- Consume a generation once; a stale completion must never erase a newer
-- sample or resurrect an invalidated one. DB time bounds the read interval.
create function private.review_finish_email_usage(g uuid,du integer,dl integer,mu integer,ml integer,dr timestamptz,mr timestamptz)
returns boolean language plpgsql security invoker set search_path='' as $finish$
declare started timestamptz; t timestamptz;
begin
 perform pg_advisory_xact_lock(27495,11902);
 delete from private.review_email_usage_refresh where singleton and generation=g
 returning started_at into started;
 if not found then return false; end if;
 t:=clock_timestamp();
 if started>t or t-started>interval '30 seconds'
 or du is null or du not between 0 and 100 or dl is distinct from 100
 or mu is null or mu not between 0 and 3000 or ml is distinct from 3000
 or dr is null or mr is null
 or dr<=t+interval '15 seconds' or mr<=t+interval '15 seconds'
 or dr>t+interval '25 hours' or mr>t+interval '32 days'
 then return false; end if;
 insert into private.review_email_account_usage(observed_from,observed_at,daily_used,monthly_used,daily_reset_at,monthly_reset_at)
 values(started,t,du,mu,dr,mr);
 return true;
end $finish$;
revoke all on function private.review_begin_email_usage(text,text,text),
 private.review_finish_email_usage(uuid,integer,integer,integer,integer,timestamptz,timestamptz)
 from public,anon,authenticated,service_role;
