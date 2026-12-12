-- REVIEW ONLY. Service-owned compensation for an expired unsealed job.
-- Both status changes are guarded by the existing storage registry.
create function api.review_backup_archive_cleanup(
  p_environment_id uuid, p_job_id uuid, p_result text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job private.review_backup_archive_jobs%rowtype;
  v_object public.storage_objects%rowtype;
begin
  if p_result is not null and p_result not in ('absent','removed','foreign') then
    return jsonb_build_object('status','conflict');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_job_id::text, 187));
  select * into v_job from private.review_backup_archive_jobs
    where id = p_job_id and environment_id = p_environment_id for update;
  if not found or v_job.state = 'sealed' then return jsonb_build_object('status','ineligible'); end if;
  if v_job.state = 'cleaned' then return jsonb_build_object('status',v_job.cleanup_result); end if;
  select * into v_object from public.storage_objects where object_key = v_job.object_key
    and request_id = v_job.request_id and purpose = 'backup' and workspace_id = v_job.workspace_id
    and billing_account_id = v_job.billing_account_id for update;
  if not found or v_object.reservation_expires_at > now() then
    return jsonb_build_object('status','ineligible');
  end if;
  if v_job.state = 'reserved' and p_result is null and v_object.status = 'reserved' then
    update private.review_backup_archive_jobs set state = 'cleanup_pending' where id = p_job_id;
    update public.storage_objects set status = 'delete_pending' where object_key = v_job.object_key;
    return jsonb_build_object('status','claimed','objectKey',v_job.object_key,'workspaceId',v_job.workspace_id,
      'requestId',v_job.request_id,'writeToken',v_job.write_token);
  end if;
  if v_job.state <> 'cleanup_pending' or v_object.status <> 'delete_pending' then
    return jsonb_build_object('status','conflict');
  end if;
  if p_result is null then
    return jsonb_build_object('status','claimed','objectKey',v_job.object_key,'workspaceId',v_job.workspace_id,
      'requestId',v_job.request_id,'writeToken',v_job.write_token);
  end if;
  update private.review_backup_archive_jobs set state='cleaned',cleanup_result=p_result where id = p_job_id;
  update public.storage_objects set status = 'deleted' where object_key = v_job.object_key;
  return jsonb_build_object('status',p_result);
end;
$$;
revoke all on function api.review_backup_archive_cleanup(uuid,uuid,text) from public, anon, authenticated, service_role;
grant execute on function api.review_backup_archive_cleanup(uuid,uuid,text) to service_role;

create function api.review_expired_backup_archive_jobs(p_environment_id uuid, p_limit integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(q.id order by q.reservation_expires_at,q.id),'[]'::jsonb)
  from (
    select j.id,o.reservation_expires_at from private.review_backup_archive_jobs j
    join public.storage_objects o on o.object_key = j.object_key and o.workspace_id = j.workspace_id
      and o.billing_account_id = j.billing_account_id and o.request_id = j.request_id and o.purpose = 'backup'
    where j.environment_id = p_environment_id and o.reservation_expires_at <= now()
      and ((j.state = 'reserved' and o.status = 'reserved')
        or (j.state = 'cleanup_pending' and o.status = 'delete_pending'))
    order by o.reservation_expires_at,j.id
    limit greatest(1,least(coalesce(p_limit,25),100))
  ) q;
$$;
revoke all on function api.review_expired_backup_archive_jobs(uuid,integer) from public, anon, authenticated, service_role;
grant execute on function api.review_expired_backup_archive_jobs(uuid,integer) to service_role;
