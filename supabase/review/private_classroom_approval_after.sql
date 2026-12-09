-- Verify the candidate under real SQL functions and a legacy join code.
do $$
declare
  f private_approval_fixture%rowtype; r record; result jsonb; new_id uuid; n integer;
begin
  select * into strict f from private_approval_fixture;
  select * into r from public.publications where id=f.publication;
  if r.approval_required is not true or r.settings_revision <> f.revision+1
     or r.status <> 'published' or r.snapshot_id <> f.snapshot then
    raise exception 'Legacy publication state/snapshot/revision not preserved';
  end if;
  if not exists(select 1 from public.join_codes where id=f.join_code and revoked_at is null) then
    raise exception 'Legacy code lost';
  end if;
  if not exists(select 1 from public.enrollments where id=f.active_enrollment and status='active'
     and approved_at=f.active_approved_at) then raise exception 'Active enrollment modified'; end if;
  select * into r from api.set_publication_state(f.teacher,f.workspace,'patch',null,false,null,null,null,null);
  if r.approval_required is not true then raise exception 'Legacy false patch disabled approval'; end if;
  begin
    update public.publications set approval_required=false where id=f.publication;
    raise exception 'Direct approval opt-out accepted';
  exception when check_violation then null;
  end;
  result := api.join_publication(f.legacy_student,f.digest);
  if result->>'outcome' <> 'existing' or result->'enrollment'->>'status' <> 'active'
     or (result->'enrollment'->>'id')::uuid <> f.active_enrollment then raise exception 'Existing active access lost'; end if;
  result := api.join_publication(f.withdrawn_student,f.digest);
  if result->'enrollment'->>'status' is distinct from 'pending'
     or (result->'enrollment'->>'id')::uuid <> f.withdrawn_enrollment then raise exception 'Rejoin bypass or identity lost'; end if;
  result := api.join_publication(f.fresh_student,f.digest);
  if result->'enrollment'->>'status' is distinct from 'pending' then raise exception 'New join bypassed approval'; end if;
  new_id := (result->'enrollment'->>'id')::uuid;
  begin
    perform * from api.get_student_lesson(f.fresh_student,new_id);
    raise exception 'Pending student accessed lesson';
  exception when raise_exception then
    if sqlerrm <> 'Enrollment not active' then raise; end if;
  end;
  result := api.join_publication(f.fresh_student,f.digest);
  if result->>'outcome' <> 'existing' or (result->'enrollment'->>'id')::uuid <> new_id then raise exception 'Duplicate enrollment'; end if;
  perform * from api.update_enrollment_status(f.teacher,f.workspace,new_id,'active');
  select count(*) into n from api.get_student_lesson(f.fresh_student,new_id);
  if n <> 1 then raise exception 'Approved student denied lesson'; end if;
  perform * from api.update_enrollment_status(f.teacher,f.workspace,new_id,'blocked');
  result := api.join_publication(f.fresh_student,f.digest);
  if result->>'outcome' <> 'blocked' then raise exception 'Blocked student rejoined'; end if;
  if has_function_privilege('authenticated','api.join_publication(uuid,text)','EXECUTE')
     or has_function_privilege('anon','api.join_publication(uuid,text)','EXECUTE')
     or has_function_privilege('authenticated','api.set_publication_state(uuid,uuid,text,uuid,boolean,boolean,timestamptz,timestamptz,bigint)','EXECUTE')
     or has_function_privilege('anon','api.set_publication_state(uuid,uuid,text,uuid,boolean,boolean,timestamptz,timestamptz,bigint)','EXECUTE') then
    raise exception 'Student direct privileged RPC grant';
  end if;
end $$;
select 'private classroom approval candidate regression passed' as result;
