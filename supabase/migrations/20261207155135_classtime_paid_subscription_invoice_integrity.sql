
alter table public.subscriptions add column last_paid_invoice_id uuid references public.billing_invoices(id) on delete restrict;
alter table public.subscription_addons add column invoice_item_id uuid unique references public.billing_invoice_items(id) on delete restrict;
create unique index subscriptions_last_paid_invoice_unique on public.subscriptions(last_paid_invoice_id) where last_paid_invoice_id is not null;
alter table public.subscriptions add constraint subscriptions_paid_invoice_required check((source='paid')=(last_paid_invoice_id is not null));
alter table public.subscription_addons alter column invoice_item_id set not null;
revoke delete on public.subscriptions,public.subscription_addons from service_role;
create function private.guard_paid_subscription() returns trigger language plpgsql security invoker set search_path='' as $$
declare i public.billing_invoices%rowtype; price bigint;
begin
 if TG_OP='UPDATE' then
  if (new.id,new.billing_account_id,new.billing_scope,new.plan_code,new.source,new.billing_cycle,new.period_start,new.created_at) is distinct from (old.id,old.billing_account_id,old.billing_scope,old.plan_code,old.source,old.billing_cycle,old.period_start,old.created_at) then raise exception 'Subscription identity immutable'; end if;
  if old.status in ('ended','revoked') and (new.status,new.ended_at,new.period_end,new.last_paid_invoice_id) is distinct from (old.status,old.ended_at,old.period_end,old.last_paid_invoice_id) then raise exception 'Ended subscription cannot reactivate'; end if;
  if old.closed_at is not null and new.closed_at is distinct from old.closed_at then raise exception 'Closed subscription immutable'; end if;
  if new.source<>'paid' and (new.period_end,new.unit_price_krw,new.cancel_at_period_end) is distinct from (old.period_end,old.unit_price_krw,old.cancel_at_period_end) then raise exception 'Free benefit terms immutable'; end if;
  if old.status='past_due' and new.status='past_due' and (new.payment_failed_at,new.payment_grace_until) is distinct from (old.payment_failed_at,old.payment_grace_until) then raise exception 'Payment grace cannot be extended'; end if;
  if new.last_paid_invoice_id is not distinct from old.last_paid_invoice_id then
   if (new.period_end,new.unit_price_krw) is distinct from (old.period_end,old.unit_price_krw) or (old.status='past_due' and new.status='active') then raise exception 'New paid renewal required'; end if;
   return new;
  end if;
 end if;
 if new.source='manual' then raise exception 'Manual grants disabled pending policy'; end if;
 if new.source<>'paid' then
  if new.status<>'active' or not new.cancel_at_period_end or new.ended_at is not null or new.closed_at is not null then raise exception 'Active nonrenewing free benefit required'; end if;
  return new;
 end if;
 select * into i from public.billing_invoices where id=new.last_paid_invoice_id for update;
 if not found or i.status<>'paid' or i.billing_account_id<>new.billing_account_id or i.plan_code<>new.plan_code or i.billing_cycle<>new.billing_cycle or i.period_end<>new.period_end or new.status<>'active' or new.ended_at is not null or new.closed_at is not null or new.payment_failed_at is not null then raise exception 'Matching paid invoice required'; end if;
 if exists(select 1 from public.billing_invoice_fulfillments where invoice_id=i.id) then raise exception 'Invoice already fulfilled'; end if;
 select unit_price_krw into price from public.billing_invoice_items where invoice_id=i.id and item_type='base_plan';
 if price is null or price<>new.unit_price_krw then raise exception 'Subscription price mismatch'; end if;
 if TG_OP='INSERT' then
  if i.kind<>'initial' or i.period_start<>new.period_start then raise exception 'Initial invoice required'; end if;
 else
  if i.kind<>'renewal' or i.subscription_id is distinct from old.id or i.period_start<>old.period_end or old.cancel_at_period_end or old.status not in ('active','past_due') then raise exception 'Contiguous renewal invoice required'; end if;
 end if;
 return new;
end $$;
create trigger guard_paid_subscription before insert or update on public.subscriptions for each row execute function private.guard_paid_subscription();

create function private.guard_paid_addon() returns trigger language plpgsql security invoker set search_path='' as $$
declare i public.billing_invoices%rowtype; item public.billing_invoice_items%rowtype; s public.subscriptions%rowtype;
begin
 if TG_OP='UPDATE' then
  if (to_jsonb(new)-'cancel_at_period_end'-'revoked_at') is distinct from (to_jsonb(old)-'cancel_at_period_end'-'revoked_at') or (old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at) then raise exception 'Purchased addon terms immutable'; end if;
  return new;
 end if;
 select * into item from public.billing_invoice_items where id=new.invoice_item_id;
 if not found then raise exception 'Paid invoice addon item required'; end if;
 select * into i from public.billing_invoices where id=item.invoice_id for update;
 select * into s from public.subscriptions where id=new.subscription_id for update;
 if not found or s.source<>'paid' or s.status<>'active' or s.closed_at is not null or i.status<>'paid' or i.billing_account_id<>s.billing_account_id or i.plan_code<>s.plan_code or i.billing_cycle<>s.billing_cycle or s.last_paid_invoice_id is distinct from i.id or i.kind not in ('initial','renewal') then raise exception 'Matching paid subscription invoice required'; end if;
 if item.item_type<>'addon' or (new.addon_code,new.quantity,new.unit_price_krw::bigint,new.period_start,new.period_end) is distinct from (item.addon_code,item.quantity,item.unit_price_krw,i.period_start,i.period_end) or new.period_start<s.period_start or new.period_end>s.period_end or new.revoked_at is not null then raise exception 'Addon price quantity or period mismatch'; end if;
 return new;
