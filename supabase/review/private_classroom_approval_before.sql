-- Disposable legacy fixture BEFORE applying the review candidate.
create temporary table private_approval_fixture (
  teacher uuid, legacy_student uuid, withdrawn_student uuid, fresh_student uuid,
  workspace uuid, publication uuid, snapshot uuid, active_enrollment uuid, withdrawn_enrollment uuid,
  join_code uuid, digest text, revision bigint, active_approved_at timestamptz
) on commit drop;
do $$
declare
  t uuid; a uuid; w uuid; f uuid; ws uuid; rev bigint; p uuid; snap uuid := gen_random_uuid();
  rs uuid := gen_random_uuid(); rp uuid := gen_random_uuid();
  ks text; kp text; h1 text := repeat('a',64); h2 text := repeat('b',64);
  d text := repeat('7',64); r record; code_id uuid; ae uuid; we uuid; result jsonb;
begin
  insert into auth.users(id) values(gen_random_uuid()) returning id into t;
  insert into auth.users(id) values(gen_random_uuid()) returning id into a;
  insert into auth.users(id) values(gen_random_uuid()) returning id into w;
  insert into auth.users(id) values(gen_random_uuid()) returning id into f;
  insert into public.user_roles(user_id,role) values(t,'teacher');
  select * into r from api.create_workspace(t,'Approval migration fixture','','approval-review',null,'{}'::jsonb,2);
  ws := r.id; rev := r.draft_revision;
  select * into r from api.apply_draft_changes(t,ws,rev,jsonb_build_array(
    jsonb_build_object('op','upsert','entity','lesson','legacyId','l1',
      'fields',jsonb_build_object('title','Lesson 1','position',1)),
    jsonb_build_object('op','upsert','entity','problem','legacyId','p1',
      'fields',jsonb_build_object('lessonLegacyId','l1','title','Problem 1','language','python',
        'problemType','console','assessmentMode','learning','points',10,'position',1))));
  rev := r.draft_revision;
  p := (r.id_map->>'problem:p1')::uuid;
  if p is null or not exists(
    select 1 from public.problems pr join public.lessons le on le.id=pr.lesson_id
    where pr.id=p and pr.workspace_id=ws and le.workspace_id=ws
      and pr.deleted_at is null and le.deleted_at is null
      and pr.grading_version=1 and le.id=(r.id_map->>'lesson:l1')::uuid
  ) then
    raise exception 'Approval fixture draft sync did not create expected lesson/problem';
  end if;
  ks := 'published/'||ws||'/'||snap||'/student/'||rs;
  kp := 'published/'||ws||'/'||snap||'/private/'||rp;
  perform * from api.reserve_storage_object(t,rs,'publication_student',1,h1,ws,null,ks);
  perform * from api.complete_storage_object(t,rs,1,h1);
  perform * from api.reserve_storage_object(t,rp,'publication_private',1,h2,ws,null,kp);
  perform * from api.complete_storage_object(t,rp,1,h2);
  perform * from api.create_publication_snapshot(t,ws,rev,ks,h1,kp,h2,
    jsonb_build_array(jsonb_build_object('problemId',p,'gradingVersion',1)),array[]::text[]);
  select * into r from api.set_publication_state(t,ws,'publish',snap,false,true,null,null,null);
  if r.approval_required is not false then raise exception 'Expected legacy auto approval'; end if;
  select id into code_id from api.issue_join_code(t,ws,d,null,true);
  result := api.join_publication(a,d);
  ae := (result->'enrollment'->>'id')::uuid;
  if result->'enrollment'->>'status' is distinct from 'active' then raise exception 'Legacy join failed'; end if;
  result := api.join_publication(w,d);
  we := (result->'enrollment'->>'id')::uuid;
  perform * from api.withdraw_enrollment(w,we);
  insert into private_approval_fixture
  select t,a,w,f,ws,r.publication_id,snap,ae,we,code_id,d,r.settings_revision,e.approved_at
  from public.enrollments e where e.id=ae;
end $$;
