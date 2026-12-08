-- Phase 4A: Workspace, Draft Sync, Trash, Clone, and Version History API RPCs (grade R).
-- All functions run as service_role only via `api` schema, taking verified `p_actor_id` as first argument.

create or replace function private.can_read_workspace(w uuid, u uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists(
    select 1
    from public.workspaces x
    join public.billing_accounts a on a.id = x.billing_account_id
    where x.id = w
      and x.deleted_at is null
      and exists(select 1 from public.user_roles r where r.user_id = u and r.role = 'teacher')
      and (
        (a.scope = 'individual' and a.owner_user_id = u)
        or (
          a.scope = 'organization'
          and exists(
            select 1 from public.organization_members m
            where m.organization_id = x.organization_id
              and m.user_id = u
              and m.role in ('owner', 'admin', 'teacher')
              and m.revoked_at is null
          )
          and (
            x.created_by = u
            or exists(
              select 1 from public.organization_members m
              where m.organization_id = x.organization_id
                and m.user_id = u
                and m.role in ('owner', 'admin')
                and m.revoked_at is null
            )
            or exists(
              select 1 from public.workspace_shares s
              where s.workspace_id = w
                and s.grantee_user_id = u
                and s.permission in ('edit', 'grade', 'clone')
                and s.revoked_at is null
            )
          )
        )
        or exists(
          select 1 from public.workspace_shares s
          where s.workspace_id = w
            and s.grantee_user_id = u
            and s.permission in ('edit', 'grade', 'clone')
            and s.revoked_at is null
        )
      )
  )
$$;

create or replace function private.is_workspace_owner(w uuid, u uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists(
    select 1
    from public.workspaces x
    join public.billing_accounts a on a.id = x.billing_account_id
    where x.id = w
      and exists(select 1 from public.user_roles r where r.user_id = u and r.role = 'teacher')
      and (
        (a.scope = 'individual' and a.owner_user_id = u)
        or (
          a.scope = 'organization'
          and (
            x.created_by = u
            or exists(
              select 1 from public.organization_members m
              where m.organization_id = x.organization_id
                and m.user_id = u
                and m.role in ('owner', 'admin')
                and m.revoked_at is null
            )
          )
        )
      )
  )
$$;

create or replace function private.workspace_permissions(w uuid, u uuid)
returns text[]
language sql
stable
security invoker
set search_path = ''
as $$
  select array_remove(array[
    case when private.is_workspace_owner(w, u) then 'owner' end,
    case when private.can_edit_workspace(w, u) then 'edit' end,
    case when private.can_grade_workspace(w, u) then 'grade' end,
    case when private.can_read_workspace(w, u) then 'clone' end
  ], null)::text[]
$$;

revoke all on function
  private.can_read_workspace(uuid, uuid),
  private.is_workspace_owner(uuid, uuid),
  private.workspace_permissions(uuid, uuid)
from public, anon, authenticated;

grant execute on function
  private.can_read_workspace(uuid, uuid),
  private.is_workspace_owner(uuid, uuid),
  private.workspace_permissions(uuid, uuid)
to service_role;

create or replace function api.create_workspace(
  p_actor_id uuid,
  p_title text,
  p_description text default '',
  p_local_workspace_id text default null,
  p_organization_id uuid default null,
  p_settings jsonb default '{}'::jsonb,
  p_source_schema_version integer default null
) returns table(
  id uuid,
  title text,
  description text,
  organization_id uuid,
  local_workspace_id text,
  source_schema_version integer,
  settings jsonb,
  draft_revision bigint,
  permissions text[],
  created_at timestamptz,
  updated_at timestamptz,
  deleted_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_billing_id uuid;
  v_ws public.workspaces%rowtype;
begin
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  if p_organization_id is null then
    insert into public.billing_accounts(scope, owner_user_id)
    values ('individual', p_actor_id)
    on conflict do nothing;

    select a.id into v_billing_id
    from public.billing_accounts a
    where a.scope = 'individual'
      and a.owner_user_id = p_actor_id;
  else
    select o.billing_account_id into v_billing_id
    from public.organizations o
    where o.id = p_organization_id
      and o.archived_at is null;
    if v_billing_id is null then
      raise exception 'Active organization required';
    end if;
  end if;

  insert into public.workspaces(
    billing_account_id,
    organization_id,
    created_by,
    title,
    description,
    settings,
    source_schema_version,
    legacy_id
  ) values (
    v_billing_id,
    p_organization_id,
    p_actor_id,
    p_title,
    coalesce(p_description, ''),
    coalesce(p_settings, '{}'::jsonb),
    p_source_schema_version,
    p_local_workspace_id
  )
  returning * into v_ws;

  return query select
    v_ws.id,
    v_ws.title,
    v_ws.description,
    v_ws.organization_id,
    v_ws.legacy_id,
    v_ws.source_schema_version,
    v_ws.settings,
    v_ws.draft_revision,
    private.workspace_permissions(v_ws.id, p_actor_id),
    v_ws.created_at,
    v_ws.updated_at,
    v_ws.deleted_at;
end $$;

create or replace function api.list_workspaces(
  p_actor_id uuid,
  p_organization_id uuid default null,
  p_query text default null,
  p_cursor_updated_at timestamptz default null,
  p_cursor_id uuid default null,
  p_limit integer default 50
) returns table(
  id uuid,
  title text,
  description text,
  organization_id uuid,
  local_workspace_id text,
  source_schema_version integer,
  settings jsonb,
  draft_revision bigint,
  permissions text[],
  created_at timestamptz,
  updated_at timestamptz,
  deleted_at timestamptz
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_escaped text;
begin
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  if v_q is not null then
    v_escaped := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
  end if;

  return query
  select
    w.id,
    w.title,
    w.description,
    w.organization_id,
    w.legacy_id,
    w.source_schema_version,
    w.settings,
    w.draft_revision,
    private.workspace_permissions(w.id, p_actor_id),
    w.created_at,
    w.updated_at,
    w.deleted_at
  from public.workspaces w
  where w.deleted_at is null
    and private.can_read_workspace(w.id, p_actor_id)
    and (p_organization_id is null or w.organization_id = p_organization_id)
    and (v_escaped is null or w.title ilike ('%' || v_escaped || '%') escape '\')
    and (
      p_cursor_updated_at is null
      or (w.updated_at, w.id) < (p_cursor_updated_at, p_cursor_id)
    )
  order by w.updated_at desc, w.id desc
  limit v_limit + 1;
end $$;

create or replace function api.get_workspace(
  p_actor_id uuid,
  p_workspace_id uuid
) returns table(
  id uuid,
  title text,
  description text,
  organization_id uuid,
  local_workspace_id text,
  source_schema_version integer,
  settings jsonb,
  draft_revision bigint,
  permissions text[],
  created_at timestamptz,
  updated_at timestamptz,
  deleted_at timestamptz
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if p_actor_id is null or p_workspace_id is null then
    return;
  end if;

  if not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  if not private.can_read_workspace(p_workspace_id, p_actor_id) then
    return;
  end if;

  return query
  select
    w.id,
    w.title,
    w.description,
    w.organization_id,
    w.legacy_id,
    w.source_schema_version,
    w.settings,
    w.draft_revision,
    private.workspace_permissions(w.id, p_actor_id),
    w.created_at,
    w.updated_at,
    w.deleted_at
  from public.workspaces w
  where w.id = p_workspace_id
    and w.deleted_at is null;
end $$;

create or replace function api.update_workspace(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_expected_revision bigint,
  p_patch jsonb
) returns table(
  id uuid,
  title text,
  description text,
  organization_id uuid,
  local_workspace_id text,
  source_schema_version integer,
  settings jsonb,
  draft_revision bigint,
  permissions text[],
  created_at timestamptz,
  updated_at timestamptz,
  deleted_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_can_write boolean;
  v_updated public.workspaces%rowtype;
begin
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  select * into v_ws
  from public.workspaces w
  where w.id = p_workspace_id
    and w.deleted_at is null
  for update;
  if not found then
    raise exception 'Workspace unavailable';
  end if;

  select e.can_write into v_can_write
  from public.billing_entitlements e
  where e.billing_account_id = v_ws.billing_account_id;
  if v_can_write is not true then
    raise exception 'Billing account is read-only';
  end if;

  if not private.can_edit_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Workspace unavailable';
  end if;

  if v_ws.draft_revision <> p_expected_revision then
    raise exception 'Stale or missing draft revision';
  end if;

  update public.workspaces w
  set
    title = case when p_patch ? 'title' then p_patch->>'title' else w.title end,
    description = case when p_patch ? 'description' then coalesce(p_patch->>'description', '') else w.description end,
    settings = case when p_patch ? 'settings' then coalesce(p_patch->'settings', '{}'::jsonb) else w.settings end,
    source_schema_version = case when p_patch ? 'sourceSchemaVersion' then (p_patch->>'sourceSchemaVersion')::integer else w.source_schema_version end,
    legacy_id = case when p_patch ? 'localWorkspaceId' then p_patch->>'localWorkspaceId' else w.legacy_id end
  where w.id = p_workspace_id
  returning * into v_updated;

  return query select
    v_updated.id,
    v_updated.title,
    v_updated.description,
    v_updated.organization_id,
    v_updated.legacy_id,
    v_updated.source_schema_version,
    v_updated.settings,
    v_updated.draft_revision,
    private.workspace_permissions(v_updated.id, p_actor_id),
    v_updated.created_at,
    v_updated.updated_at,
    v_updated.deleted_at;
end $$;

create or replace function api.clone_workspace(
  p_actor_id uuid,
  p_source_workspace_id uuid,
  p_title text default null,
  p_local_workspace_id text default null,
  p_organization_id uuid default null
) returns table(
  id uuid,
  title text,
  description text,
  organization_id uuid,
  local_workspace_id text,
  source_schema_version integer,
  settings jsonb,
  draft_revision bigint,
  permissions text[],
  created_at timestamptz,
  updated_at timestamptz,
  deleted_at timestamptz,
  skipped_object_count integer
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_src public.workspaces%rowtype;
  v_billing_id uuid;
  v_dst public.workspaces%rowtype;
  v_lesson record;
  v_new_lesson_id uuid;
  v_problem record;
  v_new_problem_id uuid;
  v_skipped integer := 0;
  v_tmp integer;
begin
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  select * into v_src
  from public.workspaces w
  where w.id = p_source_workspace_id
    and w.deleted_at is null;
  if not found or not private.can_read_workspace(p_source_workspace_id, p_actor_id) then
    raise exception 'Workspace unavailable';
  end if;

  if p_organization_id is null then
    insert into public.billing_accounts(scope, owner_user_id)
    values ('individual', p_actor_id)
    on conflict do nothing;

    select a.id into v_billing_id
    from public.billing_accounts a
    where a.scope = 'individual'
      and a.owner_user_id = p_actor_id;
  else
    select o.billing_account_id into v_billing_id
    from public.organizations o
    where o.id = p_organization_id
      and o.archived_at is null;
    if v_billing_id is null then
      raise exception 'Active organization required';
    end if;
  end if;

  insert into public.workspaces(
    billing_account_id,
    organization_id,
    created_by,
    title,
    description,
    settings,
    source_schema_version,
    legacy_id
  ) values (
    v_billing_id,
    p_organization_id,
    p_actor_id,
    coalesce(nullif(btrim(coalesce(p_title, '')), ''), left(v_src.title || ' (복사본)', 150)),
    v_src.description,
    v_src.settings,
    v_src.source_schema_version,
    p_local_workspace_id
  )
  returning * into v_dst;

  for v_lesson in
    select * from public.lessons l
    where l.workspace_id = v_src.id
      and l.deleted_at is null
    order by l.position asc
  loop
    insert into public.lessons(workspace_id, legacy_id, title, settings, position)
    values (v_dst.id, v_lesson.legacy_id, v_lesson.title, v_lesson.settings, v_lesson.position)
    returning lessons.id into v_new_lesson_id;

    for v_problem in
      select * from public.problems p
      where p.workspace_id = v_src.id
        and p.lesson_id = v_lesson.id
        and p.deleted_at is null
      order by p.position asc
    loop
      insert into public.problems(
        workspace_id, lesson_id, legacy_id, title, description, problem_type, language,
        points, position, difficulty, learning_objectives, hint, examples, settings,
        quiz_prompt, project_settings, assessment_mode, require_identity_confirmation,
        ai_help, ai_tutor_guidance, deferred_grading, grading_version,
        allow_student_create_file, allow_student_create_folder
      ) values (
        v_dst.id, v_new_lesson_id, v_problem.legacy_id, v_problem.title, v_problem.description,
        v_problem.problem_type, v_problem.language, v_problem.points, v_problem.position,
        v_problem.difficulty, v_problem.learning_objectives, v_problem.hint, v_problem.examples,
        v_problem.settings, v_problem.quiz_prompt, v_problem.project_settings, v_problem.assessment_mode,
        v_problem.require_identity_confirmation, v_problem.ai_help, v_problem.ai_tutor_guidance,
        v_problem.deferred_grading, 1, v_problem.allow_student_create_file, v_problem.allow_student_create_folder
      )
      returning problems.id into v_new_problem_id;

      -- Copy non-object private materials (teacher notes + grading settings) if present
      insert into public.problem_private_materials(problem_id, workspace_id, teacher_notes, grading_settings)
      select v_new_problem_id, v_dst.id, m.teacher_notes, m.grading_settings
      from public.problem_private_materials m
      where m.workspace_id = v_src.id
        and m.problem_id = v_problem.id;

      -- Copy folder nodes (file nodes are workspace-scoped objects; count them as skipped)
      insert into public.problem_project_nodes(
        workspace_id, problem_id, legacy_id, path, node_type,
        read_only, allow_student_delete, allow_student_rename
      )
      select
        v_dst.id, v_new_problem_id, n.legacy_id, n.path, n.node_type,
        n.read_only, n.allow_student_delete, n.allow_student_rename
      from public.problem_project_nodes n
      where n.workspace_id = v_src.id
        and n.problem_id = v_problem.id
        and n.node_type = 'folder';
    end loop;
  end loop;

  select
    (select count(*) from public.problem_project_nodes where workspace_id = v_src.id and node_type = 'file')
    + (select count(*) from public.problem_tests where workspace_id = v_src.id)
    + (select count(*) from public.workspace_libraries where workspace_id = v_src.id)
    + (select count(*) from public.problem_private_materials where workspace_id = v_src.id and answer_object_key is not null)
  into v_tmp;
  v_skipped := coalesce(v_tmp, 0);

  select * into v_dst from public.workspaces where public.workspaces.id = v_dst.id;

  return query select
    v_dst.id,
    v_dst.title,
    v_dst.description,
    v_dst.organization_id,
    v_dst.legacy_id,
    v_dst.source_schema_version,
    v_dst.settings,
    v_dst.draft_revision,
    private.workspace_permissions(v_dst.id, p_actor_id),
    v_dst.created_at,
    v_dst.updated_at,
    v_dst.deleted_at,
    v_skipped;
end $$;

create or replace function api.trash_workspace(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_expected_revision bigint default null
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
security invoker
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_trash public.workspace_trash%rowtype;
begin
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  select * into v_ws
  from public.workspaces w
  where w.id = p_workspace_id
    and w.deleted_at is null
  for update;
  if not found or not private.is_workspace_owner(p_workspace_id, p_actor_id) then
    raise exception 'Workspace unavailable';
  end if;

  if p_expected_revision is not null and v_ws.draft_revision <> p_expected_revision then
    raise exception 'Stale or missing draft revision';
  end if;

  update public.workspaces w
  set deleted_at = now()
  where w.id = p_workspace_id
  returning * into v_ws;

  select * into v_trash
  from public.workspace_trash t
  where t.workspace_id = p_workspace_id
    and t.restored_at is null;

  return query select
    v_ws.id,
    v_ws.title,
    v_ws.organization_id,
    v_ws.draft_revision,
    v_trash.deleted_at,
    v_trash.retain_until,
    (v_trash.retain_until > now());
end $$;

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
  join public.workspace_trash t on t.workspace_id = w.id and t.restored_at is null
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

create or replace function api.restore_workspace(
  p_actor_id uuid,
  p_workspace_id uuid
) returns table(
  id uuid,
  title text,
  description text,
  organization_id uuid,
  local_workspace_id text,
  source_schema_version integer,
  settings jsonb,
  draft_revision bigint,
  permissions text[],
  created_at timestamptz,
  updated_at timestamptz,
  deleted_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_restored public.workspaces%rowtype;
begin
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  select * into v_ws
  from public.workspaces w
  where w.id = p_workspace_id
    and w.deleted_at is not null
  for update;
  if not found or not private.is_workspace_owner(p_workspace_id, p_actor_id) then
    raise exception 'Workspace unavailable';
  end if;

  update public.workspaces w
  set deleted_at = null
  where w.id = p_workspace_id
  returning * into v_restored;

  return query select
    v_restored.id,
    v_restored.title,
    v_restored.description,
    v_restored.organization_id,
    v_restored.legacy_id,
    v_restored.source_schema_version,
    v_restored.settings,
    v_restored.draft_revision,
    private.workspace_permissions(v_restored.id, p_actor_id),
    v_restored.created_at,
    v_restored.updated_at,
    v_restored.deleted_at;
end $$;

create or replace function api.get_workspace_draft(
  p_actor_id uuid,
  p_workspace_id uuid
) returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_perms text[];
  v_can_see_private boolean;
begin
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  if not private.can_read_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Workspace unavailable';
  end if;

  select * into v_ws
  from public.workspaces w
  where w.id = p_workspace_id
    and w.deleted_at is null;
  if not found then
    raise exception 'Workspace unavailable';
  end if;

  v_perms := private.workspace_permissions(v_ws.id, p_actor_id);
  v_can_see_private := ('owner' = any(v_perms) or 'edit' = any(v_perms));

  return jsonb_build_object(
    'workspace', jsonb_build_object(
      'id', v_ws.id,
      'title', v_ws.title,
      'description', v_ws.description,
      'organizationId', v_ws.organization_id,
      'localWorkspaceId', v_ws.legacy_id,
      'sourceSchemaVersion', v_ws.source_schema_version,
      'settings', v_ws.settings,
      'draftRevision', v_ws.draft_revision,
      'permissions', to_jsonb(v_perms),
      'createdAt', v_ws.created_at,
      'updatedAt', v_ws.updated_at,
      'deletedAt', v_ws.deleted_at
    ),
    'lessons', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id,
        'legacyId', l.legacy_id,
        'title', l.title,
        'settings', l.settings,
        'position', l.position,
        'createdAt', l.created_at,
        'updatedAt', l.updated_at
      ) order by l.position asc)
      from public.lessons l
      where l.workspace_id = v_ws.id and l.deleted_at is null
    ), '[]'::jsonb),
    'problems', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'lessonId', p.lesson_id,
        'legacyId', p.legacy_id,
        'title', p.title,
        'description', p.description,
        'problemType', p.problem_type,
        'language', p.language,
        'points', p.points,
        'position', p.position,
        'difficulty', p.difficulty,
        'learningObjectives', p.learning_objectives,
        'hint', p.hint,
        'examples', p.examples,
        'settings', p.settings,
        'quizPrompt', p.quiz_prompt,
        'projectSettings', p.project_settings,
        'assessmentMode', p.assessment_mode,
        'requireIdentityConfirmation', p.require_identity_confirmation,
        'aiHelp', p.ai_help,
        'aiTutorGuidance', p.ai_tutor_guidance,
        'deferredGrading', p.deferred_grading,
        'gradingVersion', p.grading_version,
        'allowStudentCreateFile', p.allow_student_create_file,
        'allowStudentCreateFolder', p.allow_student_create_folder,
        'createdAt', p.created_at,
        'updatedAt', p.updated_at
      ) order by p.position asc)
      from public.problems p
      where p.workspace_id = v_ws.id and p.deleted_at is null
    ), '[]'::jsonb),
    'projectNodes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', n.id,
        'problemId', n.problem_id,
        'legacyId', n.legacy_id,
        'path', n.path,
        'nodeType', n.node_type,
        'objectRequestId', so.request_id,
        'sha256', n.sha256,
        'sizeBytes', n.size_bytes,
        'readOnly', n.read_only,
        'allowStudentDelete', n.allow_student_delete,
        'allowStudentRename', n.allow_student_rename,
        'requiredGuiForm', n.required_gui_form
      ) order by n.path asc)
      from public.problem_project_nodes n
      left join public.storage_objects so on so.object_key = n.object_key
      where n.workspace_id = v_ws.id
    ), '[]'::jsonb),
    'tests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id,
        'problemId', t.problem_id,
        'legacyId', t.legacy_id,
        'testType', t.test_type,
        'visibility', t.visibility,
        'officialOnly', t.official_only,
        'weight', t.weight,
        'required', t.required,
        'position', t.position,
        'objectRequestId', so.request_id,
        'sha256', t.sha256,
        'sizeBytes', t.size_bytes
      ) order by t.position asc)
      from public.problem_tests t
      left join public.storage_objects so on so.object_key = t.payload_object_key
      where t.workspace_id = v_ws.id
    ), '[]'::jsonb),
    'libraries', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', wl.id,
        'legacyId', wl.legacy_id,
        'name', wl.name,
        'purpose', wl.purpose,
        'objectRequestId', so.request_id,
        'sha256', wl.sha256,
        'sizeBytes', wl.size_bytes
      ) order by wl.name asc)
      from public.workspace_libraries wl
      left join public.storage_objects so on so.object_key = wl.object_key
      where wl.workspace_id = v_ws.id
    ), '[]'::jsonb),
    'problemLibraries', coalesce((
      select jsonb_agg(jsonb_build_object(
        'problemId', pl.problem_id,
        'libraryId', pl.library_id
      ))
      from public.problem_libraries pl
      where pl.workspace_id = v_ws.id
    ), '[]'::jsonb),
    'privateMaterials', case when v_can_see_private then coalesce((
      select jsonb_agg(jsonb_build_object(
        'problemId', pm.problem_id,
        'teacherNotes', pm.teacher_notes,
        'answerObjectRequestId', so.request_id,
        'answerSha256', pm.answer_sha256,
        'gradingSettings', pm.grading_settings
      ))
      from public.problem_private_materials pm
      left join public.storage_objects so on so.object_key = pm.answer_object_key
      where pm.workspace_id = v_ws.id
    ), '[]'::jsonb) else '[]'::jsonb end
  );
