
create function private.guard_workspace_owner() returns trigger language plpgsql security invoker set search_path='' as $$
declare a public.billing_accounts%rowtype; o uuid;
begin
 if TG_OP='UPDATE' then
  if (new.id,new.billing_account_id,new.organization_id,new.created_by) is distinct from (old.id,old.billing_account_id,old.organization_id,old.created_by) then raise exception 'Workspace ownership is immutable'; end if;
  if new.draft_revision<old.draft_revision then raise exception 'Workspace revision cannot decrease'; end if;
  return new;
 end if;
 select * into a from public.billing_accounts where id=new.billing_account_id;
 if not found then raise exception 'Billing account missing'; end if;
 if a.scope='individual' then
  if new.organization_id is not null or new.created_by is distinct from a.owner_user_id then raise exception 'Invalid personal workspace owner'; end if;
  if not exists(select 1 from public.user_roles where user_id=new.created_by and role='teacher') then raise exception 'Teacher role required'; end if;
 else
  select id into o from public.organizations where billing_account_id=a.id and archived_at is null;
  if o is null or new.organization_id is distinct from o then raise exception 'Invalid organization workspace owner'; end if;
  if not exists(select 1 from public.organization_members where organization_id=o and user_id=new.created_by and role='teacher' and revoked_at is null) or not exists(select 1 from public.licenses where billing_account_id=a.id and user_id=new.created_by and revoked_at is null) then raise exception 'Licensed institution teacher required'; end if;
 end if;
 if not exists(select 1 from public.billing_entitlements where billing_account_id=a.id and can_write) then raise exception 'Billing account is read-only'; end if;
 return new;
end $$;
create function private.guard_problem_project_child() returns trigger language plpgsql security invoker set search_path='' as $$
declare k text;
begin
 select problem_type into k from public.problems where id=new.problem_id and workspace_id=new.workspace_id and deleted_at is null for update;
 if not found or k not in ('console','method','class') then raise exception 'Active code problem required'; end if;
 if TG_TABLE_NAME='problem_project_nodes' then
  if exists(select 1 from public.problem_project_nodes n where n.problem_id=new.problem_id and n.id<>new.id and ((n.node_type='file' and starts_with(lower(new.path),lower(n.path)||'/')) or (new.node_type='file' and starts_with(lower(n.path),lower(new.path)||'/')))) then raise exception 'Project file/folder path collision'; end if;
 end if;
 if TG_TABLE_NAME='problem_tests' then
  if new.visibility='hidden' and not exists(select 1 from public.workspaces w join public.billing_entitlements e on e.billing_account_id=w.billing_account_id join public.plan_features f on f.plan_code=e.effective_plan_code and f.feature_code='grading.hidden_tests' and f.enabled where w.id=new.workspace_id and e.can_write) then
   if TG_OP='INSERT' then raise exception 'Hidden tests require eligible plan'; end if;
   if new is distinct from old then raise exception 'Hidden test editing requires eligible plan'; end if;
  end if;
 end if;
 return new;
end $$;
create function private.guard_problem_type_change() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if (new.id,new.workspace_id) is distinct from (old.id,old.workspace_id) then raise exception 'Problem identity is immutable'; end if;
 if new.problem_type not in ('console','method','class') and old.problem_type in ('console','method','class') and
 (exists(select 1 from public.problem_project_nodes where problem_id=new.id) or exists(select 1 from public.problem_tests where problem_id=new.id) or exists(select 1 from public.problem_libraries where problem_id=new.id)) then raise exception 'Remove code project data before changing problem type'; end if;
 return new;
end $$;
create function private.guard_workspace_share() returns trigger language plpgsql security invoker set search_path='' as $$
declare w public.workspaces%rowtype;
begin
 if TG_OP='UPDATE' and (new.workspace_id,new.grantee_user_id,new.permission,new.granted_by) is distinct from (old.workspace_id,old.grantee_user_id,old.permission,old.granted_by) then raise exception 'Share identity is immutable'; end if;
 if new.revoked_at is not null then return new; end if;
 select * into w from public.workspaces where id=new.workspace_id and deleted_at is null;
 if not found then raise exception 'Active workspace required'; end if;
 if not exists(select 1 from public.user_roles where user_id=new.grantee_user_id and role='teacher') then raise exception 'Teacher role required for sharing'; end if;
 if new.permission in ('edit','grade') then
  if w.organization_id is null or not exists(select 1 from public.billing_entitlements where billing_account_id=w.billing_account_id and effective_plan_code='education' and can_write) then raise exception 'Education institution required for collaboration'; end if;
  if not exists(select 1 from public.organization_members where organization_id=w.organization_id and user_id=new.grantee_user_id and role='teacher' and revoked_at is null) or not exists(select 1 from public.licenses where billing_account_id=w.billing_account_id and user_id=new.grantee_user_id and revoked_at is null) then raise exception 'Licensed institution teacher required'; end if;
 end if;
 return new;
end $$;
revoke all on function private.guard_workspace_owner(),private.guard_problem_project_child(),private.guard_problem_type_change(),private.guard_workspace_share() from public,anon,authenticated;
grant execute on function private.guard_workspace_owner(),private.guard_problem_project_child(),private.guard_problem_type_change(),private.guard_workspace_share() to service_role;
create trigger guard_workspace_owner before insert or update on public.workspaces for each row execute function private.guard_workspace_owner();
create trigger guard_project_node before insert or update on public.problem_project_nodes for each row execute function private.guard_problem_project_child();
create trigger guard_problem_test before insert or update on public.problem_tests for each row execute function private.guard_problem_project_child();
create trigger guard_problem_library before insert or update on public.problem_libraries for each row execute function private.guard_problem_project_child();
create trigger guard_problem_type_change before update on public.problems for each row execute function private.guard_problem_type_change();
create trigger guard_workspace_share before insert or update on public.workspace_shares for each row execute function private.guard_workspace_share();
