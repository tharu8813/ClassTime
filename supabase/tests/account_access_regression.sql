-- Phase 3 account/access regression (docs/backend/TEST_STRATEGY.md 2.3, DATABASE_ACCESS.md M-01/M-02/M-03/M-09/M-11).
-- All fixtures are rolled back, including successful cases. Synthetic users only (no names, no emails).
do $$
declare u uuid; o uuid; s1 uuid; s2 uuid; so uuid; n int; r record; ok boolean;
begin begin
 insert into auth.users(id) values(gen_random_uuid()) returning id into u;
 insert into auth.users(id) values(gen_random_uuid()) returning id into o;
 insert into auth.sessions(id,user_id,created_at,updated_at,user_agent,ip) values(gen_random_uuid(),u,now()-interval '2 hours',now(),'ClassTime/2.0 test-agent','192.0.2.10') returning id into s1;
 insert into auth.sessions(id,user_id,created_at,updated_at,user_agent,not_after) values(gen_random_uuid(),u,now()-interval '1 hour',now(),repeat('x',600),now()+interval '1 day') returning id into s2;
 insert into auth.sessions(id,user_id,created_at,updated_at,user_agent,not_after) values(gen_random_uuid(),u,now()-interval '3 hours',now(),'expired',now()-interval '1 minute');
 insert into auth.sessions(id,user_id,created_at,updated_at,user_agent) values(gen_random_uuid(),o,now(),now(),'other-user') returning id into so;
 if not exists(select 1 from public.profiles where id=u) or not exists(select 1 from public.user_roles where user_id=u and role='student') then
  raise exception 'Sign-up trigger did not create profile and student role';
 end if;

 -- M-02 decision: keep the column UPDATE grant. Own row, three columns, live session only.
 perform set_config('request.jwt.claims', json_build_object('sub',u,'role','authenticated','session_id',s1)::text, true);
 execute 'set local role authenticated';
 update public.profiles set display_name='Account Test', locale='en-US', avatar_url='https://example.invalid/a.png' where id=u;
 get diagnostics n=row_count; if n<>1 then raise exception 'Own profile update failed (% rows)', n; end if;
 update public.profiles set display_name='Hijack' where id=o;
 get diagnostics n=row_count; if n<>0 then raise exception 'Other user profile updated'; end if;
 select count(*) into n from public.profiles; if n<>1 then raise exception 'Profile RLS leaked % rows', n; end if;
 select count(*) into n from public.user_roles; if n<>1 then raise exception 'Role RLS leaked % rows', n; end if;
 begin update public.profiles set id=o where id=u; raise exception 'Profile id update accepted'; exception when insufficient_privilege then null; end;
 begin update public.profiles set created_at=now() where id=u; raise exception 'Profile created_at update accepted'; exception when insufficient_privilege then null; end;
 begin update public.profiles set display_name=E'bad\x01name' where id=u; raise exception 'Control character accepted'; exception when check_violation then null; end;
 begin update public.profiles set avatar_url='http://example.invalid/a.png' where id=u; raise exception 'Non-HTTPS avatar accepted'; exception when check_violation then null; end;
 begin update public.profiles set locale='not a locale' where id=u; raise exception 'Invalid locale accepted'; exception when check_violation then null; end;
 -- Role profile fields (20261215090000): own row only, bounded values, line breaks allowed in bio only.
 update public.profiles set school_name='Test School', grade_level=2, class_name='3', student_number=14, subject='Info', bio=E'line1\nline2' where id=u;
 get diagnostics n=row_count; if n<>1 then raise exception 'Role profile fields update failed (% rows)', n; end if;
 update public.profiles set school_name='Hijack' where id=o;
 get diagnostics n=row_count; if n<>0 then raise exception 'Other user role profile updated'; end if;
 begin update public.profiles set grade_level=13 where id=u; raise exception 'Grade 13 accepted'; exception when check_violation then null; end;
 begin update public.profiles set student_number=0 where id=u; raise exception 'Student number 0 accepted'; exception when check_violation then null; end;
 begin update public.profiles set school_name=E'bad\x01school' where id=u; raise exception 'Control character in school accepted'; exception when check_violation then null; end;
 begin update public.profiles set class_name=repeat('x',21) where id=u; raise exception 'Long class accepted'; exception when check_violation then null; end;
 begin update public.profiles set bio=E'bad\x07bio' where id=u; raise exception 'Control character in bio accepted'; exception when check_violation then null; end;
 begin update public.profiles set bio=repeat('x',501) where id=u; raise exception 'Long bio accepted'; exception when check_violation then null; end;
 begin insert into public.user_roles(user_id,role) values(u,'teacher'); raise exception 'Client role self-grant accepted'; exception when insufficient_privilege then null; end;
 -- Signed-out session: RLS hides the row and blocks the update.
 perform set_config('request.jwt.claims', json_build_object('sub',u,'role','authenticated','session_id',gen_random_uuid())::text, true);
 update public.profiles set display_name='After logout' where id=u;
 get diagnostics n=row_count; if n<>0 then raise exception 'Update accepted for a revoked session'; end if;
 -- Clients cannot call server RPCs.
 begin perform api.list_my_sessions(u); raise exception 'authenticated executed api.list_my_sessions'; exception when insufficient_privilege then null; end;
 begin perform public.verify_live_session(u,s1); raise exception 'authenticated executed verify_live_session'; exception when insufficient_privilege then null; end;
 begin perform public.claim_pro_trial(u); raise exception 'authenticated executed claim_pro_trial'; exception when insufficient_privilege then null; end;
 execute 'reset role';
 perform set_config('request.jwt.claims', '', true);

 execute 'set local role anon';
 begin perform api.list_my_sessions(u); raise exception 'anon executed api.list_my_sessions'; exception when insufficient_privilege then null; end;
 execute 'reset role';

 -- M-09: own live sessions only, newest first, user agent truncated, no IP column.
 execute 'set local role service_role';
 select count(*) into n from api.list_my_sessions(u); if n<>2 then raise exception 'list_my_sessions returned % rows', n; end if;
 select (array_agg(id order by created_at desc))[1]=s2 into ok from api.list_my_sessions(u); if not ok then raise exception 'Sessions not newest first'; end if;
 if exists(select 1 from api.list_my_sessions(u) where id=so) then raise exception 'Other user session listed'; end if;
 if exists(select 1 from api.list_my_sessions(u) where length(user_agent)>512) then raise exception 'User agent not truncated'; end if;
 select count(*) into n from api.list_my_sessions(null); if n<>0 then raise exception 'Null actor listed sessions'; end if;
 if not public.verify_live_session(u,s1) or public.verify_live_session(u,so) then raise exception 'verify_live_session scope mismatch'; end if;
 -- Trial claim for a student is rejected with the mapped message.
 begin perform public.claim_pro_trial(u); raise exception 'Student trial accepted'; exception when raise_exception then if sqlerrm<>'Teacher role required' then raise; end if; end;
 execute 'reset role';

 raise exception using errcode='ZX001',message='rollback fixture';
 exception when sqlstate 'ZX001' then null; end;
