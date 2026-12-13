-- REVIEW ONLY: accepted invitation is candidate membership, not a live workspace_share.
-- No existing RPC/guard is modified; all new routines are owner-only.
create function private.review_teacher_active(u uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select private.has_reviewed_teacher_approval(u) and exists(
    select 1 from auth.users a where a.id=u and a.email_confirmed_at is not null
      and nullif(btrim(a.email),'') is not null and a.deleted_at is null
      and (a.banned_until is null or a.banned_until<=now()))
$$;
create function private.review_course_owner(w uuid,u uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select private.review_teacher_active(u) and exists(
    select 1 from public.workspaces x join public.billing_accounts b on b.id=x.billing_account_id
    where x.id=w and x.deleted_at is null and x.organization_id is null
      and b.scope='individual' and x.created_by=u and b.owner_user_id=u)
$$;
create function private.review_course_permission(w uuid,u uuid,s uuid,action text)
returns boolean language sql stable security invoker set search_path='' as $$
  select coalesce(private.review_confirmed_identity(u,s)
    and private.review_teacher_active(u)
    and exists(
      select 1 from public.workspaces x join public.billing_accounts b on b.id=x.billing_account_id
      where x.id=w and x.deleted_at is null and x.organization_id is null and b.scope='individual'
        and x.created_by=b.owner_user_id
        and private.review_teacher_active(b.owner_user_id)
        and (action='read' or exists(select 1 from public.billing_entitlements e
          where e.billing_account_id=b.id and e.can_write))
        and (
          (b.owner_user_id=u and action in ('read','edit','publish','enrollments','grade','announcements','invite','delete'))
          or (action in ('read','edit','publish','enrollments','grade','announcements') and exists(
            select 1 from private.classroom_teacher_invitations i
            where i.workspace_id=x.id and i.inviter_id=b.owner_user_id and i.invitee_id=u
              and i.status='accepted'))
        )),false)
$$;

-- Match B2's profile-before-invitation lock order; sort two actor rows.
-- Concurrent business RPCs and Auth changes still require dedicated integration tests.
create function private.review_invite_teacher(w uuid,u uuid,s uuid,target uuid)
returns uuid language plpgsql security invoker set search_path='' as $$
declare result uuid; t timestamptz;
begin
  if u is null or target is null or u=target then raise exception 'Invitation unavailable'; end if;
  if not private.review_course_permission(w,u,s,'invite') then raise exception 'Invitation unavailable'; end if;
  perform 1 from public.profiles p where p.id in (u,target) order by p.id for update;
  perform 1 from public.workspaces x where x.id=w for update;
  if not private.review_course_permission(w,u,s,'invite') or not private.review_teacher_active(target)
    then raise exception 'Invitation unavailable'; end if;
  t:=clock_timestamp();
  update private.classroom_teacher_invitations set status='expired',ended_at=t
    where workspace_id=w and invitee_id=target and status='pending' and expires_at<=t;
  select id into result from private.classroom_teacher_invitations
    where workspace_id=w and invitee_id=target and status in ('pending','accepted');
  if found then return result; end if;
  insert into private.classroom_teacher_invitations(workspace_id,inviter_id,invitee_id,created_at,expires_at)
    values(w,u,target,t,t+interval '7 days') returning id into result;
  insert into public.audit_logs(actor_user_id,actor_kind,action,target_type,target_id,result)
    values(u,'user','classroom.teacher.invite','teacher_invitation',result::text,'success');
  return result;
end $$;
create function private.review_respond_invitation(p_id uuid,u uuid,s uuid,decision text)
returns text language plpgsql security invoker set search_path='' as $$
declare i private.classroom_teacher_invitations%rowtype; t timestamptz;
begin
  if decision is null or decision not in ('accepted','declined') then raise exception 'Invalid invitation response'; end if;
  select * into i from private.classroom_teacher_invitations where id=p_id and invitee_id=u;
  if not found or not private.review_confirmed_identity(u,s) then raise exception 'Invitation unavailable'; end if;
  perform 1 from public.profiles p where p.id in (i.inviter_id,i.invitee_id) order by p.id for update;
  perform 1 from public.workspaces x where x.id=i.workspace_id for update;
  select * into strict i from private.classroom_teacher_invitations where id=p_id for update;
  if not private.review_confirmed_identity(u,s) or not private.review_teacher_active(u)
     or not private.review_course_owner(i.workspace_id,i.inviter_id)
    then raise exception 'Invitation unavailable'; end if;
  if i.status=decision then return i.status; end if;
  if i.status<>'pending' then raise exception 'Invitation unavailable'; end if;
  t:=clock_timestamp();
  if i.expires_at<=t then
    update private.classroom_teacher_invitations set status='expired',ended_at=t where id=p_id;
    return 'expired';
  end if;
  update private.classroom_teacher_invitations set status=decision,responded_at=t where id=p_id;
  insert into public.audit_logs(actor_user_id,actor_kind,action,target_type,target_id,result)
    values(u,'user','classroom.teacher.'||decision,'teacher_invitation',p_id::text,'success');
  return decision;
end $$;
create function private.review_end_invitation(p_id uuid,u uuid,s uuid)
returns text language plpgsql security invoker set search_path='' as $$
declare i private.classroom_teacher_invitations%rowtype; outcome text;
begin
  select * into i from private.classroom_teacher_invitations where id=p_id and inviter_id=u;
  if not found or not private.review_course_permission(i.workspace_id,u,s,'invite')
    then raise exception 'Invitation unavailable'; end if;
  perform 1 from public.profiles p where p.id in (i.inviter_id,i.invitee_id) order by p.id for update;
  perform 1 from public.workspaces x where x.id=i.workspace_id for update;
  select * into strict i from private.classroom_teacher_invitations where id=p_id for update;
  if not private.review_course_permission(i.workspace_id,u,s,'invite') then raise exception 'Invitation unavailable'; end if;
  if i.status in ('canceled','revoked') then return i.status; end if;
  if i.status not in ('pending','accepted') then raise exception 'Invitation unavailable'; end if;
  outcome:=case when i.status='accepted' then 'revoked' else 'canceled' end;
  update private.classroom_teacher_invitations set status=outcome,ended_at=clock_timestamp() where id=p_id;
  insert into public.audit_logs(actor_user_id,actor_kind,action,target_type,target_id,result)
    values(u,'user','classroom.teacher.'||outcome,'teacher_invitation',p_id::text,'success');
  return outcome;
end $$;
revoke all on function private.review_teacher_active(uuid),private.review_course_owner(uuid,uuid),
  private.review_course_permission(uuid,uuid,uuid,text),private.review_invite_teacher(uuid,uuid,uuid,uuid),
  private.review_respond_invitation(uuid,uuid,uuid,text),private.review_end_invitation(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
