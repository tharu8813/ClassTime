
create function private.guard_publication_snapshot() returns trigger language plpgsql security invoker set search_path='' as $$
declare revision bigint;
begin
 if TG_OP='DELETE' then
  if old.sealed_at is not null then raise exception 'Sealed snapshot is immutable'; end if;
  return old;
 end if;
 if TG_OP='INSERT' then
  if new.sealed_at is not null then raise exception 'Create unsealed snapshot first'; end if;
  select draft_revision into revision from public.workspaces where id=new.workspace_id and deleted_at is null for update;
  if not found or revision<>new.source_draft_revision then raise exception 'Stale or missing draft revision'; end if;
  return new;
 end if;
 if old.sealed_at is not null or (to_jsonb(new)-'sealed_at') is distinct from (to_jsonb(old)-'sealed_at') or new.sealed_at is null then raise exception 'Snapshot is immutable except initial sealing'; end if;
 if not exists(select 1 from public.publication_snapshot_problems where snapshot_id=new.id) then raise exception 'Snapshot requires at least one problem'; end if;
 return new;
end $$;
create function private.guard_publication_snapshot_problem() returns trigger language plpgsql security invoker set search_path='' as $$
declare s public.publication_snapshots%rowtype; current_version bigint;
begin
 if TG_OP='UPDATE' then raise exception 'Snapshot problem cannot be updated'; end if;
 if TG_OP='DELETE' then
  select * into s from public.publication_snapshots where id=old.snapshot_id for update;
  if s.sealed_at is not null then raise exception 'Sealed snapshot is immutable'; end if;
  return old;
 end if;
 select * into s from public.publication_snapshots where id=new.snapshot_id and workspace_id=new.workspace_id for update;
 if not found or s.sealed_at is not null then raise exception 'Unsealed snapshot required'; end if;
 select p.grading_version into current_version from public.problems p join public.lessons l on l.id=p.lesson_id where p.id=new.problem_id and p.workspace_id=new.workspace_id and p.deleted_at is null and l.deleted_at is null;
 if not found or current_version<>new.grading_version then raise exception 'Stale or missing problem version'; end if;
 return new;
end $$;
create function private.guard_publication() returns trigger language plpgsql security invoker set search_path='' as $$
declare w public.workspaces%rowtype; e record; n bigint; was_live boolean:=false; will_live boolean; schedule_changed boolean;
begin
 if TG_OP='UPDATE' then
  if (new.id,new.workspace_id) is distinct from (old.id,old.workspace_id) then raise exception 'Publication identity is immutable'; end if;
  if (to_jsonb(new)-'enrollment_revision')=(to_jsonb(old)-'enrollment_revision') then return new; end if;
  was_live:=old.status='published' and old.published_at<=now() and (old.scheduled_end_at is null or old.scheduled_end_at>now());
 end if;
 select * into w from public.workspaces where id=new.workspace_id;
 if not found then raise exception 'Workspace missing'; end if;
 update public.billing_accounts set publication_revision=publication_revision+1 where id=w.billing_account_id;
 if new.status='offline' then new.updated_at:=now(); return new; end if;
 if w.deleted_at is not null then raise exception 'Deleted workspace cannot be published'; end if;
 select * into e from public.billing_entitlements where billing_account_id=w.billing_account_id;
 if not found or e.can_write is not true then raise exception 'Billing account is read-only'; end if;
 if not exists(select 1 from public.publication_snapshots where id=new.snapshot_id and workspace_id=new.workspace_id and sealed_at is not null) then raise exception 'Sealed snapshot required'; end if;
 schedule_changed:=new.status='scheduled' or new.scheduled_end_at is not null or new.scheduled_start_at is not null;
 if TG_OP='UPDATE' then
  schedule_changed:=(new.status='scheduled' and old.status<>'scheduled') or (new.scheduled_start_at is distinct from old.scheduled_start_at and new.scheduled_start_at is not null) or (new.scheduled_end_at is distinct from old.scheduled_end_at and new.scheduled_end_at is not null);
 end if;
 if schedule_changed and not exists(select 1 from public.plan_features where plan_code=e.effective_plan_code and feature_code='cloud.schedule_publish' and enabled) and (new.status='scheduled' or new.scheduled_start_at is not null) then raise exception 'Scheduled publication requires eligible plan'; end if;
 if schedule_changed and new.scheduled_end_at is not null and not exists(select 1 from public.plan_features where plan_code=e.effective_plan_code and feature_code='cloud.schedule_unpublish' and enabled) then raise exception 'Scheduled end requires eligible plan'; end if;
 if new.status='scheduled' and new.scheduled_start_at<=now() then raise exception 'Schedule must start in future'; end if;
 if new.status='published' then
  if new.published_at>now() then raise exception 'Published timestamp cannot be in future'; end if;
  if new.scheduled_start_at is not null and new.scheduled_start_at>now() then raise exception 'Scheduled start not reached'; end if;
  if new.scheduled_end_at is not null and new.scheduled_end_at<=now() then raise exception 'Publication end already passed'; end if;
  if TG_OP='UPDATE' and old.status='scheduled' and not exists(select 1 from public.plan_features where plan_code=e.effective_plan_code and feature_code='cloud.schedule_publish' and enabled) then raise exception 'Scheduled publication requires eligible plan'; end if;
 end if;
 will_live:=new.status='published';
 if will_live and not was_live and e.max_published_workspaces is not null then
  select count(*) into n from public.publications p join public.workspaces x on x.id=p.workspace_id where x.billing_account_id=w.billing_account_id and x.deleted_at is null and p.id<>new.id and p.status='published' and p.published_at<=now() and (p.scheduled_end_at is null or p.scheduled_end_at>now());
  if n>=e.max_published_workspaces then raise exception 'Published workspace limit exceeded'; end if;
 end if;
 new.updated_at:=now();
 return new;
