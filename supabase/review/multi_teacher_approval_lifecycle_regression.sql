-- New isolated transaction, after foundation regression was rolled back.
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); s uuid:=gen_random_uuid();
  sa uuid:=gen_random_uuid(); sb uuid:=gen_random_uuid(); sc uuid:=gen_random_uuid(); ss uuid:=gen_random_uuid();
  other_session uuid:=gen_random_uuid(); req uuid; rejected uuid; n integer; w uuid; r record; f regprocedure; outcome text;
begin
  foreach f in array array['private.review_confirmed_identity(uuid,uuid)'::regprocedure,
    'private.review_admin_verified(uuid,uuid)'::regprocedure,'private.review_request_teacher(uuid,uuid)'::regprocedure,
    'private.review_decide_teacher(uuid,uuid,uuid,text)'::regprocedure,'private.review_change_teacher_status(uuid,uuid,uuid,text)'::regprocedure] loop
    if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute')
      or has_function_privilege('service_role',f,'execute') then raise exception 'Review function exposed'; end if;
  end loop;
  if has_table_privilege('service_role','private.review_admin_email_proofs','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('authenticated','private.review_admin_email_proofs','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('anon','private.review_admin_email_proofs','SELECT,INSERT,UPDATE,DELETE') then
    raise exception 'Review proof table exposed'; end if;
  insert into auth.users(id,email,email_confirmed_at) values
    (a,'admin@example.invalid',now()),(b,'teacher@example.invalid',now()),
    (c,'unconfirmed@example.invalid',null),(s,'other@example.invalid',now());
  insert into auth.sessions(id,user_id,created_at,updated_at) values(sa,a,now(),now()),(sb,b,now(),now()),
    (sc,c,now(),now()),(ss,s,now(),now()),(other_session,a,now(),now());
  insert into public.user_roles(user_id,role) values(a,'admin'),(a,'teacher'),(s,'admin');
  insert into private.classroom_owner(owner_id) values(a);
  begin perform private.review_request_teacher(c,sc); raise exception 'Unconfirmed teacher request allowed';
    exception when raise_exception then if sqlerrm<>'Verified account required' then raise; end if; end;
  req:=private.review_request_teacher(b,sb);
  if private.review_request_teacher(b,sb)<>req then raise exception 'Duplicate request not idempotent'; end if;
  if exists(select 1 from public.user_roles where user_id=b and role='teacher') then raise exception 'Request granted teacher role'; end if;
  begin perform private.review_decide_teacher(a,sa,req,'approved'); raise exception 'No email proof accepted';
    exception when raise_exception then if sqlerrm<>'Verified administrator required' then raise; end if; end;
  insert into private.review_admin_email_proofs values(sa,a,sha256(convert_to('admin@example.invalid','UTF8')),now(),now()+interval '15 minutes');
  insert into private.review_admin_email_proofs values(ss,s,sha256(convert_to('other@example.invalid','UTF8')),now(),now()+interval '15 minutes');
  begin perform private.review_decide_teacher(s,ss,req,'approved'); raise exception 'Non-singleton admin approved';
    exception when raise_exception then if sqlerrm<>'Verified administrator required' then raise; end if; end;
  begin perform private.review_decide_teacher(a,other_session,req,'approved'); raise exception 'Different session proof accepted';
    exception when raise_exception then if sqlerrm<>'Verified administrator required' then raise; end if; end;
  update private.review_admin_email_proofs set verified_at=now()-interval '20 minutes',expires_at=now()-interval '1 minute' where session_id=sa;
  if private.review_admin_verified(a,sa) then raise exception 'Expired proof accepted'; end if;
  update private.review_admin_email_proofs set verified_at=now(),expires_at=now()+interval '15 minutes' where session_id=sa;
  update auth.users set email='changed@example.invalid' where id=a;
  if private.review_admin_verified(a,sa) then raise exception 'Changed email proof accepted'; end if;
  update auth.users set email='admin@example.invalid' where id=a;
  update auth.users set email_confirmed_at=null where id=b;
  begin perform private.review_decide_teacher(a,sa,req,'approved'); raise exception 'Unconfirmed applicant approved';
    exception when raise_exception then if sqlerrm<>'Applicant email not verified' then raise; end if; end;
  update auth.users set email_confirmed_at=now() where id=b;
  -- STABLE predicates see the snapshot at the start of their calling SQL command.
  -- Execute mutations separately, then verify the new state in a fresh command.
  outcome:=private.review_decide_teacher(a,sa,req,'approved');
  if outcome is distinct from 'approved' then raise exception 'Teacher approval return mismatch'; end if;
  if private.has_reviewed_teacher_approval(b) is distinct from true then
    raise exception 'Teacher approval persisted state mismatch: application=%, approval=%, role=%',
      (select status from private.teacher_applications where id=req),
      (select status from private.approved_teachers where user_id=b),
      exists(select 1 from public.user_roles where user_id=b and role='teacher'); end if;
  if private.review_decide_teacher(a,sa,req,'approved')<>'approved' then raise exception 'Approval retry failed'; end if;
  select count(*) into n from public.audit_logs where action='teacher.application.approved' and target_id=req::text;
  if n<>1 then raise exception 'Approval retry duplicated audit'; end if;
  begin perform private.review_decide_teacher(a,sa,req,'rejected'); raise exception 'Approval overwritten';
    exception when raise_exception then if sqlerrm<>'Application already decided' then raise; end if; end;
  rejected:=private.review_request_teacher(s,ss);
  outcome:=private.review_decide_teacher(a,sa,rejected,'rejected');
  if outcome is distinct from 'rejected' or private.has_reviewed_teacher_approval(s)
    or (select status from private.teacher_applications where id=rejected) is distinct from 'rejected'
    then raise exception 'Rejected application state mismatch'; end if;
  if (select count(*) from public.audit_logs where action='teacher.application.rejected' and target_id=rejected::text and actor_user_id=a and actor_kind='admin' and details='{}'::jsonb)<>1 then
    raise exception 'Rejection audit missing'; end if;
  select * into r from api.create_workspace(a,'Approval lifecycle fixture');
  w:=r.id;
  insert into private.classroom_teacher_invitations(workspace_id,inviter_id,invitee_id,expires_at) values(w,a,b,now()+interval '1 day');
  outcome:=private.review_change_teacher_status(a,sa,b,'suspended');
  if outcome is distinct from 'suspended' or private.has_reviewed_teacher_approval(b)
    or (select status from private.approved_teachers where user_id=b) is distinct from 'suspended'
    or exists(select 1 from private.classroom_teacher_invitations where workspace_id=w and status='pending')
    then raise exception 'Suspension did not close access'; end if;
  begin perform private.review_decide_teacher(a,sa,req,'approved'); raise exception 'Old approval replay bypassed suspension';
    exception when raise_exception then if sqlerrm<>'Approval state changed' then raise; end if; end;
  outcome:=private.review_change_teacher_status(a,sa,b,'active');
  if outcome is distinct from 'active' or private.has_reviewed_teacher_approval(b) is distinct from true
    then raise exception 'Reactivation failed'; end if;
  outcome:=private.review_change_teacher_status(a,sa,b,'revoked');
  if outcome is distinct from 'revoked' or private.has_reviewed_teacher_approval(b)
    or (select status from private.approved_teachers where user_id=b) is distinct from 'revoked'
    or exists(select 1 from public.user_roles where user_id=b and role='teacher')
    or not exists(select 1 from public.user_roles where user_id=b and role='student')
    then raise exception 'Revocation lost role isolation'; end if;
  begin perform private.review_change_teacher_status(a,sa,b,'active'); raise exception 'Revoked role restored';
    exception when raise_exception then if sqlerrm<>'Revoked teacher requires new review policy' then raise; end if; end;
  begin perform private.review_change_teacher_status(a,sa,a,'revoked'); raise exception 'Owner revoked';
    exception when raise_exception then if sqlerrm<>'Protected administrator' then raise; end if; end;
  if (select count(*) from public.audit_logs where target_id=b::text and actor_user_id=a and actor_kind='admin'
      and action in ('teacher.status.active.suspended','teacher.status.suspended.active','teacher.status.active.revoked') and details='{}'::jsonb)<>3 then
    raise exception 'Teacher state transition audit missing'; end if;
  -- Existing privacy allowlist remains enforced. An invalid audit must roll back the surrounding change.
  begin
    update private.approved_teachers set status='active' where user_id=b;
    insert into public.audit_logs(actor_user_id,actor_kind,action,target_type,target_id,result,details)
      values(a,'admin','teacher.status.invalid','teacher',b::text,'success',jsonb_build_object('decision','invalid'));
    raise exception 'Forbidden audit details accepted';
  exception when raise_exception then if sqlerrm<>'Audit metadata key not allowed' then raise; end if; end;
  if (select status from private.approved_teachers where user_id=b)<>'revoked' then raise exception 'State write survived invalid audit'; end if;
  delete from auth.sessions where id=sa;
  if private.review_admin_verified(a,sa) or exists(select 1 from private.review_admin_email_proofs where session_id=sa)
    then raise exception 'Revoked session proof survived'; end if;
  if private.is_classroom_owner(b) or private.can_read_workspace(w,b) then raise exception 'Review activated real course access'; end if;
end $$;
select 'PASS: review-only teacher lifecycle, admin proof binding and audit idempotency' as result;
