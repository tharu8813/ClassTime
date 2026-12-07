create function private.guard_organization_identity() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if (new.id,new.billing_account_id,new.billing_scope,new.created_at) is distinct from (old.id,old.billing_account_id,old.billing_scope,old.created_at) then raise exception 'Organization billing identity is immutable'; end if;
 return new;
end $$;
create trigger guard_organization_identity before update on public.organizations for each row execute function private.guard_organization_identity();
revoke all on function private.guard_organization_identity() from public,anon,authenticated;
grant execute on function private.guard_organization_identity() to service_role;
create or replace view public.billing_entitlements with(security_invoker=true) as  WITH candidates AS (
         SELECT a.id AS billing_account_id,
            a.scope,
            a.owner_user_id,
            s.id AS subscription_id,
            s.plan_code,
            s.source,
            s.billing_cycle,
            s.period_start,
            s.period_end,
            s.cancel_at_period_end,
                CASE
                    WHEN s.status = 'past_due'::text AND NOT s.cancel_at_period_end THEN GREATEST(s.period_end, s.payment_grace_until)
                    ELSE s.period_end
                END AS scheduled_end,
            s.ended_at,
            s.status
           FROM billing_accounts a
             LEFT JOIN LATERAL ( SELECT x_1.id,
                    x_1.billing_account_id,
                    x_1.billing_scope,
                    x_1.plan_code,
                    x_1.source,
                    x_1.billing_cycle,
                    x_1.status,
                    x_1.period_start,
                    x_1.period_end,
                    x_1.payment_failed_at,
                    x_1.payment_grace_until,
                    x_1.cancel_at_period_end,
                    x_1.ended_at,
                    x_1.closed_at,
                    x_1.unit_price_krw,
                    x_1.created_at
                   FROM subscriptions x_1
                  WHERE x_1.billing_account_id = a.id AND x_1.period_start <= now()
                  ORDER BY (x_1.closed_at IS NULL) DESC, x_1.period_start DESC, x_1.created_at DESC, x_1.id DESC
                 LIMIT 1) s ON true
        ), resolved AS (
         SELECT c.billing_account_id,
            c.scope,
            c.owner_user_id,
            c.subscription_id,
            c.plan_code,
            c.source,
            c.billing_cycle,
            c.period_start,
            c.period_end,
            c.cancel_at_period_end,
            c.scheduled_end,
            c.ended_at,
            c.status,
            LEAST(c.scheduled_end, COALESCE(c.ended_at, c.scheduled_end)) AS access_end,
                CASE
                    WHEN c.scope = 'organization'::text AND EXISTS (SELECT 1 FROM public.organizations o WHERE o.billing_account_id=c.billing_account_id AND o.archived_at IS NOT NULL) THEN 'read_only'::text
                    WHEN (c.status = ANY (ARRAY['active'::text, 'past_due'::text])) AND now() < LEAST(c.scheduled_end, COALESCE(c.ended_at, c.scheduled_end)) THEN 'active'::text
                    WHEN c.scope = 'organization'::text AND c.status <> 'revoked'::text AND now() < (LEAST(c.scheduled_end, COALESCE(c.ended_at, c.scheduled_end)) + '720:00:00'::interval) THEN 'organization_grace'::text
                    WHEN c.scope = 'organization'::text THEN 'read_only'::text
                    ELSE 'free'::text
                END AS access_state
           FROM candidates c
        ), effective AS (
         SELECT r.billing_account_id,
            r.scope,
            r.owner_user_id,
            r.subscription_id,
            r.plan_code,
            r.source,
            r.billing_cycle,
            r.period_start,
            r.period_end,
            r.cancel_at_period_end,
            r.scheduled_end,
            r.ended_at,
            r.status,
            r.access_end,
            r.access_state,
                CASE
                    WHEN r.access_state = ANY (ARRAY['active'::text, 'organization_grace'::text]) THEN r.plan_code
                    WHEN r.scope = 'individual'::text THEN 'free'::text
                    ELSE 'education'::text
                END AS effective_plan_code
           FROM resolved r
        )
 SELECT e.billing_account_id,
    e.scope,
    e.owner_user_id,
    e.subscription_id,
    e.access_state,
    e.effective_plan_code,
    e.access_end,
    e.source,
    e.billing_cycle,
    p.teacher_seats::numeric + COALESCE(x.seats, 0::numeric) AS teacher_seats,
        CASE
            WHEN p.max_published_workspaces IS NULL THEN NULL::numeric
            ELSE p.max_published_workspaces::numeric + COALESCE(x.published, 0::numeric)
        END AS max_published_workspaces,
        CASE
            WHEN p.max_students_per_workspace IS NULL THEN NULL::numeric
            ELSE p.max_students_per_workspace::numeric + COALESCE(x.students, 0::numeric)
        END AS max_students_per_workspace,
    p.storage_bytes::numeric + COALESCE(x.storage, 0::numeric) AS storage_bytes,
    p.workspace_history_days::numeric + COALESCE(x.workspace_history, 0::numeric) AS workspace_history_days,
    p.student_history_days::numeric + COALESCE(x.student_history, 0::numeric) AS student_history_days,
    p.trash_retention_days::numeric + COALESCE(x.trash, 0::numeric) AS trash_retention_days,
    p.backup_retention_days,
    p.submission_retention_days,
    e.access_state = 'active'::text AND e.source = 'paid'::text AND p.addons_allowed AND now() < e.period_end AND NOT e.cancel_at_period_end AS can_purchase_addons,
    e.access_state <> 'read_only'::text AS can_write
   FROM effective e
     JOIN plans p ON p.code = e.effective_plan_code
     LEFT JOIN LATERAL ( SELECT sum(d.increment::numeric * a.quantity::numeric) FILTER (WHERE d.metric = 'teacher_seats'::text) AS seats,
            sum(d.increment::numeric * a.quantity::numeric) FILTER (WHERE d.metric = 'published_workspaces'::text) AS published,
            sum(d.increment::numeric * a.quantity::numeric) FILTER (WHERE d.metric = 'students_per_workspace'::text) AS students,
            sum(d.increment::numeric * a.quantity::numeric) FILTER (WHERE d.metric = 'storage_bytes'::text) AS storage,
            sum(d.increment::numeric * a.quantity::numeric) FILTER (WHERE d.metric = 'workspace_history_days'::text) AS workspace_history,
            sum(d.increment::numeric * a.quantity::numeric) FILTER (WHERE d.metric = 'student_history_days'::text) AS student_history,
            sum(d.increment::numeric * a.quantity::numeric) FILTER (WHERE d.metric = 'trash_retention_days'::text) AS trash
           FROM subscription_addons a
             JOIN addons d ON d.code = a.addon_code
          WHERE (e.access_state = ANY (ARRAY['active'::text, 'organization_grace'::text])) AND e.source = 'paid'::text AND a.subscription_id = e.subscription_id AND a.period_start <= now() AND (a.revoked_at IS NULL OR a.revoked_at > now()) AND now() <
                CASE
                    WHEN NOT a.cancel_at_period_end AND a.period_end = e.period_end AND e.access_state = 'active'::text THEN GREATEST(a.period_end, e.access_end)
                    ELSE a.period_end
                END) x ON true;
revoke all on public.billing_entitlements from public,anon,authenticated;
grant select on public.billing_entitlements to service_role;
