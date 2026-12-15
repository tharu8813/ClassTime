-- Permanent deletion of a trashed workspace, requested by its owner.
-- The workspace row stays as an empty tombstone: storage_objects still point to it until the existing
-- retention cleanup removes their R2 bytes. Everything the teacher or students created is deleted.

alter table public.workspace_trash
  add column purged_at timestamptz,
  add column purged_by uuid,
  add constraint workspace_trash_purge_shape check ((purged_at is null) = (purged_by is null) and (purged_at is null or restored_at is null));
comment on column public.workspace_trash.purged_at is 'Set once by api.purge_workspace. A purged workspace cannot be listed or restored.';

-- Only the purge function (which runs as its owner) may set the marker that opens the delete guards below.
create function private.guard_workspace_purge() returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if TG_OP = 'INSERT' then
    if new.purged_at is not null then raise exception 'Purge marker immutable'; end if;
    return new;
  end if;
  if old.purged_at is not null and new.restored_at is not null then raise exception 'Workspace restore period expired'; end if;
  if old.purged_at is not null then raise exception 'Purge marker immutable'; end if;
  if new.purged_at is not null and current_user in ('service_role', 'authenticated', 'anon') then
    raise exception 'Purge marker immutable';
  end if;
  return new;
end $$;
create trigger guard_workspace_purge before insert or update on public.workspace_trash
  for each row execute function private.guard_workspace_purge();

