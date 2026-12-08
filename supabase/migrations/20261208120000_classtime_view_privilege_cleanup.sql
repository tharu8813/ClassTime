-- M-01 (docs/backend/DATABASE_ACCESS.md 1.1, 6): remove view privileges that have no effect and were left over.
-- service_role keeps SELECT on every view. Views never need TRUNCATE (no storage) or MAINTAIN (no VACUUM/ANALYZE/REINDEX target).
revoke truncate on public.billing_refund_review_queue from service_role;
do $$
declare v record;
begin
 for v in select c.oid::regclass as rel from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind in ('v','m') loop
  execute format('revoke truncate, maintain on %s from service_role', v.rel);
 end loop;
end $$;
