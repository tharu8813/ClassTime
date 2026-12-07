
alter table public.plans add constraint plans_code_scope_unique unique(code,billing_scope);
create table public.billing_accounts(
 id uuid primary key default gen_random_uuid(),
 scope text not null check(scope in ('individual','organization')),
 owner_user_id uuid references public.profiles(id) on delete restrict,
 created_at timestamptz not null default now(),
 check((scope='individual' and owner_user_id is not null) or (scope='organization' and owner_user_id is null)),
 unique(owner_user_id), unique(id,scope)
);
comment on table public.billing_accounts is 'Organization account will be linked one-to-one to organizations in step 7-4. No organization account provisioned yet.';
create table public.subscription_policies(
 id boolean primary key default true check(id),
 payment_grace_days integer not null check(payment_grace_days>=0),
 organization_grace_days integer not null check(organization_grace_days>=0),
 pro_trial_days integer not null check(pro_trial_days>0),
 trial_requires_payment_method boolean not null,
 trial_auto_renews boolean not null,
 trial_addons_allowed boolean not null,
 launch_first_payment_discount_percent integer not null check(launch_first_payment_discount_percent between 0 and 100),
 beta_pro_months integer not null check(beta_pro_months>=0)
);
insert into public.subscription_policies values(true,7,30,30,false,false,false,30,3);
create table public.subscriptions(
 id uuid primary key default gen_random_uuid(),
 billing_account_id uuid not null,
 billing_scope text not null,
 plan_code text not null check(plan_code in ('pro','education')),
 source text not null check(source in ('paid','trial','beta','manual')),
 billing_cycle text not null check(billing_cycle in ('monthly','annual','none')),
 status text not null check(status in ('active','past_due','ended','revoked')),
 period_start timestamptz not null,
 period_end timestamptz not null,
 payment_failed_at timestamptz,
 payment_grace_until timestamptz,
 cancel_at_period_end boolean not null default false,
 ended_at timestamptz,
 closed_at timestamptz,
 unit_price_krw integer not null check(unit_price_krw>=0),
 created_at timestamptz not null default now(),
 foreign key(billing_account_id,billing_scope) references public.billing_accounts(id,scope) on delete restrict,
 foreign key(plan_code,billing_scope) references public.plans(code,billing_scope) on delete restrict,
 check(period_end>period_start),
 check((source='paid' and billing_cycle in ('monthly','annual')) or (source<>'paid' and billing_cycle='none' and unit_price_krw=0)),
 check(source not in ('trial','beta') or plan_code='pro'),
 check(source<>'trial' or (period_end=period_start+interval '720 hours' and cancel_at_period_end)),
 check(status<>'past_due' or (source='paid' and payment_failed_at is not null and payment_grace_until is not null and payment_grace_until=payment_failed_at+interval '168 hours')),
 check((payment_failed_at is null and payment_grace_until is null) or (payment_failed_at is not null and payment_grace_until=payment_failed_at+interval '168 hours')),
 check(status not in ('ended','revoked') or ended_at is not null),
 check(closed_at is null or status in ('ended','revoked')),
 unique(id,plan_code,source,billing_cycle),
 unique(id,billing_account_id)
);
create unique index subscriptions_one_open_account on public.subscriptions(billing_account_id) where closed_at is null;
create index subscriptions_account_idx on public.subscriptions(billing_account_id);
create table public.trial_claims(
 user_id uuid primary key references public.profiles(id) on delete restrict,
 subscription_id uuid not null unique references public.subscriptions(id) on delete restrict,
 claimed_at timestamptz not null default now()
);
comment on table public.trial_claims is 'Account-level one-time claim. Trusted backend must atomically create matching personal Pro trial and claim; no automatic trial granted.';
create table public.licenses(
 id uuid primary key default gen_random_uuid(),
 billing_account_id uuid not null references public.billing_accounts(id) on delete restrict,
 user_id uuid not null references public.profiles(id) on delete restrict,
 assigned_at timestamptz not null default now(),
 revoked_at timestamptz,
 check(revoked_at is null or revoked_at>=assigned_at)
);
create unique index licenses_one_active_user on public.licenses(billing_account_id,user_id) where revoked_at is null;
create index licenses_user_idx on public.licenses(user_id);
comment on table public.licenses is 'Teacher seat assignment only. Backend must check teacher role, organization membership and effective seat cap in a serialized transaction. Management-only accounts do not receive seats.';
create table public.addons(
 code text primary key,
 name_ko text not null,
 metric text not null check(metric in ('storage_bytes','published_workspaces','students_per_workspace','teacher_seats','workspace_history_days','student_history_days','trash_retention_days')),
 increment bigint not null check(increment>0),
 monthly_price integer not null check(monthly_price>0),
 annual_price integer not null check(annual_price>0),
 active boolean not null default true
);
create table public.plan_addons(
 plan_code text not null references public.plans(code) on delete restrict,
 addon_code text not null references public.addons(code) on delete restrict,
 primary key(plan_code,addon_code),
 check(plan_code in ('pro','education'))
);
create index plan_addons_addon_idx on public.plan_addons(addon_code);
create table public.subscription_addons(
 id uuid primary key default gen_random_uuid(),
 subscription_id uuid not null,
 plan_code text not null,
 source text not null default 'paid' check(source='paid'),
 billing_cycle text not null check(billing_cycle in ('monthly','annual')),
 addon_code text not null,
 quantity integer not null check(quantity>0),
 unit_price_krw integer not null check(unit_price_krw>0),
 period_start timestamptz not null,
 period_end timestamptz not null,
 cancel_at_period_end boolean not null default false,
 revoked_at timestamptz,
 created_at timestamptz not null default now(),
 check(period_end>period_start),
 foreign key(subscription_id,plan_code,source,billing_cycle) references public.subscriptions(id,plan_code,source,billing_cycle) on delete restrict,
 foreign key(plan_code,addon_code) references public.plan_addons(plan_code,addon_code) on delete restrict
);
create index subscription_addons_subscription_idx on public.subscription_addons(subscription_id);
create index subscription_addons_catalog_idx on public.subscription_addons(plan_code,addon_code);
comment on table public.subscription_addons is 'Recurring add-on purchases billed with base plan; quantity supports repeat purchases. Student quota increments apply to every workspace in account.';
insert into public.addons(code,name_ko,metric,increment,monthly_price,annual_price) values
('storage_5gb','저장 공간 5GB 추가','storage_bytes',5000000000,990,9900),
('storage_10gb','저장 공간 10GB 추가','storage_bytes',10000000000,1900,19000),
('storage_25gb','저장 공간 25GB 추가','storage_bytes',25000000000,3900,39000),
('storage_50gb','저장 공간 50GB 추가','storage_bytes',50000000000,6900,69000),
('storage_100gb','저장 공간 100GB 추가','storage_bytes',100000000000,11900,119000),
('storage_500gb','저장 공간 500GB 추가','storage_bytes',500000000000,49900,499000),
('publish_5','동시 게시 5개 추가','published_workspaces',5,1900,19000),
('publish_10','동시 게시 10개 추가','published_workspaces',10,3500,35000),
('students_10','워크스페이스당 학생 10명 추가','students_per_workspace',10,1900,19000),
('students_30','워크스페이스당 학생 30명 추가','students_per_workspace',30,4900,49000),
('students_50','워크스페이스당 학생 50명 추가','students_per_workspace',50,6900,69000),
('teachers_1','교사 라이선스 1명 추가','teacher_seats',1,6900,69000),
('teachers_5','교사 라이선스 5명 추가','teacher_seats',5,29900,299000),
('teachers_10','교사 라이선스 10명 추가','teacher_seats',10,54900,549000),
('workspace_history_90','워크스페이스 버전 기록 +90일','workspace_history_days',90,1900,19000),
('student_history_90','학생 코드 변경 이력 +90일','student_history_days',90,2900,29000),
('trash_90','삭제된 워크스페이스 복구 +90일','trash_retention_days',90,990,9900);
insert into public.plan_addons(plan_code,addon_code)
select 'pro',code from public.addons where code not in ('storage_100gb','storage_500gb','teachers_1','teachers_5','teachers_10')
union all select 'education',code from public.addons where metric not in ('published_workspaces','students_per_workspace');
do $$ declare t text; begin
 foreach t in array array['billing_accounts','subscription_policies','subscriptions','trial_claims','licenses','addons','plan_addons','subscription_addons'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.%I to service_role',t);
 end loop;
end $$;
grant select on public.addons,public.plan_addons,public.subscription_policies to anon,authenticated;
create policy addon_catalog_read on public.addons for select to anon,authenticated using(true);
create policy plan_addon_catalog_read on public.plan_addons for select to anon,authenticated using(true);
create policy subscription_policy_read on public.subscription_policies for select to anon,authenticated using(true);
