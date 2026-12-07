
create unique index subscriptions_one_trial_per_account on public.subscriptions(billing_account_id) where source='trial';
create index subscriptions_plan_scope_idx on public.subscriptions(plan_code,billing_scope);
create index licenses_account_idx on public.licenses(billing_account_id);
create or replace view public.billing_entitlements with(security_invoker=true) as
with candidates as (
 select a.id as billing_account_id,a.scope,a.owner_user_id,s.id as subscription_id,s.plan_code,s.source,s.billing_cycle,s.period_start,s.period_end,s.cancel_at_period_end,
 case when s.status='past_due' and not s.cancel_at_period_end then greatest(s.period_end,s.payment_grace_until) else s.period_end end as scheduled_end,
 s.ended_at,s.status
 from public.billing_accounts a
 left join lateral (
  select x.* from public.subscriptions x where x.billing_account_id=a.id and x.period_start<=now()
  order by (x.closed_at is null) desc,x.period_start desc,x.created_at desc,x.id desc limit 1
 ) s on true
), resolved as (
 select c.*,least(c.scheduled_end,coalesce(c.ended_at,c.scheduled_end)) as access_end,
 case
 when c.status in ('active','past_due') and now()<least(c.scheduled_end,coalesce(c.ended_at,c.scheduled_end)) then 'active'
 when c.scope='organization' and c.status<>'revoked' and now()<least(c.scheduled_end,coalesce(c.ended_at,c.scheduled_end))+interval '720 hours' then 'organization_grace'
 when c.scope='organization' then 'read_only'
 else 'free'
 end as access_state
 from candidates c
), effective as (
 select r.*,case when r.access_state in ('active','organization_grace') then r.plan_code when r.scope='individual' then 'free' else 'education' end as effective_plan_code
 from resolved r
)
select e.billing_account_id,e.scope,e.owner_user_id,e.subscription_id,e.access_state,e.effective_plan_code,e.access_end,e.source,e.billing_cycle,
 p.teacher_seats+coalesce(x.seats,0) as teacher_seats,
 case when p.max_published_workspaces is null then null else p.max_published_workspaces+coalesce(x.published,0) end as max_published_workspaces,
 case when p.max_students_per_workspace is null then null else p.max_students_per_workspace+coalesce(x.students,0) end as max_students_per_workspace,
 p.storage_bytes+coalesce(x.storage,0) as storage_bytes,
 p.workspace_history_days+coalesce(x.workspace_history,0) as workspace_history_days,
 p.student_history_days+coalesce(x.student_history,0) as student_history_days,
 p.trash_retention_days+coalesce(x.trash,0) as trash_retention_days,
 p.backup_retention_days,p.submission_retention_days,
 (e.access_state='active' and e.source='paid' and p.addons_allowed and now()<e.period_end and not e.cancel_at_period_end) as can_purchase_addons,
 (e.access_state<>'read_only') as can_write
from effective e join public.plans p on p.code=e.effective_plan_code
left join lateral (
 select sum(d.increment::numeric*a.quantity) filter(where d.metric='teacher_seats') seats,
 sum(d.increment::numeric*a.quantity) filter(where d.metric='published_workspaces') published,
 sum(d.increment::numeric*a.quantity) filter(where d.metric='students_per_workspace') students,
 sum(d.increment::numeric*a.quantity) filter(where d.metric='storage_bytes') storage,
 sum(d.increment::numeric*a.quantity) filter(where d.metric='workspace_history_days') workspace_history,
 sum(d.increment::numeric*a.quantity) filter(where d.metric='student_history_days') student_history,
 sum(d.increment::numeric*a.quantity) filter(where d.metric='trash_retention_days') trash
 from public.subscription_addons a join public.addons d on d.code=a.addon_code
 where e.access_state in ('active','organization_grace') and e.source='paid' and a.subscription_id=e.subscription_id and a.period_start<=now() and (a.revoked_at is null or a.revoked_at>now()) and
 now()<case when not a.cancel_at_period_end and a.period_end=e.period_end and e.access_state='active' then greatest(a.period_end,e.access_end) else a.period_end end
) x on true;
revoke all on public.billing_entitlements from public,anon,authenticated;
grant select on public.billing_entitlements to service_role;
comment on view public.billing_entitlements is 'Backend-only time-based entitlement calculation. Organization read_only overrides catalog features and quota values. Existing content exceptions and quota enforcement are implemented later. No account is automatically created.';
