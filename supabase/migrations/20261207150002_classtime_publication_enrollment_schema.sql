
alter table public.billing_accounts add column publication_revision bigint not null default 0;
create table public.publication_snapshots(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete restrict,
 version_number bigint not null check(version_number>0),
 source_draft_revision bigint not null check(source_draft_revision>0),
 created_by uuid not null references public.profiles(id) on delete restrict,
 student_manifest_key text not null,
 student_manifest_sha256 text not null check(student_manifest_sha256 ~ '^[0-9a-f]{64}$'),
 private_manifest_key text not null,
 private_manifest_sha256 text not null check(private_manifest_sha256 ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default now(),
 sealed_at timestamptz,
 unique(workspace_id,id),
 unique(workspace_id,version_number),
 check(starts_with(student_manifest_key,'published/'||workspace_id::text||'/'||id::text||'/student/')),
 check(starts_with(private_manifest_key,'published/'||workspace_id::text||'/'||id::text||'/private/')),
 check(sealed_at is null or sealed_at>=created_at)
);
create index publication_snapshots_creator_idx on public.publication_snapshots(created_by);
create table public.publication_snapshot_problems(
 workspace_id uuid not null,
 snapshot_id uuid not null,
 problem_id uuid not null,
 grading_version bigint not null check(grading_version>0),
 primary key(snapshot_id,problem_id),
 foreign key(workspace_id,snapshot_id) references public.publication_snapshots(workspace_id,id) on delete restrict,
 foreign key(workspace_id,problem_id) references public.problems(workspace_id,id) on delete restrict
);
create index snapshot_problems_problem_idx on public.publication_snapshot_problems(workspace_id,problem_id);
create index snapshot_problems_snapshot_idx on public.publication_snapshot_problems(workspace_id,snapshot_id);
create table public.publications(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null unique references public.workspaces(id) on delete restrict,
 snapshot_id uuid,
 status text not null default 'offline' check(status in ('offline','scheduled','published')),
 approval_required boolean not null default false,
 join_enabled boolean not null default true,
 scheduled_start_at timestamptz,
 scheduled_end_at timestamptz,
 published_at timestamptz,
 updated_at timestamptz not null default now(),
 enrollment_revision bigint not null default 0,
 unique(workspace_id,id),
 foreign key(workspace_id,snapshot_id) references public.publication_snapshots(workspace_id,id) on delete restrict,
 check(status='offline' or snapshot_id is not null),
 check(status<>'scheduled' or scheduled_start_at is not null),
 check(status<>'published' or published_at is not null),
 check(scheduled_end_at is null or scheduled_start_at is null or scheduled_end_at>scheduled_start_at),
 check(status<>'published' or scheduled_end_at is null or scheduled_end_at>published_at)
);
create index publications_snapshot_idx on public.publications(workspace_id,snapshot_id);
create index publications_schedule_idx on public.publications(status,scheduled_start_at,scheduled_end_at);
comment on table public.publications is 'One stable classroom per workspace. Re-publication changes snapshot pointer only. Scheduled start requires trusted worker; effective end is evaluated by time. Scheduled publication does not reserve quota.';
create table public.join_codes(
 id uuid primary key default gen_random_uuid(),
 publication_id uuid not null references public.publications(id) on delete restrict,
 code_digest text not null check(code_digest ~ '^[0-9a-f]{64}$'),
 issued_by uuid not null references public.profiles(id) on delete restrict,
 created_at timestamptz not null default now(),
 expires_at timestamptz,
 revoked_at timestamptz,
 check(expires_at is null or expires_at>created_at),
 check(revoked_at is null or revoked_at>=created_at)
);
create unique index join_codes_one_current on public.join_codes(publication_id) where revoked_at is null;
create unique index join_codes_global_current_digest on public.join_codes(code_digest) where revoked_at is null;
create index join_codes_publication_idx on public.join_codes(publication_id);
create index join_codes_issuer_idx on public.join_codes(issued_by);
comment on table public.join_codes is 'HMAC-SHA256 of six digit string with server-only secret. API generates cryptographically random code, rate limits guesses, handles collisions and rotates codes transactionally. Expired codes require revocation before reuse.';
create table public.enrollments(
 id uuid primary key default gen_random_uuid(),
 publication_id uuid not null,
 workspace_id uuid not null,
 student_id uuid not null references public.profiles(id) on delete restrict,
 status text not null default 'pending' check(status in ('pending','active','blocked','withdrawn','rejected')),
 requested_at timestamptz not null default now(),
 approved_at timestamptz,
 status_changed_at timestamptz not null default now(),
 unique(publication_id,student_id),
 unique(workspace_id,id),
 foreign key(workspace_id,publication_id) references public.publications(workspace_id,id) on delete restrict,
 check(status<>'active' or approved_at is not null)
);
create index enrollments_student_idx on public.enrollments(student_id);
create index enrollments_publication_status_idx on public.enrollments(publication_id,status);
create index enrollments_workspace_publication_idx on public.enrollments(workspace_id,publication_id);
create table public.enrollment_problem_visibility(
 workspace_id uuid not null,
 enrollment_id uuid not null,
 problem_id uuid not null,
 visible boolean not null,
 changed_by uuid not null references public.profiles(id) on delete restrict,
 updated_at timestamptz not null default now(),
 primary key(enrollment_id,problem_id),
 foreign key(workspace_id,enrollment_id) references public.enrollments(workspace_id,id) on delete restrict,
 foreign key(workspace_id,problem_id) references public.problems(workspace_id,id) on delete restrict
);
create index enrollment_visibility_problem_idx on public.enrollment_problem_visibility(workspace_id,problem_id);
create index enrollment_visibility_actor_idx on public.enrollment_problem_visibility(changed_by);
create index enrollment_visibility_enroll_idx on public.enrollment_problem_visibility(workspace_id,enrollment_id);
do $$ declare t text; begin
 foreach t in array array['publication_snapshots','publication_snapshot_problems','publications','join_codes','enrollments','enrollment_problem_visibility'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.%I to service_role',t);
 end loop;
end $$;
create view public.publication_status with(security_invoker=true) as
select p.id as publication_id,p.workspace_id,p.snapshot_id,p.status,p.approval_required,
 case when p.status='published' and p.published_at<=now() and (p.scheduled_end_at is null or p.scheduled_end_at>now()) and w.deleted_at is null and coalesce(e.can_write,false) then true else false end as is_live,
 (p.join_enabled and p.status='published' and p.published_at<=now() and (p.scheduled_end_at is null or p.scheduled_end_at>now()) and w.deleted_at is null and coalesce(e.can_write,false)) as can_join,
 p.scheduled_start_at,p.scheduled_end_at,e.max_students_per_workspace,e.max_published_workspaces,
 (select count(*) from public.enrollments en where en.publication_id=p.id and en.status='active') as active_students,
 (select count(*) from public.enrollments en where en.publication_id=p.id and en.status='pending') as pending_students
from public.publications p join public.workspaces w on w.id=p.workspace_id left join public.billing_entitlements e on e.billing_account_id=w.billing_account_id;
revoke all on public.publication_status from public,anon,authenticated;
grant select on public.publication_status to service_role;
