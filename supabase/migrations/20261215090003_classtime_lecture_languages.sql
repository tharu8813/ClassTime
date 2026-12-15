-- Languages of the code problems in each listed lecture, for the language bar in the teacher and student lists.
-- Separate read functions keep api.list_workspaces and api.list_my_enrollments unchanged.

create function api.list_workspace_languages(p_actor_id uuid, p_workspace_ids uuid[])
returns table(workspace_id uuid, language text, problem_count integer)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if coalesce(cardinality(p_workspace_ids), 0) > 200 then raise exception 'Too many workspaces'; end if;
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;
  return query
  select p.workspace_id, p.language, count(*)::integer
  from public.problems p
  join public.lessons l on l.id = p.lesson_id and l.workspace_id = p.workspace_id and l.deleted_at is null
  where p.workspace_id in (select w.id from public.workspaces w where w.id = any(p_workspace_ids) and private.can_read_workspace(w.id, p_actor_id))
    and p.deleted_at is null and p.language is not null and p.problem_type in ('console', 'method', 'class')
  group by p.workspace_id, p.language;
end $$;

-- Students get counts only for the published problems they are allowed to see in their own enrollments.
create function api.list_enrollment_languages(p_actor_id uuid, p_enrollment_ids uuid[])
returns table(enrollment_id uuid, language text, problem_count integer)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if coalesce(cardinality(p_enrollment_ids), 0) > 200 then raise exception 'Too many enrollments'; end if;
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'student') then
    raise exception 'Student role required';
  end if;
  return query
  select e.id, p.language, count(*)::integer
  from public.enrollments e
  join public.publications b on b.id = e.publication_id
  join public.publication_snapshot_problems sp on sp.workspace_id = b.workspace_id and sp.snapshot_id = b.snapshot_id
  join public.problems p on p.workspace_id = sp.workspace_id and p.id = sp.problem_id
  left join public.enrollment_problem_visibility v on v.enrollment_id = e.id and v.problem_id = p.id
  where e.id = any(p_enrollment_ids) and e.student_id = p_actor_id and e.status in ('pending', 'active')
    and coalesce(v.visible, true)
    and p.language is not null and p.problem_type in ('console', 'method', 'class')
  group by e.id, p.language;
end $$;

revoke all on function api.list_workspace_languages(uuid, uuid[]), api.list_enrollment_languages(uuid, uuid[]) from public, anon, authenticated;
grant execute on function api.list_workspace_languages(uuid, uuid[]), api.list_enrollment_languages(uuid, uuid[]) to service_role;
