-- REVIEW ONLY. Run after the 55-migration replay inside a rollback transaction.
-- No role grants, active workspace shares, API RPCs, or singleton changes.
create table private.teacher_applications (
  id uuid primary key default gen_random_uuid(),
  applicant_id uuid not null references public.profiles(id) on delete restrict,
  status text not null default 'pending' check (status in ('pending','approved','rejected','withdrawn')),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references public.profiles(id) on delete restrict,
  unique (id, applicant_id),
  check (
    (status='pending' and decided_at is null and decided_by is null)
    or (status in ('approved','rejected') and decided_at is not null and decided_by is not null and decided_by<>applicant_id)
    or (status='withdrawn' and decided_at is not null and decided_by=applicant_id)
  ),
  check (decided_at is null or decided_at>=requested_at)
);
create unique index teacher_applications_one_pending
  on private.teacher_applications(applicant_id) where status='pending';
create index teacher_applications_review_queue
  on private.teacher_applications(status, requested_at, id);

create table private.approved_teachers (
  user_id uuid primary key references public.profiles(id) on delete restrict,
  application_id uuid not null unique,
  status text not null check (status in ('active','suspended','revoked')),
  status_changed_at timestamptz not null default now(),
  status_changed_by uuid not null references public.profiles(id) on delete restrict,
  foreign key (application_id,user_id) references private.teacher_applications(id,applicant_id) on delete restrict,
  check (status_changed_by<>user_id)
);

-- Identity-bound invitation records only; acceptance does not grant shares yet.
create table private.classroom_teacher_invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete restrict,
  inviter_id uuid not null references public.profiles(id) on delete restrict,
  invitee_id uuid not null references public.profiles(id) on delete restrict,
  status text not null default 'pending' check (status in ('pending','accepted','declined','canceled','expired','revoked')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  responded_at timestamptz,
  ended_at timestamptz,
  check (inviter_id<>invitee_id),
  check (expires_at>created_at),
  check (responded_at is null or (responded_at>=created_at and responded_at<expires_at)),
  check (ended_at is null or (ended_at>=created_at and (responded_at is null or ended_at>=responded_at))),
  check (
    (status='pending' and responded_at is null and ended_at is null)
    or (status in ('accepted','declined') and responded_at is not null and ended_at is null)
    or (status='revoked' and responded_at is not null and ended_at is not null)
    or (status='canceled' and responded_at is null and ended_at is not null)
    or (status='expired' and responded_at is null and ended_at is not null and ended_at>=expires_at)
  )
);
create unique index classroom_teacher_invitations_one_open
  on private.classroom_teacher_invitations(workspace_id,invitee_id) where status in ('pending','accepted');
create index classroom_teacher_invitations_inbox
  on private.classroom_teacher_invitations(invitee_id,status,created_at,id);

alter table private.teacher_applications enable row level security;
alter table private.approved_teachers enable row level security;
alter table private.classroom_teacher_invitations enable row level security;
revoke all on private.teacher_applications,private.approved_teachers,private.classroom_teacher_invitations
  from public,anon,authenticated,service_role;
-- No direct server writes. Approval/acceptance and audit RPCs are a later review.
grant select on private.teacher_applications,private.approved_teachers,private.classroom_teacher_invitations to service_role;
create policy teacher_applications_service_read on private.teacher_applications for select to service_role using (true);
create policy approved_teachers_service_read on private.approved_teachers for select to service_role using (true);
create policy classroom_teacher_invitations_service_read on private.classroom_teacher_invitations for select to service_role using (true);

-- Candidate predicate ONLY. Email confirmation and live session must be verified
-- by future approval and request guards; this does not replace those checks.
create function private.has_reviewed_teacher_approval(p_user_id uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists (
    select 1 from private.approved_teachers t
    join private.teacher_applications a on a.id=t.application_id and a.applicant_id=t.user_id
    join public.user_roles r on r.user_id=t.user_id and r.role='teacher'
    where t.user_id=p_user_id and t.status='active' and a.status='approved'
  )
$$;
revoke all on function private.has_reviewed_teacher_approval(uuid) from public,anon,authenticated,service_role;
grant execute on function private.has_reviewed_teacher_approval(uuid) to service_role;
