
create function public.fulfill_paid_invoice(p_invoice_id uuid) returns uuid language plpgsql security invoker set search_path='' as $$
declare i public.billing_invoices%rowtype; s public.subscriptions%rowtype; sid uuid; price bigint;
begin
 select * into i from public.billing_invoices where id=p_invoice_id for update;
 if not found or i.status<>'paid' then raise exception 'Paid invoice required'; end if;
 select subscription_id into sid from public.billing_invoice_fulfillments where invoice_id=i.id;
 if found then return sid; end if;
 if i.kind not in ('initial','renewal') then raise exception 'Unsupported fulfillment kind'; end if;
 if i.period_start>now() or i.period_end<=now() then raise exception 'Invoice period not currently applicable'; end if;
 if exists(select 1 from public.payments p join public.payment_refunds r on r.payment_id=p.id where p.invoice_id=i.id and r.status in ('pending','succeeded')) then raise exception 'Refund requires reconciliation before fulfillment'; end if;
 update public.billing_accounts set payment_revision=payment_revision+1 where id=i.billing_account_id;
 if i.billing_scope='organization' and not exists(select 1 from public.organizations where billing_account_id=i.billing_account_id and archived_at is null) then raise exception 'Active organization required'; end if;
 select unit_price_krw into price from public.billing_invoice_items where invoice_id=i.id and item_type='base_plan';
 if i.kind='initial' then
  select * into s from public.subscriptions where billing_account_id=i.billing_account_id and closed_at is null for update;
  if found then
   if s.status not in ('ended','revoked') and greatest(s.period_end,coalesce(s.payment_grace_until,s.period_end))>now() then raise exception 'Existing subscription must be resolved first'; end if;
   update public.subscriptions set status=case when s.status='revoked' then 'revoked' else 'ended' end,ended_at=coalesce(s.ended_at,least(s.period_end,now())),closed_at=now() where id=s.id;
  end if;
  insert into public.subscriptions(billing_account_id,billing_scope,plan_code,source,billing_cycle,status,period_start,period_end,unit_price_krw,last_paid_invoice_id)
  values(i.billing_account_id,i.billing_scope,i.plan_code,'paid',i.billing_cycle,'active',i.period_start,i.period_end,price,i.id) returning id into sid;
 else
  update public.subscriptions set period_end=i.period_end,last_paid_invoice_id=i.id,unit_price_krw=price,status='active',payment_failed_at=null,payment_grace_until=null where id=i.subscription_id returning id into sid;
  if not found then raise exception 'Renewal subscription missing'; end if;
 end if;
 insert into public.subscription_addons(subscription_id,plan_code,billing_cycle,addon_code,quantity,unit_price_krw,period_start,period_end,invoice_item_id)
 select sid,i.plan_code,i.billing_cycle,addon_code,quantity,unit_price_krw,i.period_start,i.period_end,id from public.billing_invoice_items where invoice_id=i.id and item_type='addon';
 insert into public.billing_invoice_fulfillments(invoice_id,billing_account_id,subscription_id) values(i.id,i.billing_account_id,sid);
 return sid;
end $$;
revoke all on function public.fulfill_paid_invoice(uuid) from public,anon,authenticated;
grant execute on function public.fulfill_paid_invoice(uuid) to service_role;
comment on function public.fulfill_paid_invoice(uuid) is 'Backend only, atomic and idempotent. Must verify provider authenticity before recording successful payment. Midcycle changes and early plan conversions not automated.';

create function private.guard_subscription_failure() returns trigger language plpgsql security invoker set search_path='' as $$
declare failure_at timestamptz;
begin
 if TG_OP='UPDATE' and old.status<>'past_due' and new.status='past_due' then
  select min(p.completed_at) into failure_at from public.billing_invoices i join public.payments p on p.invoice_id=i.id
  where i.subscription_id=old.id and i.kind='renewal' and i.period_start=old.period_end and i.status='open' and p.status='failed';
  if failure_at is null or new.payment_failed_at is distinct from failure_at or new.payment_grace_until is distinct from failure_at+interval '168 hours' then raise exception 'Verified renewal failure required'; end if;
 end if;
 return new;
end $$;
create trigger guard_subscription_failure before update on public.subscriptions for each row execute function private.guard_subscription_failure();
revoke all on function private.guard_subscription_failure() from public,anon,authenticated;
grant execute on function private.guard_subscription_failure() to service_role;
create function public.mark_renewal_payment_failed(p_invoice_id uuid) returns uuid language plpgsql security invoker set search_path='' as $$
declare i public.billing_invoices%rowtype; s public.subscriptions%rowtype; t timestamptz;
begin
 select * into i from public.billing_invoices where id=p_invoice_id for update;
 if not found or i.kind<>'renewal' or i.status<>'open' then raise exception 'Open renewal invoice required'; end if;
 select * into s from public.subscriptions where id=i.subscription_id for update;
 if not found or s.period_end<>i.period_start or s.status not in ('active','past_due') or s.cancel_at_period_end then raise exception 'Renewal no longer applicable'; end if;
 select min(completed_at) into t from public.payments where invoice_id=i.id and status='failed';
 if t is null then raise exception 'Failed payment required'; end if;
 if s.status='active' then update public.subscriptions set status='past_due',payment_failed_at=t,payment_grace_until=t+interval '168 hours' where id=s.id; end if;
 return s.id;
end $$;
revoke all on function public.mark_renewal_payment_failed(uuid) from public,anon,authenticated;
grant execute on function public.mark_renewal_payment_failed(uuid) to service_role;
create function private.lock_refund_invoice() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 perform 1 from public.billing_invoices i join public.payments p on p.invoice_id=i.id where p.id=new.payment_id for update of i;
 return new;
end $$;
create trigger a_lock_refund_invoice before insert or update on public.payment_refunds for each row execute function private.lock_refund_invoice();
revoke all on function private.lock_refund_invoice() from public,anon,authenticated;
grant execute on function private.lock_refund_invoice() to service_role;
create view public.billing_refund_review_queue with(security_invoker=true) as
select r.id as refund_id,r.payment_id,p.invoice_id,p.billing_account_id,f.subscription_id,r.status,r.amount_krw,r.completed_at
from public.payment_refunds r join public.payments p on p.id=r.payment_id left join public.billing_invoice_fulfillments f on f.invoice_id=p.invoice_id
where r.status in ('pending','succeeded');
revoke all on public.billing_refund_review_queue from public,anon,authenticated;
grant select on public.billing_refund_review_queue to service_role;
