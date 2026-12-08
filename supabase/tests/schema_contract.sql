-- STEP 8-8 schema contract. Run in an isolated/restored Supabase project.
-- Read-only assertions. Update expected counts when a new migration changes the schema.
do $$
declare n integer;
begin
 select count(*) into n from pg_class where relnamespace='public'::regnamespace and relkind='r';
 if n<>78 then raise exception 'Expected 78 public tables, got %',n; end if;
 if exists(select 1 from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity) then raise exception 'RLS disabled'; end if;
 select count(*) into n from pg_class where relnamespace='public'::regnamespace and relkind='v';
 if n<>17 then raise exception 'Expected 17 public views, got %',n; end if;
 if exists(select 1 from pg_class where relnamespace='public'::regnamespace and relkind='v' and not coalesce(reloptions @> array['security_invoker=true'],false)) then raise exception 'Non-invoker view'; end if;
 if (select count(*) from pg_constraint where connamespace='public'::regnamespace)<>654 then raise exception 'Constraint count mismatch'; end if;
 if (select count(*) from pg_constraint where connamespace='public'::regnamespace and contype='f')<>150 then raise exception 'FK count mismatch'; end if;
 if exists(select 1 from pg_constraint where connamespace='public'::regnamespace and not convalidated) then raise exception 'Unvalidated constraint'; end if;
 if (select count(*) from pg_index where indrelid in(select oid from pg_class where relnamespace='public'::regnamespace))<>310 then raise exception 'Index count mismatch'; end if;
 if exists(select 1 from pg_index where not indisvalid and indrelid in(select oid from pg_class where relnamespace='public'::regnamespace)) then raise exception 'Invalid index'; end if;
 if (select count(*) from pg_proc where pronamespace in ('public'::regnamespace,'private'::regnamespace))<>89 then raise exception 'Function count mismatch'; end if;
 -- Phase 3 (M-03, M-09) + Phase 4A: schema api with 18 service_role-only functions; Phase 4A added 3 indexes (307 -> 310) and 4 private helpers (85 -> 89).
 if (select count(*) from pg_proc where pronamespace='api'::regnamespace)<>18 then raise exception 'api function count mismatch'; end if;
 if exists(select 1 from pg_proc where pronamespace='api'::regnamespace and (has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE'))) then raise exception 'api function grant'; end if;
 if exists(select 1 from pg_proc where pronamespace='public'::regnamespace and (has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE'))) then raise exception 'Public function grant'; end if;
 if (select count(*) from pg_trigger where not tgisinternal and tgrelid in(select oid from pg_class where relnamespace='public'::regnamespace))<>110 then raise exception 'Trigger count mismatch'; end if;
 if exists(select 1 from pg_trigger where not tgisinternal and tgenabled='D' and tgrelid in(select oid from pg_class where relnamespace='public'::regnamespace)) then raise exception 'Disabled trigger'; end if;
 if exists(select 1 from pg_class where relnamespace='public'::regnamespace and relkind='r' and has_table_privilege('service_role',oid,'TRUNCATE')) then raise exception 'Backend truncate grant'; end if;
 if exists(select 1 from pg_class c where relnamespace='public'::regnamespace and relkind in ('r','v') and relname not in ('plans','features','plan_features','addons','plan_addons','subscription_policies','profiles','user_roles') and (has_table_privilege('anon',c.oid,'SELECT') or has_table_privilege('authenticated',c.oid,'SELECT') or has_table_privilege('authenticated',c.oid,'INSERT') or has_table_privilege('authenticated',c.oid,'UPDATE') or has_table_privilege('authenticated',c.oid,'DELETE'))) then raise exception 'Backend relation exposed'; end if;
 if (select count(*) from public.plans)<>3 or (select count(*) from public.features)<>101 or (select count(*) from public.plan_features)<>303 or (select count(*) from public.addons)<>17 or (select count(*) from public.plan_addons)<>24 then raise exception 'Catalog count mismatch'; end if;
 if (select active from public.promotions where code='launch_first_payment') is distinct from false or exists(select 1 from public.service_feature_flags where enabled) then raise exception 'Initial service flags differ'; end if;
end $$;
select 'STEP 8-8 schema contract passed' as result;
