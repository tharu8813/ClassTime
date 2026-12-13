-- Run after loading the approved-shape review schema on the restored fixture.
do $$
declare
  operator_id uuid := (select owner_id from private.classroom_owner);
  build text := repeat('a',40);
  ref uuid := gen_random_uuid();
begin
  if operator_id is null or not private.is_service_admin(operator_id) then
    raise exception 'Promotion rehearsal operator missing';
  end if;
  if not (select relrowsecurity from pg_class where oid='private.multi_teacher_promotion'::regclass)
    or has_table_privilege('service_role','private.multi_teacher_promotion','INSERT')
    or has_table_privilege('service_role','private.multi_teacher_promotion','UPDATE')
    or has_table_privilege('service_role','private.multi_teacher_promotion','DELETE')
    or has_function_privilege('anon','api.multi_teacher_promotion_allowed(text,uuid)','EXECUTE')
    or has_function_privilege('authenticated','api.multi_teacher_promotion_allowed(text,uuid)','EXECUTE')
    or not has_function_privilege('service_role','api.multi_teacher_promotion_allowed(text,uuid)','EXECUTE') then
    raise exception 'Invalid promotion privileges';
  end if;
  if api.multi_teacher_promotion_allowed(build,ref) then raise exception 'Default promotion enabled'; end if;
  insert into private.multi_teacher_promotion(deployment_commit,approval_id,approved_by,approved_at)
    values(build,ref,operator_id,now());
  -- The exact approved identity cannot override missing effective grants.
  revoke execute on function api.review_worker_staff_access(uuid,uuid,uuid,text) from service_role;
  if api.multi_teacher_promotion_allowed(build,ref) is distinct from false then
    raise exception 'Promotion accepted missing required grant';
  end if;
  grant execute on function api.review_worker_staff_access(uuid,uuid,uuid,text) to service_role;
  if not api.multi_teacher_promotion_allowed(build,ref)
    or api.multi_teacher_promotion_allowed(repeat('b',40),ref)
    or api.multi_teacher_promotion_allowed(build,gen_random_uuid())
    or api.multi_teacher_promotion_allowed(null,ref) then
    raise exception 'Promotion identity mismatch';
  end if;
  update private.multi_teacher_promotion set revoked_at=now();
  if api.multi_teacher_promotion_allowed(build,ref) then raise exception 'Promotion still active after revocation'; end if;
end $$;
select 'PASS: promotion candidate defaults off; exact release, RPC ACL and revocation verified';
