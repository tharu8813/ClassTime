
create function private.guard_billing_identity() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if (new.id,new.scope,new.owner_user_id,new.created_at) is distinct from (old.id,old.scope,old.owner_user_id,old.created_at) then raise exception 'Billing account identity is immutable'; end if;
 return new;
end $$;
create trigger guard_billing_identity before update on public.billing_accounts for each row execute function private.guard_billing_identity();
create function private.guard_role_identity() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if (new.user_id,new.role,new.created_at) is distinct from (old.user_id,old.role,old.created_at) then raise exception 'Role identity is immutable; revoke and grant separately'; end if;
 return new;
end $$;
create trigger guard_role_identity before update on public.user_roles for each row execute function private.guard_role_identity();
create function private.guard_active_membership_delete() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if old.revoked_at is null then raise exception 'Revoke active membership or license before deletion'; end if;
 return old;
end $$;
create trigger guard_membership_delete before delete on public.organization_members for each row execute function private.guard_active_membership_delete();
create trigger guard_license_delete before delete on public.licenses for each row execute function private.guard_active_membership_delete();
create trigger guard_class_member_delete before delete on public.organization_class_members for each row execute function private.guard_active_membership_delete();
revoke delete on public.organization_members,public.licenses,public.organization_class_members from service_role;
create function private.lock_global_role_for_membership() returns trigger language plpgsql security invoker set search_path='' as $$
declare u uuid; r text;
begin
 if TG_TABLE_NAME='organization_members' then
  if new.revoked_at is not null or new.role not in ('teacher','student') then return new; end if;
  u:=new.user_id; r:=new.role;
 elsif TG_TABLE_NAME='licenses' then
  if TG_OP='UPDATE' or new.revoked_at is not null then return new; end if;
  u:=new.user_id; r:='teacher';
 elsif TG_TABLE_NAME='workspace_shares' then
  if new.revoked_at is not null then return new; end if;
  u:=new.grantee_user_id; r:='teacher';
 else
  if new.status not in ('active','pending') then return new; end if;
  u:=new.student_id; r:='student';
 end if;
 perform 1 from public.user_roles where user_id=u and role=r for key share;
 if not found then raise exception 'Matching global account role required'; end if;
 return new;
end $$;
create trigger a_lock_membership_role before insert or update on public.organization_members for each row execute function private.lock_global_role_for_membership();
create trigger a_lock_license_role before insert on public.licenses for each row execute function private.lock_global_role_for_membership();
create trigger a_lock_share_role before insert or update on public.workspace_shares for each row execute function private.lock_global_role_for_membership();
create trigger a_lock_enrollment_role before insert or update on public.enrollments for each row execute function private.lock_global_role_for_membership();
create function private.revoke_institution_shares() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if old.revoked_at is null and new.revoked_at is not null and old.role='teacher' then
  update public.workspace_shares s set revoked_at=greatest(now(),s.created_at)
  from public.workspaces w where w.id=s.workspace_id and w.organization_id=old.organization_id and s.grantee_user_id=old.user_id and s.permission in ('edit','grade') and s.revoked_at is null;
 end if;
 return new;
end $$;
create trigger revoke_institution_shares after update of revoked_at on public.organization_members for each row execute function private.revoke_institution_shares();
create function private.revoke_global_role_dependents() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if old.role in ('teacher','student') then
  update public.organization_members set revoked_at=greatest(now(),joined_at)
  where user_id=old.user_id and role=old.role and revoked_at is null;
 end if;
 if old.role='teacher' then
  update public.licenses set revoked_at=greatest(now(),assigned_at) where user_id=old.user_id and revoked_at is null;
  update public.workspace_shares set revoked_at=greatest(now(),created_at) where grantee_user_id=old.user_id and revoked_at is null;
 elsif old.role='student' then
  update public.enrollments set status='blocked' where student_id=old.user_id and status in ('active','pending');
  delete from public.student_presence p using public.enrollments e where p.enrollment_id=e.id and e.student_id=old.user_id;
 end if;
 return old;
end $$;
create trigger revoke_global_role_dependents before delete on public.user_roles for each row execute function private.revoke_global_role_dependents();
do $$ declare f text; begin foreach f in array array['guard_billing_identity','guard_role_identity','guard_active_membership_delete','lock_global_role_for_membership','revoke_institution_shares','revoke_global_role_dependents'] loop execute format('revoke all on function private.%I() from public,anon,authenticated',f); execute format('grant execute on function private.%I() to service_role',f); end loop; end $$;
comment on function private.revoke_global_role_dependents() is 'Role removal revokes dependent access without deleting educational records. Teacher role removal does not cancel subscription or remove workspace ownership. Student role removal blocks enrollments; explicit restoration required.';
