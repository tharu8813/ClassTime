-- Executed in the same rollback transaction as the schema candidate.
create temporary table multi_teacher_fixture(owner_id uuid, applicant uuid, legacy_teacher uuid, workspace_id uuid, application_id uuid) on commit drop;
do $$
declare o uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); l uuid:=gen_random_uuid();
  w uuid; req uuid; relation text; r record;
begin
  if (select count(*) from supabase_migrations.schema_migrations)<>55
     or exists(select 1 from auth.users) or exists(select 1 from private.classroom_owner)
     or exists(select 1 from public.workspaces) then raise exception 'Not clean post-replay database'; end if;
  foreach relation in array array['private.teacher_applications','private.approved_teachers','private.classroom_teacher_invitations'] loop
    if not (select relrowsecurity from pg_class where oid=relation::regclass)
       or has_table_privilege('anon',relation,'SELECT,INSERT,UPDATE,DELETE')
       or has_table_privilege('authenticated',relation,'SELECT,INSERT,UPDATE,DELETE')
       or has_table_privilege('service_role',relation,'INSERT,UPDATE,DELETE,TRUNCATE')
       or not has_table_privilege('service_role',relation,'SELECT')
    then raise exception 'Candidate table privilege mismatch: %',relation; end if;
  end loop;
  if has_function_privilege('anon','private.has_reviewed_teacher_approval(uuid)','EXECUTE')
     or has_function_privilege('authenticated','private.has_reviewed_teacher_approval(uuid)','EXECUTE')
     or not has_function_privilege('service_role','private.has_reviewed_teacher_approval(uuid)','EXECUTE')
  then raise exception 'Candidate function privilege mismatch'; end if;
  insert into auth.users(id) values(o),(a),(l);
  insert into public.user_roles(user_id,role) values(o,'teacher'),(o,'admin'),(l,'teacher');
  insert into private.classroom_owner(owner_id) values(o);
  select * into r from api.create_workspace(o,'Multi-teacher synthetic fixture');
  w:=r.id;
  insert into private.teacher_applications(applicant_id) values(a) returning id into req;
  begin
    insert into private.teacher_applications(applicant_id) values(a);
    raise exception 'Duplicate pending application allowed';
  exception when unique_violation then null; end;
  begin
    insert into private.teacher_applications(applicant_id,status,decided_by,decided_at) values(l,'approved',l,now());
    raise exception 'Self approval allowed by schema';
  exception when check_violation then null; end;
  begin
    insert into private.approved_teachers(user_id,application_id,status,status_changed_by) values(l,req,'active',o);
    raise exception 'Wrong applicant linked to approval';
  exception when foreign_key_violation then null; end;
  -- Deliberately inconsistent synthetic record: a pending application must not qualify.
  insert into private.approved_teachers(user_id,application_id,status,status_changed_by) values(a,req,'active',o);
  insert into public.user_roles(user_id,role) values(a,'teacher');
  if private.has_reviewed_teacher_approval(a) or private.has_reviewed_teacher_approval(l)
     or private.has_reviewed_teacher_approval(null) then raise exception 'Legacy role or pending application qualified'; end if;
  update private.teacher_applications set status='approved',decided_by=o,decided_at=now() where id=req;
  delete from public.user_roles where user_id=a and role='teacher';
  if private.has_reviewed_teacher_approval(a) then raise exception 'Approval alone qualified'; end if;
  insert into public.user_roles(user_id,role) values(a,'teacher');
  if not private.has_reviewed_teacher_approval(a) then raise exception 'Reviewed active approval missing'; end if;
  update private.approved_teachers set status='suspended' where user_id=a;
  if private.has_reviewed_teacher_approval(a) then raise exception 'Suspended teacher qualified'; end if;
  update private.approved_teachers set status='revoked' where user_id=a;
  if private.has_reviewed_teacher_approval(a) then raise exception 'Revoked teacher qualified'; end if;
  update private.approved_teachers set status='active' where user_id=a;
  insert into private.classroom_teacher_invitations(workspace_id,inviter_id,invitee_id,expires_at)
    values(w,o,a,now()+interval '1 day');
  begin
    insert into private.classroom_teacher_invitations(workspace_id,inviter_id,invitee_id,expires_at) values(w,o,a,now()+interval '1 day');
    raise exception 'Duplicate open invitation allowed';
  exception when unique_violation then null; end;
  begin
    insert into private.classroom_teacher_invitations(workspace_id,inviter_id,invitee_id,expires_at) values(w,o,o,now()+interval '1 day');
    raise exception 'Self invitation allowed';
  exception when check_violation then null; end;
  begin
    insert into private.classroom_teacher_invitations(workspace_id,inviter_id,invitee_id,status,expires_at,responded_at)
      values(w,o,l,'accepted',now()+interval '1 day',now()+interval '2 days');
    raise exception 'Expired acceptance allowed';
  exception when check_violation then null; end;
  update private.classroom_teacher_invitations set status='accepted',responded_at=now() where workspace_id=w and invitee_id=a;
  if exists(select 1 from public.workspace_shares where workspace_id=w) then raise exception 'Candidate unexpectedly granted share'; end if;
  insert into multi_teacher_fixture values(o,a,l,w,req);
end $$;
grant select on multi_teacher_fixture to service_role;
set local role service_role;
do $$
declare f multi_teacher_fixture%rowtype;
begin
  select * into strict f from multi_teacher_fixture;
  if not private.has_reviewed_teacher_approval(f.applicant)
     or private.has_reviewed_teacher_approval(f.legacy_teacher)
     or private.is_classroom_owner(f.applicant)
     or private.can_read_workspace(f.workspace_id,f.applicant)
     or private.can_edit_workspace(f.workspace_id,f.applicant)
     or private.can_grade_workspace(f.workspace_id,f.applicant)
     or not private.can_edit_workspace(f.workspace_id,f.owner_id)
  then raise exception 'Candidate altered existing singleton enforcement'; end if;
  begin
    perform * from api.create_workspace(f.applicant,'Must remain denied before cutover');
    raise exception 'New candidate activated teacher prematurely';
  exception when raise_exception then
    if sqlerrm<>'Teacher role required' then raise; end if;
  end;
end $$;
reset role;
select 'PASS: multi-teacher candidate constraints and fail-closed singleton preservation' as result;
