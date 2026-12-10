-- Candidate DDL must preserve every pre-existing row and not infer approvals.
do $verify$
declare t record; n bigint; h text; a uuid; w uuid; s uuid; other uuid; e uuid; req uuid;
begin
 for t in select * from migration_legacy_fingerprints loop
 execute format('select count(*),encode(sha256(convert_to(coalesce(string_agg(to_jsonb(x)::text,E''\\n'' order by to_jsonb(x)::text collate "C"),''''),''UTF8'')),''hex'') from %I.%I x',split_part(t.name,'.',1),split_part(t.name,'.',2)) into n,h;
 if (n,h) is distinct from (t.row_count,t.digest) then raise exception 'Legacy rows changed: %',t.name; end if;
 end loop;
 select owner_id into strict a from private.classroom_owner;
 select id,workspace_id,student_id into strict e,w,s from public.enrollments;
 select grantee_user_id into strict other from public.workspace_shares where workspace_id=w;
 if exists(select 1 from private.approved_teachers) or exists(select 1 from private.teacher_applications)
 or exists(select 1 from private.classroom_teacher_invitations) or exists(select 1 from private.review_admin_email_proofs)
 then raise exception 'Legacy accounts implicitly approved'; end if;
 if private.review_staff_active(a) or private.review_staff_active(other) or private.review_staff_scope(w,other,'read')
 or private.review_staff_scope(w,a,'owner') then raise exception 'Legacy role bypass'; end if;
 if not private.is_service_admin(a) then raise exception 'Configured service administrator lost role'; end if;
 select request_id into strict req from public.storage_objects where object_key like 'published/%/student/%';
 if exists(select 1 from api.get_storage_object_for_actor(s,req,false)) then raise exception 'Blocked legacy student gained access'; end if;
 begin
   perform * from api.get_student_lesson(s,e);
   raise exception 'Blocked legacy student gained lesson';
 exception when raise_exception then
   if sqlerrm<>'Enrollment not active' then raise; end if;
 end;
 -- A populated legacy course without explicit owner approval is a cutover
 -- blocker, not a reason to invent an administrator self-approval path.
 if not exists(select 1 from public.workspaces x where x.organization_id is null and not private.review_staff_active(x.created_by))
 then raise exception 'Missing owner approval blocker'; end if;
 if exists(select 1 from pg_proc where pronamespace='api'::regnamespace
 and (has_function_privilege('anon',oid,'execute') or has_function_privilege('authenticated',oid,'execute')))
 then raise exception 'API ACL regression'; end if;
end $verify$;
select 'PASS: legacy row fingerprints preserved; no implicit teacher approval or share activation; owner approval required before cutover' as result;
