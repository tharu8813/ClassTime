-- REVIEW ONLY. This candidate is not an exposed RPC or an actual email verifier.
-- Only the disposable DB owner can invoke these functions or seed proof rows.
create table private.review_admin_email_proofs (
  session_id uuid primary key references auth.sessions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete restrict,
  email_sha256 bytea not null check (octet_length(email_sha256)=32),
  verified_at timestamptz not null,
  expires_at timestamptz not null check (expires_at>verified_at and expires_at<=verified_at+interval '30 minutes')
);
alter table private.review_admin_email_proofs enable row level security;
revoke all on private.review_admin_email_proofs from public,anon,authenticated,service_role;

create function private.review_confirmed_identity(p_actor uuid,p_session uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select public.verify_live_session(p_actor,p_session) and exists(
    select 1 from auth.users u where u.id=p_actor and u.email_confirmed_at is not null
      and nullif(btrim(u.email),'') is not null and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=now()))
$$;

create function private.review_admin_verified(p_actor uuid,p_session uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select private.is_service_admin(p_actor)
    and private.review_confirmed_identity(p_actor,p_session)
    and exists(select 1 from private.review_admin_email_proofs p join auth.users u on u.id=p.user_id
      where p.session_id=p_session and p.user_id=p_actor
        and p.verified_at<=now() and p.expires_at>now()
        and p.email_sha256=sha256(convert_to(u.email,'UTF8')))
$$;

-- Candidate owner-only functions use verified UUIDs from the future Worker.
-- Do not expose until a separately reviewed real JWT and email proof issuer exists.
create function private.review_request_teacher(p_actor uuid,p_session uuid)
returns uuid language plpgsql security invoker set search_path='' as $$
declare req uuid;
begin
  if private.review_confirmed_identity(p_actor,p_session) is distinct from true then
    raise exception 'Verified account required'; end if;
  perform 1 from public.profiles where id=p_actor for update;
  if not found then raise exception 'Verified account required'; end if;
  if private.is_classroom_owner(p_actor) or exists(select 1 from private.approved_teachers where user_id=p_actor) then
    raise exception 'Existing teacher approval requires admin review'; end if;
  select id into req from private.teacher_applications where applicant_id=p_actor and status='pending';
  if found then return req; end if;
  insert into private.teacher_applications(applicant_id) values(p_actor) returning id into req;
  insert into public.audit_logs(actor_user_id,actor_kind,action,target_type,target_id,result)
    values(p_actor,'user','teacher.application.request','teacher_application',req::text,'success');
  return req;
end $$;

create function private.review_decide_teacher(p_admin uuid,p_session uuid,p_application uuid,p_decision text)
returns text language plpgsql security invoker set search_path='' as $$
declare a private.teacher_applications%rowtype; target uuid;
begin
  if private.review_admin_verified(p_admin,p_session) is distinct from true then
    raise exception 'Verified administrator required'; end if;
  if p_decision is null or p_decision not in ('approved','rejected') then raise exception 'Invalid decision'; end if;
  select applicant_id into target from private.teacher_applications where id=p_application;
  if not found or target=p_admin or private.is_classroom_owner(target) then raise exception 'Application unavailable'; end if;
  -- Same per-account lock order as requests and status changes.
  perform 1 from public.profiles where id=target for update;
  select * into strict a from private.teacher_applications where id=p_application for update;
  if a.status=p_decision then
    if p_decision='approved' and not private.has_reviewed_teacher_approval(target) then
      raise exception 'Approval state changed'; end if;
    return a.status;
  end if;
  if a.status<>'pending' then raise exception 'Application already decided'; end if;
  if p_decision='approved' then
    if not exists(select 1 from auth.users u where u.id=target and u.email_confirmed_at is not null
      and nullif(btrim(u.email),'') is not null and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=now())) then raise exception 'Applicant email not verified'; end if;
    if exists(select 1 from private.approved_teachers where user_id=target) then raise exception 'Existing teacher approval requires admin review'; end if;
  end if;
  update private.teacher_applications set status=p_decision,decided_by=p_admin,decided_at=now() where id=p_application;
  if p_decision='approved' then
    insert into public.user_roles(user_id,role) values(target,'teacher') on conflict do nothing;
    insert into private.approved_teachers(user_id,application_id,status,status_changed_by)
      values(target,p_application,'active',p_admin);
  end if;
  insert into public.audit_logs(actor_user_id,actor_kind,action,target_type,target_id,result,details)
    values(p_admin,'admin','teacher.application.decision','teacher_application',p_application::text,'success',jsonb_build_object('decision',p_decision));
  return p_decision;
end $$;

create function private.review_change_teacher_status(p_admin uuid,p_session uuid,p_target uuid,p_status text)
returns text language plpgsql security invoker set search_path='' as $$
declare t private.approved_teachers%rowtype;
begin
  if private.review_admin_verified(p_admin,p_session) is distinct from true then raise exception 'Verified administrator required'; end if;
  if p_status is null or p_status not in ('active','suspended','revoked') then raise exception 'Invalid teacher status'; end if;
  if p_target=p_admin or private.is_classroom_owner(p_target) then raise exception 'Protected administrator'; end if;
  perform 1 from public.profiles where id=p_target for update;
  select * into t from private.approved_teachers where user_id=p_target for update;
  if not found then raise exception 'Teacher unavailable'; end if;
  if t.status=p_status then return t.status; end if;
  if t.status='revoked' then raise exception 'Revoked teacher requires new review policy'; end if;
  if p_status='active' and not exists(select 1 from public.user_roles where user_id=p_target and role='teacher') then
    raise exception 'Teacher role missing'; end if;
  update private.approved_teachers set status=p_status,status_changed_by=p_admin,status_changed_at=now() where user_id=p_target;
  if p_status in ('suspended','revoked') then
    update private.classroom_teacher_invitations set status='canceled',ended_at=now()
      where status='pending' and (inviter_id=p_target or invitee_id=p_target);
    update private.classroom_teacher_invitations set status='revoked',ended_at=now()
      where status='accepted' and (inviter_id=p_target or invitee_id=p_target);
  end if;
  if p_status='revoked' then
    -- Existing role-deletion trigger revokes dependent access, not education records.
    delete from public.user_roles where user_id=p_target and role='teacher';
  end if;
  insert into public.audit_logs(actor_user_id,actor_kind,action,target_type,target_id,result,details)
    values(p_admin,'admin','teacher.status.change','teacher',p_target::text,'success',jsonb_build_object('from',t.status,'to',p_status));
  return p_status;
end $$;

revoke all on function private.review_confirmed_identity(uuid,uuid),
  private.review_admin_verified(uuid,uuid),private.review_request_teacher(uuid,uuid),
  private.review_decide_teacher(uuid,uuid,uuid,text),private.review_change_teacher_status(uuid,uuid,uuid,text)
  from public,anon,authenticated,service_role;