end $$;
create function private.guard_enrollment() returns trigger language plpgsql security invoker set search_path='' as $$
declare p public.publications%rowtype; w public.workspaces%rowtype; e record; n bigint; acquiring boolean; requesting boolean;
begin
 if TG_OP='UPDATE' then
  if (new.id,new.workspace_id,new.publication_id,new.student_id,new.requested_at) is distinct from (old.id,old.workspace_id,old.publication_id,old.student_id,old.requested_at) then raise exception 'Enrollment identity is immutable'; end if;
  if old.status=new.status then return new; end if;
 end if;
 acquiring:=new.status='active';
 requesting:=new.status='pending';
 if TG_OP='UPDATE' then acquiring:=acquiring and old.status<>'active'; requesting:=requesting and old.status<>'pending'; end if;
 if not acquiring and not requesting then new.status_changed_at:=now(); return new; end if;
 if not exists(select 1 from public.user_roles where user_id=new.student_id and role='student') then raise exception 'Student role required'; end if;
 update public.publications set enrollment_revision=enrollment_revision+1 where id=new.publication_id and workspace_id=new.workspace_id returning * into p;
 if not found then raise exception 'Publication missing'; end if;
 select * into w from public.workspaces where id=p.workspace_id;
 if not found or w.deleted_at is not null then raise exception 'Workspace unavailable'; end if;
 update public.billing_accounts set publication_revision=publication_revision+1 where id=w.billing_account_id;
 select * into e from public.billing_entitlements where billing_account_id=w.billing_account_id;
 if not found or e.can_write is not true or p.status<>'published' or p.published_at>now() or (p.scheduled_end_at is not null and p.scheduled_end_at<=now()) then raise exception 'Publication not live'; end if;
 if TG_OP='INSERT' or requesting then
  if not p.join_enabled then raise exception 'Joining disabled'; end if;
 end if;
 if acquiring and TG_OP='INSERT' and p.approval_required then raise exception 'Teacher approval required'; end if;
 if acquiring then
  select count(*) into n from public.enrollments where publication_id=p.id and status='active' and id<>new.id;
  if e.max_students_per_workspace is not null and n>=e.max_students_per_workspace then raise exception 'Student limit exceeded'; end if;
  new.approved_at:=now();
 end if;
 new.status_changed_at:=now();
 return new;
end $$;
create function private.guard_join_code() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='UPDATE' then
  if (new.id,new.publication_id,new.code_digest,new.issued_by,new.created_at,new.expires_at) is distinct from (old.id,old.publication_id,old.code_digest,old.issued_by,old.created_at,old.expires_at) or (old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at) then raise exception 'Join code identity is immutable'; end if;
 end if;
 if new.revoked_at is null and not exists(select 1 from public.publications where id=new.publication_id and status in ('scheduled','published')) then raise exception 'Publication required for join code'; end if;
 return new;
end $$;
revoke all on function private.guard_publication_snapshot(),private.guard_publication_snapshot_problem(),private.guard_publication(),private.guard_enrollment(),private.guard_join_code() from public,anon,authenticated;
grant execute on function private.guard_publication_snapshot(),private.guard_publication_snapshot_problem(),private.guard_publication(),private.guard_enrollment(),private.guard_join_code() to service_role;
create trigger guard_publication_snapshot before insert or update or delete on public.publication_snapshots for each row execute function private.guard_publication_snapshot();
create trigger guard_publication_snapshot_problem before insert or update or delete on public.publication_snapshot_problems for each row execute function private.guard_publication_snapshot_problem();
create trigger guard_publication before insert or update on public.publications for each row execute function private.guard_publication();
create trigger guard_enrollment before insert or update on public.enrollments for each row execute function private.guard_enrollment();
create trigger guard_join_code before insert or update on public.join_codes for each row execute function private.guard_join_code();
