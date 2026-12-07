
alter table public.billing_accounts add column seat_revision bigint not null default 0;
create table public.organizations(
 id uuid primary key default gen_random_uuid(),
 billing_account_id uuid not null unique,
 billing_scope text not null default 'organization' check(billing_scope='organization'),
 name text not null check(length(trim(name)) between 1 and 200),
 organization_type text not null check(organization_type in ('school','university','academy','other')),
 logo_object_key text,
 created_at timestamptz not null default now(),
 archived_at timestamptz,
 foreign key(billing_account_id,billing_scope) references public.billing_accounts(id,scope) on delete restrict,
 unique(id,billing_account_id)
);
create table public.organization_members(
 organization_id uuid not null references public.organizations(id) on delete restrict,
 user_id uuid not null references public.profiles(id) on delete restrict,
 role text not null check(role in ('owner','admin','teacher','student')),
 joined_at timestamptz not null default now(),
 revoked_at timestamptz,
 primary key(organization_id,user_id,role),
 check(revoked_at is null or revoked_at>=joined_at)
);
create index organization_members_user_idx on public.organization_members(user_id);
create unique index organization_one_active_owner on public.organization_members(organization_id) where role='owner' and revoked_at is null;
comment on table public.organization_members is 'Multiple roles per user permitted. Owner/admin alone do not consume a teacher seat; teaching requires active teacher membership plus license. Owner transfer and minimum-one-owner lifecycle must be handled atomically by trusted backend.';
create table public.organization_invitations(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete restrict,
 invited_by uuid not null references public.profiles(id) on delete restrict,
 email text not null check(length(email) between 3 and 320 and email=lower(trim(email))),
 role text not null check(role in ('admin','teacher','student')),
 token_hash text not null unique check(token_hash ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default now(),
 expires_at timestamptz not null,
 accepted_at timestamptz,
 accepted_by uuid references public.profiles(id) on delete restrict,
 revoked_at timestamptz,
 check(expires_at>created_at),
 check((accepted_at is null)=(accepted_by is null)),
 check(accepted_at is null or (accepted_at>=created_at and accepted_at<expires_at and revoked_at is null)),
 check(revoked_at is null or revoked_at>=created_at)
);
create index organization_invitations_org_idx on public.organization_invitations(organization_id);
create index organization_invitations_inviter_idx on public.organization_invitations(invited_by);
create index organization_invitations_acceptor_idx on public.organization_invitations(accepted_by);
comment on table public.organization_invitations is 'Only SHA-256 token digest is stored. Backend must verify inviter role, verified email, expiry, and consume invitation transactionally; delivery and acceptance endpoint pending.';
create table public.organization_academic_years(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete restrict,
 name text not null check(length(trim(name)) between 1 and 100),
 starts_on date not null,
 ends_on date not null check(ends_on>=starts_on),
 archived_at timestamptz,
 unique(organization_id,id),
 unique(organization_id,name)
);
create table public.organization_grades(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 academic_year_id uuid not null,
 name text not null check(length(trim(name)) between 1 and 100),
 sort_order integer not null default 0,
 foreign key(organization_id,academic_year_id) references public.organization_academic_years(organization_id,id) on delete restrict,
 unique(organization_id,academic_year_id,id),
 unique(organization_id,academic_year_id,name)
);
create table public.organization_classes(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 academic_year_id uuid not null,
 grade_id uuid not null,
 name text not null check(length(trim(name)) between 1 and 100),
 archived_at timestamptz,
 foreign key(organization_id,academic_year_id,grade_id) references public.organization_grades(organization_id,academic_year_id,id) on delete restrict,
 unique(organization_id,id),
 unique(organization_id,academic_year_id,grade_id,name)
);
create table public.organization_class_members(
 organization_id uuid not null,
 class_id uuid not null,
 user_id uuid not null,
 role text not null check(role in ('teacher','student')),
 assigned_at timestamptz not null default now(),
 revoked_at timestamptz,
 primary key(organization_id,class_id,user_id,role),
 foreign key(organization_id,class_id) references public.organization_classes(organization_id,id) on delete restrict,
 foreign key(organization_id,user_id,role) references public.organization_members(organization_id,user_id,role) on delete restrict,
 check(revoked_at is null or revoked_at>=assigned_at)
);
create index organization_class_members_user_idx on public.organization_class_members(organization_id,user_id,role);
create table public.organization_audit_logs(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete restrict,
 actor_user_id uuid references public.profiles(id) on delete restrict,
 action text not null check(length(action) between 1 and 100),
 target_type text not null check(length(target_type) between 1 and 100),
 target_id uuid,
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 created_at timestamptz not null default now()
);
create index organization_audit_logs_org_time_idx on public.organization_audit_logs(organization_id,created_at desc);
create index organization_audit_logs_actor_idx on public.organization_audit_logs(actor_user_id);
do $$ declare t text; begin
 foreach t in array array['organizations','organization_members','organization_invitations','organization_academic_years','organization_grades','organization_classes','organization_class_members','organization_audit_logs'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.%I to service_role',t);
 end loop;
end $$;
revoke update,delete on public.organization_audit_logs from service_role;
create function private.guard_teacher_license() returns trigger language plpgsql security invoker set search_path='' as $$
declare a public.billing_accounts%rowtype; o uuid; e record; n bigint;
begin
 if TG_OP='UPDATE' then
  if (new.billing_account_id,new.user_id,new.assigned_at) is distinct from (old.billing_account_id,old.user_id,old.assigned_at) then raise exception 'License identity is immutable'; end if;
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then raise exception 'Revoked license cannot be reactivated'; end if;
  if new.revoked_at is not null then return new; end if;
  return new;
 end if;
 if new.revoked_at is not null then raise exception 'New license must be active'; end if;
 if new.assigned_at>now() then raise exception 'Future license assignment is not supported'; end if;
 update public.billing_accounts set seat_revision=seat_revision+1 where id=new.billing_account_id returning * into a;
 if not found then raise exception 'Billing account missing'; end if;
 if not exists(select 1 from public.user_roles where user_id=new.user_id and role='teacher') then raise exception 'Teacher role required'; end if;
 if a.scope='individual' then
  if a.owner_user_id<>new.user_id then raise exception 'Personal license belongs to account owner'; end if;
 else
  select id into o from public.organizations where billing_account_id=a.id and archived_at is null;
  if o is null then raise exception 'Active organization required'; end if;
  if not exists(select 1 from public.organization_members where organization_id=o and user_id=new.user_id and role='teacher' and revoked_at is null) then raise exception 'Active organization teacher membership required'; end if;
 end if;
 select * into e from public.billing_entitlements where billing_account_id=a.id;
 if not found or e.can_write is not true then raise exception 'Billing account is read-only'; end if;
 select count(*) into n from public.licenses where billing_account_id=a.id and revoked_at is null;
 if n>=e.teacher_seats then raise exception 'Teacher seat limit exceeded'; end if;
 return new;
end $$;
revoke all on function private.guard_teacher_license() from public,anon,authenticated;
grant usage on schema private to service_role;
grant execute on function private.guard_teacher_license() to service_role;
create trigger guard_teacher_license before insert or update on public.licenses for each row execute function private.guard_teacher_license();
create function private.guard_org_class_member() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='UPDATE' and (new.organization_id,new.class_id,new.user_id,new.role) is distinct from (old.organization_id,old.class_id,old.user_id,old.role) then raise exception 'Class member identity is immutable'; end if;
 if new.revoked_at is not null then return new; end if;
 perform 1 from public.organization_members m where m.organization_id=new.organization_id and m.user_id=new.user_id and m.role=new.role and m.revoked_at is null for update;
 if not found then raise exception 'Active organization membership required'; end if;
 return new;
end $$;
revoke all on function private.guard_org_class_member() from public,anon,authenticated;
grant execute on function private.guard_org_class_member() to service_role;
create trigger guard_org_class_member before insert or update on public.organization_class_members for each row execute function private.guard_org_class_member();
create function private.guard_org_membership() returns trigger language plpgsql security invoker set search_path='' as $$
declare a uuid;
begin
 if TG_OP='UPDATE' and (new.organization_id,new.user_id,new.role) is distinct from (old.organization_id,old.user_id,old.role) then raise exception 'Organization member identity is immutable'; end if;
 if new.revoked_at is not null then
  select billing_account_id into a from public.organizations where id=new.organization_id;
  if new.role='teacher' then
   update public.billing_accounts set seat_revision=seat_revision+1 where id=a;
   update public.licenses set revoked_at=greatest(now(),assigned_at) where billing_account_id=a and user_id=new.user_id and revoked_at is null;
  end if;
  update public.organization_class_members set revoked_at=greatest(now(),assigned_at) where organization_id=new.organization_id and user_id=new.user_id and role=new.role and revoked_at is null;
 elsif new.role in ('teacher','student') and not exists(select 1 from public.user_roles where user_id=new.user_id and role=new.role) then
  raise exception 'Matching global account role required';
 end if;
 return new;
end $$;
revoke all on function private.guard_org_membership() from public,anon,authenticated;
grant execute on function private.guard_org_membership() to service_role;
create trigger guard_org_membership before insert or update on public.organization_members for each row execute function private.guard_org_membership();
create view public.organization_license_summary with(security_invoker=true) as
select o.id as organization_id,o.billing_account_id,e.access_state,e.storage_bytes,e.teacher_seats,
 coalesce(l.assigned,0) as assigned_seats,
 greatest(e.teacher_seats-coalesce(l.assigned,0),0) as available_seats,
 greatest(coalesce(l.assigned,0)-e.teacher_seats,0) as over_limit_seats,
 (e.can_write and o.archived_at is null) as can_write
from public.organizations o join public.billing_entitlements e on e.billing_account_id=o.billing_account_id
left join lateral (select count(*) assigned from public.licenses l where l.billing_account_id=o.billing_account_id and l.revoked_at is null) l on true;
revoke all on public.organization_license_summary from public,anon,authenticated;
grant select on public.organization_license_summary to service_role;
