-- REVIEW ONLY. Server-authored draft version candidate, not a full course backup.
-- Preserve the exact SQL JSON text to avoid a JS number round trip.
create function api.review_capture_workspace_version_source(
  p_actor_id uuid,p_session_id uuid,p_workspace_id uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare src jsonb; manifest_text text; field_name text;
begin
  src:=api.review_capture_backup_draft_source(p_actor_id,p_session_id,p_workspace_id);
  if src->>'status' is distinct from 'ok' then return src; end if;
  -- Exact decimal revisions in the stored manifest, including grading versions.
  src:=jsonb_set(src,'{draft,workspace,draftRevision}',to_jsonb(src->>'draftRevision'));
  src:=jsonb_set(src,'{draft,problems}',(
    select coalesce(jsonb_agg(jsonb_set(p.value,'{gradingVersion}',to_jsonb(p.value->>'gradingVersion')) order by p.ordinality),'[]'::jsonb)
    from jsonb_array_elements(src->'draft'->'problems') with ordinality p(value,ordinality)
  ));
  -- Existing draft DTO has non-unique ordering (positions/path/name) and
  -- some unordered arrays. Canonicalize rows; positions remain in each row.
  foreach field_name in array array['lessons','problems','projectNodes','tests','libraries','problemLibraries','privateMaterials'] loop
    src:=jsonb_set(src,array['draft',field_name],(
      select coalesce(jsonb_agg(j.value order by j.value::text collate "C"),'[]'::jsonb)
      from jsonb_array_elements(src->'draft'->field_name) j(value)
    ));
  end loop;
  manifest_text:=jsonb_build_object('format','classtime.review.workspace-version.v1',
    'workspaceId',p_workspace_id,'draftRevision',src->>'draftRevision','source',src)::text;
  if octet_length(manifest_text)>10000000 then return jsonb_build_object('status','too_large'); end if;
  return jsonb_build_object('status','ok','draftRevision',src->>'draftRevision',
    'manifestText',manifest_text,'sha256',encode(sha256(convert_to(manifest_text,'UTF8')),'hex'),
    'sizeBytes',octet_length(convert_to(manifest_text,'UTF8')));
end $$;

-- Recompute under the draft lock. Never trust a client-supplied inventory,
-- and never attach edges to an already referenced historical manifest.
create function api.review_seal_workspace_version(
  p_actor_id uuid,p_session_id uuid,p_workspace_id uuid,p_expected_revision bigint,
  p_object_request_id uuid,p_manifest_sha256 text,p_label text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  ws public.workspaces%rowtype;
  src jsonb; manifest jsonb; parent public.storage_objects%rowtype;
  item jsonb; dep public.storage_objects%rowtype; result jsonb;
begin
  if private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'owner') is distinct from true
     or private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'edit') is distinct from true then
    return jsonb_build_object('status','denied');
  end if;
  select * into ws from public.workspaces w where w.id=p_workspace_id and w.deleted_at is null for update;
  if not found then return jsonb_build_object('status','denied'); end if;
  if ws.draft_revision is distinct from p_expected_revision then return jsonb_build_object('status','stale'); end if;
  if exists(select 1 from public.workspace_versions v where v.workspace_id=p_workspace_id and v.draft_revision=ws.draft_revision) then
    return jsonb_build_object('status','already_exists');
  end if;
  perform 1 from public.billing_accounts b where b.id=ws.billing_account_id for update;
  src:=api.review_capture_workspace_version_source(p_actor_id,p_session_id,p_workspace_id);
  if src->>'status' is distinct from 'ok' then return src; end if;
  if src->>'sha256' is distinct from p_manifest_sha256 then return jsonb_build_object('status','stale'); end if;
  if p_label is null or length(p_label)>150 then return jsonb_build_object('status','invalid_source'); end if;
  select * into parent from public.storage_objects o where o.request_id=p_object_request_id for update;
  if not found or parent.workspace_id is distinct from p_workspace_id
    or parent.billing_account_id is distinct from ws.billing_account_id
    or parent.purpose<>'workspace_version' or parent.status<>'ready'
    or parent.sha256 is distinct from p_manifest_sha256 or parent.size_bytes is distinct from (src->>'sizeBytes')::bigint
    or parent.object_key<>'workspaces/'||p_workspace_id::text||'/versions/'||p_object_request_id::text
    or exists(select 1 from public.storage_live_references r where r.object_key=parent.object_key)
    or exists(select 1 from public.storage_object_dependencies d where d.parent_key=parent.object_key) then
    return jsonb_build_object('status','invalid_source');
  end if;
  manifest:=(src->>'manifestText')::jsonb;
  -- First validate every dependency, before any mutation.
  for item in select value from jsonb_array_elements(manifest->'source'->'objects') loop
    select * into dep from public.storage_objects o where o.object_key=item->>'key' for share;
    if not found or dep.workspace_id is distinct from p_workspace_id or dep.billing_account_id is distinct from ws.billing_account_id
      or dep.request_id::text is distinct from item->>'objectRequestId' or dep.status<>'ready'
      or dep.purpose is distinct from item->>'purpose' or dep.sha256 is distinct from item->>'sha256'
      or dep.size_bytes is distinct from (item->>'sizeBytes')::bigint then
      return jsonb_build_object('status','invalid_source');
    end if;
  end loop;
  insert into public.storage_object_dependencies(parent_key,child_key)
    select parent.object_key,j.value->>'key' from jsonb_array_elements(manifest->'source'->'objects') j(value);
  -- Existing retention trigger and version insert; the workspace lock
  -- serializes one-version-per-revision checks in this candidate.
  select to_jsonb(v)||jsonb_build_object('can_restore',false) into strict result
    from api.create_workspace_version(p_actor_id,p_workspace_id,p_expected_revision,p_object_request_id,p_label) v;
  return jsonb_build_object('status','ok','row',result);
end $$;
revoke all on function api.review_capture_workspace_version_source(uuid,uuid,uuid),
  api.review_seal_workspace_version(uuid,uuid,uuid,bigint,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function api.review_capture_workspace_version_source(uuid,uuid,uuid),
  api.review_seal_workspace_version(uuid,uuid,uuid,bigint,uuid,text,text) to service_role;
