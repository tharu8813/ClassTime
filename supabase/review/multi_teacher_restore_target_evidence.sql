-- REVIEW ONLY. Server-owned, point-in-time evidence; no reservation or writes.
-- Only the trusted Worker service role may call the wrapper after JWT verification.
create function api.review_restore_target_evidence(
 p_actor_id uuid,p_session_id uuid,p_source_workspace_id uuid,p_target_workspace_id uuid,
 p_target_billing_account_id uuid,p_account_ids uuid[],p_target_ids uuid[],p_target_keys text[]
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare accounts jsonb; ids jsonb; keys jsonb; quota jsonb;
 v_entitlement public.billing_entitlements%rowtype; lp public.service_launch_policies%rowtype; used numeric; workspace_used numeric;
 file_limit bigint; workspace_limit bigint;
begin
 if private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'owner') is distinct from true
 or private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'edit') is distinct from true
 or not exists(select 1 from public.workspaces w join public.billing_accounts b on b.id=w.billing_account_id
   where w.id=p_source_workspace_id and w.deleted_at is null and w.organization_id is null
   and b.scope='individual' and b.owner_user_id=p_actor_id and w.created_by=p_actor_id)
 or not exists(select 1 from public.billing_accounts b join public.billing_entitlements entitlement on entitlement.billing_account_id=b.id
   where b.id=p_target_billing_account_id and b.scope='individual' and b.owner_user_id=p_actor_id and entitlement.can_write)
 then return jsonb_build_object('status','denied'); end if;
 if p_account_ids is null or p_target_ids is null or p_target_keys is null
 or p_target_workspace_id is null or p_target_workspace_id=p_source_workspace_id
 or cardinality(p_account_ids) not between 1 and 10001
 or cardinality(p_target_ids) not between 1 and 20000 or cardinality(p_target_keys)>5000
 or coalesce(p_actor_id=any(p_account_ids),false) is not true
 or coalesce(p_target_workspace_id=any(p_target_ids),false) is not true
 or (select count(distinct v) from unnest(p_account_ids) v)<>cardinality(p_account_ids)
 or (select count(distinct v) from unnest(p_target_ids) v)<>cardinality(p_target_ids)
 or (select count(distinct v) from unnest(p_target_keys) v)<>cardinality(p_target_keys)
 or p_account_ids && p_target_ids
 or p_session_id=any(p_target_ids) or p_target_billing_account_id=any(p_target_ids)
 or exists(select 1 from unnest(p_target_keys) v where length(v) not between 1 and 1024)
 then return jsonb_build_object('status','invalid'); end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',q.id,
   'active',exists(select 1 from auth.users u join public.profiles p on p.id=u.id
     where u.id=q.id and u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null
       and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())),
   'roles',coalesce((select jsonb_agg(r.role order by r.role) from public.user_roles r
     where r.user_id=q.id and r.role in ('teacher','student')),'[]'::jsonb),
   'teacherApproved',coalesce(private.review_teacher_active(q.id),false)) order by q.id),'[]'::jsonb)
 into accounts from unnest(p_account_ids) q(id);
 -- Check every ID across all allocated entity tables, plus account/session and
 -- billing/organization namespaces. Includes soft-deleted and retained rows.
 with occupied as (
   select id from public.workspaces where id=any(p_target_ids)
   union select id from public.lessons where id=any(p_target_ids)
   union select id from public.problems where id=any(p_target_ids)
   union select id from public.problem_project_nodes where id=any(p_target_ids)
   union select id from public.problem_tests where id=any(p_target_ids)
   union select id from public.workspace_libraries where id=any(p_target_ids)
   union select id from public.publications where id=any(p_target_ids)
   union select id from public.publication_snapshots where id=any(p_target_ids)
   union select id from public.enrollments where id=any(p_target_ids)
   union select id from public.student_code_versions where id=any(p_target_ids)
   union select id from public.problem_attempts where id=any(p_target_ids)
   union select request_id from public.problem_attempts where request_id=any(p_target_ids)
   union select id from public.submissions where id=any(p_target_ids)
   union select request_id from public.submissions where request_id=any(p_target_ids)
   union select id from public.grading_runs where id=any(p_target_ids)
   union select request_id from public.grading_runs where request_id=any(p_target_ids)
   union select id from public.student_feedback where id=any(p_target_ids)
   union select id from public.resubmission_requests where id=any(p_target_ids)
   union select id from public.classroom_announcements where id=any(p_target_ids)
   union select id from public.workspace_versions where id=any(p_target_ids)
   union select request_id from public.storage_objects where request_id=any(p_target_ids)
   union select id from public.profiles where id=any(p_target_ids)
   union select id from auth.users where id=any(p_target_ids)
   union select id from auth.sessions where id=any(p_target_ids)
   union select id from public.billing_accounts where id=any(p_target_ids)
   union select id from public.organizations where id=any(p_target_ids)
 )
 select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'available',o.id is null) order by q.id),'[]'::jsonb)
 into ids from unnest(p_target_ids) q(id) left join occupied o on o.id=q.id;
 select coalesce(jsonb_agg(jsonb_build_object('key',q.key,'registryAvailable',
   not exists(select 1 from public.storage_objects o where o.object_key=q.key)) order by q.key),'[]'::jsonb)
 into keys from unnest(p_target_keys) q(key);
 -- Mirror the current storage reservation guard. Count retained and
 -- pending-delete bytes as well as active or expired reservations.
 select * into v_entitlement from public.billing_entitlements where billing_account_id=p_target_billing_account_id;
 if not found or v_entitlement.storage_bytes is null or v_entitlement.storage_bytes<0 or v_entitlement.can_write is distinct from true
 then return jsonb_build_object('status','denied'); end if;
 select coalesce(sum(case when o.status='ready' then o.size_bytes when o.status='reserved' then o.reserved_bytes
   when o.status='delete_pending' then coalesce(o.size_bytes,o.reserved_bytes) else 0 end),0),
   coalesce(sum(case when o.workspace_id=p_target_workspace_id then
     case when o.status in ('ready','delete_pending') then coalesce(o.size_bytes,o.reserved_bytes) else o.reserved_bytes end
     else 0 end),0)
 into used,workspace_used from public.storage_objects o
 where o.billing_account_id=p_target_billing_account_id and o.status<>'deleted';
 if private.is_free_launch_mode() and v_entitlement.scope='individual' and v_entitlement.access_state='free' then
   select * into lp from public.service_launch_policies where code='free_open_launch' and active=true;
   if found then file_limit:=lp.max_file_bytes;workspace_limit:=lp.max_workspace_storage_bytes; end if;
 end if;
 quota:=jsonb_build_object('accountLimitBytes',v_entitlement.storage_bytes::text,'accountUsedBytes',used::text,
   'workspaceUsedBytes',workspace_used::text,'workspaceLimitBytes',workspace_limit::text,'fileLimitBytes',file_limit::text);
 return jsonb_build_object('format','classtime.review.restore-target-evidence.v1',
   'actorId',p_actor_id,'sessionId',p_session_id,'sourceWorkspaceId',p_source_workspace_id,
   'targetWorkspaceId',p_target_workspace_id,'targetBillingAccountId',p_target_billing_account_id,
   'sessionLive',true,'sourceOwner',true,'sourceEdit',true,'sourcePersonal',true,
   'targetPersonal',true,'targetBillingOwnerId',p_actor_id,'targetBillingWritable',true,
   'accounts',accounts,'targetIds',ids,'targetKeys',keys,'quota',quota);
end $$;
revoke all on function api.review_restore_target_evidence(uuid,uuid,uuid,uuid,uuid,uuid[],uuid[],text[])
 from public,anon,authenticated,service_role;
grant execute on function api.review_restore_target_evidence(uuid,uuid,uuid,uuid,uuid,uuid[],uuid[],text[]) to service_role;
