
create unique index billing_one_open_initial on public.billing_invoices(billing_account_id) where kind='initial' and status in ('draft','open');
create function private.guard_invoice_item() returns trigger language plpgsql security invoker set search_path='' as $$
declare i public.billing_invoices%rowtype; price bigint; target uuid;
begin
 if TG_OP='DELETE' then target:=old.invoice_id; else target:=new.invoice_id; end if;
 if TG_OP='UPDATE' and (new.id,new.invoice_id) is distinct from (old.id,old.invoice_id) then raise exception 'Invoice item identity immutable'; end if;
 select * into i from public.billing_invoices where id=target for update;
 if not found or i.status<>'draft' or exists(select 1 from public.promotion_redemptions where invoice_id=target and status='reserved') then raise exception 'Invoice items locked'; end if;
 if TG_OP='DELETE' then return old; end if;
 if new.item_type='base_plan' then
  select case when i.billing_cycle='monthly' then monthly_price else annual_price end into price from public.plans where code=i.plan_code;
 else
  select case when i.billing_cycle='monthly' then a.monthly_price else a.annual_price end into price from public.addons a join public.plan_addons pa on pa.addon_code=a.code and pa.plan_code=i.plan_code where a.code=new.addon_code and a.active;
 end if;
 if price is null or new.unit_price_krw<>price then raise exception 'Invalid catalog item price or eligibility'; end if;
 return new;
end $$;
create trigger guard_invoice_item before insert or update or delete on public.billing_invoice_items for each row execute function private.guard_invoice_item();

create function private.guard_promotion() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.kind='coupon' and not exists(select 1 from public.user_roles where user_id=new.issued_by and role='admin') then raise exception 'Administrator required for coupon'; end if;
 if TG_OP='UPDATE' and (new.code,new.kind,new.coupon_digest,new.issued_by) is distinct from (old.code,old.kind,old.coupon_digest,old.issued_by) then raise exception 'Promotion identity immutable'; end if;
 return new;
end $$;
create trigger guard_promotion before insert or update on public.promotions for each row execute function private.guard_promotion();
create function private.guard_redemption() returns trigger language plpgsql security invoker set search_path='' as $$
declare i public.billing_invoices%rowtype; p public.promotions%rowtype; base numeric; n bigint;
begin
 select * into i from public.billing_invoices where id=new.invoice_id and billing_account_id=new.billing_account_id for update;
 if not found then raise exception 'Invoice missing'; end if;
 if TG_OP='UPDATE' then
  if (new.id,new.invoice_id,new.billing_account_id,new.promotion_code,new.promotion_kind,new.discount_krw,new.created_at) is distinct from (old.id,old.invoice_id,old.billing_account_id,old.promotion_code,old.promotion_kind,old.discount_krw,old.created_at) or old.status<>'reserved' or not ((new.status='redeemed' and i.status='paid') or (new.status='released' and i.status='void')) then raise exception 'Invalid redemption transition'; end if;
  new.finalized_at:=now(); return new;
 end if;
 if i.status<>'draft' or new.status<>'reserved' then raise exception 'Draft invoice required'; end if;
 update public.billing_accounts set payment_revision=payment_revision+1 where id=i.billing_account_id;
 update public.promotions set revision=revision+1 where code=new.promotion_code returning * into p;
 if not found or not p.active or (p.starts_at is not null and p.starts_at>now()) or (p.ends_at is not null and p.ends_at<=now()) or (p.eligible_plan is not null and p.eligible_plan<>i.plan_code) or (p.eligible_cycle is not null and p.eligible_cycle<>i.billing_cycle) then raise exception 'Promotion unavailable'; end if;
 if new.promotion_kind<>p.kind then raise exception 'Promotion type mismatch'; end if;
 if p.kind='first_payment' and (i.kind<>'initial' or exists(select 1 from public.billing_invoices where billing_account_id=i.billing_account_id and status='paid')) then raise exception 'First payment only'; end if;
 select count(*) into n from public.promotion_redemptions where promotion_code=p.code and status<>'released';
 if p.max_redemptions is not null and n>=p.max_redemptions then raise exception 'Promotion limit exceeded'; end if;
 select coalesce(sum(line_total_krw),0) into base from public.billing_invoice_items where invoice_id=i.id and (p.discount_scope='invoice' or item_type='base_plan');
 if new.discount_krw<>floor(base*p.discount_percent/100) then raise exception 'Discount amount mismatch'; end if;
 return new;
