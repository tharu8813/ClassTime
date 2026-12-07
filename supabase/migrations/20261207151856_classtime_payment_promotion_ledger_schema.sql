
alter table public.billing_accounts add column payment_revision bigint not null default 0;
create table public.billing_payment_methods(
 id uuid primary key default gen_random_uuid(),
 billing_account_id uuid not null references public.billing_accounts(id) on delete restrict,
 provider text not null check(length(provider) between 1 and 60),
 provider_customer_ref text not null check(length(provider_customer_ref) between 1 and 255),
 provider_method_ref text not null check(length(provider_method_ref) between 1 and 255),
 status text not null default 'active' check(status in ('active','revoked')),
 created_at timestamptz not null default now(),
 revoked_at timestamptz,
 unique(provider,provider_method_ref),unique(id,billing_account_id,provider),
 check((status='revoked')=(revoked_at is not null))
);
create index billing_payment_methods_account_idx on public.billing_payment_methods(billing_account_id);
comment on table public.billing_payment_methods is 'Opaque provider references only; never store card number, CVV, bank credentials, or provider API secrets. Provider credential storage/recurring charge consent handled by backend.';
create table public.billing_invoices(
 id uuid primary key default gen_random_uuid(),
 billing_account_id uuid not null,
 billing_scope text not null,
 plan_code text not null check(plan_code in ('pro','education')),
 subscription_id uuid,
 request_id uuid not null,
 kind text not null check(kind in ('initial','renewal','addon_change')),
 billing_cycle text not null check(billing_cycle in ('monthly','annual')),
 status text not null default 'draft' check(status in ('draft','open','paid','void')),
 currency text not null default 'KRW' check(currency='KRW'),
 period_start timestamptz not null,
 period_end timestamptz not null,
 subtotal_krw bigint not null default 0 check(subtotal_krw>=0),
 discount_krw bigint not null default 0 check(discount_krw>=0 and discount_krw<=subtotal_krw),
 total_krw bigint generated always as (subtotal_krw-discount_krw) stored,
 created_at timestamptz not null default now(),
 issued_at timestamptz,
 paid_at timestamptz,
 voided_at timestamptz,
 foreign key(billing_account_id,billing_scope) references public.billing_accounts(id,scope) on delete restrict,
 foreign key(plan_code,billing_scope) references public.plans(code,billing_scope) on delete restrict,
 foreign key(subscription_id,billing_account_id) references public.subscriptions(id,billing_account_id) on delete restrict,
 unique(billing_account_id,request_id),unique(id,billing_account_id),
 check(period_end>period_start),
 check(kind='initial' or subscription_id is not null),
 check(status<>'open' or issued_at is not null),
 check((status='paid')=(paid_at is not null)),
 check((status='void')=(voided_at is not null))
);
create index billing_invoices_account_idx on public.billing_invoices(billing_account_id,created_at desc);
create index billing_invoices_subscription_idx on public.billing_invoices(subscription_id,billing_account_id);
create unique index billing_invoices_one_live_renewal on public.billing_invoices(subscription_id,period_start) where kind='renewal' and status<>'void';
create table public.billing_invoice_items(
 id uuid primary key default gen_random_uuid(),
 invoice_id uuid not null references public.billing_invoices(id) on delete restrict,
 item_type text not null check(item_type in ('base_plan','addon')),
 addon_code text references public.addons(code) on delete restrict,
 quantity integer not null check(quantity between 1 and 100000),
 unit_price_krw bigint not null check(unit_price_krw>0 and unit_price_krw<=1000000000),
 line_total_krw bigint generated always as (quantity::bigint*unit_price_krw) stored,
 check((item_type='addon')=(addon_code is not null)),
 check(item_type<>'base_plan' or quantity=1)
);
create unique index invoice_items_one_base on public.billing_invoice_items(invoice_id) where item_type='base_plan';
create unique index invoice_items_one_addon on public.billing_invoice_items(invoice_id,addon_code) where item_type='addon';
create index invoice_items_addon_idx on public.billing_invoice_items(addon_code);
create table public.promotions(
 code text primary key check(code ~ '^[a-z][a-z0-9_]{1,79}$'),
 kind text not null check(kind in ('first_payment','coupon')),
 name text not null,
 discount_percent integer not null check(discount_percent between 1 and 99),
 discount_scope text not null check(discount_scope in ('base_plan','invoice')),
 eligible_plan text check(eligible_plan in ('pro','education')),
 eligible_cycle text check(eligible_cycle in ('monthly','annual')),
 coupon_digest text unique check(coupon_digest ~ '^[0-9a-f]{64}$'),
 active boolean not null default false,
 starts_at timestamptz,
 ends_at timestamptz,
 max_redemptions integer check(max_redemptions>0),
 issued_by uuid references public.profiles(id) on delete restrict,
 revision bigint not null default 0,
 check(ends_at is null or starts_at is null or ends_at>starts_at),
 check((kind='coupon')=(coupon_digest is not null)),
 check(kind<>'coupon' or issued_by is not null)
);
insert into public.promotions(code,kind,name,discount_percent,discount_scope,active)
select 'launch_first_payment','first_payment','출시 첫 결제 할인',launch_first_payment_discount_percent,'base_plan',false from public.subscription_policies where id;
comment on table public.promotions is 'First-payment campaign is seeded disabled pending launch dates, VAT, discount scope and eligibility approval. Base-only and non-stackable are provisional conservative defaults; coupon codes use server-keyed digest.';
create table public.promotion_redemptions(
 id uuid primary key default gen_random_uuid(),
 invoice_id uuid not null unique,
 billing_account_id uuid not null,
 promotion_code text not null references public.promotions(code) on delete restrict,
 promotion_kind text not null check(promotion_kind in ('first_payment','coupon')),
 discount_krw bigint not null check(discount_krw>0),
 status text not null default 'reserved' check(status in ('reserved','redeemed','released')),
 created_at timestamptz not null default now(),
 finalized_at timestamptz,
 foreign key(invoice_id,billing_account_id) references public.billing_invoices(id,billing_account_id) on delete restrict,
 check((status='reserved')=(finalized_at is null))
);
create unique index redemption_first_payment_once on public.promotion_redemptions(billing_account_id) where promotion_kind='first_payment' and status<>'released';
create unique index redemption_coupon_once on public.promotion_redemptions(billing_account_id,promotion_code) where status<>'released';
create index redemption_promotion_idx on public.promotion_redemptions(promotion_code,status);
create table public.payments(
 id uuid primary key default gen_random_uuid(),
 invoice_id uuid not null,
 billing_account_id uuid not null,
 provider text not null check(length(provider) between 1 and 60),
 payment_method_id uuid,
 idempotency_key uuid not null,
 provider_payment_ref text check(length(provider_payment_ref) between 1 and 255),
 status text not null default 'pending' check(status in ('pending','succeeded','failed','cancelled')),
 amount_krw bigint not null check(amount_krw>0),
 created_at timestamptz not null default now(),
 completed_at timestamptz,
 failure_code text check(length(failure_code)<=100),
 retry_after timestamptz,
 foreign key(invoice_id,billing_account_id) references public.billing_invoices(id,billing_account_id) on delete restrict,
 foreign key(payment_method_id,billing_account_id,provider) references public.billing_payment_methods(id,billing_account_id,provider) on delete restrict,
 unique(provider,idempotency_key),unique(provider,provider_payment_ref),unique(id,provider),
 check((status='pending')=(completed_at is null)),
 check(status<>'succeeded' or provider_payment_ref is not null),
 check(retry_after is null or status='failed')
);
create unique index payments_one_open_or_success on public.payments(invoice_id) where status in ('pending','succeeded');
create index payments_invoice_idx on public.payments(invoice_id,billing_account_id);
create index payments_method_idx on public.payments(payment_method_id,billing_account_id,provider);
create table public.payment_refunds(
 id uuid primary key default gen_random_uuid(),
 payment_id uuid not null,
 provider text not null,
 idempotency_key uuid not null,
 provider_refund_ref text check(length(provider_refund_ref) between 1 and 255),
 amount_krw bigint not null check(amount_krw>0),
 status text not null default 'pending' check(status in ('pending','succeeded','failed','cancelled')),
 reason text not null default '' check(length(reason)<=1000),
 created_at timestamptz not null default now(),
 completed_at timestamptz,
 foreign key(payment_id,provider) references public.payments(id,provider) on delete restrict,
 unique(provider,idempotency_key),unique(provider,provider_refund_ref),
 check((status='pending')=(completed_at is null)),
 check(status<>'succeeded' or provider_refund_ref is not null)
);
create index payment_refunds_payment_idx on public.payment_refunds(payment_id,status);
create table public.payment_webhook_events(
 provider text not null check(length(provider) between 1 and 60),
 event_id text not null check(length(event_id) between 1 and 255),
 event_type text not null check(length(event_type) between 1 and 100),
 payload_sha256 text not null check(payload_sha256 ~ '^[0-9a-f]{64}$'),
 verified_at timestamptz not null,
 received_at timestamptz not null default now(),
 status text not null default 'received' check(status in ('received','processed','failed','ignored')),
 processed_at timestamptz,
 last_error_code text check(length(last_error_code)<=100),
 primary key(provider,event_id),
 check(verified_at<=received_at),
 check(status not in ('processed','ignored') or processed_at is not null)
);
comment on table public.payment_webhook_events is 'Only verified event identity and digest stored; signature and authoritative provider API amount/status verification required in backend. Do not store raw card or sensitive webhook payloads.';
create table public.beta_grants(
 user_id uuid primary key references public.profiles(id) on delete restrict,
 subscription_id uuid not null unique references public.subscriptions(id) on delete restrict,
 granted_by uuid not null references public.profiles(id) on delete restrict,
 granted_at timestamptz not null default now()
);
create index beta_grants_actor_idx on public.beta_grants(granted_by);
do $$ declare t text; begin
 foreach t in array array['billing_payment_methods','billing_invoices','billing_invoice_items','promotions','promotion_redemptions','payments','payment_refunds','payment_webhook_events','beta_grants'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update on public.%I to service_role',t);
 end loop;
end $$;
grant delete on public.billing_invoice_items to service_role;
revoke update on public.beta_grants from service_role;
