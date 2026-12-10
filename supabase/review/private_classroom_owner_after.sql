-- Verify no configuration means no staff access, then configure a synthetic owner.
set local role service_role;
do $$
declare f private_approval_fixture%rowtype; x private_owner_fixture%rowtype; n integer;
begin
  select * into strict f from private_approval_fixture;
  select * into strict x from private_owner_fixture;
  if api.classroom_owner_matches(f.teacher) is distinct from false
     or api.classroom_owner_matches(null) is distinct from false
     or private.is_classroom_owner(f.teacher) or private.can_edit_workspace(f.workspace,f.teacher)
     or private.is_service_admin(f.teacher) then raise exception 'Missing config allowed staff'; end if;
  select count(*) into n from api.get_storage_object_for_actor(f.legacy_student,x.manifest_request,false);
  if n <> 1 then raise exception 'Missing owner config broke student read'; end if;
  if has_table_privilege('service_role','private.classroom_owner','INSERT')
     or has_table_privilege('service_role','private.classroom_owner','UPDATE')
     or has_table_privilege('service_role','private.classroom_owner','DELETE')
     or has_table_privilege('service_role','private.classroom_owner','TRUNCATE')
     or has_table_privilege('authenticated','private.classroom_owner','SELECT')
     or has_table_privilege('anon','private.classroom_owner','SELECT')
     or has_function_privilege('authenticated','private.is_classroom_owner(uuid)','EXECUTE')
     or has_function_privilege('anon','private.is_classroom_owner(uuid)','EXECUTE')
     or has_function_privilege('authenticated','api.classroom_owner_matches(uuid)','EXECUTE')
     or has_function_privilege('anon','api.classroom_owner_matches(uuid)','EXECUTE')
     or not has_function_privilege('service_role','api.classroom_owner_matches(uuid)','EXECUTE') then
    raise exception 'Owner configuration ACL too broad';
  end if;
end $$;
reset role;
insert into private.classroom_owner(owner_id) select teacher from private_approval_fixture;
do $$
begin
  begin
    insert into private.classroom_owner(owner_id) select other_teacher from private_owner_fixture;
    raise exception 'Second owner accepted';
  exception when unique_violation then null;
  end;
end $$;
set local role service_role;
do $$
declare f private_approval_fixture%rowtype; x private_owner_fixture%rowtype; n integer; res jsonb;
begin
  select * into strict f from private_approval_fixture;
  select * into strict x from private_owner_fixture;
  if api.classroom_owner_matches(f.teacher) is distinct from true
     or api.classroom_owner_matches(x.other_teacher) is distinct from false
     or api.classroom_owner_matches(f.fresh_student) is distinct from false
     or not private.is_classroom_owner(f.teacher)
     or not private.can_read_workspace(f.workspace,f.teacher)
     or not private.can_edit_workspace(f.workspace,f.teacher)
     or not private.can_grade_workspace(f.workspace,f.teacher)
     or not private.is_workspace_owner(f.workspace,f.teacher)
     or not private.can_view_workspace_enrollments(f.workspace,f.teacher)
     or not private.is_service_admin(f.teacher) then raise exception 'Configured owner lost existing permissions'; end if;
  if private.can_read_workspace(f.workspace,x.other_teacher)
     or private.can_read_workspace(x.other_workspace,x.other_teacher)
     or private.can_edit_workspace(x.other_workspace,x.other_teacher)
     or private.can_grade_workspace(x.other_workspace,x.other_teacher)
     or private.is_workspace_owner(x.other_workspace,x.other_teacher)
     or private.can_view_workspace_enrollments(x.other_workspace,x.other_teacher)
     or private.is_service_admin(x.other_teacher)
     or private.can_read_workspace(x.other_workspace,f.teacher)
     or private.is_classroom_owner(f.fresh_student) then raise exception 'Owner boundary or original ownership bypass'; end if;
  begin
    perform * from api.create_workspace(x.other_teacher,'Denied');
    raise exception 'Other teacher created workspace';
  exception when raise_exception then
    if sqlerrm <> 'Teacher role required' then raise; end if;
  end;
  select count(*) into n from api.list_workspaces(f.teacher);
  if n <> 1 then raise exception 'Owner workspace listing unexpected'; end if;
  select count(*) into n from api.get_storage_object_for_actor(x.other_teacher,x.manifest_request,false);
  if n <> 0 then raise exception 'Legacy clone share leaked manifest'; end if;
  select count(*) into n from api.get_storage_object_for_actor(f.teacher,x.private_request,false);
  if n <> 1 then raise exception 'Owner private material denied'; end if;
  select count(*) into n from api.get_storage_object_for_actor(f.legacy_student,x.manifest_request,false);
  if n <> 1 then raise exception 'Approved student manifest denied'; end if;
  select count(*) into n from api.get_storage_object_for_actor(f.legacy_student,x.private_request,false);
  if n <> 0 then raise exception 'Student read private material'; end if;
  res := api.join_publication(f.fresh_student,f.digest);
  if res->'enrollment'->>'status' is distinct from 'pending' then raise exception 'Approval regression'; end if;
  select count(*) into n from api.get_storage_object_for_actor(f.fresh_student,x.manifest_request,false);
  if n <> 0 then raise exception 'Pending student read manifest'; end if;
  if not exists(select 1 from public.user_roles where user_id=x.other_teacher and role='teacher')
     or not exists(select 1 from public.workspaces where id=x.other_workspace)
     or not exists(select 1 from public.workspace_shares where workspace_id=f.workspace and grantee_user_id=x.other_teacher and revoked_at is null) then
    raise exception 'Legacy records were removed';
  end if;
