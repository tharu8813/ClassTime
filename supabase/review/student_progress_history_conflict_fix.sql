-- REVIEW ONLY: targeted repair for the existing progress RPC. Do not edit
-- historical migrations or change its grants, owner, security mode or DTO.
-- PostgreSQL auto-generates/truncates constraint names; resolve the exact
-- existing unique constraint by its ordered key columns, not a guessed name.
do $repair$
declare
 f regprocedure:='api.upsert_student_progress(uuid,uuid,uuid,uuid,bigint,text,bigint,uuid,uuid[],boolean)'::regprocedure;
 constraint_name text; definition text; original_owner oid; original_acl aclitem[];
 original_security boolean; original_config text[];
 needle constant text:='on conflict (enrollment_id, problem_id, draft_revision) do nothing;';
begin
 select c.conname into strict constraint_name
 from pg_constraint c
 where c.conrelid='public.student_code_versions'::regclass and c.contype='u'
 and (select array_agg(a.attname::text order by k.ordinality)
      from unnest(c.conkey) with ordinality k(attnum,ordinality)
      join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum)
     =array['enrollment_id','problem_id','draft_revision']::text[];
 select pg_get_functiondef(p.oid),p.proowner,p.proacl,p.prosecdef,p.proconfig
 into strict definition,original_owner,original_acl,original_security,original_config
 from pg_proc p where p.oid=f;
 if (length(definition)-length(replace(definition,needle,'')))/length(needle)<>1
 then raise exception 'Unexpected historical progress RPC body; review required'; end if;
 execute replace(definition,needle,format('on conflict on constraint %I do nothing;',constraint_name));
 if not exists(select 1 from pg_proc p where p.oid=f and p.proowner=original_owner
 and p.proacl is not distinct from original_acl and p.prosecdef=original_security
 and p.proconfig is not distinct from original_config)
 then raise exception 'Progress RPC security metadata changed'; end if;
end $repair$;
