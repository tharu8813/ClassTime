-- Fingerprint actual application tables, migration ledger and synthetic Auth users.
SELECT format(
  'SELECT %L || ''|'' || count(*) || ''|'' || encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text, E''\n'' ORDER BY to_jsonb(t)::text COLLATE "C"),''''),''UTF8'')),''hex'') FROM %I.%I t;',
  n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind IN ('r','p')
  AND (n.nspname IN ('public','private','api','supabase_migrations')
    OR (n.nspname='auth' AND c.relname='users'))
ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"
\gexec
SELECT 'security|' || encode(sha256(convert_to(coalesce(string_agg(line, E'\n' ORDER BY line COLLATE "C"),''),'UTF8')),'hex')
FROM (
  SELECT concat_ws('|','table',n.nspname,c.relname,c.relrowsecurity,c.relforcerowsecurity,
    pg_get_userbyid(c.relowner),c.relacl::text) AS line
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname IN ('public','private','api') AND c.relkind IN ('r','p','v','m','S')
  UNION ALL
  SELECT concat_ws('|','function',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid),
    pg_get_userbyid(p.proowner),p.prosecdef,p.proacl::text)
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname IN ('public','private','api')
  UNION ALL
  SELECT concat_ws('|','policy',schemaname,tablename,policyname,permissive,roles::text,cmd,qual,with_check)
  FROM pg_policies WHERE schemaname IN ('public','private','api')
) s;

-- Include all non-extension-owned event triggers in the equality check.
SELECT 'event_triggers|' || encode(sha256(convert_to(coalesce(string_agg(line, E'\n' ORDER BY line COLLATE "C"),''),'UTF8')),'hex')
FROM (
  SELECT concat_ws('|',e.evtname,e.evtevent,pg_get_userbyid(e.evtowner),e.evtenabled,
    e.evttags::text,n.nspname,p.proname,pg_get_userbyid(p.proowner),p.prosecdef) AS line
  FROM pg_event_trigger e JOIN pg_proc p ON p.oid=e.evtfoid
  JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname NOT IN ('graphql','graphql_public')
) s;

-- Check the database owner and schema ownership/effective grants too.
SELECT 'database_owner|' || pg_get_userbyid(datdba)
FROM pg_database WHERE datname=current_database();
SELECT 'schema|' || n.nspname || '|' || pg_get_userbyid(n.nspowner) || '|' ||
  coalesce((SELECT string_agg(concat_ws(':', CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
    pg_get_userbyid(a.grantor),a.privilege_type,a.is_grantable), ',' ORDER BY a.grantee,a.grantor,a.privilege_type,a.is_grantable)
    FROM aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a),'') || '|' ||
  has_schema_privilege('postgres',n.oid,'CREATE') || '|' || has_schema_privilege('postgres',n.oid,'USAGE')
FROM pg_namespace n WHERE n.nspname IN ('public','private','api','auth','supabase_migrations')
ORDER BY n.nspname COLLATE "C";
