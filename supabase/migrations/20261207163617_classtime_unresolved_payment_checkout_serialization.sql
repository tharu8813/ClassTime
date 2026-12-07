CREATE OR REPLACE FUNCTION private.guard_checkout_subscription()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare i public.billing_invoices%rowtype; s public.subscriptions%rowtype;
begin
 select * into i from public.billing_invoices where id=new.invoice_id for update;
 if not found then raise exception 'Invoice missing'; end if;
 update public.billing_accounts set payment_revision=payment_revision+1 where id=i.billing_account_id;
 if exists(select 1 from public.payments p left join public.billing_invoice_fulfillments f on f.invoice_id=p.invoice_id where p.billing_account_id=i.billing_account_id and p.status in ('pending','succeeded') and f.invoice_id is null and p.invoice_id<>i.id) then raise exception 'Unresolved payment requires reconciliation'; end if;
 if i.period_end<=now() then raise exception 'Expired invoice period'; end if;
 if i.billing_scope='organization' and not exists(select 1 from public.organizations where billing_account_id=i.billing_account_id and archived_at is null) then raise exception 'Active organization required'; end if;
 if i.kind='renewal' then
  select * into s from public.subscriptions where id=i.subscription_id for update;
  if not found or s.status not in ('active','past_due') or s.closed_at is not null or s.cancel_at_period_end or s.period_end<>i.period_start then raise exception 'Renewal no longer applicable'; end if;
 elsif i.kind='initial' then
  if exists(select 1 from public.subscriptions where billing_account_id=i.billing_account_id and closed_at is null and status in ('active','past_due') and greatest(period_end,coalesce(payment_grace_until,period_end))>now()) then raise exception 'Existing subscription must be resolved first'; end if;
 end if;
 return new;
end $function$
;
CREATE OR REPLACE FUNCTION private.guard_paid_subscription()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
  update public.billing_accounts set payment_revision=payment_revision+1 where id=new.billing_account_id;
  if exists(select 1 from public.payments p left join public.billing_invoice_fulfillments f on f.invoice_id=p.invoice_id where p.billing_account_id=new.billing_account_id and p.status in ('pending','succeeded') and f.invoice_id is null ) then raise exception 'Unresolved payment requires reconciliation'; end if;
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
end $function$
;
create index payments_unresolved_account_idx on public.payments(billing_account_id,invoice_id) where status in ('pending','succeeded');
