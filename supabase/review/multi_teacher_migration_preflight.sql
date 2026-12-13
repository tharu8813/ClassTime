-- REVIEW ONLY: read-only inventory, no identities or row contents returned.
-- Run against a separately authorized snapshot; never against a linked DB from CI.
begin read only;
select 'configured_admins' as check_name,count(*) as row_count from private.classroom_owner
union all select 'legacy_teachers',count(*) from public.user_roles where role='teacher'
union all select 'legacy_teachers_unconfirmed_or_unavailable',count(*) from public.user_roles r
 left join auth.users u on u.id=r.user_id where r.role='teacher' and
 (u.id is null or u.email_confirmed_at is null or nullif(btrim(u.email),'') is null or u.deleted_at is not null or u.banned_until>now())
union all select 'legacy_admin_teacher_overlap',count(*) from private.classroom_owner o join public.user_roles r on r.user_id=o.owner_id and r.role='teacher'
union all select 'workspaces',count(*) from public.workspaces
union all select 'organization_workspaces',count(*) from public.workspaces where organization_id is not null
union all select 'workspace_owner_scope_mismatch',count(*) from public.workspaces w left join public.billing_accounts b on b.id=w.billing_account_id
 where w.organization_id is null and (b.id is null or b.scope<>'individual' or b.owner_user_id is distinct from w.created_by)
union all select 'legacy_shares',count(*) from public.workspace_shares
union all select 'enrollments',count(*) from public.enrollments
union all select 'storage_objects',count(*) from public.storage_objects
union all select 'unresolved_email_sends',count(*) from public.email_deliveries where status='sending'
union all select 'terminal_or_ambiguous_email_failures',count(*) from public.email_deliveries where status='failed' and next_attempt_at is null
order by check_name;
rollback;
