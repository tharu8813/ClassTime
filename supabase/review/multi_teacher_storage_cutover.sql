-- REVIEW ONLY: staff storage scope. Existing student-key/enrollment fallback
-- remains unchanged. Unknown purposes and institution scopes fail closed.
create or replace function private.can_access_storage_scope(
  p_actor_id uuid,p_purpose text,p_workspace_id uuid,p_organization_id uuid,
  p_billing_account_id uuid,p_require_write boolean
) returns boolean language sql stable security invoker set search_path='' as $$
  select coalesce(p_require_write is not null and p_organization_id is null
    and exists(select 1 from public.workspaces w join public.billing_accounts b on b.id=w.billing_account_id
      where w.id=p_workspace_id and w.deleted_at is null and w.organization_id is null
        and b.scope='individual' and b.id=p_billing_account_id)
    and case
      when p_purpose='grading' then private.can_grade_workspace(p_workspace_id,p_actor_id)
      when p_purpose in ('student_draft','student_version','submission') then
        not p_require_write and private.can_grade_workspace(p_workspace_id,p_actor_id)
      when p_purpose in ('workspace_file','library','private_material','test','workspace_version','publication_student','publication_private') then
        case when p_require_write then private.can_edit_workspace(p_workspace_id,p_actor_id)
          else private.can_read_workspace(p_workspace_id,p_actor_id) end
      else false end,false)
$$;
revoke all on function private.can_access_storage_scope(uuid,text,uuid,uuid,uuid,boolean)
 from public,anon,authenticated,service_role;
grant execute on function private.can_access_storage_scope(uuid,text,uuid,uuid,uuid,boolean) to service_role;