end $$;

create or replace function api.apply_draft_changes(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_expected_revision bigint,
  p_changes jsonb
) returns table(
  draft_revision bigint,
  updated_at timestamptz,
  id_map jsonb
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_can_write boolean;
  v_item jsonb;
  v_op text;
  v_entity text;
  v_id uuid;
  v_legacy text;
  v_fields jsonb;
  v_id_map jsonb := '{}'::jsonb;
  v_obj_key text;
  v_obj_sha text;
  v_obj_size bigint;
  v_req_id uuid;
  v_lesson_id uuid;
  v_problem_id uuid;
  v_library_id uuid;
  v_after public.workspaces%rowtype;
begin
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  select * into v_ws
  from public.workspaces w
  where w.id = p_workspace_id
    and w.deleted_at is null
  for update;
  if not found then
    raise exception 'Workspace unavailable';
  end if;

  select e.can_write into v_can_write
  from public.billing_entitlements e
  where e.billing_account_id = v_ws.billing_account_id;
  if v_can_write is not true then
    raise exception 'Billing account is read-only';
  end if;

  if not private.can_edit_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Workspace unavailable';
  end if;

  if v_ws.draft_revision <> p_expected_revision then
    raise exception 'Stale or missing draft revision';
  end if;

  for v_item in select * from jsonb_array_elements(p_changes)
  loop
    v_op := v_item->>'op';
    v_entity := v_item->>'entity';
    v_id := nullif(v_item->>'id', '')::uuid;
    v_legacy := nullif(v_item->>'legacyId', '');
    v_fields := coalesce(v_item->'fields', '{}'::jsonb);

    if v_entity = 'workspace' and v_op = 'upsert' then
      update public.workspaces w
      set
        title = case when v_fields ? 'title' then v_fields->>'title' else w.title end,
        description = case when v_fields ? 'description' then coalesce(v_fields->>'description', '') else w.description end,
        settings = case when v_fields ? 'settings' then coalesce(v_fields->'settings', '{}'::jsonb) else w.settings end,
        source_schema_version = case when v_fields ? 'sourceSchemaVersion' then (v_fields->>'sourceSchemaVersion')::integer else w.source_schema_version end,
        legacy_id = case when v_fields ? 'localWorkspaceId' then v_fields->>'localWorkspaceId' else w.legacy_id end
      where w.id = p_workspace_id;

    elsif v_entity = 'lesson' then
      if v_op = 'delete' then
        update public.lessons l
        set deleted_at = now()
        where l.workspace_id = p_workspace_id
          and l.deleted_at is null
          and (l.id = v_id or (v_legacy is not null and lower(l.legacy_id) = lower(v_legacy)));
      elsif v_op = 'move' then
        update public.lessons l
        set position = (v_fields->>'position')::integer, updated_at = now()
        where l.workspace_id = p_workspace_id
          and l.deleted_at is null
          and l.id = v_id;
      elsif v_op = 'upsert' then
        if v_id is null and v_legacy is not null then
          select l.id into v_id from public.lessons l
          where l.workspace_id = p_workspace_id and lower(l.legacy_id) = lower(v_legacy);
        end if;
        if v_id is null then
          v_id := gen_random_uuid();
          insert into public.lessons(id, workspace_id, legacy_id, title, settings, position)
          values (
            v_id,
            p_workspace_id,
            v_legacy,
            v_fields->>'title',
            coalesce(v_fields->'settings', '{}'::jsonb),
            coalesce((v_fields->>'position')::integer, 0)
          );
        else
          update public.lessons l
          set
            title = case when v_fields ? 'title' then v_fields->>'title' else l.title end,
            settings = case when v_fields ? 'settings' then coalesce(v_fields->'settings', '{}'::jsonb) else l.settings end,
            position = case when v_fields ? 'position' then (v_fields->>'position')::integer else l.position end,
            legacy_id = coalesce(v_legacy, l.legacy_id),
            deleted_at = null,
            updated_at = now()
          where l.id = v_id and l.workspace_id = p_workspace_id;
        end if;
        if v_legacy is not null then
          v_id_map := jsonb_set(v_id_map, array['lesson:' || v_legacy], to_jsonb(v_id));
        end if;
      end if;

    elsif v_entity = 'problem' then
      if v_op = 'delete' then
        update public.problems p
        set deleted_at = now()
        where p.workspace_id = p_workspace_id
          and p.deleted_at is null
          and (p.id = v_id or (v_legacy is not null and lower(p.legacy_id) = lower(v_legacy)));
      elsif v_op = 'move' then
        update public.problems p
        set
          lesson_id = coalesce(nullif(v_fields->>'lessonId', '')::uuid, p.lesson_id),
          position = coalesce((v_fields->>'position')::integer, p.position),
          updated_at = now()
        where p.workspace_id = p_workspace_id
          and p.deleted_at is null
          and p.id = v_id;
      elsif v_op = 'upsert' then
        v_lesson_id := nullif(v_fields->>'lessonId', '')::uuid;
        if v_lesson_id is null and v_fields ? 'lessonLegacyId' then
          select l.id into v_lesson_id from public.lessons l
          where l.workspace_id = p_workspace_id and lower(l.legacy_id) = lower(v_fields->>'lessonLegacyId');
        end if;
        if v_id is null and v_legacy is not null then
          select p.id into v_id from public.problems p
          where p.workspace_id = p_workspace_id and lower(p.legacy_id) = lower(v_legacy);
        end if;
        if v_id is null then
          v_id := gen_random_uuid();
          insert into public.problems(
            id, workspace_id, lesson_id, legacy_id, title, description, problem_type, language,
            points, position, difficulty, learning_objectives, hint, examples, settings,
            quiz_prompt, project_settings, assessment_mode, require_identity_confirmation,
            ai_help, ai_tutor_guidance, deferred_grading, allow_student_create_file, allow_student_create_folder
          ) values (
            v_id,
            p_workspace_id,
            v_lesson_id,
            v_legacy,
            v_fields->>'title',
            coalesce(v_fields->>'description', ''),
            v_fields->>'problemType',
            v_fields->>'language',
            coalesce((v_fields->>'points')::numeric, 10),
            coalesce((v_fields->>'position')::integer, 0),
            v_fields->>'difficulty',
            coalesce(v_fields->>'learningObjectives', ''),
            coalesce(v_fields->>'hint', ''),
            coalesce(v_fields->'examples', '[]'::jsonb),
            coalesce(v_fields->'settings', '{}'::jsonb),
            v_fields->'quizPrompt',
            coalesce(v_fields->'projectSettings', '{}'::jsonb),
            coalesce(v_fields->>'assessmentMode', 'learning'),
            coalesce((v_fields->>'requireIdentityConfirmation')::boolean, false),
            coalesce((v_fields->>'aiHelp')::boolean, false),
            coalesce(v_fields->>'aiTutorGuidance', ''),
            coalesce((v_fields->>'deferredGrading')::boolean, false),
            coalesce((v_fields->>'allowStudentCreateFile')::boolean, false),
            coalesce((v_fields->>'allowStudentCreateFolder')::boolean, false)
          );
        else
          update public.problems p
          set
            lesson_id = coalesce(v_lesson_id, p.lesson_id),
            title = case when v_fields ? 'title' then v_fields->>'title' else p.title end,
            description = case when v_fields ? 'description' then coalesce(v_fields->>'description', '') else p.description end,
            problem_type = case when v_fields ? 'problemType' then v_fields->>'problemType' else p.problem_type end,
            language = case when v_fields ? 'language' then v_fields->>'language' else p.language end,
            points = case when v_fields ? 'points' then (v_fields->>'points')::numeric else p.points end,
            position = case when v_fields ? 'position' then (v_fields->>'position')::integer else p.position end,
            difficulty = case when v_fields ? 'difficulty' then v_fields->>'difficulty' else p.difficulty end,
            learning_objectives = case when v_fields ? 'learningObjectives' then coalesce(v_fields->>'learningObjectives', '') else p.learning_objectives end,
            hint = case when v_fields ? 'hint' then coalesce(v_fields->>'hint', '') else p.hint end,
            examples = case when v_fields ? 'examples' then coalesce(v_fields->'examples', '[]'::jsonb) else p.examples end,
            settings = case when v_fields ? 'settings' then coalesce(v_fields->'settings', '{}'::jsonb) else p.settings end,
            quiz_prompt = case when v_fields ? 'quizPrompt' then v_fields->'quizPrompt' else p.quiz_prompt end,
            project_settings = case when v_fields ? 'projectSettings' then coalesce(v_fields->'projectSettings', '{}'::jsonb) else p.project_settings end,
            assessment_mode = case when v_fields ? 'assessmentMode' then v_fields->>'assessmentMode' else p.assessment_mode end,
            require_identity_confirmation = case when v_fields ? 'requireIdentityConfirmation' then (v_fields->>'requireIdentityConfirmation')::boolean else p.require_identity_confirmation end,
            ai_help = case when v_fields ? 'aiHelp' then (v_fields->>'aiHelp')::boolean else p.ai_help end,
            ai_tutor_guidance = case when v_fields ? 'aiTutorGuidance' then coalesce(v_fields->>'aiTutorGuidance', '') else p.ai_tutor_guidance end,
            deferred_grading = case when v_fields ? 'deferredGrading' then (v_fields->>'deferredGrading')::boolean else p.deferred_grading end,
            allow_student_create_file = case when v_fields ? 'allowStudentCreateFile' then (v_fields->>'allowStudentCreateFile')::boolean else p.allow_student_create_file end,
            allow_student_create_folder = case when v_fields ? 'allowStudentCreateFolder' then (v_fields->>'allowStudentCreateFolder')::boolean else p.allow_student_create_folder end,
            grading_version = p.grading_version + 1,
            legacy_id = coalesce(v_legacy, p.legacy_id),
            deleted_at = null,
            updated_at = now()
          where p.id = v_id and p.workspace_id = p_workspace_id;
        end if;
        if v_legacy is not null then
          v_id_map := jsonb_set(v_id_map, array['problem:' || v_legacy], to_jsonb(v_id));
        end if;
      end if;

    elsif v_entity = 'project_node' then
      if v_op = 'delete' then
        delete from public.problem_project_nodes n
        where n.workspace_id = p_workspace_id
          and (n.id = v_id or (v_legacy is not null and lower(n.legacy_id) = lower(v_legacy)));
      elsif v_op = 'upsert' then
        v_problem_id := nullif(v_fields->>'problemId', '')::uuid;
        if v_problem_id is null and v_fields ? 'problemLegacyId' then
          select p.id into v_problem_id from public.problems p
          where p.workspace_id = p_workspace_id and lower(p.legacy_id) = lower(v_fields->>'problemLegacyId');
        end if;
        v_obj_key := null; v_obj_sha := null; v_obj_size := null;
        if v_fields ? 'objectRequestId' and v_fields->>'objectRequestId' is not null then
          v_req_id := (v_fields->>'objectRequestId')::uuid;
          select so.object_key, so.sha256, so.size_bytes
          into v_obj_key, v_obj_sha, v_obj_size
          from public.storage_objects so
          where so.request_id = v_req_id
            and so.workspace_id = p_workspace_id;
          if not found then
            raise exception 'Ready storage object in matching scope required';
          end if;
        end if;
        if v_id is null and v_legacy is not null then
          select n.id into v_id from public.problem_project_nodes n
          where n.workspace_id = p_workspace_id and lower(n.legacy_id) = lower(v_legacy);
        end if;
        if v_id is null then
          v_id := gen_random_uuid();
          insert into public.problem_project_nodes(
            id, workspace_id, problem_id, legacy_id, path, node_type,
            object_key, sha256, size_bytes, read_only, allow_student_delete,
            allow_student_rename, required_gui_form
          ) values (
            v_id, p_workspace_id, v_problem_id, v_legacy, v_fields->>'path',
            v_fields->>'nodeType', v_obj_key, v_obj_sha, v_obj_size,
            coalesce((v_fields->>'readOnly')::boolean, false),
            coalesce((v_fields->>'allowStudentDelete')::boolean, false),
            coalesce((v_fields->>'allowStudentRename')::boolean, false),
            v_fields->'requiredGuiForm'
          );
        else
          update public.problem_project_nodes n
          set
            path = case when v_fields ? 'path' then v_fields->>'path' else n.path end,
            object_key = coalesce(v_obj_key, n.object_key),
            sha256 = coalesce(v_obj_sha, n.sha256),
            size_bytes = coalesce(v_obj_size, n.size_bytes),
            read_only = case when v_fields ? 'readOnly' then (v_fields->>'readOnly')::boolean else n.read_only end,
            allow_student_delete = case when v_fields ? 'allowStudentDelete' then (v_fields->>'allowStudentDelete')::boolean else n.allow_student_delete end,
            allow_student_rename = case when v_fields ? 'allowStudentRename' then (v_fields->>'allowStudentRename')::boolean else n.allow_student_rename end,
            required_gui_form = case when v_fields ? 'requiredGuiForm' then v_fields->'requiredGuiForm' else n.required_gui_form end
          where n.id = v_id and n.workspace_id = p_workspace_id;
        end if;
        if v_legacy is not null then
          v_id_map := jsonb_set(v_id_map, array['project_node:' || v_legacy], to_jsonb(v_id));
        end if;
      end if;

    elsif v_entity = 'test' then
      if v_op = 'delete' then
        delete from public.problem_tests t
        where t.workspace_id = p_workspace_id
          and (t.id = v_id or (v_legacy is not null and lower(t.legacy_id) = lower(v_legacy)));
      elsif v_op = 'upsert' then
        v_problem_id := nullif(v_fields->>'problemId', '')::uuid;
        if v_problem_id is null and v_fields ? 'problemLegacyId' then
          select p.id into v_problem_id from public.problems p
          where p.workspace_id = p_workspace_id and lower(p.legacy_id) = lower(v_fields->>'problemLegacyId');
        end if;
        v_obj_key := null; v_obj_sha := null; v_obj_size := null;
        if v_fields ? 'objectRequestId' and v_fields->>'objectRequestId' is not null then
          v_req_id := (v_fields->>'objectRequestId')::uuid;
          select so.object_key, so.sha256, so.size_bytes
          into v_obj_key, v_obj_sha, v_obj_size
          from public.storage_objects so
          where so.request_id = v_req_id
            and so.workspace_id = p_workspace_id;
          if not found then
            raise exception 'Ready storage object in matching scope required';
          end if;
        end if;
        if v_id is null and v_legacy is not null then
          select t.id into v_id from public.problem_tests t
          where t.workspace_id = p_workspace_id and lower(t.legacy_id) = lower(v_legacy);
        end if;
        if v_id is null then
          v_id := gen_random_uuid();
          insert into public.problem_tests(
            id, workspace_id, problem_id, legacy_id, test_type, visibility,
            official_only, weight, required, position, payload_object_key, sha256, size_bytes
          ) values (
            v_id, p_workspace_id, v_problem_id, v_legacy,
            v_fields->>'testType',
            coalesce(v_fields->>'visibility', 'public'),
            coalesce((v_fields->>'officialOnly')::boolean, false),
            coalesce((v_fields->>'weight')::numeric, 1),
            coalesce((v_fields->>'required')::boolean, false),
            coalesce((v_fields->>'position')::integer, 0),
            v_obj_key, v_obj_sha, v_obj_size
          );
        else
          update public.problem_tests t
          set
            test_type = case when v_fields ? 'testType' then v_fields->>'testType' else t.test_type end,
            visibility = case when v_fields ? 'visibility' then v_fields->>'visibility' else t.visibility end,
            official_only = case when v_fields ? 'officialOnly' then (v_fields->>'officialOnly')::boolean else t.official_only end,
            weight = case when v_fields ? 'weight' then (v_fields->>'weight')::numeric else t.weight end,
            required = case when v_fields ? 'required' then (v_fields->>'required')::boolean else t.required end,
            position = case when v_fields ? 'position' then (v_fields->>'position')::integer else t.position end,
            payload_object_key = coalesce(v_obj_key, t.payload_object_key),
            sha256 = coalesce(v_obj_sha, t.sha256),
            size_bytes = coalesce(v_obj_size, t.size_bytes)
          where t.id = v_id and t.workspace_id = p_workspace_id;
        end if;
        if v_legacy is not null then
          v_id_map := jsonb_set(v_id_map, array['test:' || v_legacy], to_jsonb(v_id));
        end if;
      end if;

    elsif v_entity = 'library' then
      if v_op = 'delete' then
        delete from public.workspace_libraries wl
        where wl.workspace_id = p_workspace_id
          and (wl.id = v_id or (v_legacy is not null and lower(wl.legacy_id) = lower(v_legacy)));
      elsif v_op = 'upsert' then
        v_obj_key := null; v_obj_sha := null; v_obj_size := null;
        if v_fields ? 'objectRequestId' and v_fields->>'objectRequestId' is not null then
          v_req_id := (v_fields->>'objectRequestId')::uuid;
          select so.object_key, so.sha256, so.size_bytes
          into v_obj_key, v_obj_sha, v_obj_size
          from public.storage_objects so
          where so.request_id = v_req_id
            and so.workspace_id = p_workspace_id;
          if not found then
            raise exception 'Ready storage object in matching scope required';
          end if;
        end if;
        if v_id is null and v_legacy is not null then
          select wl.id into v_id from public.workspace_libraries wl
          where wl.workspace_id = p_workspace_id and lower(wl.legacy_id) = lower(v_legacy);
        end if;
        if v_id is null then
          v_id := gen_random_uuid();
          insert into public.workspace_libraries(
            id, workspace_id, legacy_id, name, purpose, object_key, sha256, size_bytes
          ) values (
            v_id, p_workspace_id, v_legacy, v_fields->>'name', v_fields->>'purpose',
            v_obj_key, v_obj_sha, v_obj_size
          );
        else
          update public.workspace_libraries wl
          set
            name = case when v_fields ? 'name' then v_fields->>'name' else wl.name end,
            purpose = case when v_fields ? 'purpose' then v_fields->>'purpose' else wl.purpose end,
            object_key = coalesce(v_obj_key, wl.object_key),
            sha256 = coalesce(v_obj_sha, wl.sha256),
            size_bytes = coalesce(v_obj_size, wl.size_bytes)
          where wl.id = v_id and wl.workspace_id = p_workspace_id;
        end if;
        if v_legacy is not null then
          v_id_map := jsonb_set(v_id_map, array['library:' || v_legacy], to_jsonb(v_id));
        end if;
      end if;

    elsif v_entity = 'problem_library' then
      v_problem_id := nullif(v_fields->>'problemId', '')::uuid;
      v_library_id := nullif(v_fields->>'libraryId', '')::uuid;
      if v_op = 'delete' then
        delete from public.problem_libraries pl
        where pl.workspace_id = p_workspace_id
          and pl.problem_id = v_problem_id
          and pl.library_id = v_library_id;
      elsif v_op = 'upsert' then
        insert into public.problem_libraries(workspace_id, problem_id, library_id)
        values (p_workspace_id, v_problem_id, v_library_id)
        on conflict do nothing;
      end if;

    elsif v_entity = 'private_material' then
      v_problem_id := coalesce(v_id, nullif(v_fields->>'problemId', '')::uuid);
      if v_problem_id is null and v_fields ? 'problemLegacyId' then
        select p.id into v_problem_id from public.problems p
        where p.workspace_id = p_workspace_id and lower(p.legacy_id) = lower(v_fields->>'problemLegacyId');
      end if;
      if v_op = 'delete' then
        delete from public.problem_private_materials pm
        where pm.workspace_id = p_workspace_id and pm.problem_id = v_problem_id;
      elsif v_op = 'upsert' then
        v_obj_key := null; v_obj_sha := null;
        if v_fields ? 'answerObjectRequestId' and v_fields->>'answerObjectRequestId' is not null then
          v_req_id := (v_fields->>'answerObjectRequestId')::uuid;
          select so.object_key, so.sha256
          into v_obj_key, v_obj_sha
          from public.storage_objects so
          where so.request_id = v_req_id
            and so.workspace_id = p_workspace_id;
          if not found then
            raise exception 'Ready storage object in matching scope required';
          end if;
        end if;
        insert into public.problem_private_materials(
          problem_id, workspace_id, teacher_notes, answer_object_key, answer_sha256, grading_settings
        ) values (
          v_problem_id,
          p_workspace_id,
          coalesce(v_fields->>'teacherNotes', ''),
          v_obj_key,
          v_obj_sha,
          coalesce(v_fields->'gradingSettings', '{}'::jsonb)
        )
        on conflict (problem_id) do update set
          teacher_notes = case when v_fields ? 'teacherNotes' then coalesce(v_fields->>'teacherNotes', '') else public.problem_private_materials.teacher_notes end,
          answer_object_key = case when v_fields ? 'answerObjectRequestId' then v_obj_key else public.problem_private_materials.answer_object_key end,
          answer_sha256 = case when v_fields ? 'answerObjectRequestId' then v_obj_sha else public.problem_private_materials.answer_sha256 end,
          grading_settings = case when v_fields ? 'gradingSettings' then coalesce(v_fields->'gradingSettings', '{}'::jsonb) else public.problem_private_materials.grading_settings end;
      end if;
    end if;
  end loop;

  select * into v_after from public.workspaces w where w.id = p_workspace_id;

  return query select
    v_after.draft_revision,
    v_after.updated_at,
    v_id_map;
end $$;

create or replace function api.list_workspace_versions(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_cursor_revision bigint default null,
  p_limit integer default 50
) returns table(
  id uuid,
  workspace_id uuid,
  draft_revision bigint,
  object_request_id uuid,
  label text,
  created_by uuid,
  created_at timestamptz,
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

  if not private.can_read_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Workspace unavailable';
  end if;

  return query
  select
    v.id,
    v.workspace_id,
    v.draft_revision,
    so.request_id,
    v.label,
    v.created_by,
    v.created_at,
    v.retain_until,
    coalesce(r.can_restore, false)
  from public.workspace_versions v
  join public.storage_objects so on so.object_key = v.object_key
  left join public.storage_retention_status r
    on r.kind = 'workspace_version' and r.id = v.id
  where v.workspace_id = p_workspace_id
    and (p_cursor_revision is null or v.draft_revision < p_cursor_revision)
  order by v.draft_revision desc
  limit v_limit + 1;
end $$;

create or replace function api.create_workspace_version(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_expected_revision bigint,
  p_object_request_id uuid,
  p_label text default ''
) returns table(
  id uuid,
  workspace_id uuid,
  draft_revision bigint,
  object_request_id uuid,
  label text,
  created_by uuid,
  created_at timestamptz,
  retain_until timestamptz,
  can_restore boolean
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_can_write boolean;
  v_obj_key text;
  v_ver public.workspace_versions%rowtype;
begin
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  select * into v_ws
  from public.workspaces w
  where w.id = p_workspace_id
    and w.deleted_at is null
  for update;
  if not found then
    raise exception 'Workspace unavailable';
  end if;

  select e.can_write into v_can_write
  from public.billing_entitlements e
  where e.billing_account_id = v_ws.billing_account_id;
  if v_can_write is not true then
    raise exception 'Billing account is read-only';
  end if;

  if not private.can_edit_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Workspace unavailable';
  end if;

  if v_ws.draft_revision <> p_expected_revision then
    raise exception 'Stale or missing draft revision';
  end if;

  select so.object_key into v_obj_key
  from public.storage_objects so
  where so.request_id = p_object_request_id
    and so.workspace_id = p_workspace_id
    and so.billing_account_id = v_ws.billing_account_id;
  if not found then
    raise exception 'Ready storage object in matching scope required';
  end if;

  insert into public.workspace_versions(
    workspace_id, draft_revision, object_key, created_by, retain_until, label
  ) values (
    p_workspace_id,
    v_ws.draft_revision,
    v_obj_key,
    p_actor_id,
    now() + interval '1 day',
    coalesce(p_label, '')
  )
  returning * into v_ver;

  return query select
    v_ver.id,
    v_ver.workspace_id,
    v_ver.draft_revision,
    p_object_request_id,
    v_ver.label,
    v_ver.created_by,
    v_ver.created_at,
    v_ver.retain_until,
    true;
end $$;

revoke all on function
  api.create_workspace(uuid, text, text, text, uuid, jsonb, integer),
  api.list_workspaces(uuid, uuid, text, timestamptz, uuid, integer),
  api.get_workspace(uuid, uuid),
  api.update_workspace(uuid, uuid, bigint, jsonb),
  api.clone_workspace(uuid, uuid, text, text, uuid),
  api.trash_workspace(uuid, uuid, bigint),
  api.list_workspace_trash(uuid, timestamptz, uuid, integer),
  api.restore_workspace(uuid, uuid),
  api.get_workspace_draft(uuid, uuid),
  api.apply_draft_changes(uuid, uuid, bigint, jsonb),
  api.list_workspace_versions(uuid, uuid, bigint, integer),
  api.create_workspace_version(uuid, uuid, bigint, uuid, text)
from public, anon, authenticated, service_role;

grant execute on function
  api.create_workspace(uuid, text, text, text, uuid, jsonb, integer),
  api.list_workspaces(uuid, uuid, text, timestamptz, uuid, integer),
  api.get_workspace(uuid, uuid),
  api.update_workspace(uuid, uuid, bigint, jsonb),
  api.clone_workspace(uuid, uuid, text, text, uuid),
  api.trash_workspace(uuid, uuid, bigint),
  api.list_workspace_trash(uuid, timestamptz, uuid, integer),
  api.restore_workspace(uuid, uuid),
  api.get_workspace_draft(uuid, uuid),
  api.apply_draft_changes(uuid, uuid, bigint, jsonb),
  api.list_workspace_versions(uuid, uuid, bigint, integer),
  api.create_workspace_version(uuid, uuid, bigint, uuid, text)
to service_role;