end $$;
create trigger guard_redemption before insert or update on public.promotion_redemptions for each row execute function private.guard_redemption();

create function private.guard_invoice() returns trigger language plpgsql security invoker set search_path='' as $$
declare subtotal numeric; discount bigint; sub public.subscriptions%rowtype;
begin
 if TG_OP='INSERT' then
  if new.status<>'draft' or new.subtotal_krw<>0 or new.discount_krw<>0 or new.issued_at is not null then raise exception 'New invoice must be draft'; end if;
  if new.subscription_id is not null then
   select * into sub from public.subscriptions where id=new.subscription_id and billing_account_id=new.billing_account_id;
   if not found or sub.plan_code<>new.plan_code or sub.billing_cycle<>new.billing_cycle or sub.source<>'paid' then raise exception 'Subscription invoice mismatch'; end if;
  end if;
  return new;
 end if;
 if (new.id,new.billing_account_id,new.billing_scope,new.plan_code,new.subscription_id,new.request_id,new.kind,new.billing_cycle,new.currency,new.period_start,new.period_end,new.created_at) is distinct from (old.id,old.billing_account_id,old.billing_scope,old.plan_code,old.subscription_id,old.request_id,old.kind,old.billing_cycle,old.currency,old.period_start,old.period_end,old.created_at) then raise exception 'Invoice identity immutable'; end if;
 if old.status='draft' and new.status='open' then
  if new.kind<>'addon_change' and not exists(select 1 from public.billing_invoice_items where invoice_id=new.id and item_type='base_plan') then raise exception 'Base plan item required'; end if;
  if new.kind='addon_change' and (exists(select 1 from public.billing_invoice_items where invoice_id=new.id and item_type='base_plan') or not exists(select 1 from public.billing_invoice_items where invoice_id=new.id and item_type='addon')) then raise exception 'Addon-only invoice required'; end if;
  select coalesce(sum(line_total_krw),0) into subtotal from public.billing_invoice_items where invoice_id=new.id;
  select discount_krw into discount from public.promotion_redemptions where invoice_id=new.id and status='reserved';
  new.subtotal_krw:=subtotal; new.discount_krw:=coalesce(discount,0); new.issued_at:=now();
  if new.subtotal_krw<=new.discount_krw then raise exception 'Positive invoice amount required'; end if;
  return new;
 end if;
 if (new.subtotal_krw,new.discount_krw,new.issued_at) is distinct from (old.subtotal_krw,old.discount_krw,old.issued_at) then raise exception 'Invoice amounts immutable'; end if;
 if old.status='open' and new.status='paid' then
  if not exists(select 1 from public.payments where invoice_id=new.id and status='succeeded' and amount_krw=old.total_krw) then raise exception 'Verified successful payment required'; end if;
  new.paid_at:=now(); return new;
 end if;
 if old.status in ('draft','open') and new.status='void' then
  if exists(select 1 from public.payments where invoice_id=new.id and status in ('pending','succeeded')) then raise exception 'Unresolved or successful payment exists'; end if;
  new.voided_at:=now(); return new;
 end if;
 raise exception 'Invalid invoice transition';
end $$;
create trigger guard_invoice before insert or update on public.billing_invoices for each row execute function private.guard_invoice();
create function private.finalize_invoice_redemption() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.status in ('paid','void') and new.status<>old.status then
  update public.promotion_redemptions set status=case when new.status='paid' then 'redeemed' else 'released' end,finalized_at=now() where invoice_id=new.id and status='reserved';
 end if;
 return new;
end $$;
create trigger finalize_invoice_redemption after update on public.billing_invoices for each row execute function private.finalize_invoice_redemption();

