-- Review-only third transaction; actual workspace RPCs remain unchanged.
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); d uuid:=gen_random_uuid();
  sa uuid:=gen_random_uuid(); sb uuid:=gen_random_uuid(); sc uuid:=gen_random_uuid(); sd uuid:=gen_random_uuid();
  req uuid; w uuid; w2 uuid; bill uuid; bill2 uuid; inv uuid; fresh uuid; expired uuid; outcome text; permission_name text; f regprocedure;
begin
  foreach f in array array['private.review_teacher_active(uuid)'::regprocedure,
    'private.review_course_owner(uuid,uuid)'::regprocedure,'private.review_course_permission(uuid,uuid,uuid,text)'::regprocedure,
    'private.review_invite_teacher(uuid,uuid,uuid,uuid)'::regprocedure,'private.review_respond_invitation(uuid,uuid,uuid,text)'::regprocedure,
    'private.review_end_invitation(uuid,uuid,uuid)'::regprocedure] loop
    if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute')
      or has_function_privilege('service_role',f,'execute') then raise exception 'Candidate routine exposed'; end if;
  end loop;
  insert into auth.users(id,email,email_confirmed_at) values
    (a,'admin@example.invalid',now()),(b,'owner@example.invalid',now()),(c,'co@example.invalid',now()),(d,'legacy@example.invalid',now());
  insert into auth.sessions(id,user_id,created_at,updated_at) values(sa,a,now(),now()),(sb,b,now(),now()),(sc,c,now(),now()),(sd,d,now(),now());
  insert into public.user_roles(user_id,role) values(a,'admin'),(d,'teacher');
  insert into private.classroom_owner(owner_id) values(a);
  insert into private.review_admin_email_proofs values(sa,a,sha256(convert_to('admin@example.invalid','UTF8')),now(),now()+interval '15 minutes');
  req:=private.review_request_teacher(b,sb);
  outcome:=private.review_decide_teacher(a,sa,req,'approved');
  if outcome is distinct from 'approved' then raise exception 'Owner fixture approval failed'; end if;
  req:=private.review_request_teacher(c,sc);
  outcome:=private.review_decide_teacher(a,sa,req,'approved');
  if outcome is distinct from 'approved' then raise exception 'Collaborator fixture approval failed'; end if;
  -- Seed only synthetic personal workspaces; do NOT relax the singleton create RPC.
  insert into public.billing_accounts(scope,owner_user_id) values('individual',b) returning id into bill;
  insert into public.billing_accounts(scope,owner_user_id) values('individual',c) returning id into bill2;
  insert into public.workspaces(billing_account_id,created_by,title) values(bill,b,'Owner course') returning id into w;
  insert into public.workspaces(billing_account_id,created_by,title) values(bill2,c,'Separate course') returning id into w2;
  if not private.review_course_permission(w,b,sb,'invite') or not private.review_course_permission(w2,c,sc,'delete')
     or private.review_course_permission(w,c,sc,'read') or private.review_course_permission(w,a,sa,'read')
     or private.review_course_permission(w,d,sd,'read') or private.review_course_permission(w,b,sc,'read')
     or private.review_course_permission(w,b,sb,'unknown')
     then raise exception 'Initial scope mismatch'; end if;
  insert into public.workspace_shares(workspace_id,grantee_user_id,granted_by,permission) values(w,c,b,'clone');
  if private.review_course_permission(w,c,sc,'read') then raise exception 'Legacy share auto-activated'; end if;
  begin perform private.review_invite_teacher(w,c,sc,d); raise exception 'Unrelated teacher invited';
    exception when raise_exception then if sqlerrm<>'Invitation unavailable' then raise; end if; end;
  begin perform private.review_invite_teacher(w,b,sb,d); raise exception 'Unapproved teacher invited';
    exception when raise_exception then if sqlerrm<>'Invitation unavailable' then raise; end if; end;
  inv:=private.review_invite_teacher(w,b,sb,c);
  fresh:=private.review_invite_teacher(w,b,sb,c);
  if inv is distinct from fresh or private.review_course_permission(w,c,sc,'read') then raise exception 'Pending or duplicate invitation mismatch'; end if;
  begin perform private.review_respond_invitation(inv,d,sd,'accepted'); raise exception 'Wrong invitee accepted';
    exception when raise_exception then if sqlerrm<>'Invitation unavailable' then raise; end if; end;
  begin perform private.review_respond_invitation(inv,c,sb,'accepted'); raise exception 'Wrong session accepted';
    exception when raise_exception then if sqlerrm<>'Invitation unavailable' then raise; end if; end;
  outcome:=private.review_respond_invitation(inv,c,sc,'accepted');
  if outcome is distinct from 'accepted' then raise exception 'Acceptance failed'; end if;
  foreach permission_name in array array['read','edit','publish','enrollments','grade','announcements'] loop
    if not private.review_course_permission(w,c,sc,permission_name) then raise exception 'Missing collaboration permission: %',permission_name; end if;
  end loop;
  if private.review_course_permission(w,c,sc,'invite') or private.review_course_permission(w,c,sc,'delete')
    or private.review_course_permission(w2,b,sb,'read') or private.can_read_workspace(w,c)
    or exists(select 1 from public.workspace_shares where workspace_id=w and permission in ('edit','grade'))
    then raise exception 'Scope leaked or active guard changed'; end if;
  outcome:=private.review_respond_invitation(inv,c,sc,'accepted');
  if outcome is distinct from 'accepted' or (select count(*) from public.audit_logs l where l.target_id=inv::text and l.action='classroom.teacher.accepted')<>1
    then raise exception 'Acceptance retry duplicated event'; end if;
  begin perform private.review_end_invitation(inv,c,sc); raise exception 'Collaborator revoked invitation';
    exception when raise_exception then if sqlerrm<>'Invitation unavailable' then raise; end if; end;
  outcome:=private.review_end_invitation(inv,b,sb);
  if outcome is distinct from 'revoked' or private.review_course_permission(w,c,sc,'read') then raise exception 'Revoked membership survived'; end if;
  begin perform private.review_respond_invitation(inv,c,sc,'accepted'); raise exception 'Revoked invitation reused';
    exception when raise_exception then if sqlerrm<>'Invitation unavailable' then raise; end if; end;
  insert into private.classroom_teacher_invitations(workspace_id,inviter_id,invitee_id,created_at,expires_at)
    values(w,b,c,now()-interval '2 days',now()-interval '1 day') returning id into expired;
  outcome:=private.review_respond_invitation(expired,c,sc,'accepted');
  if outcome is distinct from 'expired' or private.review_course_permission(w,c,sc,'read') then raise exception 'Expired invitation qualified'; end if;
  fresh:=private.review_invite_teacher(w,b,sb,c);
  if fresh=inv or fresh=expired then raise exception 'New invitation reused ID'; end if;
  outcome:=private.review_respond_invitation(fresh,c,sc,'declined');
  if outcome is distinct from 'declined' or private.review_course_permission(w,c,sc,'read') then raise exception 'Declined invitation qualified'; end if;
  fresh:=private.review_invite_teacher(w,b,sb,c);
  outcome:=private.review_respond_invitation(fresh,c,sc,'accepted');
  if outcome is distinct from 'accepted' then raise exception 'Reinvite acceptance failed'; end if;
  outcome:=private.review_change_teacher_status(a,sa,c,'suspended');
  if outcome is distinct from 'suspended' or private.review_course_permission(w,c,sc,'read')
    or (select status from private.classroom_teacher_invitations where id=fresh) is distinct from 'revoked'
    then raise exception 'Suspended collaborator retained access'; end if;
  outcome:=private.review_change_teacher_status(a,sa,c,'active');
  if outcome is distinct from 'active' or private.review_course_permission(w,c,sc,'read') then raise exception 'Reactivation restored old invitation'; end if;
  fresh:=private.review_invite_teacher(w,b,sb,c);
  outcome:=private.review_respond_invitation(fresh,c,sc,'accepted');
  if outcome is distinct from 'accepted' then raise exception 'Final acceptance failed'; end if;
  delete from auth.sessions where id=sc;
  if private.review_course_permission(w,c,sc,'read') then raise exception 'Revoked session retained permission'; end if;
  update public.workspaces set deleted_at=now() where id=w;
  if private.review_course_permission(w,b,sb,'read') then raise exception 'Deleted course accessible'; end if;
end $$;
select 'PASS: review-only course invitation lifecycle and isolated collaboration permission matrix' as result;
