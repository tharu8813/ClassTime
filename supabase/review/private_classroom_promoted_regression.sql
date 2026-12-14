-- Test the actual CLI-applied migration in a disposable database only.
-- The earlier review transaction separately exercises legacy data preservation.
begin;
do $$
begin
  if to_regclass('private.classroom_owner') is null then
    raise exception 'Promoted owner table missing';
  end if;
  if exists(select 1 from private.classroom_owner) then
    raise exception 'Migration must not seed a real or fixture owner';
  end if;
  if not exists(select 1 from pg_class where oid='private.classroom_owner'::regclass and relrowsecurity) then
    raise exception 'Owner RLS disabled';
  end if;
  if not exists(select 1 from pg_constraint where conrelid='public.publications'::regclass
      and conname='publications_teacher_approval_required' and convalidated) then
    raise exception 'Approval constraint missing or invalid';
  end if;
  if (select column_default from information_schema.columns where table_schema='public'
      and table_name='publications' and column_name='approval_required') is distinct from 'true' then
    raise exception 'Approval default is not true';
  end if;
  if exists(select 1 from pg_proc where pronamespace='api'::regnamespace
    and (has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE'))) then
    raise exception 'Direct API privilege regression';
  end if;
  if exists(select 1 from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity) then
    raise exception 'Public RLS regression';
  end if;
  if has_table_privilege('service_role','private.classroom_owner','INSERT,UPDATE,DELETE,TRUNCATE')
     or has_table_privilege('anon','private.classroom_owner','SELECT')
     or has_table_privilege('authenticated','private.classroom_owner','SELECT') then
    raise exception 'Owner configuration exposed';
  end if;
end $$;

create temporary table promoted_fixture(teacher uuid, other_teacher uuid, student uuid) on commit drop;
do $$
declare t uuid; o uuid; s uuid;
begin
  insert into auth.users(id) values(gen_random_uuid()) returning id into t;
  insert into auth.users(id) values(gen_random_uuid()) returning id into o;
  insert into auth.users(id) values(gen_random_uuid()) returning id into s;
  insert into public.user_roles(user_id,role) values(t,'teacher'),(o,'teacher'),(t,'admin'),(o,'admin');
  insert into promoted_fixture values(t,o,s);
end $$;
grant select on promoted_fixture to service_role;
set local role service_role;
do $$
declare f promoted_fixture%rowtype;
begin
  select * into strict f from promoted_fixture;
  if api.classroom_owner_matches(f.teacher) is distinct from false
     or api.classroom_owner_matches(null) is distinct from false
     or private.is_classroom_owner(f.teacher) or private.is_service_admin(f.teacher) then
    raise exception 'Unconfigured database allowed privileged access';
  end if;
  begin
    perform * from api.create_workspace(f.teacher,'Denied before configuration');
    raise exception 'Unconfigured teacher created workspace';
  exception when raise_exception then
    if sqlerrm <> 'Teacher role required' then raise; end if;
  end;
end $$;
reset role;
-- Only a DB administrator may configure this synthetic owner.
insert into private.classroom_owner(owner_id) select teacher from promoted_fixture;
set local role service_role;
do $$
declare f promoted_fixture%rowtype; ws uuid; rev bigint; p uuid; snap uuid:=gen_random_uuid();
  rs uuid:=gen_random_uuid(); rp uuid:=gen_random_uuid(); ks text; kp text;
  h1 text:=repeat('a',64); h2 text:=repeat('b',64); d text:=repeat('7',64);
  r record; res jsonb; en uuid; n integer;
begin
  select * into strict f from promoted_fixture;
  if api.classroom_owner_matches(f.teacher) is distinct from true
     or api.classroom_owner_matches(f.other_teacher) is distinct from false
     or api.classroom_owner_matches(f.student) is distinct from false
     or not private.is_classroom_owner(f.teacher) or not private.is_service_admin(f.teacher)
     or private.is_classroom_owner(f.other_teacher) or private.is_service_admin(f.other_teacher) then
    raise exception 'Configured owner mismatch';
  end if;
  begin
    perform * from api.create_workspace(f.other_teacher,'Denied other teacher');
    raise exception 'Non-owner created workspace';
  exception when raise_exception then
    if sqlerrm <> 'Teacher role required' then raise; end if;
  end;
  select * into r from api.create_workspace(f.teacher,'Promoted migration fixture','','promotion-review',null,'{}'::jsonb,2);
  ws:=r.id; rev:=r.draft_revision;
  select * into r from api.apply_draft_changes(f.teacher,ws,rev,jsonb_build_array(
    jsonb_build_object('op','upsert','entity','lesson','legacyId','l1',
      'fields',jsonb_build_object('title','Lesson 1','position',1)),
    jsonb_build_object('op','upsert','entity','problem','legacyId','p1',
      'fields',jsonb_build_object('lessonLegacyId','l1','title','Problem 1','language','python',
      'problemType','console','assessmentMode','learning','points',10,'position',1))));
  rev:=r.draft_revision; p:=(r.id_map->>'problem:p1')::uuid;
  if p is null then raise exception 'Draft sync failed'; end if;
  ks:='published/'||ws||'/'||snap||'/student/'||rs;
  kp:='published/'||ws||'/'||snap||'/private/'||rp;
  perform * from api.reserve_storage_object(f.teacher,rs,'publication_student',1,h1,ws,null,ks);
  perform * from api.complete_storage_object(f.teacher,rs,1,h1);
  perform * from api.reserve_storage_object(f.teacher,rp,'publication_private',1,h2,ws,null,kp);
  perform * from api.complete_storage_object(f.teacher,rp,1,h2);
  perform * from api.create_publication_snapshot(f.teacher,ws,rev,ks,h1,kp,h2,
    jsonb_build_array(jsonb_build_object('problemId',p,'gradingVersion',1)),array[]::text[]);
  select * into r from api.set_publication_state(f.teacher,ws,'publish',snap,false,true,null,null,null);
  if r.approval_required is not true then raise exception 'False approval override accepted'; end if;
  perform * from api.issue_join_code(f.teacher,ws,d,null,true);
  res:=api.join_publication(f.student,d);
  if res->'enrollment'->>'status' is distinct from 'pending' then raise exception 'New student auto approved'; end if;
  en:=(res->'enrollment'->>'id')::uuid;
  select count(*) into n from api.get_storage_object_for_actor(f.student,rs,false);
  if n<>0 then raise exception 'Pending student read manifest'; end if;
  perform * from api.update_enrollment_status(f.teacher,ws,en,'active');
  select count(*) into n from api.get_student_lesson(f.student,en);
  if n<>1 then raise exception 'Approved lesson unavailable'; end if;
  select count(*) into n from api.get_storage_object_for_actor(f.student,rs,false);
  if n<>1 then raise exception 'Approved student manifest unavailable'; end if;
  select count(*) into n from api.get_storage_object_for_actor(f.student,rp,false);
  if n<>0 then raise exception 'Private manifest exposed'; end if;
  perform * from api.update_enrollment_status(f.teacher,ws,en,'blocked');
  res:=api.join_publication(f.student,d);
  if res->>'outcome' is distinct from 'blocked' then raise exception 'Blocked rejoin accepted'; end if;
  select count(*) into n from api.get_storage_object_for_actor(f.student,rs,false);
  if n<>0 then raise exception 'Blocked student retained access'; end if;
end $$;
reset role;
rollback;
select 'CLI-applied private classroom migration regression passed' as result;