create function private.guard_payment() returns trigger language plpgsql security invoker set search_path='' as $$
declare i public.billing_invoices%rowtype;
begin
 select * into i from public.billing_invoices where id=new.invoice_id and billing_account_id=new.billing_account_id for update;
 if not found or i.status<>'open' or i.total_krw<>new.amount_krw then raise exception 'Open invoice and matching amount required'; end if;
 if TG_OP='INSERT' then
  if new.status<>'pending' then raise exception 'New payment must be pending'; end if;
  if new.payment_method_id is not null and not exists(select 1 from public.billing_payment_methods where id=new.payment_method_id and billing_account_id=new.billing_account_id and provider=new.provider and status='active') then raise exception 'Active payment method required'; end if;
 else
  if (new.id,new.invoice_id,new.billing_account_id,new.provider,new.payment_method_id,new.idempotency_key,new.amount_krw,new.created_at) is distinct from (old.id,old.invoice_id,old.billing_account_id,old.provider,old.payment_method_id,old.idempotency_key,old.amount_krw,old.created_at) or (old.provider_payment_ref is not null and new.provider_payment_ref is distinct from old.provider_payment_ref) or old.status<>'pending' or new.status='pending' then raise exception 'Invalid payment transition'; end if;
  new.completed_at:=now();
 end if;
 return new;
end $$;
create trigger guard_payment before insert or update on public.payments for each row execute function private.guard_payment();
create function private.settle_payment_invoice() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.status='succeeded' then update public.billing_invoices set status='paid',paid_at=now() where id=new.invoice_id; end if;
 return new;
end $$;
create trigger settle_payment_invoice after update on public.payments for each row execute function private.settle_payment_invoice();
create function private.guard_refund() returns trigger language plpgsql security invoker set search_path='' as $$
declare p public.payments%rowtype; used numeric;
begin
 select * into p from public.payments where id=new.payment_id and provider=new.provider for update;
 if not found or p.status<>'succeeded' then raise exception 'Successful payment required'; end if;
 if TG_OP='INSERT' then
  if new.status<>'pending' then raise exception 'New refund must be pending'; end if;
  select coalesce(sum(amount_krw),0) into used from public.payment_refunds where payment_id=p.id and status in ('pending','succeeded');
  if used+new.amount_krw>p.amount_krw then raise exception 'Refund exceeds captured amount'; end if;
 else
  if (new.id,new.payment_id,new.provider,new.idempotency_key,new.amount_krw,new.created_at,new.reason) is distinct from (old.id,old.payment_id,old.provider,old.idempotency_key,old.amount_krw,old.created_at,old.reason) or (old.provider_refund_ref is not null and new.provider_refund_ref is distinct from old.provider_refund_ref) or old.status<>'pending' or new.status='pending' then raise exception 'Invalid refund transition'; end if;
  new.completed_at:=now();
 end if;
 return new;
end $$;
create trigger guard_refund before insert or update on public.payment_refunds for each row execute function private.guard_refund();
create function private.guard_webhook_event() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='INSERT' then if new.status<>'received' then raise exception 'New event must be received'; end if; return new; end if;
 if (new.provider,new.event_id,new.event_type,new.payload_sha256,new.verified_at,new.received_at) is distinct from (old.provider,old.event_id,old.event_type,old.payload_sha256,old.verified_at,old.received_at) or old.status in ('processed','ignored') then raise exception 'Webhook event immutable'; end if;
 if new.status in ('processed','ignored') then new.processed_at:=now(); end if;
 return new;
end $$;
create trigger guard_webhook_event before insert or update on public.payment_webhook_events for each row execute function private.guard_webhook_event();
do $$ declare f text; begin foreach f in array array['guard_invoice_item','guard_promotion','guard_redemption','guard_invoice','finalize_invoice_redemption','guard_payment','settle_payment_invoice','guard_refund','guard_webhook_event'] loop execute format('revoke all on function private.%I() from public,anon,authenticated',f); execute format('grant execute on function private.%I() to service_role',f); end loop; end $$;
create view public.billing_payment_summary with(security_invoker=true) as
select i.id as invoice_id,i.billing_account_id,i.plan_code,i.billing_cycle,i.kind,i.status,i.subtotal_krw,i.discount_krw,i.total_krw,i.paid_at,
 coalesce(p.amount_krw,0) as captured_krw,coalesce(r.refunded,0) as refunded_krw,coalesce(r.pending,0) as refund_pending_krw,
 coalesce(p.amount_krw,0)-coalesce(r.refunded,0) as net_paid_krw
from public.billing_invoices i left join public.payments p on p.invoice_id=i.id and p.status='succeeded'
left join lateral(select sum(amount_krw) filter(where status='succeeded') as refunded,sum(amount_krw) filter(where status='pending') as pending from public.payment_refunds where payment_id=p.id) r on true;
revoke all on public.billing_payment_summary from public,anon,authenticated;
grant select on public.billing_payment_summary to service_role;
