-- Compare all original columns after the exact full candidate, before rollback.
do $preserve$
declare r record; d record; legacy_owner uuid; legacy_workspace uuid; checked integer:=0;
begin
  for r in select * from pg_temp.online_legacy_rows order by schema_name,table_name loop
    select * into strict d from pg_temp.online_fixture_digest(r.schema_name,r.table_name,r.original_columns);
    if d.row_count is distinct from r.row_count or d.row_digest is distinct from r.row_digest
    then raise exception 'Existing synthetic rows changed: %.%',r.schema_name,r.table_name; end if;
    checked:=checked+1;
  end loop;
  select o.owner_id into strict legacy_owner from private.classroom_owner o;
  select w.id into strict legacy_workspace from public.workspaces w
    where w.local_workspace_id='it_ws_1' and w.created_by=legacy_owner;
  -- Preservation is NOT authorization. The old owner needs independent,
  -- explicit approval; the migration must not grant it automatically.
  if exists(select 1 from private.review_legacy_owner_approval)
    or exists(select 1 from private.approved_teachers)
    or exists(select 1 from private.teacher_applications)
    or exists(select 1 from private.classroom_teacher_invitations)
    or private.can_read_workspace(legacy_workspace,legacy_owner) is distinct from false
    or exists(select 1 from private.multi_teacher_promotion)
    or api.multi_teacher_promotion_allowed(repeat('a',40),gen_random_uuid())
    or exists(select 1 from private.review_email_usage_source)
    or private.review_email_account_budget(clock_timestamp()) is distinct from 'disabled'
    or exists(select 1 from public.service_feature_flags where code in ('email_dispatch','automatic_storage_cleanup') and enabled)
  then raise exception 'Unapproved legacy, promotion or dispatch access'; end if;
  raise notice 'PASS: preserved all original columns in % synthetic fixture tables; no implicit owner approval',checked;
end $preserve$;
