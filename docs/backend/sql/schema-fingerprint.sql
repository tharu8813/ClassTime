-- ClassTime Supabase schema fingerprint (READ-ONLY, catalog only).
-- Run through the read-only Supabase MCP (`execute_sql`). It reads system catalogs and
-- supabase_migrations.schema_migrations only; it never reads user rows.
-- Save the single JSON value it returns and compare it with the recorded snapshot:
--   node scripts/classtime-skills.cjs remote --input <saved.json>
-- See docs/backend/DATABASE_MIGRATIONS.md "재검증 절차".
with
mig as (
  select version, name from supabase_migrations.schema_migrations
),
tbl as (
  select c.relname, c.relrowsecurity as rls, c.relkind
  from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm')
),
col as (
  select c.relname || '.' || a.attname || ':' || format_type(a.atttypid, a.atttypmod)
         || case when a.attnotnull then '!' else '' end as s
  from pg_attribute a join pg_class c on c.oid = a.attrelid
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v')
    and a.attnum > 0 and not a.attisdropped
),
con as (
  select conrelid::regclass::text || ':' || contype::text || ':' || pg_get_constraintdef(oid) as s, contype::text as t
  from pg_constraint where connamespace = 'public'::regnamespace
),
pol as (
  select tablename || ':' || policyname || ':' || cmd || ':' || roles::text || ':' || coalesce(qual, '') || ':' || coalesce(with_check, '') as s,
         tablename || '.' || policyname as name
  from pg_policies where schemaname = 'public'
),
fn as (
  select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as name,
         md5(p.prosrc || coalesce(array_to_string(p.proconfig, ';'), '') || p.prosecdef::text) as h
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
),
trg as (
  select c.relname || '.' || t.tgname as name, pg_get_triggerdef(t.oid) as s
  from pg_trigger t join pg_class c on c.oid = t.tgrelid
  where not t.tgisinternal and c.relnamespace in ('public'::regnamespace, 'auth'::regnamespace)
),
idx as (
  select indexname, indexdef from pg_indexes where schemaname = 'public'
),
grt as (
  select c.relname || ':' || r.rolname || ':' || a.privilege_type as s
  from pg_class c
  cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
  join pg_roles r on r.oid = a.grantee
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v')
    and r.rolname in ('anon', 'authenticated')
)
select json_build_object(
  'fingerprintVersion', 1,
  'collectedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'migrations', json_build_object(
    'count', (select count(*) from mig),
    'latest', (select json_build_object('version', version, 'name', name) from mig order by version desc limit 1),
    'versions', (select json_agg(version || '_' || name order by version) from mig)
  ),
  'tables', (select json_agg(relname order by relname) from tbl where relkind in ('r', 'p')),
  'rlsDisabled', (select coalesce(json_agg(relname order by relname), '[]'::json) from tbl where relkind in ('r', 'p') and not rls),
  'views', (select coalesce(json_agg(relname order by relname), '[]'::json) from tbl where relkind in ('v', 'm')),
  'policies', (select coalesce(json_agg(name order by name), '[]'::json) from pol),
  'functions', (select coalesce(json_agg(name order by name), '[]'::json) from fn),
  'triggers', (select coalesce(json_agg(name order by name), '[]'::json) from trg),
  'clientGrants', (select coalesce(json_agg(s order by s), '[]'::json) from grt),
  'counts', json_build_object(
    'columns', (select count(*) from col),
    'primaryKeys', (select count(*) from con where t = 'p'),
    'foreignKeys', (select count(*) from con where t = 'f'),
    'uniques', (select count(*) from con where t = 'u'),
    'checks', (select count(*) from con where t = 'c'),
    'indexes', (select count(*) from idx)
  ),
  'hashes', json_build_object(
    'columns', (select md5(string_agg(s, '|' order by s)) from col),
    'constraints', (select md5(string_agg(s, '|' order by s)) from con),
    'policies', (select md5(coalesce(string_agg(s, '|' order by s), '')) from pol),
    'functions', (select md5(string_agg(name || '=' || h, '|' order by name)) from fn),
    'triggers', (select md5(string_agg(s, '|' order by s)) from trg),
    'indexes', (select md5(string_agg(indexdef, '|' order by indexname)) from idx)
  )
) as fingerprint;
