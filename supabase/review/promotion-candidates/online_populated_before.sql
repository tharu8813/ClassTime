-- Synthetic populated singleton fixture only. No actual account data may be
-- supplied. Capture all pre-existing ordinary tables and original columns.
-- No row values or row hashes are returned or uploaded.
do $fixture$
declare legacy_owner uuid; legacy_workspace uuid;
begin
  if not exists(select 1 from auth.users)
     or exists(select 1 from auth.users where email is null or email not like '%@example.test')
     or (select count(*) from private.classroom_owner)<>1
  then raise exception 'Expected synthetic singleton fixture only'; end if;
  select o.owner_id into strict legacy_owner from private.classroom_owner o;
  select w.id into strict legacy_workspace from public.workspaces w
    where w.local_workspace_id='it_ws_1' and w.created_by=legacy_owner;
  if private.can_read_workspace(legacy_workspace,legacy_owner) is distinct from true
    or exists(select 1 from public.service_feature_flags where code in ('email_dispatch','automatic_storage_cleanup') and enabled)
  then raise exception 'Expected original singleton access with sends and cleanup disabled'; end if;
end $fixture$;

create temporary table online_legacy_rows(
  schema_name text not null, table_name text not null,
  original_columns text not null, row_count bigint not null, row_digest text not null,
  primary key(schema_name,table_name)
) on commit drop;

create function pg_temp.online_fixture_digest(s text,t text,cols text)
returns table(row_count bigint,row_digest text)
language plpgsql security invoker set search_path='' as $digest$
begin
  -- Only catalog-derived, quoted original column identifiers are used.
  -- Small synthetic fixtures only; not a production backup or data export.
  return query execute format(
    'select count(*),coalesce(md5(string_agg(h,'','' order by h)),md5('''')) from (select md5(to_jsonb(r)::text) h from (select %s from only %I.%I) r) hashes',
    cols,s,t);
end $digest$;

do $capture$
declare r record; d record;
begin
  for r in
    select n.nspname::text as s,c.relname::text as t,
      string_agg(format('%I',a.attname),', ' order by a.attnum) as cols
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
    where n.nspname in ('auth','public','private') and c.relkind='r'
    group by n.nspname,c.relname order by n.nspname,c.relname
  loop
    select * into strict d from pg_temp.online_fixture_digest(r.s,r.t,r.cols);
    insert into pg_temp.online_legacy_rows values(r.s,r.t,r.cols,d.row_count,d.row_digest);
  end loop;
  if not exists(select 1 from pg_temp.online_legacy_rows where schema_name='auth' and table_name='users' and row_count>=3)
     or not exists(select 1 from pg_temp.online_legacy_rows where schema_name='public' and table_name='workspaces' and row_count>=2)
  then raise exception 'Populated account/workspace fixture is incomplete'; end if;
end $capture$;
