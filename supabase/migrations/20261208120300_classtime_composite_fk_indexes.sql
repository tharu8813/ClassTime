-- M-11 (docs/backend/DATABASE_ACCESS.md 6): covering indexes for the six composite foreign keys reported by the
-- performance advisor (unindexed_foreign_keys, 2026-12-08). Tables hold no user rows yet, so plain CREATE INDEX
-- inside the migration transaction is fine (no CONCURRENTLY needed).
create index if not exists billing_invoice_fulfillments_invoice_account_idx on public.billing_invoice_fulfillments(invoice_id, billing_account_id);
create index if not exists billing_invoices_account_scope_idx on public.billing_invoices(billing_account_id, billing_scope);
create index if not exists organizations_billing_account_scope_idx on public.organizations(billing_account_id, billing_scope);
create index if not exists payment_refunds_payment_provider_idx on public.payment_refunds(payment_id, provider);
create index if not exists promotion_redemptions_invoice_account_idx on public.promotion_redemptions(invoice_id, billing_account_id);
create index if not exists student_presence_workspace_enrollment_idx on public.student_presence(workspace_id, enrollment_id);
