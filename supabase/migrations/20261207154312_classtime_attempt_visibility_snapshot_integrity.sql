
alter table public.publication_snapshot_problems add column exhaustion_action text not null default 'practice' check(exhaustion_action in ('auto','manual','practice'));
alter table public.problem_attempts add column practice boolean not null default false;
alter table public.problem_attempts add constraint attempts_counting_consistency check(counted=(not practice and outcome not in ('validation_error','cancelled')));
create or replace function private.capture_snapshot_learning_settings() returns trigger language plpgsql security invoker set search_path='' as $$
declare n numeric; lim text; action text;
begin
 select p.points,coalesce(p.settings->>'attemptLimit',l.settings->>'attemptLimit',w.settings->>'attemptLimit','10'),
 coalesce(p.settings->>'exhaustionAction',l.settings->>'exhaustionAction',w.settings->>'exhaustionAction','practice')
 into n,lim,action from public.problems p join public.lessons l on l.id=p.lesson_id join public.workspaces w on w.id=p.workspace_id
 where p.id=new.problem_id and p.workspace_id=new.workspace_id;
 if not found then raise exception 'Problem missing'; end if;
 new.max_points:=n; new.attempt_limit:=lim::integer; new.exhaustion_action:=action;
 return new;
end $$;
create function private.guard_counted_attempt() returns trigger language plpgsql security invoker set search_path='' as $$
declare lim integer; action text; n bigint;
begin
 perform 1 from public.student_progress where enrollment_id=new.enrollment_id and problem_id=new.problem_id for update;
 select attempt_limit,exhaustion_action into lim,action from public.publication_snapshot_problems where snapshot_id=new.snapshot_id and problem_id=new.problem_id;
 if not found then raise exception 'Published attempt policy required'; end if;
 select count(*) into n from public.problem_attempts where enrollment_id=new.enrollment_id and problem_id=new.problem_id and counted;
 if new.practice then
  if action<>'practice' or lim=0 or n<lim then raise exception 'Practice mode not available'; end if;
  if new.reported_score is not null then raise exception 'Practice cannot record a score'; end if;
 elsif new.counted and lim>0 and n>=lim then raise exception 'Attempt limit exceeded'; end if;
 return new;
end $$;
create trigger guard_counted_attempt before insert on public.problem_attempts for each row execute function private.guard_counted_attempt();

create function private.can_edit_workspace(w uuid,u uuid) returns boolean language sql security invoker set search_path='' as $$
 select exists(select 1 from public.workspaces x join public.billing_accounts a on a.id=x.billing_account_id
 join public.billing_entitlements e on e.billing_account_id=a.id
 where x.id=w and x.deleted_at is null and e.can_write
 and exists(select 1 from public.user_roles r where r.user_id=u and r.role='teacher')
 and ((a.scope='individual' and a.owner_user_id=u) or
 (a.scope='organization' and exists(select 1 from public.organization_members m where m.organization_id=x.organization_id and m.user_id=u and m.role='teacher' and m.revoked_at is null)
 and exists(select 1 from public.licenses l where l.billing_account_id=a.id and l.user_id=u and l.revoked_at is null)
 and (x.created_by=u or exists(select 1 from public.organization_members m where m.organization_id=x.organization_id and m.user_id=u and m.role in ('owner','admin') and m.revoked_at is null)
 or exists(select 1 from public.workspace_shares s where s.workspace_id=w and s.grantee_user_id=u and s.permission='edit' and s.revoked_at is null)))))
$$;
create function private.guard_problem_visibility() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='UPDATE' and (new.workspace_id,new.enrollment_id,new.problem_id) is distinct from (old.workspace_id,old.enrollment_id,old.problem_id) then raise exception 'Visibility identity immutable'; end if;
 if not private.can_edit_workspace(new.workspace_id,new.changed_by) then raise exception 'Authorized workspace editor required'; end if;
 new.updated_at:=now(); return new;
end $$;
create trigger guard_problem_visibility before insert or update on public.enrollment_problem_visibility for each row execute function private.guard_problem_visibility();
revoke delete on public.enrollment_problem_visibility from service_role;

create function private.bump_workspace_draft() returns trigger language plpgsql security invoker set search_path='' as $$
declare w uuid;
begin
 if TG_OP='UPDATE' then
  if new.workspace_id is distinct from old.workspace_id then raise exception 'Draft child workspace immutable'; end if;
  if to_jsonb(new)=to_jsonb(old) then return new; end if;
 end if;
 if TG_OP='DELETE' then w:=old.workspace_id; else w:=new.workspace_id; end if;
 update public.workspaces set draft_revision=draft_revision+1,updated_at=now() where id=w;
 if not found then raise exception 'Draft workspace missing'; end if;
 if TG_OP='DELETE' then return old; end if;
 return new;
end $$;
do $$ declare t text; begin foreach t in array array['lessons','problems','problem_private_materials','problem_project_nodes','problem_tests','workspace_libraries','problem_libraries'] loop
 execute format('create trigger bump_workspace_draft after insert or update or delete on public.%I for each row execute function private.bump_workspace_draft()',t);
end loop; end $$;
create function private.bump_workspace_header() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if (new.title,new.description,new.settings,new.source_schema_version,new.legacy_id) is distinct from (old.title,old.description,old.settings,old.source_schema_version,old.legacy_id) then
  new.draft_revision:=greatest(new.draft_revision,old.draft_revision+1); new.updated_at:=now();
 end if;
 return new;
end $$;
create trigger bump_workspace_header before update on public.workspaces for each row execute function private.bump_workspace_header();
create or replace function private.guard_publication_snapshot() returns trigger language plpgsql security invoker set search_path='' as $$
declare revision bigint;
begin
 if TG_OP='DELETE' then
  if old.sealed_at is not null then raise exception 'Sealed snapshot is immutable'; end if;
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
do $$ declare f text; begin foreach f in array array['guard_counted_attempt','guard_problem_visibility','bump_workspace_draft','bump_workspace_header'] loop execute format('revoke all on function private.%I() from public,anon,authenticated',f); execute format('grant execute on function private.%I() to service_role',f); end loop; end $$;
revoke all on function private.can_edit_workspace(uuid,uuid) from public,anon,authenticated;
grant execute on function private.can_edit_workspace(uuid,uuid) to service_role;
comment on column public.problem_attempts.practice is 'Non-scoring practice after exhaustion only. Zero attempt limit provisionally means unlimited. Counted attempts persist across publication revisions.';