end $$;

-- Static privilege checks (no fixtures).
do $$
declare bad text;
begin
 select string_agg(p.proname, ',') into bad from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='api' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
 if bad is not null then raise exception 'Client can execute api functions: %', bad; end if;
 if has_schema_privilege('anon','api','usage') or has_schema_privilege('authenticated','api','usage') then raise exception 'Client has usage on schema api'; end if;
 if not has_function_privilege('service_role','api.list_my_sessions(uuid)','execute') then raise exception 'service_role cannot list sessions'; end if;
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='api' and not coalesce(array_to_string(p.proconfig, ',') like '%search_path=%', false)) then
  raise exception 'api function without fixed search_path';
 end if;
 -- M-01: no TRUNCATE/MAINTAIN on any public view for service_role; SELECT stays.
 select string_agg(c.relname, ',') into bad from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind in ('v','m')
  and (has_table_privilege('service_role', c.oid, 'truncate') or has_table_privilege('service_role', c.oid, 'maintain'));
 if bad is not null then raise exception 'service_role keeps TRUNCATE/MAINTAIN on views: %', bad; end if;
 if not has_table_privilege('service_role','public.billing_entitlements','select') then raise exception 'service_role lost SELECT on billing_entitlements'; end if;
 -- M-02: authenticated keeps exactly the three column grants, no table-level UPDATE.
 if has_table_privilege('authenticated','public.profiles','update') then raise exception 'authenticated has table UPDATE on profiles'; end if;
 if not (has_column_privilege('authenticated','public.profiles','display_name','update') and has_column_privilege('authenticated','public.profiles','avatar_url','update')
   and has_column_privilege('authenticated','public.profiles','locale','update')) then raise exception 'Profile column UPDATE grants changed'; end if;
 if has_column_privilege('authenticated','public.profiles','id','update') or has_column_privilege('authenticated','public.profiles','created_at','update') then raise exception 'Extra profile column UPDATE grant'; end if;
 -- Server-only tables stay closed to clients.
 select string_agg(c.relname, ',') into bad from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind='r'
  and c.relname not in ('plans','features','plan_features','addons','plan_addons','subscription_policies','profiles','user_roles')
  and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'select')
    or has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete'));
 if bad is not null then raise exception 'Client privileges on server-only tables: %', bad; end if;
 -- M-11: composite foreign keys are covered by an index whose leading columns match.
 select string_agg(con.conname, ',') into bad from pg_constraint con
  where con.contype='f' and con.connamespace='public'::regnamespace and array_length(con.conkey,1)>1
  and not exists(select 1 from pg_index i where i.indrelid=con.conrelid
   and (i.indkey::int2[])[0:array_length(con.conkey,1)-1] @> con.conkey and (i.indkey::int2[])[0:array_length(con.conkey,1)-1] <@ con.conkey);
 if bad is not null then raise exception 'Composite foreign keys without covering index: %', bad; end if;
end $$;
select 'account access regression passed' as result;