end $$;
create trigger guard_paid_addon before insert or update on public.subscription_addons for each row execute function private.guard_paid_addon();

create function private.require_subscription_fulfillment() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_TABLE_NAME='subscriptions' then
  if new.source='paid' then
   if not exists(select 1 from public.billing_invoice_fulfillments where invoice_id=new.last_paid_invoice_id and subscription_id=new.id) then raise exception 'Paid subscription requires atomic invoice fulfillment'; end if;
  elsif new.source='trial' then
   if not exists(select 1 from public.trial_claims where subscription_id=new.id) then raise exception 'Trial claim required'; end if;
  elsif new.source='beta' then
   if not exists(select 1 from public.beta_grants where subscription_id=new.id) then raise exception 'Beta grant required'; end if;
  end if;
 else
  if not exists(select 1 from public.billing_invoice_items i join public.billing_invoice_fulfillments f on f.invoice_id=i.invoice_id where i.id=new.invoice_item_id and f.subscription_id=new.subscription_id) then raise exception 'Paid addon requires atomic invoice fulfillment'; end if;
 end if;
 return null;
end $$;
create constraint trigger require_subscription_fulfillment after insert or update on public.subscriptions deferrable initially deferred for each row execute function private.require_subscription_fulfillment();
create constraint trigger require_addon_fulfillment after insert on public.subscription_addons deferrable initially deferred for each row execute function private.require_subscription_fulfillment();

create or replace function private.guard_invoice_fulfillment() returns trigger language plpgsql security invoker set search_path='' as $$
declare i public.billing_invoices%rowtype; s public.subscriptions%rowtype;
begin
 select * into i from public.billing_invoices where id=new.invoice_id and billing_account_id=new.billing_account_id for update;
 if not found or i.status<>'paid' then raise exception 'Paid invoice required'; end if;
 if i.kind not in ('initial','renewal') then raise exception 'Midcycle addon fulfillment disabled pending policy'; end if;
 if i.subscription_id is not null and i.subscription_id<>new.subscription_id then raise exception 'Invoice subscription mismatch'; end if;
 select * into s from public.subscriptions where id=new.subscription_id and billing_account_id=new.billing_account_id;
 if not found or s.last_paid_invoice_id is distinct from i.id or s.plan_code<>i.plan_code or s.billing_cycle<>i.billing_cycle or s.source<>'paid' or s.status<>'active' or s.period_start>i.period_start or s.period_end<>i.period_end then raise exception 'Matching active paid subscription required'; end if;
 if exists(select 1 from public.payments p join public.payment_refunds r on r.payment_id=p.id where p.invoice_id=i.id and r.status in ('pending','succeeded')) then raise exception 'Refund requires reconciliation before fulfillment'; end if;
 if exists(select 1 from public.billing_invoice_items b left join public.subscription_addons a on a.invoice_item_id=b.id and a.subscription_id=s.id where b.invoice_id=i.id and b.item_type='addon' and a.id is null) then raise exception 'All paid addons must be applied'; end if;
 new.applied_at:=now(); return new;
end $$;
create function private.guard_invoice_period() returns trigger language plpgsql security invoker set search_path='' as $$
declare s public.subscriptions%rowtype; expected_end timestamptz;
begin
 if new.kind='addon_change' then raise exception 'Midcycle addon checkout disabled pending policy'; end if;
 expected_end:=((new.period_start at time zone 'UTC') + case when new.billing_cycle='monthly' then interval '1 month' else interval '1 year' end) at time zone 'UTC';
 if new.period_end<>expected_end then raise exception 'Invoice billing period mismatch'; end if;
 if new.kind='initial' and new.subscription_id is not null then raise exception 'Initial invoice cannot reference existing subscription'; end if;
 if new.kind='renewal' then
  select * into s from public.subscriptions where id=new.subscription_id;
  if not found or s.status not in ('active','past_due') or s.closed_at is not null or s.cancel_at_period_end or new.period_start<>s.period_end then raise exception 'Contiguous renewable subscription required'; end if;
 end if;
 return new;
end $$;
create trigger guard_invoice_period before insert on public.billing_invoices for each row execute function private.guard_invoice_period();
do $$ declare f text; begin foreach f in array array['guard_paid_subscription','guard_paid_addon','require_subscription_fulfillment','guard_invoice_period'] loop execute format('revoke all on function private.%I() from public,anon,authenticated',f); execute format('grant execute on function private.%I() to service_role',f); end loop; end $$;
