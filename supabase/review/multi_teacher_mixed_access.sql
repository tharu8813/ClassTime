-- REVIEW ONLY: bind existing combined student/staff lookups to a live session.
create function api.review_storage_lookup(p_actor_id uuid,p_session_id uuid,p_request_id uuid,p_require_write boolean)
returns table(request_id uuid,object_key text,billing_account_id uuid,workspace_id uuid,purpose text,status text,reserved_bytes bigint,size_bytes bigint,sha256 text,reservation_expires_at timestamptz)
language plpgsql stable security invoker set search_path='' as $$
begin
 if public.verify_live_session(p_actor_id,p_session_id) is distinct from true or p_require_write is null then return; end if;
 return query select x.* from api.get_storage_object_for_actor(p_actor_id,p_request_id,p_require_write) x;
end $$;
revoke all on function api.review_storage_lookup(uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function api.review_storage_lookup(uuid,uuid,uuid,boolean) to service_role;
create function private.review_current_student_manifest(a uuid,s uuid,w uuid,snap uuid)
returns table(student_manifest_key text,student_manifest_sha256 text)
language sql stable security definer set search_path='' as $$
 select x.student_manifest_key,x.student_manifest_sha256
 from public.publication_status p join public.publication_snapshots x on x.id=p.snapshot_id and x.workspace_id=w
 where p.workspace_id=w and x.id=snap and x.sealed_at is not null
 and private.review_worker_staff_access(a,s,w,'read')
$$;
revoke all on function private.review_current_student_manifest(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.review_current_student_manifest(uuid,uuid,uuid,uuid) to service_role;
create function api.review_current_student_manifest(p_actor_id uuid,p_session_id uuid,p_workspace_id uuid,p_snapshot_id uuid)
returns table(student_manifest_key text,student_manifest_sha256 text)
language sql stable security invoker set search_path='' as $$
 select * from private.review_current_student_manifest(p_actor_id,p_session_id,p_workspace_id,p_snapshot_id)
$$;
revoke all on function api.review_current_student_manifest(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function api.review_current_student_manifest(uuid,uuid,uuid,uuid) to service_role;
create function api.review_list_announcements(p_actor_id uuid,p_session_id uuid,p_workspace_id uuid,p_limit integer,p_cursor_created_at timestamptz,p_cursor_id uuid)
returns table(id uuid,publication_id uuid,author_id uuid,author_display_name text,title text,body text,created_at timestamptz,withdrawn_at timestamptz)
language plpgsql stable security invoker set search_path='' as $$
begin
 if public.verify_live_session(p_actor_id,p_session_id) is distinct from true then raise exception 'Workspace unavailable'; end if;
 return query select x.* from api.list_announcements(p_actor_id,p_workspace_id,p_limit,p_cursor_created_at,p_cursor_id) x;
end $$;
revoke all on function api.review_list_announcements(uuid,uuid,uuid,integer,timestamptz,uuid) from public,anon,authenticated,service_role;
grant execute on function api.review_list_announcements(uuid,uuid,uuid,integer,timestamptz,uuid) to service_role;
