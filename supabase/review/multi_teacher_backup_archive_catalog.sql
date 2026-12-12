-- REVIEW ONLY. Install only on the disposable stack.
-- Legacy backup rows keep their existing retention and storage-reference semantics.
-- With no writer RPC at this stage, only the DB owner can seed a sealed fixture.
create table private.review_backup_archive_seals (
  backup_id uuid primary key references public.workspace_backups(id) on delete cascade,
  capture_id uuid not null unique,
  environment_id uuid not null,
  creator_id uuid not null references public.profiles(id) on delete restrict,
  owner_id uuid not null references public.profiles(id) on delete restrict,
  billing_account_id uuid not null references public.billing_accounts(id) on delete restrict,
  storage_request_id uuid not null unique,
  archive_format text not null check (archive_format = 'CTBK0001'),
  archive_created_at timestamptz not null check (archive_created_at = date_trunc('milliseconds', archive_created_at)),
  archive_bytes integer not null check (archive_bytes between 100 and 24000100),
  metadata_sha256 text not null check (metadata_sha256 ~ '^[a-f0-9]{64}$'),
  archive_internal_sha256 text not null check (archive_internal_sha256 ~ '^[a-f0-9]{64}$'),
  stored_bytes integer not null check (stored_bytes = archive_bytes + 40 and stored_bytes <= 25000000),
  stored_sha256 text not null check (stored_sha256 ~ '^[a-f0-9]{64}$'),
  encryption_format text not null check (encryption_format = 'CTBE0001'),
  key_version integer not null check (key_version > 0),
  foreign key (billing_account_id, storage_request_id)
    references public.storage_objects (billing_account_id, request_id) on delete restrict
);
alter table private.review_backup_archive_seals enable row level security;
revoke all on private.review_backup_archive_seals from public, anon, authenticated, service_role;

create function api.review_read_backup_archive_seal(
  p_actor_id uuid, p_session_id uuid, p_workspace_id uuid, p_backup_id uuid, p_environment_id uuid
) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_build_object(
      'evidence', jsonb_build_object(
        'format', 'classtime.review.archive-provenance.v1', 'archiveFormat', s.archive_format, 'state', 'sealed',
        'environmentId', s.environment_id, 'backupId', b.id, 'sourceWorkspaceId', w.id,
        'captureId', s.capture_id, 'ownerId', s.owner_id, 'sessionId', p_session_id,
        'draftRevision', b.draft_revision::text,
        'createdAt', to_char(s.archive_created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'byteLength', s.archive_bytes, 'metadataSha256', s.metadata_sha256, 'archiveSha256', s.archive_internal_sha256
      ),
      'creatorId', s.creator_id, 'billingAccountId', s.billing_account_id, 'kind', b.kind,
      'retainUntil', b.retain_until, 'objectKey', o.object_key, 'storageRequestId', o.request_id,
      'storedBytes', s.stored_bytes, 'storedSha256', s.stored_sha256,
      'encryptionFormat', s.encryption_format, 'keyVersion', s.key_version
    )
    from private.review_backup_archive_seals s
    join public.workspace_backups b on b.id = s.backup_id
    join public.workspaces w on w.id = b.workspace_id and w.billing_account_id = s.billing_account_id
    join public.billing_accounts a on a.id = w.billing_account_id
    join public.storage_objects o on o.object_key = b.object_key
      and o.request_id = s.storage_request_id and o.workspace_id = w.id and o.billing_account_id = a.id
    where s.backup_id = p_backup_id and w.id = p_workspace_id and s.environment_id = p_environment_id
      and s.owner_id = p_actor_id and s.creator_id = s.owner_id
      and w.created_by = s.owner_id and w.organization_id is null and w.deleted_at is null
      and a.scope = 'individual' and a.owner_user_id = s.owner_id
      and b.retain_until > statement_timestamp()
      and o.purpose = 'backup' and o.status = 'ready' and o.verified_at is not null
      and o.object_key = 'workspaces/' || w.id::text || '/backups/' || o.request_id::text
      and o.size_bytes = s.stored_bytes and o.sha256 = s.stored_sha256
      and private.review_worker_staff_access(p_actor_id,p_session_id,w.id,'owner')
      and private.review_worker_staff_access(p_actor_id,p_session_id,w.id,'edit')
  ), jsonb_build_object('status','denied'));
$$;
revoke all on function api.review_read_backup_archive_seal(uuid,uuid,uuid,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function api.review_read_backup_archive_seal(uuid,uuid,uuid,uuid,uuid) to service_role;
