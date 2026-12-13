-- Disposable full-stack review only, on the empty fixture after the
-- existing 33 reviewed SQL files, quota, collector and promotion gate.
-- No approval row, account binding, mail flag or restore capability is created.
do $test$
declare
  role_name text;
  fn text;
  rel text;
  nil uuid := '00000000-0000-0000-0000-000000000000';
begin
  if exists(select 1 from private.multi_teacher_promotion)
    or api.multi_teacher_promotion_allowed(repeat('a',40),gen_random_uuid())
    or exists(select 1 from private.review_email_usage_source)
    or exists(select 1 from private.review_email_usage_refresh)
    or exists(select 1 from private.review_email_account_usage)
    or private.review_email_account_budget(clock_timestamp()) is distinct from 'disabled'
    or exists(select 1 from public.service_feature_flags where code in ('email_dispatch','automatic_storage_cleanup') and enabled)
  then raise exception 'Online promotion or dispatch unexpectedly enabled'; end if;
  if exists(select 1 from auth.users) or exists(select 1 from public.workspaces)
    or exists(select 1 from private.classroom_owner)
    or api.review_worker_staff_access(nil,nil,null,'staff')
    or exists(select 1 from api.review_lease_outbox(1,120,5,true))
  then raise exception 'Empty fixture or denied access boundary changed'; end if;
  foreach rel in array array[
    'private.multi_teacher_promotion','private.review_email_account_usage',
    'private.review_email_usage_source','private.review_email_usage_refresh'
  ] loop
    if not (select relrowsecurity from pg_class where oid=rel::regclass)
    then raise exception 'Missing RLS for %',rel; end if;
    foreach role_name in array array['anon','authenticated','service_role'] loop
      if has_table_privilege(role_name,rel,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      then raise exception 'Unexpected access to % for %',rel,role_name; end if;
    end loop;
  end loop;
  foreach fn in array array[
    'api.multi_teacher_promotion_allowed(text,uuid)',
    'api.review_bound_outbox_permit(uuid,integer,timestamptz,text,integer,text)',
    'api.review_lease_outbox(integer,integer,integer,boolean)',
    'api.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)'
  ] loop
    if not has_function_privilege('service_role',fn,'execute')
       or has_function_privilege('anon',fn,'execute')
       or has_function_privilege('authenticated',fn,'execute')
    then raise exception 'Unexpected API ACL for %',fn; end if;
  end loop;
  foreach fn in array array[
    'api.review_outbox_permit(uuid,integer,timestamptz,text,integer)',
    'private.review_outbox_permit(uuid,integer,timestamptz,text,integer)',
    'private.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)',
    'private.review_begin_email_usage(text,text,text)',
    'private.review_finish_email_usage(uuid,integer,integer,integer,integer,timestamptz,timestamptz)'
  ] loop
    foreach role_name in array array['anon','authenticated','service_role'] loop
      if has_function_privilege(role_name,fn,'execute')
      then raise exception 'Unexpected legacy or collector execution % for %',fn,role_name; end if;
    end loop;
  end loop;
end $test$;
select 'PASS: combined online review stack defaults disabled, ACLs intact, no approval or collector sample' as result;
