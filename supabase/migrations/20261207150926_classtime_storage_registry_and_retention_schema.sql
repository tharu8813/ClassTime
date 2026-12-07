
alter table public.billing_accounts add column storage_revision bigint not null default 0;
alter table public.workspaces add constraint workspace_billing_identity unique(id,billing_account_id);
create table public.storage_objects(
 object_key text primary key check(length(object_key) between 1 and 1024 and object_key !~ '[[:cntrl:]]'),
 billing_account_id uuid not null references public.billing_accounts(id) on delete restrict,
 workspace_id uuid,
 request_id uuid not null,
 purpose text not null check(purpose in ('workspace_file','private_material','test','library','publication_student','publication_private','student_draft','submission','grading','workspace_version','student_version','backup','attachment','organization_logo')),
 status text not null default 'reserved' check(status in ('reserved','ready','delete_pending','deleted')),
 reserved_bytes bigint not null check(reserved_bytes>=0),
 size_bytes bigint check(size_bytes>=0 and size_bytes<=reserved_bytes),
 sha256 text check(sha256 ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default now(),
 reservation_expires_at timestamptz not null,
 verified_at timestamptz,
 delete_requested_at timestamptz,
 deleted_at timestamptz,
 unique(billing_account_id,request_id),
 foreign key(workspace_id,billing_account_id) references public.workspaces(id,billing_account_id) on delete restrict,
 check((purpose='organization_logo')=(workspace_id is null)),
 check(reservation_expires_at>created_at),
 check((size_bytes is null)=(sha256 is null) and (size_bytes is null)=(verified_at is null)),
 check(status<>'ready' or verified_at is not null),
 check(status<>'reserved' or verified_at is null),
 check((status in ('delete_pending','deleted'))=(delete_requested_at is not null)),
 check((status='deleted')=(deleted_at is not null))
);
create index storage_objects_account_status_idx on public.storage_objects(billing_account_id,status);
create index storage_objects_workspace_idx on public.storage_objects(workspace_id,billing_account_id);
create index storage_objects_expiry_idx on public.storage_objects(reservation_expires_at) where status='reserved';
create table public.storage_object_dependencies(
 parent_key text not null references public.storage_objects(object_key) on delete restrict,
 child_key text not null references public.storage_objects(object_key) on delete restrict,
 primary key(parent_key,child_key),
 check(parent_key<>child_key)
);
create index storage_dependencies_child_idx on public.storage_object_dependencies(child_key);
comment on table public.storage_object_dependencies is 'Manifest to underlying object pins. All transitive references must be registered before publication or submission is finalized. Do not remove links while parent is still retained.';
create table public.workspace_versions(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete restrict,
 draft_revision bigint not null check(draft_revision>0),
 object_key text not null references public.storage_objects(object_key) on delete restrict,
 created_by uuid not null references public.profiles(id) on delete restrict,
 created_at timestamptz not null default now(),
 retain_until timestamptz not null,
 label text not null default '' check(length(label)<=150),
 unique(workspace_id,draft_revision)
);
create index workspace_versions_object_idx on public.workspace_versions(object_key);
create index workspace_versions_actor_idx on public.workspace_versions(created_by);
create index workspace_versions_expiry_idx on public.workspace_versions(retain_until);
create table public.student_code_versions(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 enrollment_id uuid not null,
 problem_id uuid not null,
 snapshot_id uuid not null,
 draft_revision bigint not null check(draft_revision>0),
 object_key text not null references public.storage_objects(object_key) on delete restrict,
 created_at timestamptz not null default now(),
 retain_until timestamptz not null,
 foreign key(workspace_id,enrollment_id,problem_id) references public.student_progress(workspace_id,enrollment_id,problem_id) on delete restrict,
 foreign key(workspace_id,snapshot_id) references public.publication_snapshots(workspace_id,id) on delete restrict,
 foreign key(snapshot_id,problem_id) references public.publication_snapshot_problems(snapshot_id,problem_id) on delete restrict,
 unique(enrollment_id,problem_id,draft_revision)
);
create index student_code_versions_object_idx on public.student_code_versions(object_key);
create index student_code_versions_progress_idx on public.student_code_versions(workspace_id,enrollment_id,problem_id);
create index student_code_versions_snapshot_idx on public.student_code_versions(snapshot_id,problem_id);
create index student_code_versions_expiry_idx on public.student_code_versions(retain_until);
create table public.workspace_backups(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete restrict,
 draft_revision bigint not null check(draft_revision>0),
 object_key text not null references public.storage_objects(object_key) on delete restrict,
 kind text not null check(kind in ('automatic','pre_restore','manual')),
 created_at timestamptz not null default now(),
 retain_until timestamptz not null
);
create index workspace_backups_workspace_idx on public.workspace_backups(workspace_id,created_at desc);
create index workspace_backups_object_idx on public.workspace_backups(object_key);
create index workspace_backups_expiry_idx on public.workspace_backups(retain_until);
create table public.workspace_trash(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete restrict,
 deleted_at timestamptz not null,
 retain_until timestamptz not null check(retain_until>deleted_at),
 restored_at timestamptz,
 check(restored_at is null or (restored_at>=deleted_at and restored_at<retain_until))
);
create unique index workspace_trash_one_open on public.workspace_trash(workspace_id) where restored_at is null;
create index workspace_trash_workspace_idx on public.workspace_trash(workspace_id);
create index workspace_trash_expiry_idx on public.workspace_trash(retain_until) where restored_at is null;
create view public.storage_usage with(security_invoker=true) as
select a.id as billing_account_id,e.effective_plan_code,e.access_state,e.storage_bytes as limit_bytes,
 coalesce(x.used,0) as used_bytes,coalesce(x.reserved,0) as reserved_bytes,coalesce(x.cleanup,0) as cleanup_pending_bytes,
 greatest(e.storage_bytes-coalesce(x.used,0)-coalesce(x.reserved,0)-coalesce(x.cleanup,0),0) as available_bytes,
 greatest(coalesce(x.used,0)+coalesce(x.reserved,0)+coalesce(x.cleanup,0)-e.storage_bytes,0) as over_limit_bytes
from public.billing_accounts a join public.billing_entitlements e on e.billing_account_id=a.id
left join lateral (
 select sum(o.size_bytes) filter(where o.status='ready') as used,
 sum(o.reserved_bytes) filter(where o.status='reserved') as reserved,
 sum(coalesce(o.size_bytes,o.reserved_bytes)) filter(where o.status='delete_pending') as cleanup
 from public.storage_objects o where o.billing_account_id=a.id and o.status<>'deleted'
) x on true;
create view public.storage_live_references with(security_invoker=true) as
select object_key,'problem_project_nodes'::text as source from public.problem_project_nodes where object_key is not null
union all select answer_object_key,'problem_private_materials' from public.problem_private_materials where answer_object_key is not null
union all select payload_object_key,'problem_tests' from public.problem_tests
union all select object_key,'workspace_libraries' from public.workspace_libraries
union all select student_manifest_key,'publication_student' from public.publication_snapshots
union all select private_manifest_key,'publication_private' from public.publication_snapshots
union all select draft_object_key,'student_progress' from public.student_progress where draft_object_key is not null
union all select manifest_object_key,'submissions' from public.submissions
union all select details_object_key,'grading_runs' from public.grading_runs where details_object_key is not null
union all select logo_object_key,'organizations' from public.organizations where logo_object_key is not null
union all select object_key,'workspace_versions' from public.workspace_versions
union all select object_key,'student_code_versions' from public.student_code_versions
union all select object_key,'workspace_backups' from public.workspace_backups
union all select d.child_key,'manifest_dependency' from public.storage_object_dependencies d join public.storage_objects p on p.object_key=d.parent_key where p.status<>'deleted';
create view public.storage_cleanup_candidates with(security_invoker=true) as
select o.object_key,o.billing_account_id,o.workspace_id,o.status,coalesce(o.size_bytes,o.reserved_bytes) as charged_bytes
from public.storage_objects o
where (o.status='reserved' and o.reservation_expires_at<=now() or o.status='ready' and o.verified_at<=now()-interval '24 hours' or o.status='delete_pending')
and not exists(select 1 from public.storage_live_references r where r.object_key=o.object_key);
do $$ declare t text; begin
 foreach t in array array['storage_objects','storage_object_dependencies','workspace_versions','student_code_versions','workspace_backups','workspace_trash'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.%I to service_role',t);
 end loop;
end $$;
revoke delete on public.storage_objects from service_role;
revoke update,delete on public.storage_object_dependencies from service_role;
revoke update on public.workspace_versions,public.student_code_versions,public.workspace_backups from service_role;
revoke all on public.storage_usage,public.storage_live_references,public.storage_cleanup_candidates from public,anon,authenticated;
grant select on public.storage_usage,public.storage_live_references,public.storage_cleanup_candidates to service_role;
