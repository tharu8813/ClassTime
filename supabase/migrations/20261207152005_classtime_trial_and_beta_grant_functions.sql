
create function private.guard_free_benefit_claim() returns trigger language plpgsql security invoker set search_path='' as $$
declare s public.subscriptions%rowtype; owner_id uuid;
begin
 select x.* into s from public.subscriptions x where x.id=new.subscription_id;
 if not found then raise exception 'Subscription missing'; end if;
 select owner_user_id into owner_id from public.billing_accounts where id=s.billing_account_id and scope='individual';
 if owner_id is distinct from new.user_id or s.plan_code<>'pro' or s.billing_cycle<>'none' or s.unit_price_krw<>0 or not s.cancel_at_period_end then raise exception 'Invalid free benefit subscription'; end if;
 if TG_TABLE_NAME='trial_claims' then
  if s.source<>'trial' or s.period_end<>s.period_start+interval '720 hours' then raise exception 'Invalid trial duration or source'; end if;
 else
  if s.source<>'beta' or s.period_end is distinct from ((s.period_start at time zone 'UTC')+interval '3 months') at time zone 'UTC' then raise exception 'Invalid beta duration or source'; end if;
  if not exists(select 1 from public.user_roles where user_id=new.granted_by and role='admin') then raise exception 'Administrator required for beta grant'; end if;
 end if;
 return new;
end $$;
revoke all on function private.guard_free_benefit_claim() from public,anon,authenticated;
grant execute on function private.guard_free_benefit_claim() to service_role;
create trigger guard_trial_claim before insert on public.trial_claims for each row execute function private.guard_free_benefit_claim();
create trigger guard_beta_grant before insert on public.beta_grants for each row execute function private.guard_free_benefit_claim();
revoke update,delete on public.trial_claims from service_role;
create function public.claim_pro_trial(p_user_id uuid) returns uuid language plpgsql security invoker set search_path='' as $$
declare a uuid; s uuid; t timestamptz:=now();
begin
 if not exists(select 1 from public.user_roles where user_id=p_user_id and role='teacher') then raise exception 'Teacher role required'; end if;
 insert into public.billing_accounts(scope,owner_user_id) values('individual',p_user_id) on conflict(owner_user_id) do nothing;
 update public.billing_accounts set payment_revision=payment_revision+1 where owner_user_id=p_user_id and scope='individual' returning id into a;
 if exists(select 1 from public.trial_claims where user_id=p_user_id) then raise exception 'Trial already claimed'; end if;
 if exists(select 1 from public.subscriptions where billing_account_id=a and closed_at is null) then raise exception 'Existing subscription must be resolved first'; end if;
 insert into public.subscriptions(billing_account_id,billing_scope,plan_code,source,billing_cycle,status,period_start,period_end,cancel_at_period_end,unit_price_krw)
 values(a,'individual','pro','trial','none','active',t,t+interval '720 hours',true,0) returning id into s;
 insert into public.trial_claims(user_id,subscription_id) values(p_user_id,s);
 return s;
end $$;
create function public.grant_beta_pro(p_user_id uuid,p_admin_id uuid) returns uuid language plpgsql security invoker set search_path='' as $$
declare a uuid; s uuid; t timestamptz:=now();
begin
 if not exists(select 1 from public.user_roles where user_id=p_admin_id and role='admin') then raise exception 'Administrator required for beta grant'; end if;
 if not exists(select 1 from public.user_roles where user_id=p_user_id and role='teacher') then raise exception 'Teacher role required'; end if;
 insert into public.billing_accounts(scope,owner_user_id) values('individual',p_user_id) on conflict(owner_user_id) do nothing;
 update public.billing_accounts set payment_revision=payment_revision+1 where owner_user_id=p_user_id and scope='individual' returning id into a;
 if exists(select 1 from public.beta_grants where user_id=p_user_id) then raise exception 'Beta already granted'; end if;
 if exists(select 1 from public.subscriptions where billing_account_id=a and closed_at is null) then raise exception 'Existing subscription must be resolved first'; end if;
 insert into public.subscriptions(billing_account_id,billing_scope,plan_code,source,billing_cycle,status,period_start,period_end,cancel_at_period_end,unit_price_krw)
 values(a,'individual','pro','beta','none','active',t,((t at time zone 'UTC')+interval '3 months') at time zone 'UTC',true,0) returning id into s;
 insert into public.beta_grants(user_id,subscription_id,granted_by) values(p_user_id,s,p_admin_id);
 return s;
end $$;
revoke all on function public.claim_pro_trial(uuid),public.grant_beta_pro(uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_pro_trial(uuid),public.grant_beta_pro(uuid,uuid) to service_role;
comment on function public.claim_pro_trial(uuid) is 'Backend only. Verify authenticated caller identity. No automatic payment or method required; expired unclosed subscription must be closed by lifecycle processor before new benefit.';
comment on function public.grant_beta_pro(uuid,uuid) is 'Backend only. Validate authenticated admin. One grant per teacher; overlapping benefits not allowed pending product policy.';
