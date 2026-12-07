
create function private.guard_version_retention() returns trigger language plpgsql security invoker set search_path='' as $$
declare a uuid; e record; days integer; rev bigint; st record;
begin
 if TG_OP='DELETE' then
  if old.retain_until>now() then raise exception 'Retention period still active'; end if;
  return old;
 end if;
 select billing_account_id,draft_revision into a,rev from public.workspaces where id=new.workspace_id and deleted_at is null;
 if not found then raise exception 'Active workspace required'; end if;
 select * into e from public.billing_entitlements where billing_account_id=a;
 if not found or e.can_write is not true then raise exception 'Billing account is read-only'; end if;
 if TG_TABLE_NAME='workspace_versions' then
  days:=e.workspace_history_days;
  if new.draft_revision<>rev then raise exception 'Current workspace revision required'; end if;
  perform private.require_ready_object(new.object_key,a,new.workspace_id,null,null,array['workspace_version']);
 elsif TG_TABLE_NAME='workspace_backups' then
  days:=e.backup_retention_days;
  if new.draft_revision<>rev then raise exception 'Current workspace revision required'; end if;
  perform private.require_ready_object(new.object_key,a,new.workspace_id,null,null,array['backup','workspace_version']);
 else
  days:=e.student_history_days;
  select * into st from public.student_progress where workspace_id=new.workspace_id and enrollment_id=new.enrollment_id and problem_id=new.problem_id for update;
  if not found or st.draft_revision<>new.draft_revision or st.snapshot_id<>new.snapshot_id or st.draft_object_key is distinct from new.object_key then raise exception 'Current student draft required'; end if;
  perform private.require_ready_object(new.object_key,a,new.workspace_id,st.draft_sha256,st.draft_size_bytes,array['student_draft']);
 end if;
 if days<=0 then raise exception 'History not available for plan'; end if;
 new.created_at:=now();
 new.retain_until:=now()+make_interval(days=>days);
 return new;
end $$;
create trigger guard_workspace_version_retention before insert or delete on public.workspace_versions for each row execute function private.guard_version_retention();
create trigger guard_student_version_retention before insert or delete on public.student_code_versions for each row execute function private.guard_version_retention();
create trigger guard_workspace_backup_retention before insert or delete on public.workspace_backups for each row execute function private.guard_version_retention();
create function private.guard_workspace_trash() returns trigger language plpgsql security invoker set search_path='' as $$
declare e record; t public.workspace_trash%rowtype;
begin
 if new.deleted_at is not distinct from old.deleted_at then return new; end if;
 if old.deleted_at is not null and new.deleted_at is not null then raise exception 'Deletion timestamp immutable'; end if;
 select * into e from public.billing_entitlements where billing_account_id=old.billing_account_id;
 if not found or e.can_write is not true then raise exception 'Billing account is read-only'; end if;
 if new.deleted_at is not null then
  new.deleted_at:=now();
  insert into public.workspace_trash(workspace_id,deleted_at,retain_until) values(old.id,now(),now()+make_interval(days=>e.trash_retention_days::integer));
 else
  select * into t from public.workspace_trash where workspace_id=old.id and restored_at is null for update;
  if not found or t.retain_until<=now() then raise exception 'Workspace restore period expired'; end if;
  update public.workspace_trash set restored_at=now() where id=t.id;
 end if;
 return new;
end $$;
create trigger guard_workspace_trash before update of deleted_at on public.workspaces for each row execute function private.guard_workspace_trash();
create function private.unpublish_trashed_workspace() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if old.deleted_at is null and new.deleted_at is not null then
  update public.publications set status='offline',join_enabled=false,scheduled_start_at=null,scheduled_end_at=null where workspace_id=new.id;
 end if;
 return new;
end $$;
create trigger unpublish_trashed_workspace after update of deleted_at on public.workspaces for each row execute function private.unpublish_trashed_workspace();
revoke all on function private.guard_version_retention(),private.guard_workspace_trash(),private.unpublish_trashed_workspace() from public,anon,authenticated;
grant execute on function private.guard_version_retention(),private.guard_workspace_trash(),private.unpublish_trashed_workspace() to service_role;
revoke delete on public.workspace_trash from service_role;
create view public.storage_retention_status with(security_invoker=true) as
select 'workspace_version'::text as kind,v.id,v.workspace_id,v.object_key,v.retain_until,(v.retain_until>now() and e.workspace_history_days>0 and e.can_write and w.deleted_at is null) as can_restore
from public.workspace_versions v join public.workspaces w on w.id=v.workspace_id join public.billing_entitlements e on e.billing_account_id=w.billing_account_id
union all
select 'student_version',v.id,v.workspace_id,v.object_key,v.retain_until,(v.retain_until>now() and e.student_history_days>0 and e.can_write and w.deleted_at is null)
from public.student_code_versions v join public.workspaces w on w.id=v.workspace_id join public.billing_entitlements e on e.billing_account_id=w.billing_account_id
union all
select 'workspace_backup',v.id,v.workspace_id,v.object_key,v.retain_until,(v.retain_until>now() and e.can_write and w.deleted_at is null)
from public.workspace_backups v join public.workspaces w on w.id=v.workspace_id join public.billing_entitlements e on e.billing_account_id=w.billing_account_id
union all
select 'workspace_trash',v.id,v.workspace_id,null::text,v.retain_until,(v.retain_until>now() and e.can_write and v.restored_at is null and w.deleted_at is not null)
from public.workspace_trash v join public.workspaces w on w.id=v.workspace_id join public.billing_entitlements e on e.billing_account_id=w.billing_account_id;
revoke all on public.storage_retention_status from public,anon,authenticated;
grant select on public.storage_retention_status to service_role;
