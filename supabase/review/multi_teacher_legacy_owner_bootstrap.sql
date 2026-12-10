-- REVIEW ONLY. Separate provenance for an explicitly authorized one-time
-- legacy singleton teacher transition. Never execute automatically, expose
-- via API, or represent an external operator decision as self-approval.
create table private.review_legacy_owner_approval (
 user_id uuid primary key references public.profiles(id) on delete restrict,
 decision_ref uuid not null unique,
 approved_at timestamptz not null default clock_timestamp(),
 revoked_at timestamptz,
 check(revoked_at is null or revoked_at>=approved_at)
);
-- At most one bootstrap record ever, including retired records.
create unique index review_legacy_owner_approval_once on private.review_legacy_owner_approval ((true));
alter table private.review_legacy_owner_approval enable row level security;
revoke all on private.review_legacy_owner_approval from public,anon,authenticated,service_role;

-- This owner-only function records an independent offline authorization.
-- A reference is NOT proof of authorization: the operator must verify the
-- externally approved change record, identity and backup before invoking it.
create function private.review_bootstrap_legacy_owner(u uuid,s uuid,decision uuid)
returns boolean language plpgsql security invoker set search_path='' as $bootstrap$
begin
 if u is null or s is null or decision is null or decision='00000000-0000-0000-0000-000000000000'::uuid then return false; end if;
 perform 1 from auth.users where id=u for update;
 if private.is_service_admin(u) is distinct from true or private.review_admin_verified(u,s) is distinct from true
 or not exists(select 1 from public.user_roles where user_id=u and role='teacher')
 or not exists(select 1 from public.workspaces w join public.billing_accounts b on b.id=w.billing_account_id
   where w.created_by=u and w.organization_id is null and b.scope='individual' and b.owner_user_id=u)
 or exists(select 1 from private.approved_teachers where user_id=u)
 then return false; end if;
 if exists(select 1 from private.review_legacy_owner_approval) then return false; end if;
 insert into private.review_legacy_owner_approval(user_id,decision_ref) values(u,decision);
 insert into public.audit_logs(actor_kind,action,target_type,target_id,result,request_id)
 values('system','teacher.legacy_owner.bootstrap','teacher',u::text,'success',decision);
 return true;
end $bootstrap$;
revoke all on function private.review_bootstrap_legacy_owner(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Narrow boolean helper; service_role has no direct ledger access.
create function private.review_legacy_owner_is_approved(u uuid)
returns boolean language sql stable security definer set search_path='' as $approval$
 select coalesce(private.is_classroom_owner(u) and private.is_service_admin(u)
 and exists(select 1 from private.review_legacy_owner_approval x join public.user_roles r on r.user_id=x.user_id and r.role='teacher'
 where x.user_id=u and x.revoked_at is null),false)
$approval$;
revoke all on function private.review_legacy_owner_is_approved(uuid) from public,anon,authenticated,service_role;
grant execute on function private.review_legacy_owner_is_approved(uuid) to service_role;

-- Removing the singleton assignment or its admin/teacher role permanently
-- retires the bootstrap; restoring that role must not revive the grant.
create function private.review_retire_legacy_owner()
returns trigger language plpgsql security definer set search_path='' as $retire$
begin
 if tg_table_name='classroom_owner' then
   if tg_op='DELETE' then
     update private.review_legacy_owner_approval set revoked_at=clock_timestamp() where user_id=old.owner_id and revoked_at is null;
   elsif new.owner_id is distinct from old.owner_id then
     update private.review_legacy_owner_approval set revoked_at=clock_timestamp() where user_id=old.owner_id and revoked_at is null;
   end if;
 elsif old.role in ('teacher','admin') then
   update private.review_legacy_owner_approval set revoked_at=clock_timestamp() where user_id=old.user_id and revoked_at is null;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $retire$;
revoke all on function private.review_retire_legacy_owner() from public,anon,authenticated,service_role;
create trigger review_retire_legacy_owner_assignment after update or delete on private.classroom_owner
 for each row execute function private.review_retire_legacy_owner();
create trigger review_retire_legacy_owner_role after delete on public.user_roles
 for each row execute function private.review_retire_legacy_owner();

-- Normal approval ledger and its existing non-self-approval checks remain
-- untouched. This narrow exception is only the configured legacy owner.
create or replace function private.has_reviewed_teacher_approval(p_user_id uuid)
returns boolean language sql stable security invoker set search_path='' as $approval$
 select exists (
    select 1 from private.approved_teachers t
    join private.teacher_applications a on a.id=t.application_id and a.applicant_id=t.user_id
    join public.user_roles r on r.user_id=t.user_id and r.role='teacher'
    where t.user_id=p_user_id and t.status='active' and a.status='approved'
 ) or private.review_legacy_owner_is_approved(p_user_id)
$approval$;