create function private.workspace_is_purged(p_workspace_id uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists(select 1 from public.workspace_trash t where t.workspace_id = p_workspace_id and t.purged_at is not null)
$$;
revoke all on function private.guard_workspace_purge(), private.workspace_is_purged(uuid) from public, anon, authenticated;
grant execute on function private.guard_workspace_purge(), private.workspace_is_purged(uuid) to service_role;

-- The three delete guards are unchanged except for the purged-workspace exception.
create or replace function private.guard_publication_snapshot() returns trigger language plpgsql security invoker set search_path = '' as $$
declare revision bigint;
begin
 if TG_OP='DELETE' then
  if old.sealed_at is not null and not private.workspace_is_purged(old.workspace_id) then raise exception 'Sealed snapshot is immutable'; end if;
  return old;
 end if;
 if TG_OP='INSERT' then
  if new.sealed_at is not null then raise exception 'Create unsealed snapshot first'; end if;
 else
  if old.sealed_at is not null or (to_jsonb(new)-'sealed_at') is distinct from (to_jsonb(old)-'sealed_at') or new.sealed_at is null then raise exception 'Snapshot is immutable except initial sealing'; end if;
 end if;
 select draft_revision into revision from public.workspaces where id=new.workspace_id and deleted_at is null for update;
 if not found or revision<>new.source_draft_revision then raise exception 'Stale or missing draft revision'; end if;
 if not private.can_edit_workspace(new.workspace_id,new.created_by) then raise exception 'Authorized workspace editor required'; end if;
 if TG_OP='UPDATE' then
  if not exists(select 1 from public.publication_snapshot_problems where snapshot_id=new.id) then raise exception 'Snapshot requires at least one problem'; end if;
  if exists(select 1 from public.publication_snapshot_problems sp join public.problems p on p.id=sp.problem_id join public.lessons l on l.id=p.lesson_id where sp.snapshot_id=new.id and (p.deleted_at is not null or l.deleted_at is not null or p.grading_version<>sp.grading_version or p.points<>sp.max_points)) then raise exception 'Snapshot problem changed'; end if;
  new.sealed_at:=now();
 end if;
 return new;
end $$;

create or replace function private.guard_publication_snapshot_problem() returns trigger language plpgsql security invoker set search_path = '' as $$
declare s public.publication_snapshots%rowtype; current_version bigint;
begin
 if TG_OP='UPDATE' then raise exception 'Snapshot problem cannot be updated'; end if;
 if TG_OP='DELETE' then
  select * into s from public.publication_snapshots where id=old.snapshot_id for update;
  if s.sealed_at is not null and not private.workspace_is_purged(old.workspace_id) then raise exception 'Sealed snapshot is immutable'; end if;
  return old;
 end if;
 select * into s from public.publication_snapshots where id=new.snapshot_id and workspace_id=new.workspace_id for update;
 if not found or s.sealed_at is not null then raise exception 'Unsealed snapshot required'; end if;
 select p.grading_version into current_version from public.problems p join public.lessons l on l.id=p.lesson_id where p.id=new.problem_id and p.workspace_id=new.workspace_id and p.deleted_at is null and l.deleted_at is null;
 if not found or current_version<>new.grading_version then raise exception 'Stale or missing problem version'; end if;
 return new;
end $$;

create or replace function private.guard_version_retention() returns trigger language plpgsql security invoker set search_path = '' as $$
declare a uuid; e record; days integer; rev bigint; st record;
begin
 if TG_OP='DELETE' then
  if old.retain_until>now() and not private.workspace_is_purged(old.workspace_id) then raise exception 'Retention period still active'; end if;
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

-- Definer: service_role has no DELETE on submissions, grades and other learning records, and keeps none.
create function api.purge_workspace(p_actor_id uuid, p_workspace_id uuid)
returns table(workspace_id uuid, purged_at timestamptz)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v_trash uuid;
begin
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;
  -- Locks in the same order as trash and restore: workspace first, then its trash row.
  perform 1 from public.workspaces w where w.id = p_workspace_id and w.deleted_at is not null for update;
  if not found or not private.is_workspace_owner(p_workspace_id, p_actor_id) then
    raise exception 'Workspace unavailable';
  end if;
  select t.id into v_trash from public.workspace_trash t
    where t.workspace_id = p_workspace_id and t.restored_at is null and t.purged_at is null for update;
  if not found then raise exception 'Workspace unavailable'; end if;

  update public.workspace_trash t set purged_at = now(), purged_by = p_actor_id, retain_until = least(t.retain_until, greatest(now(), t.deleted_at + interval '1 microsecond')) where t.id = v_trash;

  delete from public.live_review_grades x where x.workspace_id = p_workspace_id;
  delete from public.live_review_snapshots x where x.workspace_id = p_workspace_id;
  delete from public.student_feedback x using public.submissions s where x.submission_id = s.id and s.workspace_id = p_workspace_id;
  delete from public.resubmission_requests x using public.submissions s where x.submission_id = s.id and s.workspace_id = p_workspace_id;
  delete from public.grades x using public.submissions s where x.submission_id = s.id and s.workspace_id = p_workspace_id;
  delete from public.grading_test_results x using public.grading_runs g, public.submissions s
    where x.grading_run_id = g.id and g.submission_id = s.id and s.workspace_id = p_workspace_id;
  delete from public.grading_runs x using public.submissions s where x.submission_id = s.id and s.workspace_id = p_workspace_id;
  delete from public.submissions x where x.workspace_id = p_workspace_id;
  delete from public.problem_attempts x where x.workspace_id = p_workspace_id;
  delete from public.student_code_versions x where x.workspace_id = p_workspace_id;
  delete from public.student_presence x where x.workspace_id = p_workspace_id;
  delete from public.student_progress x where x.workspace_id = p_workspace_id;
  delete from public.enrollment_problem_visibility x where x.workspace_id = p_workspace_id;
  delete from public.enrollments x where x.workspace_id = p_workspace_id;
  delete from public.classroom_announcements x using public.publications p where x.publication_id = p.id and p.workspace_id = p_workspace_id;
  delete from public.problem_deadlines x where x.workspace_id = p_workspace_id;
  delete from public.join_codes x using public.publications p where x.publication_id = p.id and p.workspace_id = p_workspace_id;
  delete from public.publications x where x.workspace_id = p_workspace_id;
  delete from public.publication_snapshot_problems x where x.workspace_id = p_workspace_id;
  delete from public.publication_snapshots x where x.workspace_id = p_workspace_id;
  delete from public.workspace_versions x where x.workspace_id = p_workspace_id;
  delete from public.workspace_backups x where x.workspace_id = p_workspace_id;
  delete from public.workspace_shares x where x.workspace_id = p_workspace_id;
  delete from public.problem_libraries x where x.workspace_id = p_workspace_id;
  delete from public.problem_private_materials x where x.workspace_id = p_workspace_id;
  delete from public.problem_tests x where x.workspace_id = p_workspace_id;
  delete from public.problem_project_nodes x where x.workspace_id = p_workspace_id;
  delete from public.workspace_libraries x where x.workspace_id = p_workspace_id;
  delete from public.problems x where x.workspace_id = p_workspace_id;
  delete from public.lessons x where x.workspace_id = p_workspace_id;
  -- Without these links the files of this workspace have no live reference, so the retention cleanup takes them.
  delete from public.storage_object_dependencies x using public.storage_objects o where x.parent_key = o.object_key and o.workspace_id = p_workspace_id;

  update public.workspaces w set title = '삭제된 강의', description = '', legacy_id = null, settings = '{}'::jsonb where w.id = p_workspace_id;

  return query select t.workspace_id, t.purged_at from public.workspace_trash t where t.id = v_trash;
end $$;
revoke all on function api.purge_workspace(uuid, uuid) from public, anon, authenticated;
grant execute on function api.purge_workspace(uuid, uuid) to service_role;

create or replace function api.list_workspace_trash(
  p_actor_id uuid,
  p_cursor_deleted_at timestamptz default null,
  p_cursor_id uuid default null,
  p_limit integer default 50
) returns table(
  workspace_id uuid,
  title text,
  organization_id uuid,
  draft_revision bigint,
  deleted_at timestamptz,
  retain_until timestamptz,
  can_restore boolean
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
begin
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  return query
  select
    w.id,
    w.title,
    w.organization_id,
    w.draft_revision,
    t.deleted_at,
    t.retain_until,
    (t.retain_until > now() and coalesce(e.can_write, false))
  from public.workspaces w
  join public.workspace_trash t on t.workspace_id = w.id and t.restored_at is null and t.purged_at is null
  join public.billing_entitlements e on e.billing_account_id = w.billing_account_id
  where w.deleted_at is not null
    and private.is_workspace_owner(w.id, p_actor_id)
    and (
      p_cursor_deleted_at is null
      or (t.deleted_at, w.id) < (p_cursor_deleted_at, p_cursor_id)
    )
  order by t.deleted_at desc, w.id desc
  limit v_limit + 1;
end $$;
