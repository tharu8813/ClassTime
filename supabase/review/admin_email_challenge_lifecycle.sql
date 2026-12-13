-- REVIEW ONLY: owner-executed transaction. No actual email, JWT, API or grants.
-- A trusted future Worker supplies a HMAC digest and crypto verification result.
create table private.review_admin_email_identities (
  user_id uuid primary key references public.profiles(id) on delete restrict,
  revision uuid not null default gen_random_uuid()
);
create table private.review_admin_email_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete restrict,
  -- Keep issuance history across session deletion for the account-wide limit.
  session_id uuid not null,
  email_revision uuid not null,
  issued_at_ms bigint not null,
  expires_at_ms bigint not null check (expires_at_ms=issued_at_ms+300000),
  status text not null default 'reserved'
    check (status in ('reserved','delivered','failed','expired','invalidated','locked','consumed')),
  attempts integer not null default 0 check (attempts between 0 and 5),
  digest bytea,
  check ((status='delivered' and digest is not null and octet_length(digest)=32 and attempts<5)
      or (status<>'delivered' and digest is null))
);
create unique index review_admin_one_open_challenge
  on private.review_admin_email_challenges(user_id) where status in ('reserved','delivered');
create index review_admin_challenge_issuance
  on private.review_admin_email_challenges(user_id,issued_at_ms desc);
alter table private.review_admin_email_identities enable row level security;
alter table private.review_admin_email_challenges enable row level security;
revoke all on private.review_admin_email_identities,private.review_admin_email_challenges from public,anon,authenticated,service_role;
alter table private.review_admin_email_proofs add column email_revision uuid not null;

-- Narrow trigger-only invalidation. The Auth service has no direct access to
-- private proof tables. Run as the trusted function owner, not the Auth role;
-- never expose the trigger functions or the helper as a client RPC.
-- Use the same account lock as reserve/finish/consume. Role/owner changes
-- invalidate all sessions and pending codes without resetting issuance history.
create function private.review_invalidate_admin_state(p_user uuid)
returns void language plpgsql security invoker set search_path='' as $invalidate$
begin
  if p_user is null then return; end if;
  perform 1 from auth.users where id=p_user for update;
  update private.review_admin_email_identities set revision=gen_random_uuid() where user_id=p_user;
  update private.review_admin_email_challenges set status='invalidated',digest=null
    where user_id=p_user and status in ('reserved','delivered');
  delete from private.review_admin_email_proofs where user_id=p_user;
end $invalidate$;
create function private.review_invalidate_admin_identity()
returns trigger language plpgsql security definer set search_path='' as $invalidate$
begin
  if (new.email,new.email_confirmed_at,new.encrypted_password,new.banned_until,new.deleted_at)
      is distinct from (old.email,old.email_confirmed_at,old.encrypted_password,old.banned_until,old.deleted_at) then
    perform private.review_invalidate_admin_state(new.id);
  end if;
  return new;
end $invalidate$;
create trigger review_invalidate_admin_identity
  after update of email,email_confirmed_at,encrypted_password,banned_until,deleted_at on auth.users
  for each row execute function private.review_invalidate_admin_identity();

create function private.review_invalidate_admin_role()
returns trigger language plpgsql security definer set search_path='' as $invalidate$
begin
  if tg_op='DELETE' then
    if old.role='admin' then perform private.review_invalidate_admin_state(old.user_id); end if;
    return old;
  end if;
  if new.role='admin' then perform private.review_invalidate_admin_state(new.user_id); end if;
  return new;
end $invalidate$;
create trigger review_invalidate_admin_role after insert or delete on public.user_roles
  for each row execute function private.review_invalidate_admin_role();

create function private.review_invalidate_admin_owner()
returns trigger language plpgsql security definer set search_path='' as $invalidate$
begin
  if tg_op='DELETE' then
    perform private.review_invalidate_admin_state(old.owner_id);
    return old;
  elsif tg_op='INSERT' then
    perform private.review_invalidate_admin_state(new.owner_id);
    return new;
  end if;
  if new.owner_id is distinct from old.owner_id then
    -- Consistent order for the two accounts.
    perform private.review_invalidate_admin_state(least(old.owner_id,new.owner_id));
    perform private.review_invalidate_admin_state(greatest(old.owner_id,new.owner_id));
  end if;
  return new;
end $invalidate$;
create trigger review_invalidate_admin_owner after insert or update or delete on private.classroom_owner
  for each row execute function private.review_invalidate_admin_owner();
revoke all on function private.review_invalidate_admin_state(uuid),
  private.review_invalidate_admin_identity(),private.review_invalidate_admin_role(),private.review_invalidate_admin_owner()
  from public,anon,authenticated,service_role,supabase_auth_admin;

