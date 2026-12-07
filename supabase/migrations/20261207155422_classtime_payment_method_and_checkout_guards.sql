
create function private.guard_payment_method_identity() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='INSERT' then
  if new.status<>'active' or new.revoked_at is not null then raise exception 'New payment method must be active'; end if;
 else
  if (new.id,new.billing_account_id,new.provider,new.provider_customer_ref,new.provider_method_ref,new.created_at) is distinct from (old.id,old.billing_account_id,old.provider,old.provider_customer_ref,old.provider_method_ref,old.created_at) or old.status='revoked' or new.status<>'revoked' then raise exception 'Payment method identity immutable; register a new method'; end if;
  new.revoked_at:=now();
 end if;
 return new;
end $$;
create trigger guard_payment_method_identity before insert or update on public.billing_payment_methods for each row execute function private.guard_payment_method_identity();
create function private.guard_checkout_subscription() returns trigger language plpgsql security invoker set search_path='' as $$
declare i public.billing_invoices%rowtype; s public.subscriptions%rowtype;
begin
 select * into i from public.billing_invoices where id=new.invoice_id for update;
 if not found then raise exception 'Invoice missing'; end if;
 if i.period_end<=now() then raise exception 'Expired invoice period'; end if;
 if i.billing_scope='organization' and not exists(select 1 from public.organizations where billing_account_id=i.billing_account_id and archived_at is null) then raise exception 'Active organization required'; end if;
 if i.kind='renewal' then
  select * into s from public.subscriptions where id=i.subscription_id for update;
  if not found or s.status not in ('active','past_due') or s.closed_at is not null or s.cancel_at_period_end or s.period_end<>i.period_start then raise exception 'Renewal no longer applicable'; end if;
 elsif i.kind='initial' then
  if exists(select 1 from public.subscriptions where billing_account_id=i.billing_account_id and closed_at is null and status in ('active','past_due') and greatest(period_end,coalesce(payment_grace_until,period_end))>now()) then raise exception 'Existing subscription must be resolved first'; end if;
 end if;
 return new;
end $$;
create trigger guard_checkout_subscription before insert on public.payments for each row execute function private.guard_checkout_subscription();
create function private.guard_benefit_teacher() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.user_roles where user_id=new.user_id and role='teacher') then raise exception 'Teacher role required'; end if;
 return new;
end $$;
create trigger guard_trial_teacher before insert on public.trial_claims for each row execute function private.guard_benefit_teacher();
create trigger guard_beta_teacher before insert on public.beta_grants for each row execute function private.guard_benefit_teacher();
revoke all on function private.guard_payment_method_identity(),private.guard_checkout_subscription(),private.guard_benefit_teacher() from public,anon,authenticated;
grant execute on function private.guard_payment_method_identity(),private.guard_checkout_subscription(),private.guard_benefit_teacher() to service_role;
