-- Staging candidate. Apply only after the single-owner migration during the
-- disposable rehearsal. No environment receives approval from this migration.
create table private.multi_teacher_promotion (
  singleton boolean primary key default true check (singleton),
  deployment_commit text not null check (deployment_commit ~ '^[0-9a-f]{40}$'),
  approval_id uuid not null check (approval_id <> '00000000-0000-0000-0000-000000000000'),
  approved_by uuid not null references public.profiles(id) on delete restrict,
  approved_at timestamptz not null,
  revoked_at timestamptz check (revoked_at >= approved_at)
);
alter table private.multi_teacher_promotion enable row level security;
revoke all on table private.multi_teacher_promotion from public,anon,authenticated,service_role;

-- A later verified Worker must compare its immutable deployment identity.
-- Installing this RPC creates no grant and never replaces an authorization
-- check on an individual session, workspace, teacher or storage object.
create function api.multi_teacher_promotion_allowed(p_deployment_commit text,p_approval_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select from private.multi_teacher_promotion p
    where p.deployment_commit=p_deployment_commit and p.approval_id=p_approval_id
      and p.approved_at<=statement_timestamp() and p.revoked_at is null
      and private.is_service_admin(p.approved_by)
      -- Effective ACL checks include inherited grants and PUBLIC privileges.
      -- An approved deployment is not usable with a missing or exposed RPC,
      -- even if the function name happens to exist.
      and has_schema_privilege('service_role','api','USAGE')
      and not exists (
        select 1 from unnest(array[
          'api.review_worker_staff_access(uuid,uuid,uuid,text)',
          'api.review_teacher_bridge(uuid,uuid,text,uuid,uuid,text)',
          'api.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)',
          'api.review_bound_outbox_permit(uuid,integer,timestamptz,text,integer,text)',
          'api.review_lease_outbox(integer,integer,integer,boolean)'
        ]) as names(signature)
        cross join lateral (select to_regprocedure(names.signature) as f) as resolved
        where resolved.f is null
           or has_function_privilege('service_role',resolved.f::oid,'EXECUTE') is distinct from true
           or has_function_privilege('anon',resolved.f::oid,'EXECUTE') is distinct from false
           or has_function_privilege('authenticated',resolved.f::oid,'EXECUTE') is distinct from false
      )
      and not exists (
        select 1 from unnest(array[
          'api.review_outbox_permit(uuid,integer,timestamptz,text,integer)',
          'private.review_outbox_permit(uuid,integer,timestamptz,text,integer)',
          'private.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)',
          'private.review_begin_email_usage(text,text,text)',
          'private.review_finish_email_usage(uuid,integer,integer,integer,integer,timestamptz,timestamptz)',
          'private.review_bootstrap_legacy_owner(uuid,uuid,uuid)'
        ]) as names(signature)
        cross join lateral (select to_regprocedure(names.signature) as f) as resolved
        where resolved.f is null
           or has_function_privilege('service_role',resolved.f::oid,'EXECUTE') is distinct from false
           or has_function_privilege('anon',resolved.f::oid,'EXECUTE') is distinct from false
           or has_function_privilege('authenticated',resolved.f::oid,'EXECUTE') is distinct from false
      )
      and not exists (
        select 1 from unnest(array[
          'private.multi_teacher_promotion','private.review_email_account_usage',
          'private.review_email_usage_source','private.review_email_usage_refresh',
          'private.review_legacy_owner_approval'
        ]) as names(relation_name)
        left join pg_class c on c.oid=to_regclass(names.relation_name)
        where c.oid is null or c.relrowsecurity is distinct from true
           or has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') is distinct from false
           or has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') is distinct from false
           or has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') is distinct from false
      )
  )
$$;
revoke all on function api.multi_teacher_promotion_allowed(text,uuid) from public,anon,authenticated,service_role;
grant execute on function api.multi_teacher_promotion_allowed(text,uuid) to service_role;
