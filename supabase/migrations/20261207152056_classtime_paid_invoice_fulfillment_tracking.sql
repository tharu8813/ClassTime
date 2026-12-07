
create table public.billing_invoice_fulfillments(
 invoice_id uuid primary key,
 billing_account_id uuid not null,
 subscription_id uuid not null,
 applied_at timestamptz not null default now(),
 foreign key(invoice_id,billing_account_id) references public.billing_invoices(id,billing_account_id) on delete restrict,
 foreign key(subscription_id,billing_account_id) references public.subscriptions(id,billing_account_id) on delete restrict
);
create index invoice_fulfillments_subscription_idx on public.billing_invoice_fulfillments(subscription_id,billing_account_id);
alter table public.billing_invoice_fulfillments enable row level security;
revoke all on public.billing_invoice_fulfillments from public,anon,authenticated;
grant select,insert on public.billing_invoice_fulfillments to service_role;
create function private.guard_invoice_fulfillment() returns trigger language plpgsql security invoker set search_path='' as $$
declare i public.billing_invoices%rowtype; s public.subscriptions%rowtype;
begin
 select * into i from public.billing_invoices where id=new.invoice_id and billing_account_id=new.billing_account_id for update;
 if not found or i.status<>'paid' then raise exception 'Paid invoice required'; end if;
 if i.subscription_id is not null and i.subscription_id<>new.subscription_id then raise exception 'Invoice subscription mismatch'; end if;
 select * into s from public.subscriptions where id=new.subscription_id and billing_account_id=new.billing_account_id;
 if not found or s.plan_code<>i.plan_code or s.billing_cycle<>i.billing_cycle or s.source<>'paid' or s.status<>'active' or s.period_start>i.period_start or s.period_end<i.period_end then raise exception 'Matching active paid subscription required'; end if;
 if exists(select 1 from public.payments p join public.payment_refunds r on r.payment_id=p.id where p.invoice_id=i.id and r.status in ('pending','succeeded')) then raise exception 'Refund requires reconciliation before fulfillment'; end if;
 new.applied_at:=now();
 return new;
end $$;
create trigger guard_invoice_fulfillment before insert on public.billing_invoice_fulfillments for each row execute function private.guard_invoice_fulfillment();
revoke all on function private.guard_invoice_fulfillment() from public,anon,authenticated;
grant execute on function private.guard_invoice_fulfillment() to service_role;
comment on table public.billing_invoice_fulfillments is 'Insert atomically with subscription and addon activation after verified provider payment. Unique invoice ID prevents duplicate application records. No automatic charging, activation, or refund entitlement changes in this schema.';
create view public.billing_fulfillment_queue with(security_invoker=true) as
select i.id as invoice_id,i.billing_account_id,i.subscription_id,i.kind,i.plan_code,i.billing_cycle,i.period_start,i.period_end,i.paid_at,
 exists(select 1 from public.payments p join public.payment_refunds r on r.payment_id=p.id where p.invoice_id=i.id and r.status in ('pending','succeeded')) as needs_refund_reconciliation
from public.billing_invoices i left join public.billing_invoice_fulfillments f on f.invoice_id=i.id where i.status='paid' and f.invoice_id is null;
revoke all on public.billing_fulfillment_queue from public,anon,authenticated;
grant select on public.billing_fulfillment_queue to service_role;
