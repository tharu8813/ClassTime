
create table public.privacy_requests(
 id uuid primary key default gen_random_uuid(),
 subject_user_id uuid not null references public.profiles(id) on delete restrict,
 request_id uuid not null,
 kind text not null check(kind in ('access','correction','deletion','restriction','withdrawal')),
 status text not null default 'received' check(status in ('received','verified','processing','completed','denied','withdrawn')),
 verified_by uuid references public.profiles(id) on delete restrict,
 verified_at timestamptz,
 resolved_by uuid references public.profiles(id) on delete restrict,
 resolved_at timestamptz,
 resolution_code text check(resolution_code in ('fulfilled','identity_unverified','legal_retention','out_of_scope','request_withdrawn','partially_fulfilled')),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(subject_user_id,request_id),
 check((verified_by is null)=(verified_at is null)),
 check((resolved_by is null)=(resolved_at is null)),
 check((resolved_at is null)=(resolution_code is null)),
 check((status in ('completed','denied','withdrawn'))=(resolved_at is not null))
);
create index privacy_requests_subject_idx on public.privacy_requests(subject_user_id,created_at desc);
create index privacy_requests_verifier_idx on public.privacy_requests(verified_by);
create index privacy_requests_resolver_idx on public.privacy_requests(resolved_by);
create index privacy_requests_queue_idx on public.privacy_requests(created_at) where status in ('received','verified','processing');
alter table public.privacy_requests enable row level security;
revoke all on public.privacy_requests from public,anon,authenticated,service_role;
grant select,insert,update on public.privacy_requests to service_role;
create function private.guard_privacy_request() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='INSERT' then
  if new.status<>'received' or new.verified_by is not null or new.verified_at is not null or new.resolved_by is not null or new.resolved_at is not null or new.resolution_code is not null then raise exception 'New privacy request must be unverified'; end if;
  new.created_at:=now(); new.updated_at:=now(); return new;
 end if;
 if (new.id,new.subject_user_id,new.request_id,new.kind,new.created_at) is distinct from (old.id,old.subject_user_id,old.request_id,old.kind,old.created_at) then raise exception 'Privacy request identity immutable'; end if;
 if old.status in ('completed','denied','withdrawn') then raise exception 'Resolved privacy request immutable'; end if;
 if new.status='verified' and old.status='received' then
  if not private.is_service_admin(new.verified_by) then raise exception 'Administrator identity verification required'; end if;
  new.verified_at:=now();
 elsif (new.verified_by,new.verified_at) is distinct from (old.verified_by,old.verified_at) then raise exception 'Verification record immutable';
 elsif not ((old.status='verified' and new.status='processing') or (old.status='processing' and new.status='completed') or new.status in ('denied','withdrawn')) then raise exception 'Invalid privacy request transition';
 end if;
 if new.status in ('completed','denied','withdrawn') then
  if not private.is_service_admin(new.resolved_by) then raise exception 'Administrator resolution required'; end if;
  if new.status='completed' and (new.verified_at is null or new.resolution_code not in ('fulfilled','partially_fulfilled')) then raise exception 'Verified fulfillment required'; end if;
  if new.status='denied' and new.resolution_code not in ('identity_unverified','legal_retention','out_of_scope') then raise exception 'Denial reason required'; end if;
  if new.status='withdrawn' and new.resolution_code is distinct from 'request_withdrawn' then raise exception 'Withdrawal reason required'; end if;
  new.resolved_at:=now();
 elsif new.resolved_by is not null or new.resolved_at is not null or new.resolution_code is not null then raise exception 'Premature resolution';
 end if;
 new.updated_at:=now(); return new;
end $$;
create trigger guard_privacy_request before insert or update on public.privacy_requests for each row execute function private.guard_privacy_request();
revoke all on function private.guard_privacy_request() from public,anon,authenticated;
grant execute on function private.guard_privacy_request() to service_role;
comment on table public.privacy_requests is 'Workflow only. No export, account deletion, anonymization, consent verification, legal hold, or R2 purge is executed by changing status. Operator must verify identity and actual fulfillment outside this table; do not store identity documents or raw personal data here.';
alter table public.organization_invitations alter column email drop not null;
alter table public.organization_invitations add column email_redacted_at timestamptz;
alter table public.organization_invitations add constraint invitation_email_redaction_consistency check((email is null)=(email_redacted_at is not null));
create function private.guard_invitation_redaction() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='INSERT' then
  if new.email is null or new.email_redacted_at is not null then raise exception 'New invitation requires email'; end if;
 else
  if old.email_redacted_at is not null and (to_jsonb(new) is distinct from to_jsonb(old)) then raise exception 'Redacted invitation immutable'; end if;
  if new.email is null and old.email is not null then
   if old.accepted_at is null and old.revoked_at is null and old.expires_at>now() then raise exception 'Active invitation cannot be redacted'; end if;
   if (to_jsonb(new)-'email'-'email_redacted_at') is distinct from (to_jsonb(old)-'email'-'email_redacted_at') then raise exception 'Redaction must not change invitation history'; end if;
   new.email_redacted_at:=now();
  elsif (new.email,new.email_redacted_at) is distinct from (old.email,old.email_redacted_at) then raise exception 'Invitation email immutable';
  end if;
 end if;
 return new;
end $$;
create trigger guard_invitation_redaction before insert or update on public.organization_invitations for each row execute function private.guard_invitation_redaction();
revoke all on function private.guard_invitation_redaction() from public,anon,authenticated;
grant execute on function private.guard_invitation_redaction() to service_role;
create function private.guard_audit_metadata() returns trigger language plpgsql security invoker set search_path='' as $$
declare k text; v jsonb;
begin
 if new.action !~ '^[a-z][a-z0-9_.:-]{0,99}$' or new.target_type !~ '^[a-z][a-z0-9_.:-]{0,99}$' then raise exception 'Audit action and target must be structured codes'; end if;
 if TG_TABLE_NAME='audit_logs' and new.target_id is not null and new.target_id::text !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then raise exception 'Audit target must be UUID'; end if;
 for k,v in select key,value from jsonb_each(new.details) loop
  if k in ('count','duration_ms','attempt','size_bytes','revision') then
   if jsonb_typeof(v)<>'number' or (v::text)::numeric<0 or (v::text)::numeric>9007199254740991 then raise exception 'Invalid numeric audit metadata'; end if;
  elsif k in ('success','retry','redacted') then
   if jsonb_typeof(v)<>'boolean' then raise exception 'Invalid boolean audit metadata'; end if;
  elsif k='reason_code' then
   if jsonb_typeof(v)<>'string' or v#>>'{}' not in ('permission_denied','validation_error','quota_exceeded','conflict','not_found','timeout','provider_error','internal_error','user_requested','policy_retention','completed') then raise exception 'Invalid audit reason code'; end if;
  else raise exception 'Audit metadata key not allowed';
  end if;
 end loop;
 return new;
end $$;
create trigger guard_audit_metadata before insert on public.audit_logs for each row execute function private.guard_audit_metadata();
create trigger guard_organization_audit_metadata before insert on public.organization_audit_logs for each row execute function private.guard_audit_metadata();
revoke all on function private.guard_audit_metadata() from public,anon,authenticated;
grant execute on function private.guard_audit_metadata() to service_role;