end $$;
-- The existing announcement RPC uses the restricted edit/grade helpers for
-- staff and a separate enrollment path for approved students.
do $$
declare f private_approval_fixture%rowtype; x private_owner_fixture%rowtype;
  n integer; announcement uuid; res jsonb;
begin
  select * into strict f from private_approval_fixture;
  select * into strict x from private_owner_fixture;
  select a.id into strict announcement from api.create_announcement(f.teacher,f.workspace,'Approval review notice','Synthetic announcement for permission regression') a;
  select count(*) into n from api.list_announcements(f.teacher,f.workspace);
  if n <> 1 then raise exception 'Owner announcement access denied'; end if;
  select count(*) into n from api.list_announcements(f.legacy_student,f.workspace);
  if n <> 1 then raise exception 'Approved student announcement access denied'; end if;
  begin
    perform * from api.list_announcements(x.other_teacher,f.workspace);
    raise exception 'Legacy staff announcement read accepted';
  exception when raise_exception then
    if sqlerrm <> 'Workspace unavailable' then raise; end if;
  end;
  begin
    perform * from api.list_announcements(f.fresh_student,f.workspace);
    raise exception 'Pending student announcement read accepted';
  exception when raise_exception then
    if sqlerrm <> 'Workspace unavailable' then raise; end if;
  end;
  begin
    perform * from api.create_announcement(x.other_teacher,f.workspace,'Denied','Denied');
    raise exception 'Legacy staff announcement write accepted';
  exception when raise_exception then
    if sqlerrm <> 'Authorized workspace editor required' then raise; end if;
  end;
  perform * from api.withdraw_announcement(f.teacher,f.workspace,announcement);
  select count(*) into n from api.list_announcements(f.legacy_student,f.workspace);
  if n <> 0 then raise exception 'Withdrawn announcement leaked to student'; end if;
  select count(*) into n from api.list_announcements(f.teacher,f.workspace);
  if n <> 1 then raise exception 'Withdrawn announcement staff history lost'; end if;
  if has_function_privilege('authenticated','api.list_announcements(uuid,uuid,integer,timestamptz,uuid)','EXECUTE')
     or has_function_privilege('anon','api.list_announcements(uuid,uuid,integer,timestamptz,uuid)','EXECUTE') then
    raise exception 'Direct announcement RPC grant';
  end if;
end $$;
reset role;
select 'private classroom owner candidate regression passed' as result;
