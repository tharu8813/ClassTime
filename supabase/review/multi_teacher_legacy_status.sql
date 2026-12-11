-- REVIEW ONLY: apply after explicit legacy owner bootstrap schema.
-- Retain the existing function identity and ACL; never expose the decision reference.
-- Invoked only behind the bridge's current administrator session and proof check.
create function private.review_admin_teacher_directory(op text, cursor_id uuid, target uuid, filters text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare query_text text; status_filter text; result jsonb;
begin
  if op='admin_roster' then
    begin
      query_text:=coalesce(filters::jsonb->>'query','');
      status_filter:=filters::jsonb->>'status';
    exception when invalid_text_representation then
      return jsonb_build_object('status','invalid');
    end;
    if char_length(query_text)>80 or query_text ~ '[[:cntrl:]@]'
      or (status_filter is not null and status_filter not in
        ('pending','active','rejected','suspended','revoked','awaiting_review','withdrawn')) then
      return jsonb_build_object('status','invalid');
    end if;
  elsif op<>'admin_detail' or target is null then
    return jsonb_build_object('status','invalid');
  end if;

  with accounts as (
    select p.id,
      case when char_length(p.display_name) between 1 and 100 and p.display_name !~ '[[:cntrl:]@]'
        then p.display_name else '교사 계정' end as display_name,
      case when private.is_classroom_owner(p.id) then
        case when private.review_legacy_owner_is_approved(p.id) then 'active'
             when exists(select 1 from private.review_legacy_owner_approval l
               where l.user_id=p.id and l.revoked_at is not null) then 'revoked'
             else 'awaiting_review' end
        else coalesce(t.status,x.status,'awaiting_review') end as status,
      x.id as application_id, x.requested_at, x.decided_at, t.status_changed_at,
      (private.is_classroom_owner(p.id) or private.is_service_admin(p.id)) as protected,
      r.user_id is not null as has_role
    from public.profiles p
    left join private.approved_teachers t on t.user_id=p.id
    left join public.user_roles r on r.user_id=p.id and r.role='teacher'
    left join lateral (
      select app.id,app.status,app.requested_at,app.decided_at
      from private.teacher_applications app where app.applicant_id=p.id
      order by (app.status='pending') desc,app.requested_at desc,app.id desc limit 1
    ) x on true
    where (op='admin_detail' and p.id=target
      or op='admin_roster' and (cursor_id is null or p.id>cursor_id))
      and (x.id is not null or t.user_id is not null or r.user_id is not null or private.is_classroom_owner(p.id))
  ), page as (
    select id, display_name, status, application_id, requested_at, decided_at, status_changed_at,
      case when protected then array[]::text[]
           when status='pending' then array['approved','rejected']
           when status='active' then array['suspended','revoked']
           when status='suspended' and has_role then array['active','revoked']
           when status='suspended' then array['revoked']
           else array[]::text[] end as actions
    from accounts where (status_filter is null or status=status_filter)
      and (query_text is null or strpos(lower(display_name),lower(query_text))>0)
    order by id limit 21
  )
  select case when op='admin_roster' then
    jsonb_build_object('status','ok','items',coalesce((
      select jsonb_agg(jsonb_build_object('id',q.id,'displayName',q.display_name,'status',q.status) order by q.id)
      from (select * from page order by id limit 20) q
    ),'[]'::jsonb),'nextCursor',case when (select count(*) from page)>20 then
      (select id from page order by id offset 19 limit 1) end)
  else coalesce((
    select jsonb_build_object('status','ok','teacher',jsonb_build_object(
      'id',q.id,'displayName',q.display_name,'status',q.status,'applicationId',q.application_id,
      'requestedAt',q.requested_at,'decidedAt',q.decided_at,'statusChangedAt',q.status_changed_at,'actions',q.actions),
      'audit',coalesce((select jsonb_agg(jsonb_build_object('action',e.action,'at',e.created_at)
        order by e.created_at desc,e.id desc) from (
          select l.id,l.action,l.created_at from public.audit_logs l
          where l.actor_kind='admin' and l.result='success' and (
            (l.target_type='teacher' and l.target_id=q.id::text and l.action in (
              'teacher.status.active.suspended','teacher.status.active.revoked',
              'teacher.status.suspended.active','teacher.status.suspended.revoked'))
            or (l.target_type='teacher_application' and l.action in ('teacher.application.approved','teacher.application.rejected')
              and exists(select 1 from private.teacher_applications app
                where app.applicant_id=q.id and app.id::text=l.target_id)))
          order by l.created_at desc,l.id desc limit 50
        ) e),'[]'::jsonb)) from page q
  ),jsonb_build_object('status','unavailable')) end into result;
  return result;
end $$;

revoke all on function private.review_admin_teacher_directory(text,uuid,uuid,text)
  from public,anon,authenticated,service_role;

create or replace function private.review_teacher_bridge(a uuid,s uuid,op text,entity uuid,target uuid,value text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; id_new uuid; outcome text;
begin
  if private.review_confirmed_identity(a,s) is distinct from true then
    return jsonb_build_object('status','denied');
  end if;
  if op in ('applications','decide','teacher_status','admin_roster','admin_detail','admin_proof') then
    -- Serialize with identity invalidation, and verify proof again after lock.
    perform 1 from auth.users where id=a for update;
    if private.review_admin_verified(a,s) is distinct from true then
      return jsonb_build_object('status','denied');
    end if;
  end if;
  if op='admin_proof' then
    return jsonb_build_object('status','ok','expiresAtMs',(
      select floor(extract(epoch from expires_at)*1000)::bigint
      from private.review_admin_email_proofs where session_id=s and user_id=a
    ));
  elsif op in ('admin_roster','admin_detail') then
    return private.review_admin_teacher_directory(op,entity,target,value);
  elsif op='request' then
    id_new:=private.review_request_teacher(a,s);
    return jsonb_build_object('status','pending','id',id_new);
  elsif op='my_status' then
    if private.is_classroom_owner(a) then
      return jsonb_build_object('status','legacy_owner','teacherStatus',
        case when private.review_legacy_owner_is_approved(a) then 'active'
             when exists(select 1 from private.review_legacy_owner_approval where user_id=a and revoked_at is not null) then 'revoked'
             else 'awaiting_review' end);
    end if;
    select jsonb_build_object('status',x.status,'id',x.id,'teacherStatus',t.status)
      into result from private.teacher_applications x
      left join private.approved_teachers t on t.application_id=x.id and t.user_id=a
      where x.applicant_id=a order by x.requested_at desc,x.id desc limit 1;
    return coalesce(result,jsonb_build_object('status','none'));
  elsif op='applications' then
    -- Bounded first page, no emails or private Auth records in response.
    select jsonb_build_object('status','ok','items',coalesce(jsonb_agg(to_jsonb(q) order by q.requested_at,q.id),'[]'::jsonb))
      into result from (select x.id,x.applicant_id,p.display_name,x.requested_at
        from private.teacher_applications x join public.profiles p on p.id=x.applicant_id
        where x.status='pending' order by x.requested_at,x.id limit 100) q;
    return result;
  elsif op='decide' then
    outcome:=private.review_decide_teacher(a,s,entity,value);
  elsif op='teacher_status' then
    outcome:=private.review_change_teacher_status(a,s,target,value);
  elsif op='course_roster' then
    -- Owner-only current roster. Do not interpret invitation expiry as the
    -- expiry of accepted membership. Inactive targets remain manageable.
    if private.review_course_permission(entity,a,s,'invite') is distinct from true then
      return jsonb_build_object('status','denied');
    end if;
    if value is not null and (value !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or value='00000000-0000-0000-0000-000000000000') then
      return jsonb_build_object('status','invalid');
    end if;
    with candidates as (
      select i.id,i.invitee_id,
        case when char_length(btrim(p.display_name)) between 1 and 100 and p.display_name !~ '[[:cntrl:]@]'
          then p.display_name else '교사' end as display_name,
        i.status,i.created_at,i.expires_at,i.responded_at,
        coalesce(private.review_teacher_active(i.invitee_id),false) as eligible
      from private.classroom_teacher_invitations i join public.profiles p on p.id=i.invitee_id
      where i.workspace_id=entity and i.inviter_id=a
        and (i.status='accepted' or (i.status='pending' and i.expires_at>clock_timestamp()))
        and (value is null or i.id>value::uuid)
      order by i.id limit 51
    ), page as (select * from candidates order by id limit 50)
    select jsonb_build_object('status','ok',
      'items',coalesce(jsonb_agg(to_jsonb(page) order by page.id),'[]'::jsonb),
      'nextCursor',case when (select count(*) from candidates)>50
        then (select id from page order by id desc limit 1) else null end)
      into result from page;
    return result;
  elsif op='search_teachers' then
    -- Only an active owner with invite permission may discover eligible teachers.
    -- Literal prefix, bounded results, no email search or Auth records.
    if private.review_course_permission(entity,a,s,'invite') is distinct from true then
      return jsonb_build_object('status','denied');
    end if;
    if value is null or char_length(btrim(value)) not between 2 and 80 or value ~ '[[:cntrl:]@]' then
      return jsonb_build_object('status','invalid');
    end if;
    select jsonb_build_object('status','ok','items',coalesce(jsonb_agg(to_jsonb(q) order by q.display_name,q.id),'[]'::jsonb))
      into result from (
        select p.id,p.display_name from public.user_roles r join public.profiles p on p.id=r.user_id
        where r.role='teacher' and p.id<>a
          and char_length(p.display_name) between 1 and 100 and position('@' in p.display_name)=0
          and strpos(lower(p.display_name),lower(btrim(value)))=1
          and private.review_teacher_active(p.id)
          and not exists(select 1 from private.classroom_teacher_invitations i
            where i.workspace_id=entity and i.invitee_id=p.id
              and (i.status='accepted' or (i.status='pending' and i.expires_at>clock_timestamp())))
        order by p.display_name,p.id limit 20
      ) q;
    return result;
  elsif op='invite' then
    id_new:=private.review_invite_teacher(entity,a,s,target);
    return jsonb_build_object('status','ok','id',id_new);
  elsif op='respond' then
    outcome:=private.review_respond_invitation(entity,a,s,value);
  elsif op='end' then
    outcome:=private.review_end_invitation(entity,a,s);
  elsif op='inbox' then
    if not private.review_teacher_active(a) then return jsonb_build_object('status','denied'); end if;
    select jsonb_build_object('status','ok','items',coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc,q.id),'[]'::jsonb))
      into result from (select i.id,i.workspace_id,w.title,i.inviter_id,i.created_at,i.expires_at
        from private.classroom_teacher_invitations i join public.workspaces w on w.id=i.workspace_id
        where i.invitee_id=a and i.status='pending' and i.expires_at>clock_timestamp()
          and private.review_course_owner(w.id,i.inviter_id)
        order by i.created_at desc,i.id limit 100) q;
    return result;
  else
    return jsonb_build_object('status','unavailable');
  end if;
  return jsonb_build_object('status',outcome);
exception when raise_exception then
  -- Only known guard messages become public structured outcomes.
  if sqlerrm in ('Verified account required','Verified administrator required','Protected administrator') then
    return jsonb_build_object('status','denied');
  elsif sqlerrm in ('Application unavailable','Teacher unavailable','Invitation unavailable') then
    return jsonb_build_object('status','unavailable');
  elsif sqlerrm in ('Invalid decision','Invalid teacher status','Invalid invitation response') then
    return jsonb_build_object('status','invalid');
  elsif sqlerrm in ('Existing teacher approval requires admin review','Approval state changed','Application already decided',
      'Applicant email not verified','Revoked teacher requires new review policy','Teacher role missing') then
    return jsonb_build_object('status','conflict');
  else raise; end if;
end $$;
