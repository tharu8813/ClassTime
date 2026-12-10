begin;
do $$
begin
  if (select count(*) from supabase_migrations.schema_migrations) <> 55
     or (select count(*) from private.classroom_owner) <> 1
     or (select count(*) from auth.users) <> 3
     or (select count(*) from public.workspaces) <> 1
     or (select count(*) from public.enrollments where status='blocked') <> 1
     or (select count(*) from public.storage_objects) <> 2
     or exists(select 1 from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity)
     or exists(select 1 from pg_proc where pronamespace='api'::regnamespace
        and (has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE')))
     or has_table_privilege('service_role','private.classroom_owner','INSERT,UPDATE,DELETE,TRUNCATE')
     or not exists(select 1 from pg_trigger where tgname='classtime_on_auth_user_created' and tgenabled <> 'D')
  then raise exception 'Unexpected synthetic data or restored security metadata'; end if;
end $$;
create temporary table backup_fixture on commit drop as
select o.owner_id as teacher, e.student_id as student, e.id as enrollment_id,
  w.id as workspace_id,
  (select id from auth.users where id not in (o.owner_id,e.student_id)) as other_teacher,
  (select so.request_id from public.storage_objects so where so.object_key like 'published/%/student/%') as student_request,
  (select so.request_id from public.storage_objects so where so.object_key like 'published/%/private/%') as private_request
from private.classroom_owner o cross join public.enrollments e cross join public.workspaces w;
grant select on backup_fixture to service_role;
set local role service_role;
do $$
declare f backup_fixture%rowtype; n integer;
begin
  select * into strict f from backup_fixture;
  if f.other_teacher is null or f.student_request is null or f.private_request is null
     or api.classroom_owner_matches(f.teacher) is distinct from true
     or api.classroom_owner_matches(f.other_teacher) is distinct from false
     or api.classroom_owner_matches(f.student) is distinct from false then
    raise exception 'Restored owner mismatch';
  end if;
  begin
    perform * from api.create_workspace(f.other_teacher,'Denied restore fixture');
    raise exception 'Restored other teacher created workspace';
  exception when raise_exception then
    if sqlerrm <> 'Teacher role required' then raise; end if;
  end;
  select count(*) into n from api.get_storage_object_for_actor(f.student,f.student_request,false);
  if n <> 0 then raise exception 'Restored blocked student read manifest'; end if;
  select count(*) into n from api.get_storage_object_for_actor(f.teacher,f.private_request,false);
  if n <> 1 then raise exception 'Restored owner lost private manifest'; end if;
  perform * from api.update_enrollment_status(f.teacher,f.workspace_id,f.enrollment_id,'active');
  select count(*) into n from api.get_student_lesson(f.student,f.enrollment_id);
  if n <> 1 then raise exception 'Restored approved student lost lesson'; end if;
  select count(*) into n from api.get_storage_object_for_actor(f.student,f.student_request,false);
  if n <> 1 then raise exception 'Restored approved student lost manifest'; end if;
  select count(*) into n from api.get_storage_object_for_actor(f.student,f.private_request,false);
  if n <> 0 then raise exception 'Restored student read private manifest'; end if;
end $$;
reset role;
rollback;
