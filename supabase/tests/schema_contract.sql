-- STEP 8-8 schema contract. Run in an isolated/restored Supabase project.
-- Read-only assertions. Update expected counts when a new migration changes the schema.
do $$
declare n integer;
begin
 select count(*) into n from pg_class where relnamespace='public'::regnamespace and relkind='r';
 if n<>83 then raise exception 'Expected 83 public tables, got %',n; end if;
 if exists(select 1 from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity) then raise exception 'RLS disabled'; end if;
 select count(*) into n from pg_class where relnamespace='public'::regnamespace and relkind='v';
 if n<>17 then raise exception 'Expected 17 public views, got %',n; end if;
 if exists(select 1 from pg_class where relnamespace='public'::regnamespace and relkind='v' and not coalesce(reloptions @> array['security_invoker=true'],false)) then raise exception 'Non-invoker view'; end if;
 if (select count(*) from pg_constraint where connamespace='public'::regnamespace)<>686 then raise exception 'Constraint count mismatch'; end if;
 if (select count(*) from pg_constraint where connamespace='public'::regnamespace and contype='f')<>155 then raise exception 'FK count mismatch'; end if;
 if exists(select 1 from pg_constraint where connamespace='public'::regnamespace and not convalidated) then raise exception 'Unvalidated constraint'; end if;
 if (select count(*) from pg_index where indrelid in(select oid from pg_class where relnamespace='public'::regnamespace))<>316 then raise exception 'Index count mismatch'; end if;
 if exists(select 1 from pg_index where not indisvalid and indrelid in(select oid from pg_class where relnamespace='public'::regnamespace)) then raise exception 'Invalid index'; end if;
 if (select count(*) from pg_proc where pronamespace in ('public'::regnamespace,'private'::regnamespace))<>93 then raise exception 'Function count mismatch'; end if;
 -- Phase 3 (M-03, M-09) + Phase 4A + Phase 5A (M-04, M-05): schema api with 32 service_role-only functions; Phase 5A added 1 table (78 -> 79), 4 constraints (654 -> 658, 1 FK 150 -> 151), 1 index (310 -> 311), 1 private helper (89 -> 90), and 14 api functions (18 -> 32).
 -- Phase 6 (M-06A/B/C, 6E M-06E/M-06F, verified on dev 2026-12-09): private storage scope helpers 90 -> 91, api functions 32 -> 52; tables, constraints, indexes and triggers unchanged.
 -- Phase 7A (M-10): added 2 tables (79 -> 81), 11 constraints (658 -> 669, 2 FKs 151 -> 153), 3 indexes (311 -> 314), 8 api functions (52 -> 60).
 -- Phase 7B: api functions 60 -> 62 (create_deletion_request, get_my_privacy_export_summary); tables, constraints, indexes and triggers unchanged.
 -- Phase 8A: 2 tables, 17 constraints (2 FKs), 2 PK indexes, 2 private helpers and 2 API functions.
 if (select count(*) from pg_proc where pronamespace='api'::regnamespace)<>64 then raise exception 'api function count mismatch'; end if;
 if exists(select 1 from pg_proc where pronamespace='api'::regnamespace and (has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE'))) then raise exception 'api function grant'; end if;
 if exists(select 1 from pg_proc where pronamespace='public'::regnamespace and (has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE'))) then raise exception 'Public function grant'; end if;
 if (select count(*) from pg_trigger where not tgisinternal and tgrelid in(select oid from pg_class where relnamespace='public'::regnamespace))<>110 then raise exception 'Trigger count mismatch'; end if;
 if exists(select 1 from pg_trigger where not tgisinternal and tgenabled='D' and tgrelid in(select oid from pg_class where relnamespace='public'::regnamespace)) then raise exception 'Disabled trigger'; end if;
 if exists(select 1 from pg_class where relnamespace='public'::regnamespace and relkind='r' and has_table_privilege('service_role',oid,'TRUNCATE')) then raise exception 'Backend truncate grant'; end if;
 if exists(select 1 from pg_class c where relnamespace='public'::regnamespace and relkind in ('r','v') and relname not in ('plans','features','plan_features','addons','plan_addons','subscription_policies','profiles','user_roles') and (has_table_privilege('anon',c.oid,'SELECT') or has_table_privilege('authenticated',c.oid,'SELECT') or has_table_privilege('authenticated',c.oid,'INSERT') or has_table_privilege('authenticated',c.oid,'UPDATE') or has_table_privilege('authenticated',c.oid,'DELETE'))) then raise exception 'Backend relation exposed'; end if;
 if (select count(*) from public.plans)<>3 or (select count(*) from public.features)<>101 or (select count(*) from public.plan_features)<>303 or (select count(*) from public.addons)<>17 or (select count(*) from public.plan_addons)<>24 then raise exception 'Catalog count mismatch'; end if;
 if (select active from public.promotions where code='launch_first_payment') is distinct from false or exists(select 1 from public.service_feature_flags where enabled and code <> 'free_launch_mode') or not exists(select 1 from public.service_feature_flags where code='free_launch_mode' and enabled) then raise exception 'Initial service flags differ'; end if;
end $$;
select 'STEP 8-8 schema contract passed' as result;
