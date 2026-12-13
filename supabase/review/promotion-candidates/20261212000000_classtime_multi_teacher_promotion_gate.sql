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
      and to_regprocedure('api.review_worker_staff_access(uuid,uuid,uuid,text)') is not null
      and to_regprocedure('api.review_teacher_bridge(uuid,uuid,text,uuid,uuid,text)') is not null
      and to_regprocedure('api.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)') is not null
  )
$$;
revoke all on function api.multi_teacher_promotion_allowed(text,uuid) from public,anon,authenticated,service_role;
grant execute on function api.multi_teacher_promotion_allowed(text,uuid) to service_role;