create or replace function private.review_admin_verified(p_actor uuid,p_session uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select private.is_service_admin(p_actor)
    and private.review_confirmed_identity(p_actor,p_session)
    and exists(select 1 from private.review_admin_email_proofs p
      join auth.users u on u.id=p.user_id
      join private.review_admin_email_identities i on i.user_id=p.user_id and i.revision=p.email_revision
      where p.session_id=p_session and p.user_id=p_actor
        and p.verified_at<=clock_timestamp() and p.expires_at>clock_timestamp()
        and p.email_sha256=sha256(convert_to(u.email,'UTF8')))
$$;

-- Serialize issuance, delivery, consumption and identity updates by auth user row.
-- The future Worker must separately verify a genuine password-authenticated JWT.
create function private.review_reserve_admin_challenge(p_actor uuid,p_session uuid)
returns uuid language plpgsql security invoker set search_path='' as $$
declare t bigint; rev uuid; result uuid;
begin
  if private.is_service_admin(p_actor) is distinct from true or private.review_confirmed_identity(p_actor,p_session) is distinct from true
    then raise exception 'Verified administrator required'; end if;
  perform 1 from auth.users where id=p_actor for update;
  if private.is_service_admin(p_actor) is distinct from true or private.review_confirmed_identity(p_actor,p_session) is distinct from true
    then raise exception 'Verified administrator required'; end if;
  t:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
  if exists(select 1 from private.review_admin_email_challenges c
      where c.user_id=p_actor and c.issued_at_ms>t-60000) then raise exception 'Challenge cooldown'; end if;
  if (select count(*) from private.review_admin_email_challenges c
      where c.user_id=p_actor and c.issued_at_ms>t-86400000)>=10 then raise exception 'Challenge daily limit'; end if;
  insert into private.review_admin_email_identities(user_id) values(p_actor) on conflict do nothing;
  select revision into strict rev from private.review_admin_email_identities where user_id=p_actor;
  update private.review_admin_email_challenges set status='invalidated',digest=null
    where user_id=p_actor and status in ('reserved','delivered');
  delete from private.review_admin_email_proofs where user_id=p_actor and session_id=p_session;
  insert into private.review_admin_email_challenges(user_id,session_id,email_revision,issued_at_ms,expires_at_ms)
    values(p_actor,p_session,rev,t,t+300000) returning id into result;
  return result;
end $$;

-- Only an authenticated trusted backend may mark provider success. A failed or
-- uncertain delivery must not grant proof. No plaintext code is stored.
create function private.review_finish_admin_delivery(p_actor uuid,p_session uuid,p_id uuid,p_digest bytea,p_delivered boolean)
returns text language plpgsql security invoker set search_path='' as $$
declare c private.review_admin_email_challenges%rowtype; t bigint;
begin
  perform 1 from auth.users where id=p_actor for update;
  if private.is_service_admin(p_actor) is distinct from true or private.review_confirmed_identity(p_actor,p_session) is distinct from true
    then raise exception 'Verified administrator required'; end if;
  select * into c from private.review_admin_email_challenges where id=p_id and user_id=p_actor and session_id=p_session for update;
  if not found or c.status<>'reserved' or not exists(select 1 from private.review_admin_email_identities i
      where i.user_id=p_actor and i.revision=c.email_revision) then return 'unavailable'; end if;
  t:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
  if t>=c.expires_at_ms then
    update private.review_admin_email_challenges set status='expired' where id=p_id;
    return 'expired';
  end if;
  if p_delivered is distinct from true then
    update private.review_admin_email_challenges set status='failed' where id=p_id;
    return 'failed';
  end if;
  if p_digest is null or octet_length(p_digest)<>32 then raise exception 'Invalid challenge digest'; end if;
  update private.review_admin_email_challenges set status='delivered',digest=p_digest where id=p_id;
  return 'delivered';
end $$;

-- p_match is a TRUSTED Worker crypto result, not a client-supplied flag.
-- Recheck the stored digest read by that Worker before atomic consumption.
-- Wrong attempts return normally so counters survive the transaction.
create function private.review_consume_admin_challenge(p_actor uuid,p_session uuid,p_id uuid,p_expected_digest bytea,p_match boolean)
returns text language plpgsql security invoker set search_path='' as $$
declare c private.review_admin_email_challenges%rowtype; t timestamptz; next_attempt integer;
begin
  perform 1 from auth.users where id=p_actor for update;
  if private.is_service_admin(p_actor) is distinct from true or private.review_confirmed_identity(p_actor,p_session) is distinct from true
    then raise exception 'Verified administrator required'; end if;
  select * into c from private.review_admin_email_challenges where id=p_id and user_id=p_actor and session_id=p_session for update;
  if not found or c.status<>'delivered' or not exists(select 1 from private.review_admin_email_identities i
      where i.user_id=p_actor and i.revision=c.email_revision) then return 'unavailable'; end if;
  t:=clock_timestamp();
  if floor(extract(epoch from t)*1000)::bigint>=c.expires_at_ms then
    update private.review_admin_email_challenges set status='expired',digest=null where id=p_id;
    return 'expired';
  end if;
  if p_expected_digest is distinct from c.digest then return 'unavailable'; end if;
  next_attempt:=c.attempts+1;
  if p_match is distinct from true then
    update private.review_admin_email_challenges set attempts=next_attempt,
      status=case when next_attempt>=5 then 'locked' else 'delivered' end,
      digest=case when next_attempt>=5 then null else c.digest end where id=p_id;
    return case when next_attempt>=5 then 'locked' else 'incorrect' end;
  end if;
  update private.review_admin_email_challenges set status='consumed',attempts=next_attempt,digest=null where id=p_id;
  insert into private.review_admin_email_proofs(session_id,user_id,email_sha256,verified_at,expires_at,email_revision)
    select p_session,p_actor,sha256(convert_to(u.email,'UTF8')),t,t+interval '30 minutes',c.email_revision
    from auth.users u where u.id=p_actor
    on conflict (session_id) do update set user_id=excluded.user_id,email_sha256=excluded.email_sha256,
      verified_at=excluded.verified_at,expires_at=excluded.expires_at,email_revision=excluded.email_revision;
  insert into public.audit_logs(actor_user_id,actor_kind,action,target_type,target_id,result)
    values(p_actor,'admin','admin.email.challenge.verified','admin_email_challenge',p_id::text,'success');
  return 'verified';
end $$;
revoke all on function private.review_invalidate_admin_identity(),
  private.review_admin_verified(uuid,uuid),private.review_reserve_admin_challenge(uuid,uuid),
  private.review_finish_admin_delivery(uuid,uuid,uuid,bytea,boolean),
  private.review_consume_admin_challenge(uuid,uuid,uuid,bytea,boolean)
  from public,anon,authenticated,service_role;
