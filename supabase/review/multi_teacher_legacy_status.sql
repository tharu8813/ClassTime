-- REVIEW ONLY: apply after explicit legacy owner bootstrap schema.
-- Retain the existing function identity and ACL; never expose the decision reference.
create or replace function private.review_teacher_bridge(a uuid,s uuid,op text,entity uuid,target uuid,value text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; id_new uuid; outcome text;
begin
  if private.review_confirmed_identity(a,s) is distinct from true then
    return jsonb_build_object('status','denied');
  end if;
  if op in ('applications','decide','teacher_status') then
    -- Serialize with identity invalidation, and verify proof again after lock.
    perform 1 from auth.users where id=a for update;
    if private.review_admin_verified(a,s) is distinct from true then
      return jsonb_build_object('status','denied');
    end if;
  end if;
  if op='request' then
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
    if value is not null and (value !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}    -- Only an active owner with invite permission may discover eligible teachers.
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
