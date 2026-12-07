
create table public.workspaces(
 id uuid primary key default gen_random_uuid(),
 billing_account_id uuid not null references public.billing_accounts(id) on delete restrict,
 organization_id uuid,
 created_by uuid not null references public.profiles(id) on delete restrict,
 title text not null check(length(btrim(title)) between 1 and 150),
 description text not null default '' check(length(description)<=20000),
 settings jsonb not null default '{}'::jsonb check(jsonb_typeof(settings)='object'),
 source_schema_version integer check(source_schema_version between 1 and 3),
 legacy_id text check(legacy_id ~ '^[A-Za-z0-9_-]{1,100}$'),
 draft_revision bigint not null default 1 check(draft_revision>0),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 deleted_at timestamptz,
 foreign key(organization_id,billing_account_id) references public.organizations(id,billing_account_id) on delete restrict
);
create index workspaces_billing_idx on public.workspaces(billing_account_id);
create index workspaces_org_idx on public.workspaces(organization_id,billing_account_id);
create index workspaces_creator_idx on public.workspaces(created_by);
comment on table public.workspaces is 'Draft only; publication uses immutable snapshots, implemented in step 7-6. Organization owns its workspace independently of creator. No tier-based count limit on drafts.';
create table public.lessons(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete restrict,
 legacy_id text check(legacy_id ~ '^[A-Za-z0-9_-]{1,100}$'),
 title text not null check(length(btrim(title)) between 1 and 150),
 settings jsonb not null default '{}'::jsonb check(jsonb_typeof(settings)='object'),
 position integer not null check(position>=0),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 deleted_at timestamptz,
 unique(workspace_id,id)
);
create unique index lessons_active_position on public.lessons(workspace_id,position) where deleted_at is null;
create unique index lessons_legacy_id on public.lessons(workspace_id,lower(legacy_id)) where legacy_id is not null;
create table public.problems(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 lesson_id uuid not null,
 legacy_id text check(legacy_id ~ '^[A-Za-z0-9_-]{1,100}$'),
 title text not null check(length(btrim(title)) between 1 and 150),
 description text not null default '' check(length(description)<=20000),
 problem_type text not null check(problem_type in ('choice','blank','short','theory','console','method','class')),
 language text check(language in ('java','python','c','cpp','csharp')),
 points numeric(12,4) not null default 10 check(points>0 and points<=10000),
 position integer not null check(position>=0),
 difficulty text check(difficulty in ('beginner','intermediate','advanced')),
 learning_objectives text not null default '' check(length(learning_objectives)<=10000),
 hint text not null default '' check(length(hint)<=10000),
 examples jsonb not null default '[]'::jsonb check(jsonb_typeof(examples)='array'),
 settings jsonb not null default '{}'::jsonb check(jsonb_typeof(settings)='object'),
 quiz_prompt jsonb check(quiz_prompt is null or jsonb_typeof(quiz_prompt)='object'),
 project_settings jsonb not null default '{}'::jsonb check(jsonb_typeof(project_settings)='object'),
 assessment_mode text not null default 'learning' check(assessment_mode in ('learning','assignment','assessment')),
 require_identity_confirmation boolean not null default false,
 ai_help boolean not null default false,
 ai_tutor_guidance text not null default '' check(length(ai_tutor_guidance)<=2000),
 deferred_grading boolean not null default false,
 grading_version bigint not null default 1 check(grading_version>0),
 allow_student_create_file boolean not null default false,
 allow_student_create_folder boolean not null default false,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 deleted_at timestamptz,
 foreign key(workspace_id,lesson_id) references public.lessons(workspace_id,id) on delete restrict,
 unique(workspace_id,id),
 check(not require_identity_confirmation or assessment_mode='assessment'),
 check(problem_type in ('console','method','class') or (not deferred_grading and not allow_student_create_file and not allow_student_create_folder and assessment_mode<>'assignment')),
 check(problem_type<>'theory' or assessment_mode='learning'),
 check(problem_type not in ('console','method','class') or quiz_prompt is null)
);
create unique index problems_active_position on public.problems(lesson_id,position) where deleted_at is null;
create unique index problems_legacy_id on public.problems(workspace_id,lower(legacy_id)) where legacy_id is not null;
create index problems_workspace_lesson_idx on public.problems(workspace_id,lesson_id);
create table public.problem_private_materials(
 problem_id uuid primary key,
 workspace_id uuid not null,
 teacher_notes text not null default '' check(length(teacher_notes)<=20000),
 answer_object_key text,
 answer_sha256 text check(answer_sha256 ~ '^[0-9a-f]{64}$'),
 grading_settings jsonb not null default '{}'::jsonb check(jsonb_typeof(grading_settings)='object'),
 foreign key(workspace_id,problem_id) references public.problems(workspace_id,id) on delete restrict,
 check((answer_object_key is null)=(answer_sha256 is null)),
 check(answer_object_key is null or starts_with(answer_object_key,'workspaces/'||workspace_id::text||'/private/'))
);
create index problem_private_workspace_idx on public.problem_private_materials(workspace_id,problem_id);
create table public.problem_project_nodes(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 problem_id uuid not null,
 legacy_id text check(legacy_id ~ '^[A-Za-z0-9_-]{1,100}$'),
 path text not null check(length(path) between 1 and 240 and path !~ '[[:cntrl:]\\:<>\"|?*]' and path !~ '(^|/)(\.{1,2}|)(/|$)' and path !~ '[. ](/|$)' and path !~* '(^|/)(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|/|$)'),
 node_type text not null check(node_type in ('file','folder')),
 object_key text,
 sha256 text check(sha256 ~ '^[0-9a-f]{64}$'),
 size_bytes bigint check(size_bytes>=0),
 read_only boolean not null default false,
 allow_student_delete boolean not null default false,
 allow_student_rename boolean not null default false,
 required_gui_form jsonb check(required_gui_form is null or jsonb_typeof(required_gui_form)='object'),
 foreign key(workspace_id,problem_id) references public.problems(workspace_id,id) on delete restrict,
 check((node_type='folder' and object_key is null and sha256 is null and size_bytes is null and required_gui_form is null) or (node_type='file' and object_key is not null and sha256 is not null and size_bytes is not null)),
 check(required_gui_form is null or (not allow_student_delete and not allow_student_rename)),
 check(object_key is null or starts_with(object_key,'workspaces/'||workspace_id::text||'/student/'))
);
create unique index project_nodes_path_unique on public.problem_project_nodes(problem_id,lower(path));
create unique index project_nodes_legacy_id on public.problem_project_nodes(workspace_id,lower(legacy_id)) where legacy_id is not null;
create index project_nodes_workspace_problem_idx on public.problem_project_nodes(workspace_id,problem_id);
create table public.problem_tests(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 problem_id uuid not null,
 legacy_id text check(legacy_id ~ '^[A-Za-z0-9_-]{1,100}$'),
 test_type text not null check(test_type in ('console','method','junit','unittest','gui')),
 visibility text not null default 'public' check(visibility in ('public','hidden')),
 official_only boolean not null default false,
 weight numeric(12,4) not null check(weight>0 and weight<=10000),
 required boolean not null default false,
 position integer not null check(position>=0),
 payload_object_key text not null,
 sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
 size_bytes bigint not null check(size_bytes>=0),
 foreign key(workspace_id,problem_id) references public.problems(workspace_id,id) on delete restrict,
 unique(problem_id,position),
 check(starts_with(payload_object_key,'workspaces/'||workspace_id::text||'/private/')),
 check(visibility<>'hidden' or official_only)
);
create index problem_tests_workspace_problem_idx on public.problem_tests(workspace_id,problem_id);
create unique index problem_tests_legacy_id on public.problem_tests(workspace_id,lower(legacy_id)) where legacy_id is not null;
create table public.workspace_libraries(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete restrict,
 legacy_id text check(legacy_id ~ '^[A-Za-z0-9_-]{1,100}$'),
 name text not null check(length(name) between 1 and 100 and name !~ '[[:cntrl:]/\\:<>\"|?*]' and name ~* '\.(jar|dll)$'),
 purpose text not null check(purpose in ('junit','classpath','assembly')),
 object_key text not null,
 sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
 size_bytes bigint not null check(size_bytes>=0),
 unique(workspace_id,id),
 check((purpose='assembly' and name ~* '\.dll$') or (purpose in ('junit','classpath') and name ~* '\.jar$')),
 check(starts_with(object_key,'workspaces/'||workspace_id::text||'/private/'))
);
create unique index workspace_libraries_legacy_id on public.workspace_libraries(workspace_id,lower(legacy_id)) where legacy_id is not null;
create table public.problem_libraries(
 workspace_id uuid not null,
 problem_id uuid not null,
 library_id uuid not null,
 primary key(problem_id,library_id),
 foreign key(workspace_id,problem_id) references public.problems(workspace_id,id) on delete restrict,
 foreign key(workspace_id,library_id) references public.workspace_libraries(workspace_id,id) on delete restrict
);
create index problem_libraries_workspace_problem_idx on public.problem_libraries(workspace_id,problem_id);
create index problem_libraries_workspace_library_idx on public.problem_libraries(workspace_id,library_id);
create table public.workspace_shares(
 workspace_id uuid not null references public.workspaces(id) on delete restrict,
 grantee_user_id uuid not null references public.profiles(id) on delete restrict,
 granted_by uuid not null references public.profiles(id) on delete restrict,
 permission text not null check(permission in ('clone','edit','grade')),
 created_at timestamptz not null default now(),
 revoked_at timestamptz,
 check(revoked_at is null or revoked_at>=created_at),
 primary key(workspace_id,grantee_user_id,permission)
);
create index workspace_shares_grantee_idx on public.workspace_shares(grantee_user_id);
create index workspace_shares_grantor_idx on public.workspace_shares(granted_by);
comment on table public.workspace_shares is 'Clone sharing is available all tiers; edit/grade requires Education licensed active institution teacher. Backend must validate grantor authority and entitlement on each use.';
do $$ declare t text; begin
 foreach t in array array['workspaces','lessons','problems','problem_private_materials','problem_project_nodes','problem_tests','workspace_libraries','problem_libraries','workspace_shares'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.%I to service_role',t);
 end loop;
end $$;
