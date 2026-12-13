-- CI restored legacy data only; invoked inside the caller's rollback transaction.
do $pre$
declare a uuid; e uuid; w uuid; other uuid;
begin
 if current_database()<>'classtime_recovery_fixture' then raise exception 'Wrong migration rehearsal database'; end if;
 select owner_id into strict a from private.classroom_owner;
 select id,workspace_id into strict e,w from public.enrollments where status='blocked';
 select u.id into strict other from auth.users u where u.id<>a and exists(select 1 from public.user_roles r where r.user_id=u.id and r.role='teacher');
 -- Preserve representative old share; it must not silently become a new membership.
 insert into public.workspace_shares(workspace_id,grantee_user_id,granted_by,permission) values(w,other,a,'clone');
end $pre$;
create temporary table migration_legacy_fingerprints(name text primary key, row_count bigint, digest text) on commit drop;
-- All pre-existing application tables and Auth identities, not only row counts.
do $snapshot$
declare t record; n bigint; h text;
begin
 for t in select n.nspname,c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where c.relkind in ('r','p') and (n.nspname in ('public','private','api','supabase_migrations')
 or (n.nspname='auth' and c.relname in ('users','sessions','identities'))) loop
 execute format('select count(*),encode(sha256(convert_to(coalesce(string_agg(to_jsonb(x)::text,E''\\n'' order by to_jsonb(x)::text collate "C"),''''),''UTF8'')),''hex'') from %I.%I x',t.nspname,t.relname) into n,h;
 insert into migration_legacy_fingerprints values(t.nspname||'.'||t.relname,n,h);
 end loop;
end $snapshot$;
