# ClassTime 2.0 실제 스키마 인벤토리

STEP 8-6 완료 시점의 classtime-dev PostgreSQL 카탈로그에서 추출. 사용자 데이터가 아닌 구조 정보만 포함한다. 이 파일은 참고용이며 실행 가능한 마이그레이션은 `supabase/migrations/`에 있다.

## 제약 조건 (654)

### addons (5)

~~~sql
addons_annual_price_check | CHECK (annual_price > 0)
addons_increment_check | CHECK (increment > 0)
addons_metric_check | CHECK (metric = ANY (ARRAY['storage_bytes'::text, 'published_workspaces'::text, 'students_per_workspace'::text, 'teacher_seats'::text, 'workspace_history_days'::text, 'student_history_days'::text, 'trash_retention_days'::text]))
addons_monthly_price_check | CHECK (monthly_price > 0)
addons_pkey | PRIMARY KEY (code)
~~~

### audit_logs (9)

~~~sql
audit_logs_action_check | CHECK (length(action) >= 1 AND length(action) <= 100)
audit_logs_actor_kind_check | CHECK (actor_kind = ANY (ARRAY['user'::text, 'admin'::text, 'system'::text]))
audit_logs_check | CHECK ((actor_kind = 'system'::text) = (actor_user_id IS NULL))
audit_logs_details_check | CHECK (jsonb_typeof(details) = 'object'::text AND octet_length(details::text) <= 8192)
audit_logs_result_check | CHECK (result = ANY (ARRAY['success'::text, 'denied'::text, 'failure'::text]))
audit_logs_target_id_check | CHECK (length(target_id) <= 255)
audit_logs_target_type_check | CHECK (length(target_type) >= 1 AND length(target_type) <= 100)
audit_logs_actor_user_id_fkey | FOREIGN KEY (actor_user_id) REFERENCES profiles(id) ON DELETE RESTRICT
audit_logs_pkey | PRIMARY KEY (id)
~~~

### automation_runs (10)

~~~sql
automation_runs_attempt_number_check | CHECK (attempt_number > 0)
automation_runs_check | CHECK (lease_until > started_at)
automation_runs_check1 | CHECK ((status = 'running'::text) = (finished_at IS NULL))
automation_runs_error_code_check | CHECK (length(error_code) <= 100)
automation_runs_idempotency_key_check | CHECK (length(idempotency_key) >= 1 AND length(idempotency_key) <= 255)
automation_runs_job_code_check | CHECK (job_code ~ '^[a-z][a-z0-9_]{1,79}$'::text)
automation_runs_processed_count_check | CHECK (processed_count >= 0)
automation_runs_status_check | CHECK (status = ANY (ARRAY['running'::text, 'succeeded'::text, 'failed'::text, 'cancelled'::text]))
automation_runs_pkey | PRIMARY KEY (id)
automation_runs_job_code_idempotency_key_attempt_number_key | UNIQUE (job_code, idempotency_key, attempt_number)
~~~

### beta_grants (5)

~~~sql
beta_grants_granted_by_fkey | FOREIGN KEY (granted_by) REFERENCES profiles(id) ON DELETE RESTRICT
beta_grants_subscription_id_fkey | FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE RESTRICT
beta_grants_user_id_fkey | FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE RESTRICT
beta_grants_pkey | PRIMARY KEY (user_id)
beta_grants_subscription_id_key | UNIQUE (subscription_id)
~~~

### billing_accounts (6)

~~~sql
billing_accounts_check | CHECK (scope = 'individual'::text AND owner_user_id IS NOT NULL OR scope = 'organization'::text AND owner_user_id IS NULL)
billing_accounts_scope_check | CHECK (scope = ANY (ARRAY['individual'::text, 'organization'::text]))
billing_accounts_owner_user_id_fkey | FOREIGN KEY (owner_user_id) REFERENCES profiles(id) ON DELETE RESTRICT
billing_accounts_pkey | PRIMARY KEY (id)
billing_accounts_id_scope_key | UNIQUE (id, scope)
billing_accounts_owner_user_id_key | UNIQUE (owner_user_id)
~~~

### billing_invoice_fulfillments (3)

~~~sql
billing_invoice_fulfillments_invoice_id_billing_account_id_fkey | FOREIGN KEY (invoice_id, billing_account_id) REFERENCES billing_invoices(id, billing_account_id) ON DELETE RESTRICT
billing_invoice_fulfillments_subscription_id_billing_accou_fkey | FOREIGN KEY (subscription_id, billing_account_id) REFERENCES subscriptions(id, billing_account_id) ON DELETE RESTRICT
billing_invoice_fulfillments_pkey | PRIMARY KEY (invoice_id)
~~~

### billing_invoice_items (8)

~~~sql
billing_invoice_items_check | CHECK ((item_type = 'addon'::text) = (addon_code IS NOT NULL))
billing_invoice_items_check1 | CHECK (item_type <> 'base_plan'::text OR quantity = 1)
billing_invoice_items_item_type_check | CHECK (item_type = ANY (ARRAY['base_plan'::text, 'addon'::text]))
billing_invoice_items_quantity_check | CHECK (quantity >= 1 AND quantity <= 100000)
billing_invoice_items_unit_price_krw_check | CHECK (unit_price_krw > 0 AND unit_price_krw <= 1000000000)
billing_invoice_items_addon_code_fkey | FOREIGN KEY (addon_code) REFERENCES addons(code) ON DELETE RESTRICT
billing_invoice_items_invoice_id_fkey | FOREIGN KEY (invoice_id) REFERENCES billing_invoices(id) ON DELETE RESTRICT
billing_invoice_items_pkey | PRIMARY KEY (id)
~~~

### billing_invoices (18)

~~~sql
billing_invoices_billing_cycle_check | CHECK (billing_cycle = ANY (ARRAY['monthly'::text, 'annual'::text]))
billing_invoices_check | CHECK (discount_krw >= 0 AND discount_krw <= subtotal_krw)
billing_invoices_check1 | CHECK (period_end > period_start)
billing_invoices_check2 | CHECK (kind = 'initial'::text OR subscription_id IS NOT NULL)
billing_invoices_check3 | CHECK (status <> 'open'::text OR issued_at IS NOT NULL)
billing_invoices_check4 | CHECK ((status = 'paid'::text) = (paid_at IS NOT NULL))
billing_invoices_check5 | CHECK ((status = 'void'::text) = (voided_at IS NOT NULL))
billing_invoices_currency_check | CHECK (currency = 'KRW'::text)
billing_invoices_kind_check | CHECK (kind = ANY (ARRAY['initial'::text, 'renewal'::text, 'addon_change'::text]))
billing_invoices_plan_code_check | CHECK (plan_code = ANY (ARRAY['pro'::text, 'education'::text]))
billing_invoices_status_check | CHECK (status = ANY (ARRAY['draft'::text, 'open'::text, 'paid'::text, 'void'::text]))
billing_invoices_subtotal_krw_check | CHECK (subtotal_krw >= 0)
billing_invoices_billing_account_id_billing_scope_fkey | FOREIGN KEY (billing_account_id, billing_scope) REFERENCES billing_accounts(id, scope) ON DELETE RESTRICT
billing_invoices_plan_code_billing_scope_fkey | FOREIGN KEY (plan_code, billing_scope) REFERENCES plans(code, billing_scope) ON DELETE RESTRICT
billing_invoices_subscription_id_billing_account_id_fkey | FOREIGN KEY (subscription_id, billing_account_id) REFERENCES subscriptions(id, billing_account_id) ON DELETE RESTRICT
billing_invoices_pkey | PRIMARY KEY (id)
billing_invoices_billing_account_id_request_id_key | UNIQUE (billing_account_id, request_id)
billing_invoices_id_billing_account_id_key | UNIQUE (id, billing_account_id)
~~~

### billing_payment_methods (9)

~~~sql
billing_payment_methods_check | CHECK ((status = 'revoked'::text) = (revoked_at IS NOT NULL))
billing_payment_methods_provider_check | CHECK (length(provider) >= 1 AND length(provider) <= 60)
billing_payment_methods_provider_customer_ref_check | CHECK (length(provider_customer_ref) >= 1 AND length(provider_customer_ref) <= 255)
billing_payment_methods_provider_method_ref_check | CHECK (length(provider_method_ref) >= 1 AND length(provider_method_ref) <= 255)
billing_payment_methods_status_check | CHECK (status = ANY (ARRAY['active'::text, 'revoked'::text]))
billing_payment_methods_billing_account_id_fkey | FOREIGN KEY (billing_account_id) REFERENCES billing_accounts(id) ON DELETE RESTRICT
billing_payment_methods_pkey | PRIMARY KEY (id)
billing_payment_methods_id_billing_account_id_provider_key | UNIQUE (id, billing_account_id, provider)
billing_payment_methods_provider_provider_method_ref_key | UNIQUE (provider, provider_method_ref)
~~~

### classroom_announcements (5)

~~~sql
classroom_announcements_body_check | CHECK (length(btrim(body)) >= 1 AND length(btrim(body)) <= 20000)
classroom_announcements_title_check | CHECK (length(btrim(title)) >= 1 AND length(btrim(title)) <= 150)
classroom_announcements_author_id_fkey | FOREIGN KEY (author_id) REFERENCES profiles(id) ON DELETE RESTRICT
classroom_announcements_publication_id_fkey | FOREIGN KEY (publication_id) REFERENCES publications(id) ON DELETE RESTRICT
classroom_announcements_pkey | PRIMARY KEY (id)
~~~

### email_deliveries (11)

~~~sql
email_deliveries_attempt_count_check | CHECK (attempt_count >= 0)
email_deliveries_check | CHECK ((status = 'sending'::text) = (lease_until IS NOT NULL))
email_deliveries_check1 | CHECK ((status <> ALL (ARRAY['sent'::text, 'delivered'::text, 'bounced'::text])) OR provider_message_id IS NOT NULL AND sent_at IS NOT NULL)
email_deliveries_last_error_code_check | CHECK (length(last_error_code) <= 100)
email_deliveries_provider_message_id_check | CHECK (length(provider_message_id) >= 1 AND length(provider_message_id) <= 255)
email_deliveries_status_check | CHECK (status = ANY (ARRAY['queued'::text, 'sending'::text, 'sent'::text, 'delivered'::text, 'failed'::text, 'bounced'::text, 'cancelled'::text]))
email_deliveries_template_code_check | CHECK (template_code ~ '^[a-z][a-z0-9_]{1,79}$'::text)
email_deliveries_recipient_user_id_fkey | FOREIGN KEY (recipient_user_id) REFERENCES profiles(id) ON DELETE RESTRICT
email_deliveries_pkey | PRIMARY KEY (id)
email_deliveries_provider_provider_message_id_key | UNIQUE (provider, provider_message_id)
email_deliveries_request_id_key | UNIQUE (request_id)
~~~

### enrollment_problem_visibility (4)

~~~sql
enrollment_problem_visibility_changed_by_fkey | FOREIGN KEY (changed_by) REFERENCES profiles(id) ON DELETE RESTRICT
enrollment_problem_visibility_workspace_id_enrollment_id_fkey | FOREIGN KEY (workspace_id, enrollment_id) REFERENCES enrollments(workspace_id, id) ON DELETE RESTRICT
enrollment_problem_visibility_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT
enrollment_problem_visibility_pkey | PRIMARY KEY (enrollment_id, problem_id)
~~~

### enrollments (7)

~~~sql
enrollments_check | CHECK (status <> 'active'::text OR approved_at IS NOT NULL)
enrollments_status_check | CHECK (status = ANY (ARRAY['pending'::text, 'active'::text, 'blocked'::text, 'withdrawn'::text, 'rejected'::text]))
enrollments_student_id_fkey | FOREIGN KEY (student_id) REFERENCES profiles(id) ON DELETE RESTRICT
enrollments_workspace_id_publication_id_fkey | FOREIGN KEY (workspace_id, publication_id) REFERENCES publications(workspace_id, id) ON DELETE RESTRICT
enrollments_pkey | PRIMARY KEY (id)
enrollments_publication_id_student_id_key | UNIQUE (publication_id, student_id)
enrollments_workspace_id_id_key | UNIQUE (workspace_id, id)
~~~

### features (3)

~~~sql
features_code_check | CHECK (code ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'::text)
features_pkey | PRIMARY KEY (code)
features_sort_order_key | UNIQUE (sort_order)
~~~

### grades (8)

~~~sql
grades_check | CHECK ((source = 'verified_run'::text) = (grading_run_id IS NOT NULL))
grades_reason_check | CHECK (length(reason) <= 2000)
grades_score_check | CHECK (score >= 0::numeric)
grades_source_check | CHECK (source = ANY (ARRAY['manual'::text, 'verified_run'::text]))
grades_grading_run_id_submission_id_fkey | FOREIGN KEY (grading_run_id, submission_id) REFERENCES grading_runs(id, submission_id) ON DELETE RESTRICT
grades_recorded_by_fkey | FOREIGN KEY (recorded_by) REFERENCES profiles(id) ON DELETE RESTRICT
grades_submission_id_fkey | FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE RESTRICT
grades_pkey | PRIMARY KEY (id)
~~~

### grading_runs (15)

~~~sql
grading_runs_check | CHECK (source <> 'teacher_local'::text OR grader_user_id IS NOT NULL)
grading_runs_check1 | CHECK (outcome = 'completed'::text AND score IS NOT NULL AND passed IS NOT NULL OR outcome = 'failed'::text AND score IS NULL AND passed IS NULL)
grading_runs_check2 | CHECK ((details_object_key IS NULL) = (details_sha256 IS NULL))
grading_runs_check3 | CHECK (details_object_key IS NULL OR starts_with(details_object_key, ((('grading/'::text || submission_id::text) || '/'::text) || id::text) || '/private/'::text))
grading_runs_details_sha256_check | CHECK (details_sha256 ~ '^[0-9a-f]{64}$'::text)
grading_runs_engine_version_check | CHECK (length(engine_version) >= 1 AND length(engine_version) <= 100)
grading_runs_outcome_check | CHECK (outcome = ANY (ARRAY['completed'::text, 'failed'::text]))
grading_runs_score_check | CHECK (score >= 0::numeric)
grading_runs_source_check | CHECK (source = ANY (ARRAY['teacher_local'::text, 'trusted_server'::text]))
grading_runs_details_object_key_fkey | FOREIGN KEY (details_object_key) REFERENCES storage_objects(object_key)
grading_runs_grader_user_id_fkey | FOREIGN KEY (grader_user_id) REFERENCES profiles(id) ON DELETE RESTRICT
grading_runs_submission_id_fkey | FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE RESTRICT
grading_runs_pkey | PRIMARY KEY (id)
grading_runs_id_submission_id_key | UNIQUE (id, submission_id)
grading_runs_request_id_key | UNIQUE (request_id)
~~~

### grading_test_results (8)

~~~sql
grading_test_results_check | CHECK (max_points >= 0::numeric AND earned_points <= max_points)
grading_test_results_duration_ms_check | CHECK (duration_ms >= 0)
grading_test_results_earned_points_check | CHECK (earned_points >= 0::numeric)
grading_test_results_outcome_check | CHECK (outcome = ANY (ARRAY['passed'::text, 'failed'::text, 'skipped'::text, 'error'::text]))
grading_test_results_test_ref_check | CHECK (length(test_ref) >= 1 AND length(test_ref) <= 100)
grading_test_results_visibility_check | CHECK (visibility = ANY (ARRAY['public'::text, 'hidden'::text]))
grading_test_results_grading_run_id_fkey | FOREIGN KEY (grading_run_id) REFERENCES grading_runs(id) ON DELETE RESTRICT
grading_test_results_pkey | PRIMARY KEY (grading_run_id, test_ref)
~~~

### help_articles (10)

~~~sql
help_articles_body_check | CHECK (length(btrim(body)) >= 1 AND length(btrim(body)) <= 60000)
help_articles_category_check | CHECK (length(category) >= 1 AND length(category) <= 80)
help_articles_check | CHECK (status <> 'published'::text OR published_at IS NOT NULL)
help_articles_locale_check | CHECK (length(locale) >= 2 AND length(locale) <= 16)
help_articles_slug_check | CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text)
help_articles_status_check | CHECK (status = ANY (ARRAY['draft'::text, 'published'::text, 'archived'::text]))
help_articles_title_check | CHECK (length(btrim(title)) >= 1 AND length(btrim(title)) <= 200)
help_articles_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE RESTRICT
help_articles_pkey | PRIMARY KEY (id)
help_articles_slug_locale_key | UNIQUE (slug, locale)
~~~

### join_codes (6)

~~~sql
join_codes_check | CHECK (expires_at IS NULL OR expires_at > created_at)
join_codes_check1 | CHECK (revoked_at IS NULL OR revoked_at >= created_at)
join_codes_code_digest_check | CHECK (code_digest ~ '^[0-9a-f]{64}$'::text)
join_codes_issued_by_fkey | FOREIGN KEY (issued_by) REFERENCES profiles(id) ON DELETE RESTRICT
join_codes_publication_id_fkey | FOREIGN KEY (publication_id) REFERENCES publications(id) ON DELETE RESTRICT
join_codes_pkey | PRIMARY KEY (id)
~~~

### lessons (7)

~~~sql
lessons_legacy_id_check | CHECK (legacy_id ~ '^[A-Za-z0-9_-]{1,100}$'::text)
lessons_position_check | CHECK ("position" >= 0)
lessons_settings_check | CHECK (jsonb_typeof(settings) = 'object'::text)
lessons_title_check | CHECK (length(btrim(title)) >= 1 AND length(btrim(title)) <= 150)
lessons_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT
lessons_pkey | PRIMARY KEY (id)
lessons_workspace_id_id_key | UNIQUE (workspace_id, id)
~~~

### licenses (4)

~~~sql
licenses_check | CHECK (revoked_at IS NULL OR revoked_at >= assigned_at)
licenses_billing_account_id_fkey | FOREIGN KEY (billing_account_id) REFERENCES billing_accounts(id) ON DELETE RESTRICT
licenses_user_id_fkey | FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE RESTRICT
licenses_pkey | PRIMARY KEY (id)
~~~

### organization_academic_years (6)

~~~sql
organization_academic_years_check | CHECK (ends_on >= starts_on)
organization_academic_years_name_check | CHECK (length(TRIM(BOTH FROM name)) >= 1 AND length(TRIM(BOTH FROM name)) <= 100)
organization_academic_years_organization_id_fkey | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT
organization_academic_years_pkey | PRIMARY KEY (id)
organization_academic_years_organization_id_id_key | UNIQUE (organization_id, id)
organization_academic_years_organization_id_name_key | UNIQUE (organization_id, name)
~~~

### organization_audit_logs (6)

~~~sql
organization_audit_logs_action_check | CHECK (length(action) >= 1 AND length(action) <= 100)
organization_audit_logs_details_check | CHECK (jsonb_typeof(details) = 'object'::text)
organization_audit_logs_target_type_check | CHECK (length(target_type) >= 1 AND length(target_type) <= 100)
organization_audit_logs_actor_user_id_fkey | FOREIGN KEY (actor_user_id) REFERENCES profiles(id) ON DELETE RESTRICT
organization_audit_logs_organization_id_fkey | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT
organization_audit_logs_pkey | PRIMARY KEY (id)
~~~

### organization_class_members (5)

~~~sql
organization_class_members_check | CHECK (revoked_at IS NULL OR revoked_at >= assigned_at)
organization_class_members_role_check | CHECK (role = ANY (ARRAY['teacher'::text, 'student'::text]))
organization_class_members_organization_id_class_id_fkey | FOREIGN KEY (organization_id, class_id) REFERENCES organization_classes(organization_id, id) ON DELETE RESTRICT
organization_class_members_organization_id_user_id_role_fkey | FOREIGN KEY (organization_id, user_id, role) REFERENCES organization_members(organization_id, user_id, role) ON DELETE RESTRICT
organization_class_members_pkey | PRIMARY KEY (organization_id, class_id, user_id, role)
~~~

### organization_classes (5)

~~~sql
organization_classes_name_check | CHECK (length(TRIM(BOTH FROM name)) >= 1 AND length(TRIM(BOTH FROM name)) <= 100)
organization_classes_organization_id_academic_year_id_grad_fkey | FOREIGN KEY (organization_id, academic_year_id, grade_id) REFERENCES organization_grades(organization_id, academic_year_id, id) ON DELETE RESTRICT
organization_classes_pkey | PRIMARY KEY (id)
organization_classes_organization_id_academic_year_id_grade_key | UNIQUE (organization_id, academic_year_id, grade_id, name)
organization_classes_organization_id_id_key | UNIQUE (organization_id, id)
~~~

### organization_grades (5)

~~~sql
organization_grades_name_check | CHECK (length(TRIM(BOTH FROM name)) >= 1 AND length(TRIM(BOTH FROM name)) <= 100)
organization_grades_organization_id_academic_year_id_fkey | FOREIGN KEY (organization_id, academic_year_id) REFERENCES organization_academic_years(organization_id, id) ON DELETE RESTRICT
organization_grades_pkey | PRIMARY KEY (id)
organization_grades_organization_id_academic_year_id_id_key | UNIQUE (organization_id, academic_year_id, id)
organization_grades_organization_id_academic_year_id_name_key | UNIQUE (organization_id, academic_year_id, name)
~~~

### organization_invitations (13)

~~~sql
invitation_email_redaction_consistency | CHECK ((email IS NULL) = (email_redacted_at IS NOT NULL))
organization_invitations_check | CHECK (expires_at > created_at)
organization_invitations_check1 | CHECK ((accepted_at IS NULL) = (accepted_by IS NULL))
organization_invitations_check2 | CHECK (accepted_at IS NULL OR accepted_at >= created_at AND accepted_at < expires_at AND revoked_at IS NULL)
organization_invitations_check3 | CHECK (revoked_at IS NULL OR revoked_at >= created_at)
organization_invitations_email_check | CHECK (length(email) >= 3 AND length(email) <= 320 AND email = lower(TRIM(BOTH FROM email)))
organization_invitations_role_check | CHECK (role = ANY (ARRAY['admin'::text, 'teacher'::text, 'student'::text]))
organization_invitations_token_hash_check | CHECK (token_hash ~ '^[0-9a-f]{64}$'::text)
organization_invitations_accepted_by_fkey | FOREIGN KEY (accepted_by) REFERENCES profiles(id) ON DELETE RESTRICT
organization_invitations_invited_by_fkey | FOREIGN KEY (invited_by) REFERENCES profiles(id) ON DELETE RESTRICT
organization_invitations_organization_id_fkey | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT
organization_invitations_pkey | PRIMARY KEY (id)
organization_invitations_token_hash_key | UNIQUE (token_hash)
~~~

### organization_members (5)

~~~sql
organization_members_check | CHECK (revoked_at IS NULL OR revoked_at >= joined_at)
organization_members_role_check | CHECK (role = ANY (ARRAY['owner'::text, 'admin'::text, 'teacher'::text, 'student'::text]))
organization_members_organization_id_fkey | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT
organization_members_user_id_fkey | FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE RESTRICT
organization_members_pkey | PRIMARY KEY (organization_id, user_id, role)
~~~

### organizations (8)

~~~sql
organizations_billing_scope_check | CHECK (billing_scope = 'organization'::text)
organizations_name_check | CHECK (length(TRIM(BOTH FROM name)) >= 1 AND length(TRIM(BOTH FROM name)) <= 200)
organizations_organization_type_check | CHECK (organization_type = ANY (ARRAY['school'::text, 'university'::text, 'academy'::text, 'other'::text]))
organizations_billing_account_id_billing_scope_fkey | FOREIGN KEY (billing_account_id, billing_scope) REFERENCES billing_accounts(id, scope) ON DELETE RESTRICT
organizations_logo_object_key_fkey | FOREIGN KEY (logo_object_key) REFERENCES storage_objects(object_key)
organizations_pkey | PRIMARY KEY (id)
organizations_billing_account_id_key | UNIQUE (billing_account_id)
organizations_id_billing_account_id_key | UNIQUE (id, billing_account_id)
~~~

### payment_refunds (10)

~~~sql
payment_refunds_amount_krw_check | CHECK (amount_krw > 0)
payment_refunds_check | CHECK ((status = 'pending'::text) = (completed_at IS NULL))
payment_refunds_check1 | CHECK (status <> 'succeeded'::text OR provider_refund_ref IS NOT NULL)
payment_refunds_provider_refund_ref_check | CHECK (length(provider_refund_ref) >= 1 AND length(provider_refund_ref) <= 255)
payment_refunds_reason_check | CHECK (length(reason) <= 1000)
payment_refunds_status_check | CHECK (status = ANY (ARRAY['pending'::text, 'succeeded'::text, 'failed'::text, 'cancelled'::text]))
payment_refunds_payment_id_provider_fkey | FOREIGN KEY (payment_id, provider) REFERENCES payments(id, provider) ON DELETE RESTRICT
payment_refunds_pkey | PRIMARY KEY (id)
payment_refunds_provider_idempotency_key_key | UNIQUE (provider, idempotency_key)
payment_refunds_provider_provider_refund_ref_key | UNIQUE (provider, provider_refund_ref)
~~~

### payment_webhook_events (9)

~~~sql
payment_webhook_events_check | CHECK (verified_at <= received_at)
payment_webhook_events_check1 | CHECK ((status <> ALL (ARRAY['processed'::text, 'ignored'::text])) OR processed_at IS NOT NULL)
payment_webhook_events_event_id_check | CHECK (length(event_id) >= 1 AND length(event_id) <= 255)
payment_webhook_events_event_type_check | CHECK (length(event_type) >= 1 AND length(event_type) <= 100)
payment_webhook_events_last_error_code_check | CHECK (length(last_error_code) <= 100)
payment_webhook_events_payload_sha256_check | CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'::text)
payment_webhook_events_provider_check | CHECK (length(provider) >= 1 AND length(provider) <= 60)
payment_webhook_events_status_check | CHECK (status = ANY (ARRAY['received'::text, 'processed'::text, 'failed'::text, 'ignored'::text]))
payment_webhook_events_pkey | PRIMARY KEY (provider, event_id)
~~~

### payments (14)

~~~sql
payments_amount_krw_check | CHECK (amount_krw > 0)
payments_check | CHECK ((status = 'pending'::text) = (completed_at IS NULL))
payments_check1 | CHECK (status <> 'succeeded'::text OR provider_payment_ref IS NOT NULL)
payments_check2 | CHECK (retry_after IS NULL OR status = 'failed'::text)
payments_failure_code_check | CHECK (length(failure_code) <= 100)
payments_provider_check | CHECK (length(provider) >= 1 AND length(provider) <= 60)
payments_provider_payment_ref_check | CHECK (length(provider_payment_ref) >= 1 AND length(provider_payment_ref) <= 255)
payments_status_check | CHECK (status = ANY (ARRAY['pending'::text, 'succeeded'::text, 'failed'::text, 'cancelled'::text]))
payments_invoice_id_billing_account_id_fkey | FOREIGN KEY (invoice_id, billing_account_id) REFERENCES billing_invoices(id, billing_account_id) ON DELETE RESTRICT
payments_payment_method_id_billing_account_id_provider_fkey | FOREIGN KEY (payment_method_id, billing_account_id, provider) REFERENCES billing_payment_methods(id, billing_account_id, provider) ON DELETE RESTRICT
payments_pkey | PRIMARY KEY (id)
payments_id_provider_key | UNIQUE (id, provider)
payments_provider_idempotency_key_key | UNIQUE (provider, idempotency_key)
payments_provider_provider_payment_ref_key | UNIQUE (provider, provider_payment_ref)
~~~

### plan_addons (4)

~~~sql
plan_addons_plan_code_check | CHECK (plan_code = ANY (ARRAY['pro'::text, 'education'::text]))
plan_addons_addon_code_fkey | FOREIGN KEY (addon_code) REFERENCES addons(code) ON DELETE RESTRICT
plan_addons_plan_code_fkey | FOREIGN KEY (plan_code) REFERENCES plans(code) ON DELETE RESTRICT
plan_addons_pkey | PRIMARY KEY (plan_code, addon_code)
~~~

### plan_features (3)

~~~sql
plan_features_feature_code_fkey | FOREIGN KEY (feature_code) REFERENCES features(code) ON DELETE RESTRICT
plan_features_plan_code_fkey | FOREIGN KEY (plan_code) REFERENCES plans(code) ON DELETE RESTRICT
plan_features_pkey | PRIMARY KEY (plan_code, feature_code)
~~~

### plans (21)

~~~sql
plans_annual_price_check | CHECK (annual_price >= 0)
plans_backup_retention_days_check | CHECK (backup_retention_days >= 0)
plans_billing_scope_check | CHECK (billing_scope = ANY (ARRAY['individual'::text, 'organization'::text]))
plans_code_check | CHECK (code = ANY (ARRAY['free'::text, 'pro'::text, 'education'::text]))
plans_currency_check | CHECK (currency = 'KRW'::text)
plans_max_lessons_per_workspace_check | CHECK (max_lessons_per_workspace >= 0)
plans_max_problems_per_lesson_check | CHECK (max_problems_per_lesson >= 0)
plans_max_published_workspaces_check | CHECK (max_published_workspaces >= 0)
plans_max_students_per_workspace_check | CHECK (max_students_per_workspace >= 0)
plans_max_workspaces_check | CHECK (max_workspaces >= 0)
plans_monthly_price_check | CHECK (monthly_price >= 0)
plans_storage_bytes_check | CHECK (storage_bytes > 0)
plans_student_history_days_check | CHECK (student_history_days >= 0)
plans_submission_retention_days_check | CHECK (submission_retention_days >= 0)
plans_support_priority_check | CHECK (support_priority >= 0 AND support_priority <= 2)
plans_teacher_seats_check | CHECK (teacher_seats > 0)
plans_trash_retention_days_check | CHECK (trash_retention_days >= 0)
plans_workspace_history_days_check | CHECK (workspace_history_days >= 0)
plans_pkey | PRIMARY KEY (code)
plans_code_scope_unique | UNIQUE (code, billing_scope)
plans_sort_order_key | UNIQUE (sort_order)
~~~

### privacy_requests (12)

~~~sql
privacy_requests_check | CHECK ((verified_by IS NULL) = (verified_at IS NULL))
privacy_requests_check1 | CHECK ((resolved_by IS NULL) = (resolved_at IS NULL))
privacy_requests_check2 | CHECK ((resolved_at IS NULL) = (resolution_code IS NULL))
privacy_requests_check3 | CHECK ((status = ANY (ARRAY['completed'::text, 'denied'::text, 'withdrawn'::text])) = (resolved_at IS NOT NULL))
privacy_requests_kind_check | CHECK (kind = ANY (ARRAY['access'::text, 'correction'::text, 'deletion'::text, 'restriction'::text, 'withdrawal'::text]))
privacy_requests_resolution_code_check | CHECK (resolution_code = ANY (ARRAY['fulfilled'::text, 'identity_unverified'::text, 'legal_retention'::text, 'out_of_scope'::text, 'request_withdrawn'::text, 'partially_fulfilled'::text]))
privacy_requests_status_check | CHECK (status = ANY (ARRAY['received'::text, 'verified'::text, 'processing'::text, 'completed'::text, 'denied'::text, 'withdrawn'::text]))
privacy_requests_resolved_by_fkey | FOREIGN KEY (resolved_by) REFERENCES profiles(id) ON DELETE RESTRICT
privacy_requests_subject_user_id_fkey | FOREIGN KEY (subject_user_id) REFERENCES profiles(id) ON DELETE RESTRICT
privacy_requests_verified_by_fkey | FOREIGN KEY (verified_by) REFERENCES profiles(id) ON DELETE RESTRICT
privacy_requests_pkey | PRIMARY KEY (id)
privacy_requests_subject_user_id_request_id_key | UNIQUE (subject_user_id, request_id)
~~~

### problem_attempts (10)

~~~sql
attempts_counting_consistency | CHECK (counted = (NOT practice AND (outcome <> ALL (ARRAY['validation_error'::text, 'cancelled'::text]))))
problem_attempts_check | CHECK ((outcome <> ALL (ARRAY['validation_error'::text, 'cancelled'::text])) OR NOT counted)
problem_attempts_duration_ms_check | CHECK (duration_ms >= 0)
problem_attempts_outcome_check | CHECK (outcome = ANY (ARRAY['passed'::text, 'failed'::text, 'compile_error'::text, 'runtime_error'::text, 'validation_error'::text, 'cancelled'::text]))
problem_attempts_reported_score_check | CHECK (reported_score >= 0::numeric)
problem_attempts_snapshot_id_problem_id_fkey | FOREIGN KEY (snapshot_id, problem_id) REFERENCES publication_snapshot_problems(snapshot_id, problem_id) ON DELETE RESTRICT
problem_attempts_workspace_id_enrollment_id_problem_id_fkey | FOREIGN KEY (workspace_id, enrollment_id, problem_id) REFERENCES student_progress(workspace_id, enrollment_id, problem_id) ON DELETE RESTRICT
problem_attempts_workspace_id_snapshot_id_fkey | FOREIGN KEY (workspace_id, snapshot_id) REFERENCES publication_snapshots(workspace_id, id) ON DELETE RESTRICT
problem_attempts_pkey | PRIMARY KEY (id)
problem_attempts_enrollment_id_request_id_key | UNIQUE (enrollment_id, request_id)
~~~

### problem_deadlines (4)

~~~sql
problem_deadlines_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE RESTRICT
problem_deadlines_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT
problem_deadlines_workspace_id_publication_id_fkey | FOREIGN KEY (workspace_id, publication_id) REFERENCES publications(workspace_id, id) ON DELETE RESTRICT
problem_deadlines_pkey | PRIMARY KEY (publication_id, problem_id)
~~~

### problem_libraries (3)

~~~sql
problem_libraries_workspace_id_library_id_fkey | FOREIGN KEY (workspace_id, library_id) REFERENCES workspace_libraries(workspace_id, id) ON DELETE RESTRICT
problem_libraries_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT
problem_libraries_pkey | PRIMARY KEY (problem_id, library_id)
~~~

### problem_private_materials (8)

~~~sql
problem_private_materials_answer_sha256_check | CHECK (answer_sha256 ~ '^[0-9a-f]{64}$'::text)
problem_private_materials_check | CHECK ((answer_object_key IS NULL) = (answer_sha256 IS NULL))
problem_private_materials_check1 | CHECK (answer_object_key IS NULL OR starts_with(answer_object_key, ('workspaces/'::text || workspace_id::text) || '/private/'::text))
problem_private_materials_grading_settings_check | CHECK (jsonb_typeof(grading_settings) = 'object'::text)
problem_private_materials_teacher_notes_check | CHECK (length(teacher_notes) <= 20000)
problem_private_materials_answer_object_key_fkey | FOREIGN KEY (answer_object_key) REFERENCES storage_objects(object_key)
problem_private_materials_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT
problem_private_materials_pkey | PRIMARY KEY (problem_id)
~~~

### problem_project_nodes (12)

~~~sql
problem_project_nodes_check | CHECK (node_type = 'folder'::text AND object_key IS NULL AND sha256 IS NULL AND size_bytes IS NULL AND required_gui_form IS NULL OR node_type = 'file'::text AND object_key IS NOT NULL AND sha256 IS NOT NULL AND size_bytes IS NOT NULL)
problem_project_nodes_check1 | CHECK (required_gui_form IS NULL OR NOT allow_student_delete AND NOT allow_student_rename)
problem_project_nodes_check2 | CHECK (object_key IS NULL OR starts_with(object_key, ('workspaces/'::text || workspace_id::text) || '/student/'::text))
problem_project_nodes_legacy_id_check | CHECK (legacy_id ~ '^[A-Za-z0-9_-]{1,100}$'::text)
problem_project_nodes_node_type_check | CHECK (node_type = ANY (ARRAY['file'::text, 'folder'::text]))
problem_project_nodes_path_check | CHECK (length(path) >= 1 AND length(path) <= 240 AND path !~ '[[:cntrl:]\\:<>\"|?*]'::text AND path !~ '(^|/)(\.{1,2}|)(/|$)'::text AND path !~ '[. ](/|$)'::text AND path !~* '(^|/)(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|/|$)'::text)
problem_project_nodes_required_gui_form_check | CHECK (required_gui_form IS NULL OR jsonb_typeof(required_gui_form) = 'object'::text)
problem_project_nodes_sha256_check | CHECK (sha256 ~ '^[0-9a-f]{64}$'::text)
problem_project_nodes_size_bytes_check | CHECK (size_bytes >= 0)
problem_project_nodes_object_key_fkey | FOREIGN KEY (object_key) REFERENCES storage_objects(object_key)
problem_project_nodes_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT
problem_project_nodes_pkey | PRIMARY KEY (id)
~~~

### problem_tests (13)

~~~sql
problem_tests_check | CHECK (starts_with(payload_object_key, ('workspaces/'::text || workspace_id::text) || '/private/'::text))
problem_tests_check1 | CHECK (visibility <> 'hidden'::text OR official_only)
problem_tests_legacy_id_check | CHECK (legacy_id ~ '^[A-Za-z0-9_-]{1,100}$'::text)
problem_tests_position_check | CHECK ("position" >= 0)
problem_tests_sha256_check | CHECK (sha256 ~ '^[0-9a-f]{64}$'::text)
problem_tests_size_bytes_check | CHECK (size_bytes >= 0)
problem_tests_test_type_check | CHECK (test_type = ANY (ARRAY['console'::text, 'method'::text, 'junit'::text, 'unittest'::text, 'gui'::text]))
problem_tests_visibility_check | CHECK (visibility = ANY (ARRAY['public'::text, 'hidden'::text]))
problem_tests_weight_check | CHECK (weight > 0::numeric AND weight <= 10000::numeric)
problem_tests_payload_object_key_fkey | FOREIGN KEY (payload_object_key) REFERENCES storage_objects(object_key)
problem_tests_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT
problem_tests_pkey | PRIMARY KEY (id)
problem_tests_problem_id_position_key | UNIQUE (problem_id, "position")
~~~

### problems (24)

~~~sql
problems_ai_tutor_guidance_check | CHECK (length(ai_tutor_guidance) <= 2000)
problems_assessment_mode_check | CHECK (assessment_mode = ANY (ARRAY['learning'::text, 'assignment'::text, 'assessment'::text]))
problems_check | CHECK (NOT require_identity_confirmation OR assessment_mode = 'assessment'::text)
problems_check1 | CHECK ((problem_type = ANY (ARRAY['console'::text, 'method'::text, 'class'::text])) OR NOT deferred_grading AND NOT allow_student_create_file AND NOT allow_student_create_folder AND assessment_mode <> 'assignment'::text)
problems_check2 | CHECK (problem_type <> 'theory'::text OR assessment_mode = 'learning'::text)
problems_check3 | CHECK ((problem_type <> ALL (ARRAY['console'::text, 'method'::text, 'class'::text])) OR quiz_prompt IS NULL)
problems_description_check | CHECK (length(description) <= 20000)
problems_difficulty_check | CHECK (difficulty = ANY (ARRAY['beginner'::text, 'intermediate'::text, 'advanced'::text]))
problems_examples_check | CHECK (jsonb_typeof(examples) = 'array'::text)
problems_grading_version_check | CHECK (grading_version > 0)
problems_hint_check | CHECK (length(hint) <= 10000)
problems_language_check | CHECK (language = ANY (ARRAY['java'::text, 'python'::text, 'c'::text, 'cpp'::text, 'csharp'::text]))
problems_learning_objectives_check | CHECK (length(learning_objectives) <= 10000)
problems_legacy_id_check | CHECK (legacy_id ~ '^[A-Za-z0-9_-]{1,100}$'::text)
problems_points_check | CHECK (points > 0::numeric AND points <= 10000::numeric)
problems_position_check | CHECK ("position" >= 0)
problems_problem_type_check | CHECK (problem_type = ANY (ARRAY['choice'::text, 'blank'::text, 'short'::text, 'theory'::text, 'console'::text, 'method'::text, 'class'::text]))
problems_project_settings_check | CHECK (jsonb_typeof(project_settings) = 'object'::text)
problems_quiz_prompt_check | CHECK (quiz_prompt IS NULL OR jsonb_typeof(quiz_prompt) = 'object'::text)
problems_settings_check | CHECK (jsonb_typeof(settings) = 'object'::text)
problems_title_check | CHECK (length(btrim(title)) >= 1 AND length(btrim(title)) <= 150)
problems_workspace_id_lesson_id_fkey | FOREIGN KEY (workspace_id, lesson_id) REFERENCES lessons(workspace_id, id) ON DELETE RESTRICT
problems_pkey | PRIMARY KEY (id)
problems_workspace_id_id_key | UNIQUE (workspace_id, id)
~~~

### profiles (5)

~~~sql
profile_avatar_url_format | CHECK (avatar_url IS NULL OR length(avatar_url) <= 2048 AND avatar_url ~ '^https://[^[:space:][:cntrl:]]+$'::text)
profile_display_name_length | CHECK (length(display_name) <= 100 AND display_name !~ '[[:cntrl:]]'::text)
profile_locale_format | CHECK (locale ~ '^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8}){0,3}$'::text)
profiles_id_fkey | FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE
profiles_pkey | PRIMARY KEY (id)
~~~

### promotion_redemptions (8)

~~~sql
promotion_redemptions_check | CHECK ((status = 'reserved'::text) = (finalized_at IS NULL))
promotion_redemptions_discount_krw_check | CHECK (discount_krw > 0)
promotion_redemptions_promotion_kind_check | CHECK (promotion_kind = ANY (ARRAY['first_payment'::text, 'coupon'::text]))
promotion_redemptions_status_check | CHECK (status = ANY (ARRAY['reserved'::text, 'redeemed'::text, 'released'::text]))
promotion_redemptions_invoice_id_billing_account_id_fkey | FOREIGN KEY (invoice_id, billing_account_id) REFERENCES billing_invoices(id, billing_account_id) ON DELETE RESTRICT
promotion_redemptions_promotion_code_fkey | FOREIGN KEY (promotion_code) REFERENCES promotions(code) ON DELETE RESTRICT
promotion_redemptions_pkey | PRIMARY KEY (id)
promotion_redemptions_invoice_id_key | UNIQUE (invoice_id)
~~~

### promotions (14)

~~~sql
promotions_check | CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
promotions_check1 | CHECK ((kind = 'coupon'::text) = (coupon_digest IS NOT NULL))
promotions_check2 | CHECK (kind <> 'coupon'::text OR issued_by IS NOT NULL)
promotions_code_check | CHECK (code ~ '^[a-z][a-z0-9_]{1,79}$'::text)
promotions_coupon_digest_check | CHECK (coupon_digest ~ '^[0-9a-f]{64}$'::text)
promotions_discount_percent_check | CHECK (discount_percent >= 1 AND discount_percent <= 99)
promotions_discount_scope_check | CHECK (discount_scope = ANY (ARRAY['base_plan'::text, 'invoice'::text]))
promotions_eligible_cycle_check | CHECK (eligible_cycle = ANY (ARRAY['monthly'::text, 'annual'::text]))
promotions_eligible_plan_check | CHECK (eligible_plan = ANY (ARRAY['pro'::text, 'education'::text]))
promotions_kind_check | CHECK (kind = ANY (ARRAY['first_payment'::text, 'coupon'::text]))
promotions_max_redemptions_check | CHECK (max_redemptions > 0)
promotions_issued_by_fkey | FOREIGN KEY (issued_by) REFERENCES profiles(id) ON DELETE RESTRICT
promotions_pkey | PRIMARY KEY (code)
promotions_coupon_digest_key | UNIQUE (coupon_digest)
~~~

### publication_snapshot_problems (7)

~~~sql
publication_snapshot_problems_attempt_limit_check | CHECK (attempt_limit >= 0 AND attempt_limit <= 1000)
publication_snapshot_problems_exhaustion_action_check | CHECK (exhaustion_action = ANY (ARRAY['auto'::text, 'manual'::text, 'practice'::text]))
publication_snapshot_problems_grading_version_check | CHECK (grading_version > 0)
publication_snapshot_problems_max_points_check | CHECK (max_points > 0::numeric AND max_points <= 10000::numeric)
publication_snapshot_problems_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT
publication_snapshot_problems_workspace_id_snapshot_id_fkey | FOREIGN KEY (workspace_id, snapshot_id) REFERENCES publication_snapshots(workspace_id, id) ON DELETE RESTRICT
publication_snapshot_problems_pkey | PRIMARY KEY (snapshot_id, problem_id)
~~~

### publication_snapshots (14)

~~~sql
publication_snapshots_check | CHECK (starts_with(student_manifest_key, ((('published/'::text || workspace_id::text) || '/'::text) || id::text) || '/student/'::text))
publication_snapshots_check1 | CHECK (starts_with(private_manifest_key, ((('published/'::text || workspace_id::text) || '/'::text) || id::text) || '/private/'::text))
publication_snapshots_check2 | CHECK (sealed_at IS NULL OR sealed_at >= created_at)
publication_snapshots_private_manifest_sha256_check | CHECK (private_manifest_sha256 ~ '^[0-9a-f]{64}$'::text)
publication_snapshots_source_draft_revision_check | CHECK (source_draft_revision > 0)
publication_snapshots_student_manifest_sha256_check | CHECK (student_manifest_sha256 ~ '^[0-9a-f]{64}$'::text)
publication_snapshots_version_number_check | CHECK (version_number > 0)
publication_snapshots_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE RESTRICT
publication_snapshots_private_manifest_key_fkey | FOREIGN KEY (private_manifest_key) REFERENCES storage_objects(object_key)
publication_snapshots_student_manifest_key_fkey | FOREIGN KEY (student_manifest_key) REFERENCES storage_objects(object_key)
publication_snapshots_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT
publication_snapshots_pkey | PRIMARY KEY (id)
publication_snapshots_workspace_id_id_key | UNIQUE (workspace_id, id)
publication_snapshots_workspace_id_version_number_key | UNIQUE (workspace_id, version_number)
~~~

### publications (11)

~~~sql
publications_check | CHECK (status = 'offline'::text OR snapshot_id IS NOT NULL)
publications_check1 | CHECK (status <> 'scheduled'::text OR scheduled_start_at IS NOT NULL)
publications_check2 | CHECK (status <> 'published'::text OR published_at IS NOT NULL)
publications_check3 | CHECK (scheduled_end_at IS NULL OR scheduled_start_at IS NULL OR scheduled_end_at > scheduled_start_at)
publications_check4 | CHECK (status <> 'published'::text OR scheduled_end_at IS NULL OR scheduled_end_at > published_at)
publications_status_check | CHECK (status = ANY (ARRAY['offline'::text, 'scheduled'::text, 'published'::text]))
publications_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT
publications_workspace_id_snapshot_id_fkey | FOREIGN KEY (workspace_id, snapshot_id) REFERENCES publication_snapshots(workspace_id, id) ON DELETE RESTRICT
publications_pkey | PRIMARY KEY (id)
publications_workspace_id_id_key | UNIQUE (workspace_id, id)
publications_workspace_id_key | UNIQUE (workspace_id)
~~~

### resubmission_requests (8)

~~~sql
resubmission_requests_check | CHECK (expires_at IS NULL OR expires_at > requested_at)
resubmission_requests_check1 | CHECK (fulfilled_by IS NULL OR closed_at IS NOT NULL)
resubmission_requests_message_check | CHECK (length(message) <= 20000)
resubmission_requests_fulfilled_by_fkey | FOREIGN KEY (fulfilled_by) REFERENCES submissions(id) ON DELETE RESTRICT
resubmission_requests_requested_by_fkey | FOREIGN KEY (requested_by) REFERENCES profiles(id) ON DELETE RESTRICT
resubmission_requests_submission_id_fkey | FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE RESTRICT
resubmission_requests_pkey | PRIMARY KEY (id)
resubmission_requests_fulfilled_by_key | UNIQUE (fulfilled_by)
~~~

### service_announcements (8)

~~~sql
service_announcements_audience_check | CHECK (audience = ANY (ARRAY['all'::text, 'student'::text, 'teacher'::text, 'institution'::text]))
service_announcements_body_check | CHECK (length(btrim(body)) >= 1 AND length(btrim(body)) <= 30000)
service_announcements_check | CHECK (ends_at IS NULL OR ends_at > starts_at)
service_announcements_kind_check | CHECK (kind = ANY (ARRAY['general'::text, 'release'::text, 'maintenance'::text, 'security'::text]))
service_announcements_status_check | CHECK (status = ANY (ARRAY['draft'::text, 'published'::text, 'withdrawn'::text]))
service_announcements_title_check | CHECK (length(btrim(title)) >= 1 AND length(btrim(title)) <= 200)
service_announcements_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE RESTRICT
service_announcements_pkey | PRIMARY KEY (id)
~~~

### service_components (4)

~~~sql
service_components_check | CHECK (status = 'unknown'::text OR observed_at IS NOT NULL)
service_components_code_check | CHECK (code ~ '^[a-z][a-z0-9_]{1,63}$'::text)
service_components_status_check | CHECK (status = ANY (ARRAY['unknown'::text, 'operational'::text, 'degraded'::text, 'outage'::text, 'maintenance'::text]))
service_components_pkey | PRIMARY KEY (code)
~~~

### service_feature_flags (3)

~~~sql
service_feature_flags_code_check | CHECK (code ~ '^[a-z][a-z0-9_]{1,63}$'::text)
service_feature_flags_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE RESTRICT
service_feature_flags_pkey | PRIMARY KEY (code)
~~~

### service_incident_updates (4)

~~~sql
service_incident_updates_body_check | CHECK (length(btrim(body)) >= 1 AND length(btrim(body)) <= 10000)
service_incident_updates_author_id_fkey | FOREIGN KEY (author_id) REFERENCES profiles(id) ON DELETE RESTRICT
service_incident_updates_incident_id_fkey | FOREIGN KEY (incident_id) REFERENCES service_incidents(id) ON DELETE RESTRICT
service_incident_updates_pkey | PRIMARY KEY (id)
~~~

### service_incidents (7)

~~~sql
service_incidents_check | CHECK ((status = 'resolved'::text) = (resolved_at IS NOT NULL))
service_incidents_severity_check | CHECK (severity = ANY (ARRAY['minor'::text, 'major'::text, 'critical'::text]))
service_incidents_status_check | CHECK (status = ANY (ARRAY['investigating'::text, 'identified'::text, 'monitoring'::text, 'resolved'::text]))
service_incidents_title_check | CHECK (length(btrim(title)) >= 1 AND length(btrim(title)) <= 200)
service_incidents_component_code_fkey | FOREIGN KEY (component_code) REFERENCES service_components(code)
service_incidents_opened_by_fkey | FOREIGN KEY (opened_by) REFERENCES profiles(id) ON DELETE RESTRICT
service_incidents_pkey | PRIMARY KEY (id)
~~~

### service_usage_budgets (10)

~~~sql
service_usage_budgets_check | CHECK (period_end > period_start)
service_usage_budgets_limit_amount_check | CHECK (limit_amount > 0::numeric)
service_usage_budgets_metric_check | CHECK (length(metric) >= 1 AND length(metric) <= 100)
service_usage_budgets_source_check | CHECK (source = ANY (ARRAY['provider'::text, 'estimate'::text, 'internal'::text]))
service_usage_budgets_unit_check | CHECK (length(unit) >= 1 AND length(unit) <= 40)
service_usage_budgets_warning_percent_check | CHECK (warning_percent >= 1 AND warning_percent <= 100)
service_usage_budgets_component_code_fkey | FOREIGN KEY (component_code) REFERENCES service_components(code)
service_usage_budgets_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE RESTRICT
service_usage_budgets_pkey | PRIMARY KEY (id)
service_usage_budgets_component_code_metric_unit_period_sta_key | UNIQUE (component_code, metric, unit, period_start, period_end, source)
~~~

### service_usage_samples (8)

~~~sql
service_usage_samples_amount_check | CHECK (amount >= 0::numeric)
service_usage_samples_check | CHECK (period_end > period_start)
service_usage_samples_metric_check | CHECK (length(metric) >= 1 AND length(metric) <= 100)
service_usage_samples_source_check | CHECK (source = ANY (ARRAY['provider'::text, 'estimate'::text, 'internal'::text]))
service_usage_samples_unit_check | CHECK (length(unit) >= 1 AND length(unit) <= 40)
service_usage_samples_component_code_fkey | FOREIGN KEY (component_code) REFERENCES service_components(code)
service_usage_samples_pkey | PRIMARY KEY (id)
service_usage_samples_component_code_metric_unit_period_sta_key | UNIQUE (component_code, metric, unit, period_start, period_end, source)
~~~

### storage_object_dependencies (4)

~~~sql
storage_object_dependencies_check | CHECK (parent_key <> child_key)
storage_object_dependencies_child_key_fkey | FOREIGN KEY (child_key) REFERENCES storage_objects(object_key) ON DELETE RESTRICT
storage_object_dependencies_parent_key_fkey | FOREIGN KEY (parent_key) REFERENCES storage_objects(object_key) ON DELETE RESTRICT
storage_object_dependencies_pkey | PRIMARY KEY (parent_key, child_key)
~~~

### storage_objects (17)

~~~sql
storage_objects_check | CHECK (size_bytes >= 0 AND size_bytes <= reserved_bytes)
storage_objects_check1 | CHECK ((purpose = 'organization_logo'::text) = (workspace_id IS NULL))
storage_objects_check2 | CHECK (reservation_expires_at > created_at)
storage_objects_check3 | CHECK ((size_bytes IS NULL) = (sha256 IS NULL) AND (size_bytes IS NULL) = (verified_at IS NULL))
storage_objects_check4 | CHECK (status <> 'ready'::text OR verified_at IS NOT NULL)
storage_objects_check5 | CHECK (status <> 'reserved'::text OR verified_at IS NULL)
storage_objects_check6 | CHECK ((status = ANY (ARRAY['delete_pending'::text, 'deleted'::text])) = (delete_requested_at IS NOT NULL))
storage_objects_check7 | CHECK ((status = 'deleted'::text) = (deleted_at IS NOT NULL))
storage_objects_object_key_check | CHECK (length(object_key) >= 1 AND length(object_key) <= 1024 AND object_key !~ '[[:cntrl:]]'::text)
storage_objects_purpose_check | CHECK (purpose = ANY (ARRAY['workspace_file'::text, 'private_material'::text, 'test'::text, 'library'::text, 'publication_student'::text, 'publication_private'::text, 'student_draft'::text, 'submission'::text, 'grading'::text, 'workspace_version'::text, 'student_version'::text, 'backup'::text, 'attachment'::text, 'organization_logo'::text]))
storage_objects_reserved_bytes_check | CHECK (reserved_bytes >= 0)
storage_objects_sha256_check | CHECK (sha256 ~ '^[0-9a-f]{64}$'::text)
storage_objects_status_check | CHECK (status = ANY (ARRAY['reserved'::text, 'ready'::text, 'delete_pending'::text, 'deleted'::text]))
storage_objects_billing_account_id_fkey | FOREIGN KEY (billing_account_id) REFERENCES billing_accounts(id) ON DELETE RESTRICT
storage_objects_workspace_id_billing_account_id_fkey | FOREIGN KEY (workspace_id, billing_account_id) REFERENCES workspaces(id, billing_account_id) ON DELETE RESTRICT
storage_objects_pkey | PRIMARY KEY (object_key)
storage_objects_billing_account_id_request_id_key | UNIQUE (billing_account_id, request_id)
~~~

### student_code_versions (7)

~~~sql
student_code_versions_draft_revision_check | CHECK (draft_revision > 0)
student_code_versions_object_key_fkey | FOREIGN KEY (object_key) REFERENCES storage_objects(object_key) ON DELETE RESTRICT
student_code_versions_snapshot_id_problem_id_fkey | FOREIGN KEY (snapshot_id, problem_id) REFERENCES publication_snapshot_problems(snapshot_id, problem_id) ON DELETE RESTRICT
student_code_versions_workspace_id_enrollment_id_problem_i_fkey | FOREIGN KEY (workspace_id, enrollment_id, problem_id) REFERENCES student_progress(workspace_id, enrollment_id, problem_id) ON DELETE RESTRICT
student_code_versions_workspace_id_snapshot_id_fkey | FOREIGN KEY (workspace_id, snapshot_id) REFERENCES publication_snapshots(workspace_id, id) ON DELETE RESTRICT
student_code_versions_pkey | PRIMARY KEY (id)
student_code_versions_enrollment_id_problem_id_draft_revisi_key | UNIQUE (enrollment_id, problem_id, draft_revision)
~~~

### student_feedback (9)

~~~sql
student_feedback_body_check | CHECK (length(btrim(body)) >= 1 AND length(btrim(body)) <= 20000)
student_feedback_check | CHECK (line_end >= line_start)
student_feedback_check1 | CHECK ((file_path IS NULL) = (line_start IS NULL))
student_feedback_check2 | CHECK (line_end IS NULL OR line_start IS NOT NULL)
student_feedback_file_path_check | CHECK (length(file_path) >= 1 AND length(file_path) <= 240)
student_feedback_line_start_check | CHECK (line_start > 0)
student_feedback_author_id_fkey | FOREIGN KEY (author_id) REFERENCES profiles(id) ON DELETE RESTRICT
student_feedback_submission_id_fkey | FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE RESTRICT
student_feedback_pkey | PRIMARY KEY (id)
~~~

### student_presence (3)

~~~sql
student_presence_workspace_id_current_problem_id_fkey | FOREIGN KEY (workspace_id, current_problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT
student_presence_workspace_id_enrollment_id_fkey | FOREIGN KEY (workspace_id, enrollment_id) REFERENCES enrollments(workspace_id, id) ON DELETE RESTRICT
student_presence_pkey | PRIMARY KEY (enrollment_id)
~~~

### student_progress (14)

~~~sql
student_progress_active_seconds_check | CHECK (active_seconds >= 0)
student_progress_check | CHECK ((draft_object_key IS NULL) = (draft_sha256 IS NULL) AND (draft_object_key IS NULL) = (draft_size_bytes IS NULL))
student_progress_check1 | CHECK (draft_object_key IS NULL OR starts_with(draft_object_key, ((((('student-progress/'::text || workspace_id::text) || '/'::text) || enrollment_id::text) || '/'::text) || problem_id::text) || '/'::text))
student_progress_draft_revision_check | CHECK (draft_revision > 0)
student_progress_draft_sha256_check | CHECK (draft_sha256 ~ '^[0-9a-f]{64}$'::text)
student_progress_draft_size_bytes_check | CHECK (draft_size_bytes >= 0)
student_progress_state_check | CHECK (state = ANY (ARRAY['not_started'::text, 'in_progress'::text, 'locally_passed'::text, 'completed'::text]))
student_progress_draft_object_key_fkey | FOREIGN KEY (draft_object_key) REFERENCES storage_objects(object_key)
student_progress_snapshot_id_problem_id_fkey | FOREIGN KEY (snapshot_id, problem_id) REFERENCES publication_snapshot_problems(snapshot_id, problem_id) ON DELETE RESTRICT
student_progress_workspace_id_enrollment_id_fkey | FOREIGN KEY (workspace_id, enrollment_id) REFERENCES enrollments(workspace_id, id) ON DELETE RESTRICT
student_progress_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT
student_progress_workspace_id_snapshot_id_fkey | FOREIGN KEY (workspace_id, snapshot_id) REFERENCES publication_snapshots(workspace_id, id) ON DELETE RESTRICT
student_progress_pkey | PRIMARY KEY (enrollment_id, problem_id)
student_progress_workspace_id_enrollment_id_problem_id_key | UNIQUE (workspace_id, enrollment_id, problem_id)
~~~

### submissions (11)

~~~sql
submissions_check | CHECK (starts_with(manifest_object_key, ((((((('submissions/'::text || workspace_id::text) || '/'::text) || enrollment_id::text) || '/'::text) || problem_id::text) || '/'::text) || id::text) || '/'::text))
submissions_manifest_sha256_check | CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'::text)
submissions_size_bytes_check | CHECK (size_bytes >= 0)
submissions_manifest_object_key_fkey | FOREIGN KEY (manifest_object_key) REFERENCES storage_objects(object_key)
submissions_snapshot_id_problem_id_fkey | FOREIGN KEY (snapshot_id, problem_id) REFERENCES publication_snapshot_problems(snapshot_id, problem_id) ON DELETE RESTRICT
submissions_workspace_id_enrollment_id_problem_id_fkey | FOREIGN KEY (workspace_id, enrollment_id, problem_id) REFERENCES student_progress(workspace_id, enrollment_id, problem_id) ON DELETE RESTRICT
submissions_workspace_id_snapshot_id_fkey | FOREIGN KEY (workspace_id, snapshot_id) REFERENCES publication_snapshots(workspace_id, id) ON DELETE RESTRICT
submissions_pkey | PRIMARY KEY (id)
submissions_enrollment_id_request_id_key | UNIQUE (enrollment_id, request_id)
submissions_id_workspace_id_enrollment_id_problem_id_key | UNIQUE (id, workspace_id, enrollment_id, problem_id)
submissions_order_unique | UNIQUE (submission_order)
~~~

### subscription_addons (11)

~~~sql
subscription_addons_billing_cycle_check | CHECK (billing_cycle = ANY (ARRAY['monthly'::text, 'annual'::text]))
subscription_addons_check | CHECK (period_end > period_start)
subscription_addons_quantity_check | CHECK (quantity > 0)
subscription_addons_source_check | CHECK (source = 'paid'::text)
subscription_addons_unit_price_krw_check | CHECK (unit_price_krw > 0)
subscription_addons_invoice_item_id_fkey | FOREIGN KEY (invoice_item_id) REFERENCES billing_invoice_items(id) ON DELETE RESTRICT
subscription_addons_plan_code_addon_code_fkey | FOREIGN KEY (plan_code, addon_code) REFERENCES plan_addons(plan_code, addon_code) ON DELETE RESTRICT
subscription_addons_subscription_id_plan_code_source_billi_fkey | FOREIGN KEY (subscription_id, plan_code, source, billing_cycle) REFERENCES subscriptions(id, plan_code, source, billing_cycle) ON DELETE RESTRICT
subscription_addons_pkey | PRIMARY KEY (id)
require_addon_fulfillment | TRIGGER DEFERRABLE INITIALLY DEFERRED
subscription_addons_invoice_item_id_key | UNIQUE (invoice_item_id)
~~~

### subscription_policies (7)

~~~sql
subscription_policies_beta_pro_months_check | CHECK (beta_pro_months >= 0)
subscription_policies_id_check | CHECK (id)
subscription_policies_launch_first_payment_discount_perce_check | CHECK (launch_first_payment_discount_percent >= 0 AND launch_first_payment_discount_percent <= 100)
subscription_policies_organization_grace_days_check | CHECK (organization_grace_days >= 0)
subscription_policies_payment_grace_days_check | CHECK (payment_grace_days >= 0)
subscription_policies_pro_trial_days_check | CHECK (pro_trial_days > 0)
subscription_policies_pkey | PRIMARY KEY (id)
~~~

### subscriptions (21)

~~~sql
subscriptions_billing_cycle_check | CHECK (billing_cycle = ANY (ARRAY['monthly'::text, 'annual'::text, 'none'::text]))
subscriptions_check | CHECK (period_end > period_start)
subscriptions_check1 | CHECK (source = 'paid'::text AND (billing_cycle = ANY (ARRAY['monthly'::text, 'annual'::text])) OR source <> 'paid'::text AND billing_cycle = 'none'::text AND unit_price_krw = 0)
subscriptions_check2 | CHECK ((source <> ALL (ARRAY['trial'::text, 'beta'::text])) OR plan_code = 'pro'::text)
subscriptions_check3 | CHECK (source <> 'trial'::text OR period_end = (period_start + '720:00:00'::interval) AND cancel_at_period_end)
subscriptions_check4 | CHECK (status <> 'past_due'::text OR source = 'paid'::text AND payment_failed_at IS NOT NULL AND payment_grace_until IS NOT NULL AND payment_grace_until = (payment_failed_at + '168:00:00'::interval))
subscriptions_check5 | CHECK (payment_failed_at IS NULL AND payment_grace_until IS NULL OR payment_failed_at IS NOT NULL AND payment_grace_until = (payment_failed_at + '168:00:00'::interval))
subscriptions_check6 | CHECK ((status <> ALL (ARRAY['ended'::text, 'revoked'::text])) OR ended_at IS NOT NULL)
subscriptions_check7 | CHECK (closed_at IS NULL OR (status = ANY (ARRAY['ended'::text, 'revoked'::text])))
subscriptions_paid_invoice_required | CHECK ((source = 'paid'::text) = (last_paid_invoice_id IS NOT NULL))
subscriptions_plan_code_check | CHECK (plan_code = ANY (ARRAY['pro'::text, 'education'::text]))
subscriptions_source_check | CHECK (source = ANY (ARRAY['paid'::text, 'trial'::text, 'beta'::text, 'manual'::text]))
subscriptions_status_check | CHECK (status = ANY (ARRAY['active'::text, 'past_due'::text, 'ended'::text, 'revoked'::text]))
subscriptions_unit_price_krw_check | CHECK (unit_price_krw >= 0)
subscriptions_billing_account_id_billing_scope_fkey | FOREIGN KEY (billing_account_id, billing_scope) REFERENCES billing_accounts(id, scope) ON DELETE RESTRICT
subscriptions_last_paid_invoice_id_fkey | FOREIGN KEY (last_paid_invoice_id) REFERENCES billing_invoices(id) ON DELETE RESTRICT
subscriptions_plan_code_billing_scope_fkey | FOREIGN KEY (plan_code, billing_scope) REFERENCES plans(code, billing_scope) ON DELETE RESTRICT
subscriptions_pkey | PRIMARY KEY (id)
require_subscription_fulfillment | TRIGGER DEFERRABLE INITIALLY DEFERRED
subscriptions_id_billing_account_id_key | UNIQUE (id, billing_account_id)
subscriptions_id_plan_code_source_billing_cycle_key | UNIQUE (id, plan_code, source, billing_cycle)
~~~

### support_messages (11)

~~~sql
support_messages_ai_model_check | CHECK (length(ai_model) <= 120)
support_messages_body_check | CHECK (length(btrim(body)) >= 1 AND length(btrim(body)) <= 20000)
support_messages_check | CHECK ((sender_kind = ANY (ARRAY['requester'::text, 'admin'::text])) = (sender_user_id IS NOT NULL))
support_messages_check1 | CHECK (sender_kind <> 'requester'::text OR visibility = 'customer'::text)
support_messages_check2 | CHECK ((sender_kind = 'ai'::text) = (ai_model IS NOT NULL))
support_messages_sender_kind_check | CHECK (sender_kind = ANY (ARRAY['requester'::text, 'admin'::text, 'ai'::text, 'system'::text]))
support_messages_visibility_check | CHECK (visibility = ANY (ARRAY['customer'::text, 'internal'::text]))
support_messages_sender_user_id_fkey | FOREIGN KEY (sender_user_id) REFERENCES profiles(id) ON DELETE RESTRICT
support_messages_ticket_id_fkey | FOREIGN KEY (ticket_id) REFERENCES support_tickets(id) ON DELETE RESTRICT
support_messages_pkey | PRIMARY KEY (id)
support_messages_ticket_id_request_id_key | UNIQUE (ticket_id, request_id)
~~~

### support_ticket_events (4)

~~~sql
support_ticket_events_new_admin_id_fkey | FOREIGN KEY (new_admin_id) REFERENCES profiles(id) ON DELETE RESTRICT
support_ticket_events_old_admin_id_fkey | FOREIGN KEY (old_admin_id) REFERENCES profiles(id) ON DELETE RESTRICT
support_ticket_events_ticket_id_fkey | FOREIGN KEY (ticket_id) REFERENCES support_tickets(id) ON DELETE RESTRICT
support_ticket_events_pkey | PRIMARY KEY (id)
~~~

### support_tickets (12)

~~~sql
support_tickets_category_check | CHECK (category = ANY (ARRAY['question'::text, 'bug'::text, 'feature'::text, 'billing'::text, 'account'::text, 'security'::text, 'other'::text]))
support_tickets_check | CHECK ((status = ANY (ARRAY['resolved'::text, 'closed'::text])) = (resolved_at IS NOT NULL))
support_tickets_check1 | CHECK ((status = 'closed'::text) = (closed_at IS NOT NULL))
support_tickets_priority_check | CHECK (priority >= 0 AND priority <= 2)
support_tickets_status_check | CHECK (status = ANY (ARRAY['open'::text, 'in_progress'::text, 'waiting_user'::text, 'resolved'::text, 'closed'::text]))
support_tickets_subject_check | CHECK (length(btrim(subject)) >= 1 AND length(btrim(subject)) <= 200)
support_tickets_assigned_admin_id_fkey | FOREIGN KEY (assigned_admin_id) REFERENCES profiles(id) ON DELETE RESTRICT
support_tickets_billing_account_id_fkey | FOREIGN KEY (billing_account_id) REFERENCES billing_accounts(id) ON DELETE RESTRICT
support_tickets_plan_code_fkey | FOREIGN KEY (plan_code) REFERENCES plans(code)
support_tickets_requester_id_fkey | FOREIGN KEY (requester_id) REFERENCES profiles(id) ON DELETE RESTRICT
support_tickets_pkey | PRIMARY KEY (id)
support_tickets_requester_id_request_id_key | UNIQUE (requester_id, request_id)
~~~

### trial_claims (4)

~~~sql
trial_claims_subscription_id_fkey | FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE RESTRICT
trial_claims_user_id_fkey | FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE RESTRICT
trial_claims_pkey | PRIMARY KEY (user_id)
trial_claims_subscription_id_key | UNIQUE (subscription_id)
~~~

### user_roles (3)

~~~sql
user_roles_role_check | CHECK (role = ANY (ARRAY['student'::text, 'teacher'::text, 'admin'::text]))
user_roles_user_id_fkey | FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
user_roles_pkey | PRIMARY KEY (user_id, role)
~~~

### workspace_backups (5)

~~~sql
workspace_backups_draft_revision_check | CHECK (draft_revision > 0)
workspace_backups_kind_check | CHECK (kind = ANY (ARRAY['automatic'::text, 'pre_restore'::text, 'manual'::text]))
workspace_backups_object_key_fkey | FOREIGN KEY (object_key) REFERENCES storage_objects(object_key) ON DELETE RESTRICT
workspace_backups_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT
workspace_backups_pkey | PRIMARY KEY (id)
~~~

### workspace_libraries (11)

~~~sql
workspace_libraries_check | CHECK (purpose = 'assembly'::text AND name ~* '\.dll$'::text OR (purpose = ANY (ARRAY['junit'::text, 'classpath'::text])) AND name ~* '\.jar$'::text)
workspace_libraries_check1 | CHECK (starts_with(object_key, ('workspaces/'::text || workspace_id::text) || '/private/'::text))
workspace_libraries_legacy_id_check | CHECK (legacy_id ~ '^[A-Za-z0-9_-]{1,100}$'::text)
workspace_libraries_name_check | CHECK (length(name) >= 1 AND length(name) <= 100 AND name !~ '[[:cntrl:]/\\:<>\"|?*]'::text AND name ~* '\.(jar|dll)$'::text)
workspace_libraries_purpose_check | CHECK (purpose = ANY (ARRAY['junit'::text, 'classpath'::text, 'assembly'::text]))
workspace_libraries_sha256_check | CHECK (sha256 ~ '^[0-9a-f]{64}$'::text)
workspace_libraries_size_bytes_check | CHECK (size_bytes >= 0)
workspace_libraries_object_key_fkey | FOREIGN KEY (object_key) REFERENCES storage_objects(object_key)
workspace_libraries_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT
workspace_libraries_pkey | PRIMARY KEY (id)
workspace_libraries_workspace_id_id_key | UNIQUE (workspace_id, id)
~~~

### workspace_shares (6)

~~~sql
workspace_shares_check | CHECK (revoked_at IS NULL OR revoked_at >= created_at)
workspace_shares_permission_check | CHECK (permission = ANY (ARRAY['clone'::text, 'edit'::text, 'grade'::text]))
workspace_shares_granted_by_fkey | FOREIGN KEY (granted_by) REFERENCES profiles(id) ON DELETE RESTRICT
workspace_shares_grantee_user_id_fkey | FOREIGN KEY (grantee_user_id) REFERENCES profiles(id) ON DELETE RESTRICT
workspace_shares_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT
workspace_shares_pkey | PRIMARY KEY (workspace_id, grantee_user_id, permission)
~~~

### workspace_trash (4)

~~~sql
workspace_trash_check | CHECK (retain_until > deleted_at)
workspace_trash_check1 | CHECK (restored_at IS NULL OR restored_at >= deleted_at AND restored_at < retain_until)
workspace_trash_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT
workspace_trash_pkey | PRIMARY KEY (id)
~~~

### workspace_versions (7)

~~~sql
workspace_versions_draft_revision_check | CHECK (draft_revision > 0)
workspace_versions_label_check | CHECK (length(label) <= 150)
workspace_versions_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE RESTRICT
workspace_versions_object_key_fkey | FOREIGN KEY (object_key) REFERENCES storage_objects(object_key) ON DELETE RESTRICT
workspace_versions_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT
workspace_versions_pkey | PRIMARY KEY (id)
workspace_versions_workspace_id_draft_revision_key | UNIQUE (workspace_id, draft_revision)
~~~

### workspaces (11)

~~~sql
workspaces_description_check | CHECK (length(description) <= 20000)
workspaces_draft_revision_check | CHECK (draft_revision > 0)
workspaces_legacy_id_check | CHECK (legacy_id ~ '^[A-Za-z0-9_-]{1,100}$'::text)
workspaces_settings_check | CHECK (jsonb_typeof(settings) = 'object'::text)
workspaces_source_schema_version_check | CHECK (source_schema_version >= 1 AND source_schema_version <= 3)
workspaces_title_check | CHECK (length(btrim(title)) >= 1 AND length(btrim(title)) <= 150)
workspaces_billing_account_id_fkey | FOREIGN KEY (billing_account_id) REFERENCES billing_accounts(id) ON DELETE RESTRICT
workspaces_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE RESTRICT
workspaces_organization_id_billing_account_id_fkey | FOREIGN KEY (organization_id, billing_account_id) REFERENCES organizations(id, billing_account_id) ON DELETE RESTRICT
workspaces_pkey | PRIMARY KEY (id)
workspace_billing_identity | UNIQUE (id, billing_account_id)
~~~

## 인덱스 (301)

### addons (1)

~~~sql
CREATE UNIQUE INDEX addons_pkey ON public.addons USING btree (code)
~~~

### audit_logs (3)

~~~sql
CREATE INDEX audit_logs_action_idx ON public.audit_logs USING btree (action, created_at DESC)
CREATE INDEX audit_logs_actor_idx ON public.audit_logs USING btree (actor_user_id, created_at DESC)
CREATE UNIQUE INDEX audit_logs_pkey ON public.audit_logs USING btree (id)
~~~

### automation_runs (4)

~~~sql
CREATE UNIQUE INDEX automation_one_running_or_success ON public.automation_runs USING btree (job_code, idempotency_key) WHERE (status = ANY (ARRAY['running'::text, 'succeeded'::text]))
CREATE UNIQUE INDEX automation_runs_job_code_idempotency_key_attempt_number_key ON public.automation_runs USING btree (job_code, idempotency_key, attempt_number)
CREATE UNIQUE INDEX automation_runs_pkey ON public.automation_runs USING btree (id)
CREATE INDEX automation_runs_status_idx ON public.automation_runs USING btree (status, lease_until)
~~~

### beta_grants (3)

~~~sql
CREATE INDEX beta_grants_actor_idx ON public.beta_grants USING btree (granted_by)
CREATE UNIQUE INDEX beta_grants_pkey ON public.beta_grants USING btree (user_id)
CREATE UNIQUE INDEX beta_grants_subscription_id_key ON public.beta_grants USING btree (subscription_id)
~~~

### billing_accounts (3)

~~~sql
CREATE UNIQUE INDEX billing_accounts_id_scope_key ON public.billing_accounts USING btree (id, scope)
CREATE UNIQUE INDEX billing_accounts_owner_user_id_key ON public.billing_accounts USING btree (owner_user_id)
CREATE UNIQUE INDEX billing_accounts_pkey ON public.billing_accounts USING btree (id)
~~~

### billing_invoice_fulfillments (2)

~~~sql
CREATE UNIQUE INDEX billing_invoice_fulfillments_pkey ON public.billing_invoice_fulfillments USING btree (invoice_id)
CREATE INDEX invoice_fulfillments_subscription_idx ON public.billing_invoice_fulfillments USING btree (subscription_id, billing_account_id)
~~~

### billing_invoice_items (5)

~~~sql
CREATE UNIQUE INDEX billing_invoice_items_pkey ON public.billing_invoice_items USING btree (id)
CREATE INDEX invoice_items_addon_idx ON public.billing_invoice_items USING btree (addon_code)
CREATE INDEX invoice_items_invoice_idx ON public.billing_invoice_items USING btree (invoice_id)
CREATE UNIQUE INDEX invoice_items_one_addon ON public.billing_invoice_items USING btree (invoice_id, addon_code) WHERE (item_type = 'addon'::text)
CREATE UNIQUE INDEX invoice_items_one_base ON public.billing_invoice_items USING btree (invoice_id) WHERE (item_type = 'base_plan'::text)
~~~

### billing_invoices (8)

~~~sql
CREATE INDEX billing_invoices_account_idx ON public.billing_invoices USING btree (billing_account_id, created_at DESC)
CREATE UNIQUE INDEX billing_invoices_billing_account_id_request_id_key ON public.billing_invoices USING btree (billing_account_id, request_id)
CREATE UNIQUE INDEX billing_invoices_id_billing_account_id_key ON public.billing_invoices USING btree (id, billing_account_id)
CREATE UNIQUE INDEX billing_invoices_one_live_renewal ON public.billing_invoices USING btree (subscription_id, period_start) WHERE ((kind = 'renewal'::text) AND (status <> 'void'::text))
CREATE UNIQUE INDEX billing_invoices_pkey ON public.billing_invoices USING btree (id)
CREATE INDEX billing_invoices_subscription_idx ON public.billing_invoices USING btree (subscription_id, billing_account_id)
CREATE UNIQUE INDEX billing_one_open_initial ON public.billing_invoices USING btree (billing_account_id) WHERE ((kind = 'initial'::text) AND (status = ANY (ARRAY['draft'::text, 'open'::text])))
CREATE INDEX invoices_plan_scope_idx ON public.billing_invoices USING btree (plan_code, billing_scope)
~~~

### billing_payment_methods (4)

~~~sql
CREATE INDEX billing_payment_methods_account_idx ON public.billing_payment_methods USING btree (billing_account_id)
CREATE UNIQUE INDEX billing_payment_methods_id_billing_account_id_provider_key ON public.billing_payment_methods USING btree (id, billing_account_id, provider)
CREATE UNIQUE INDEX billing_payment_methods_pkey ON public.billing_payment_methods USING btree (id)
CREATE UNIQUE INDEX billing_payment_methods_provider_provider_method_ref_key ON public.billing_payment_methods USING btree (provider, provider_method_ref)
~~~

### classroom_announcements (3)

~~~sql
CREATE INDEX classroom_announcements_author_idx ON public.classroom_announcements USING btree (author_id)
CREATE UNIQUE INDEX classroom_announcements_pkey ON public.classroom_announcements USING btree (id)
CREATE INDEX classroom_announcements_pub_idx ON public.classroom_announcements USING btree (publication_id, created_at DESC)
~~~

### email_deliveries (5)

~~~sql
CREATE UNIQUE INDEX email_deliveries_pkey ON public.email_deliveries USING btree (id)
CREATE UNIQUE INDEX email_deliveries_provider_provider_message_id_key ON public.email_deliveries USING btree (provider, provider_message_id)
CREATE INDEX email_deliveries_queue_idx ON public.email_deliveries USING btree (status, next_attempt_at)
CREATE INDEX email_deliveries_recipient_idx ON public.email_deliveries USING btree (recipient_user_id)
CREATE UNIQUE INDEX email_deliveries_request_id_key ON public.email_deliveries USING btree (request_id)
~~~

### enrollment_problem_visibility (4)

~~~sql
CREATE UNIQUE INDEX enrollment_problem_visibility_pkey ON public.enrollment_problem_visibility USING btree (enrollment_id, problem_id)
CREATE INDEX enrollment_visibility_actor_idx ON public.enrollment_problem_visibility USING btree (changed_by)
CREATE INDEX enrollment_visibility_enroll_idx ON public.enrollment_problem_visibility USING btree (workspace_id, enrollment_id)
CREATE INDEX enrollment_visibility_problem_idx ON public.enrollment_problem_visibility USING btree (workspace_id, problem_id)
~~~

### enrollments (6)

~~~sql
CREATE UNIQUE INDEX enrollments_pkey ON public.enrollments USING btree (id)
CREATE UNIQUE INDEX enrollments_publication_id_student_id_key ON public.enrollments USING btree (publication_id, student_id)
CREATE INDEX enrollments_publication_status_idx ON public.enrollments USING btree (publication_id, status)
CREATE INDEX enrollments_student_idx ON public.enrollments USING btree (student_id)
CREATE UNIQUE INDEX enrollments_workspace_id_id_key ON public.enrollments USING btree (workspace_id, id)
CREATE INDEX enrollments_workspace_publication_idx ON public.enrollments USING btree (workspace_id, publication_id)
~~~

### features (2)

~~~sql
CREATE UNIQUE INDEX features_pkey ON public.features USING btree (code)
CREATE UNIQUE INDEX features_sort_order_key ON public.features USING btree (sort_order)
~~~

### grades (4)

~~~sql
CREATE INDEX grades_actor_idx ON public.grades USING btree (recorded_by)
CREATE UNIQUE INDEX grades_pkey ON public.grades USING btree (id)
CREATE INDEX grades_run_idx ON public.grades USING btree (grading_run_id, submission_id)
CREATE INDEX grades_submission_idx ON public.grades USING btree (submission_id, id DESC)
~~~

### grading_runs (6)

~~~sql
CREATE INDEX grading_runs_grader_idx ON public.grading_runs USING btree (grader_user_id)
CREATE UNIQUE INDEX grading_runs_id_submission_id_key ON public.grading_runs USING btree (id, submission_id)
CREATE UNIQUE INDEX grading_runs_pkey ON public.grading_runs USING btree (id)
CREATE UNIQUE INDEX grading_runs_request_id_key ON public.grading_runs USING btree (request_id)
CREATE INDEX grading_runs_submission_idx ON public.grading_runs USING btree (submission_id, graded_at DESC)
CREATE INDEX storage_ref_grading_idx ON public.grading_runs USING btree (details_object_key) WHERE (details_object_key IS NOT NULL)
~~~

### grading_test_results (1)

~~~sql
CREATE UNIQUE INDEX grading_test_results_pkey ON public.grading_test_results USING btree (grading_run_id, test_ref)
~~~

### help_articles (3)

~~~sql
CREATE INDEX help_articles_actor_idx ON public.help_articles USING btree (updated_by)
CREATE UNIQUE INDEX help_articles_pkey ON public.help_articles USING btree (id)
CREATE UNIQUE INDEX help_articles_slug_locale_key ON public.help_articles USING btree (slug, locale)
~~~

### join_codes (5)

~~~sql
CREATE UNIQUE INDEX join_codes_global_current_digest ON public.join_codes USING btree (code_digest) WHERE (revoked_at IS NULL)
CREATE INDEX join_codes_issuer_idx ON public.join_codes USING btree (issued_by)
CREATE UNIQUE INDEX join_codes_one_current ON public.join_codes USING btree (publication_id) WHERE (revoked_at IS NULL)
CREATE UNIQUE INDEX join_codes_pkey ON public.join_codes USING btree (id)
CREATE INDEX join_codes_publication_idx ON public.join_codes USING btree (publication_id)
~~~

### lessons (4)

~~~sql
CREATE UNIQUE INDEX lessons_active_position ON public.lessons USING btree (workspace_id, "position") WHERE (deleted_at IS NULL)
CREATE UNIQUE INDEX lessons_legacy_id ON public.lessons USING btree (workspace_id, lower(legacy_id)) WHERE (legacy_id IS NOT NULL)
CREATE UNIQUE INDEX lessons_pkey ON public.lessons USING btree (id)
CREATE UNIQUE INDEX lessons_workspace_id_id_key ON public.lessons USING btree (workspace_id, id)
~~~

### licenses (4)

~~~sql
CREATE INDEX licenses_account_idx ON public.licenses USING btree (billing_account_id)
CREATE UNIQUE INDEX licenses_one_active_user ON public.licenses USING btree (billing_account_id, user_id) WHERE (revoked_at IS NULL)
CREATE UNIQUE INDEX licenses_pkey ON public.licenses USING btree (id)
CREATE INDEX licenses_user_idx ON public.licenses USING btree (user_id)
~~~

### organization_academic_years (3)

~~~sql
CREATE UNIQUE INDEX organization_academic_years_organization_id_id_key ON public.organization_academic_years USING btree (organization_id, id)
CREATE UNIQUE INDEX organization_academic_years_organization_id_name_key ON public.organization_academic_years USING btree (organization_id, name)
CREATE UNIQUE INDEX organization_academic_years_pkey ON public.organization_academic_years USING btree (id)
~~~

### organization_audit_logs (3)

~~~sql
CREATE INDEX organization_audit_logs_actor_idx ON public.organization_audit_logs USING btree (actor_user_id)
CREATE INDEX organization_audit_logs_org_time_idx ON public.organization_audit_logs USING btree (organization_id, created_at DESC)
CREATE UNIQUE INDEX organization_audit_logs_pkey ON public.organization_audit_logs USING btree (id)
~~~

### organization_class_members (2)

~~~sql
CREATE UNIQUE INDEX organization_class_members_pkey ON public.organization_class_members USING btree (organization_id, class_id, user_id, role)
CREATE INDEX organization_class_members_user_idx ON public.organization_class_members USING btree (organization_id, user_id, role)
~~~

### organization_classes (3)

~~~sql
CREATE UNIQUE INDEX organization_classes_organization_id_academic_year_id_grade_key ON public.organization_classes USING btree (organization_id, academic_year_id, grade_id, name)
CREATE UNIQUE INDEX organization_classes_organization_id_id_key ON public.organization_classes USING btree (organization_id, id)
CREATE UNIQUE INDEX organization_classes_pkey ON public.organization_classes USING btree (id)
~~~

### organization_grades (3)

~~~sql
CREATE UNIQUE INDEX organization_grades_organization_id_academic_year_id_id_key ON public.organization_grades USING btree (organization_id, academic_year_id, id)
CREATE UNIQUE INDEX organization_grades_organization_id_academic_year_id_name_key ON public.organization_grades USING btree (organization_id, academic_year_id, name)
CREATE UNIQUE INDEX organization_grades_pkey ON public.organization_grades USING btree (id)
~~~

### organization_invitations (5)

~~~sql
CREATE INDEX organization_invitations_acceptor_idx ON public.organization_invitations USING btree (accepted_by)
CREATE INDEX organization_invitations_inviter_idx ON public.organization_invitations USING btree (invited_by)
CREATE INDEX organization_invitations_org_idx ON public.organization_invitations USING btree (organization_id)
CREATE UNIQUE INDEX organization_invitations_pkey ON public.organization_invitations USING btree (id)
CREATE UNIQUE INDEX organization_invitations_token_hash_key ON public.organization_invitations USING btree (token_hash)
~~~

### organization_members (3)

~~~sql
CREATE UNIQUE INDEX organization_members_pkey ON public.organization_members USING btree (organization_id, user_id, role)
CREATE INDEX organization_members_user_idx ON public.organization_members USING btree (user_id)
CREATE UNIQUE INDEX organization_one_active_owner ON public.organization_members USING btree (organization_id) WHERE ((role = 'owner'::text) AND (revoked_at IS NULL))
~~~

### organizations (4)

~~~sql
CREATE UNIQUE INDEX organizations_billing_account_id_key ON public.organizations USING btree (billing_account_id)
CREATE UNIQUE INDEX organizations_id_billing_account_id_key ON public.organizations USING btree (id, billing_account_id)
CREATE UNIQUE INDEX organizations_pkey ON public.organizations USING btree (id)
CREATE INDEX storage_ref_logo_idx ON public.organizations USING btree (logo_object_key) WHERE (logo_object_key IS NOT NULL)
~~~

### payment_refunds (4)

~~~sql
CREATE INDEX payment_refunds_payment_idx ON public.payment_refunds USING btree (payment_id, status)
CREATE UNIQUE INDEX payment_refunds_pkey ON public.payment_refunds USING btree (id)
CREATE UNIQUE INDEX payment_refunds_provider_idempotency_key_key ON public.payment_refunds USING btree (provider, idempotency_key)
CREATE UNIQUE INDEX payment_refunds_provider_provider_refund_ref_key ON public.payment_refunds USING btree (provider, provider_refund_ref)
~~~

### payment_webhook_events (1)

~~~sql
CREATE UNIQUE INDEX payment_webhook_events_pkey ON public.payment_webhook_events USING btree (provider, event_id)
~~~

### payments (8)

~~~sql
CREATE UNIQUE INDEX payments_id_provider_key ON public.payments USING btree (id, provider)
CREATE INDEX payments_invoice_idx ON public.payments USING btree (invoice_id, billing_account_id)
CREATE INDEX payments_method_idx ON public.payments USING btree (payment_method_id, billing_account_id, provider)
CREATE UNIQUE INDEX payments_one_open_or_success ON public.payments USING btree (invoice_id) WHERE (status = ANY (ARRAY['pending'::text, 'succeeded'::text]))
CREATE UNIQUE INDEX payments_pkey ON public.payments USING btree (id)
CREATE UNIQUE INDEX payments_provider_idempotency_key_key ON public.payments USING btree (provider, idempotency_key)
CREATE UNIQUE INDEX payments_provider_provider_payment_ref_key ON public.payments USING btree (provider, provider_payment_ref)
~~~

### plan_addons (2)

~~~sql
CREATE INDEX plan_addons_addon_idx ON public.plan_addons USING btree (addon_code)
CREATE UNIQUE INDEX plan_addons_pkey ON public.plan_addons USING btree (plan_code, addon_code)
~~~

### plan_features (2)

~~~sql
CREATE INDEX plan_features_feature_idx ON public.plan_features USING btree (feature_code)
CREATE UNIQUE INDEX plan_features_pkey ON public.plan_features USING btree (plan_code, feature_code)
~~~

### plans (3)

~~~sql
CREATE UNIQUE INDEX plans_code_scope_unique ON public.plans USING btree (code, billing_scope)
CREATE UNIQUE INDEX plans_pkey ON public.plans USING btree (code)
CREATE UNIQUE INDEX plans_sort_order_key ON public.plans USING btree (sort_order)
~~~

### privacy_requests (6)

~~~sql
CREATE UNIQUE INDEX privacy_requests_pkey ON public.privacy_requests USING btree (id)
CREATE INDEX privacy_requests_queue_idx ON public.privacy_requests USING btree (created_at) WHERE (status = ANY (ARRAY['received'::text, 'verified'::text, 'processing'::text]))
CREATE INDEX privacy_requests_resolver_idx ON public.privacy_requests USING btree (resolved_by)
CREATE INDEX privacy_requests_subject_idx ON public.privacy_requests USING btree (subject_user_id, created_at DESC)
CREATE UNIQUE INDEX privacy_requests_subject_user_id_request_id_key ON public.privacy_requests USING btree (subject_user_id, request_id)
CREATE INDEX privacy_requests_verifier_idx ON public.privacy_requests USING btree (verified_by)
~~~

### problem_attempts (7)

~~~sql
CREATE INDEX attempts_counted_limit_idx ON public.problem_attempts USING btree (enrollment_id, problem_id) WHERE counted
CREATE INDEX attempts_progress_idx ON public.problem_attempts USING btree (enrollment_id, problem_id, recorded_at)
CREATE INDEX attempts_snapshot_idx ON public.problem_attempts USING btree (snapshot_id, problem_id)
CREATE INDEX attempts_workspace_progress_idx ON public.problem_attempts USING btree (workspace_id, enrollment_id, problem_id)
CREATE INDEX attempts_workspace_snapshot_idx ON public.problem_attempts USING btree (workspace_id, snapshot_id)
CREATE UNIQUE INDEX problem_attempts_enrollment_id_request_id_key ON public.problem_attempts USING btree (enrollment_id, request_id)
CREATE UNIQUE INDEX problem_attempts_pkey ON public.problem_attempts USING btree (id)
~~~

### problem_deadlines (4)

~~~sql
CREATE INDEX deadlines_workspace_publication_idx ON public.problem_deadlines USING btree (workspace_id, publication_id)
CREATE INDEX problem_deadlines_actor_idx ON public.problem_deadlines USING btree (updated_by)
CREATE UNIQUE INDEX problem_deadlines_pkey ON public.problem_deadlines USING btree (publication_id, problem_id)
CREATE INDEX problem_deadlines_problem_idx ON public.problem_deadlines USING btree (workspace_id, problem_id)
~~~

### problem_libraries (3)

~~~sql
CREATE UNIQUE INDEX problem_libraries_pkey ON public.problem_libraries USING btree (problem_id, library_id)
CREATE INDEX problem_libraries_workspace_library_idx ON public.problem_libraries USING btree (workspace_id, library_id)
CREATE INDEX problem_libraries_workspace_problem_idx ON public.problem_libraries USING btree (workspace_id, problem_id)
~~~

### problem_private_materials (3)

~~~sql
CREATE UNIQUE INDEX problem_private_materials_pkey ON public.problem_private_materials USING btree (problem_id)
CREATE INDEX problem_private_workspace_idx ON public.problem_private_materials USING btree (workspace_id, problem_id)
CREATE INDEX storage_ref_private_idx ON public.problem_private_materials USING btree (answer_object_key) WHERE (answer_object_key IS NOT NULL)
~~~

### problem_project_nodes (5)

~~~sql
CREATE UNIQUE INDEX problem_project_nodes_pkey ON public.problem_project_nodes USING btree (id)
CREATE UNIQUE INDEX project_nodes_legacy_id ON public.problem_project_nodes USING btree (workspace_id, lower(legacy_id)) WHERE (legacy_id IS NOT NULL)
CREATE UNIQUE INDEX project_nodes_path_unique ON public.problem_project_nodes USING btree (problem_id, lower(path))
CREATE INDEX project_nodes_workspace_problem_idx ON public.problem_project_nodes USING btree (workspace_id, problem_id)
CREATE INDEX storage_ref_nodes_idx ON public.problem_project_nodes USING btree (object_key) WHERE (object_key IS NOT NULL)
~~~

### problem_tests (5)

~~~sql
CREATE UNIQUE INDEX problem_tests_legacy_id ON public.problem_tests USING btree (workspace_id, lower(legacy_id)) WHERE (legacy_id IS NOT NULL)
CREATE UNIQUE INDEX problem_tests_pkey ON public.problem_tests USING btree (id)
CREATE UNIQUE INDEX problem_tests_problem_id_position_key ON public.problem_tests USING btree (problem_id, "position")
CREATE INDEX problem_tests_workspace_problem_idx ON public.problem_tests USING btree (workspace_id, problem_id)
CREATE INDEX storage_ref_tests_idx ON public.problem_tests USING btree (payload_object_key)
~~~

### problems (5)

~~~sql
CREATE UNIQUE INDEX problems_active_position ON public.problems USING btree (lesson_id, "position") WHERE (deleted_at IS NULL)
CREATE UNIQUE INDEX problems_legacy_id ON public.problems USING btree (workspace_id, lower(legacy_id)) WHERE (legacy_id IS NOT NULL)
CREATE UNIQUE INDEX problems_pkey ON public.problems USING btree (id)
CREATE UNIQUE INDEX problems_workspace_id_id_key ON public.problems USING btree (workspace_id, id)
CREATE INDEX problems_workspace_lesson_idx ON public.problems USING btree (workspace_id, lesson_id)
~~~

### profiles (1)

~~~sql
CREATE UNIQUE INDEX profiles_pkey ON public.profiles USING btree (id)
~~~

### promotion_redemptions (5)

~~~sql
CREATE UNIQUE INDEX promotion_redemptions_invoice_id_key ON public.promotion_redemptions USING btree (invoice_id)
CREATE UNIQUE INDEX promotion_redemptions_pkey ON public.promotion_redemptions USING btree (id)
CREATE UNIQUE INDEX redemption_coupon_once ON public.promotion_redemptions USING btree (billing_account_id, promotion_code) WHERE (status <> 'released'::text)
CREATE UNIQUE INDEX redemption_first_payment_once ON public.promotion_redemptions USING btree (billing_account_id) WHERE ((promotion_kind = 'first_payment'::text) AND (status <> 'released'::text))
CREATE INDEX redemption_promotion_idx ON public.promotion_redemptions USING btree (promotion_code, status)
~~~

### promotions (3)

~~~sql
CREATE INDEX promotions_actor_idx ON public.promotions USING btree (issued_by)
CREATE UNIQUE INDEX promotions_coupon_digest_key ON public.promotions USING btree (coupon_digest)
CREATE UNIQUE INDEX promotions_pkey ON public.promotions USING btree (code)
~~~

### publication_snapshot_problems (3)

~~~sql
CREATE UNIQUE INDEX publication_snapshot_problems_pkey ON public.publication_snapshot_problems USING btree (snapshot_id, problem_id)
CREATE INDEX snapshot_problems_problem_idx ON public.publication_snapshot_problems USING btree (workspace_id, problem_id)
CREATE INDEX snapshot_problems_snapshot_idx ON public.publication_snapshot_problems USING btree (workspace_id, snapshot_id)
~~~

### publication_snapshots (6)

~~~sql
CREATE INDEX publication_snapshots_creator_idx ON public.publication_snapshots USING btree (created_by)
CREATE UNIQUE INDEX publication_snapshots_pkey ON public.publication_snapshots USING btree (id)
CREATE UNIQUE INDEX publication_snapshots_workspace_id_id_key ON public.publication_snapshots USING btree (workspace_id, id)
CREATE UNIQUE INDEX publication_snapshots_workspace_id_version_number_key ON public.publication_snapshots USING btree (workspace_id, version_number)
CREATE INDEX storage_ref_snapshot_private_idx ON public.publication_snapshots USING btree (private_manifest_key)
CREATE INDEX storage_ref_snapshot_student_idx ON public.publication_snapshots USING btree (student_manifest_key)
~~~

### publications (5)

~~~sql
CREATE UNIQUE INDEX publications_pkey ON public.publications USING btree (id)
CREATE INDEX publications_schedule_idx ON public.publications USING btree (status, scheduled_start_at, scheduled_end_at)
CREATE INDEX publications_snapshot_idx ON public.publications USING btree (workspace_id, snapshot_id)
CREATE UNIQUE INDEX publications_workspace_id_id_key ON public.publications USING btree (workspace_id, id)
CREATE UNIQUE INDEX publications_workspace_id_key ON public.publications USING btree (workspace_id)
~~~

### resubmission_requests (5)

~~~sql
CREATE UNIQUE INDEX one_open_resubmission_per_submission ON public.resubmission_requests USING btree (submission_id) WHERE (closed_at IS NULL)
CREATE INDEX resubmission_actor_idx ON public.resubmission_requests USING btree (requested_by)
CREATE UNIQUE INDEX resubmission_requests_fulfilled_by_key ON public.resubmission_requests USING btree (fulfilled_by)
CREATE UNIQUE INDEX resubmission_requests_pkey ON public.resubmission_requests USING btree (id)
CREATE INDEX resubmission_submission_idx ON public.resubmission_requests USING btree (submission_id)
~~~

### service_announcements (2)

~~~sql
CREATE INDEX service_announcements_actor_idx ON public.service_announcements USING btree (updated_by)
CREATE UNIQUE INDEX service_announcements_pkey ON public.service_announcements USING btree (id)
~~~

### service_components (1)

~~~sql
CREATE UNIQUE INDEX service_components_pkey ON public.service_components USING btree (code)
~~~

### service_feature_flags (2)

~~~sql
CREATE UNIQUE INDEX service_feature_flags_pkey ON public.service_feature_flags USING btree (code)
CREATE INDEX service_flags_actor_idx ON public.service_feature_flags USING btree (updated_by)
~~~

### service_incident_updates (3)

~~~sql
CREATE INDEX incident_updates_author_idx ON public.service_incident_updates USING btree (author_id)
CREATE INDEX incident_updates_incident_idx ON public.service_incident_updates USING btree (incident_id, created_at)
CREATE UNIQUE INDEX service_incident_updates_pkey ON public.service_incident_updates USING btree (id)
~~~

### service_incidents (3)

~~~sql
CREATE INDEX service_incidents_actor_idx ON public.service_incidents USING btree (opened_by)
CREATE INDEX service_incidents_component_idx ON public.service_incidents USING btree (component_code, status)
CREATE UNIQUE INDEX service_incidents_pkey ON public.service_incidents USING btree (id)
~~~

### service_usage_budgets (3)

~~~sql
CREATE UNIQUE INDEX service_usage_budgets_component_code_metric_unit_period_sta_key ON public.service_usage_budgets USING btree (component_code, metric, unit, period_start, period_end, source)
CREATE UNIQUE INDEX service_usage_budgets_pkey ON public.service_usage_budgets USING btree (id)
CREATE INDEX usage_budgets_actor_idx ON public.service_usage_budgets USING btree (updated_by)
~~~

### service_usage_samples (3)

~~~sql
CREATE UNIQUE INDEX service_usage_samples_component_code_metric_unit_period_sta_key ON public.service_usage_samples USING btree (component_code, metric, unit, period_start, period_end, source)
CREATE UNIQUE INDEX service_usage_samples_pkey ON public.service_usage_samples USING btree (id)
CREATE INDEX usage_samples_component_period_idx ON public.service_usage_samples USING btree (component_code, period_start, period_end)
~~~

### storage_object_dependencies (2)

~~~sql
CREATE INDEX storage_dependencies_child_idx ON public.storage_object_dependencies USING btree (child_key)
CREATE UNIQUE INDEX storage_object_dependencies_pkey ON public.storage_object_dependencies USING btree (parent_key, child_key)
~~~

### storage_objects (6)

~~~sql
CREATE INDEX storage_objects_account_status_idx ON public.storage_objects USING btree (billing_account_id, status)
CREATE UNIQUE INDEX storage_objects_billing_account_id_request_id_key ON public.storage_objects USING btree (billing_account_id, request_id)
CREATE INDEX storage_objects_expiry_idx ON public.storage_objects USING btree (reservation_expires_at) WHERE (status = 'reserved'::text)
CREATE UNIQUE INDEX storage_objects_pkey ON public.storage_objects USING btree (object_key)
CREATE INDEX storage_objects_workspace_idx ON public.storage_objects USING btree (workspace_id, billing_account_id)
CREATE INDEX storage_ready_cleanup_idx ON public.storage_objects USING btree (verified_at) WHERE (status = 'ready'::text)
~~~

### student_code_versions (7)

~~~sql
CREATE UNIQUE INDEX student_code_versions_enrollment_id_problem_id_draft_revisi_key ON public.student_code_versions USING btree (enrollment_id, problem_id, draft_revision)
CREATE INDEX student_code_versions_expiry_idx ON public.student_code_versions USING btree (retain_until)
CREATE INDEX student_code_versions_object_idx ON public.student_code_versions USING btree (object_key)
CREATE UNIQUE INDEX student_code_versions_pkey ON public.student_code_versions USING btree (id)
CREATE INDEX student_code_versions_progress_idx ON public.student_code_versions USING btree (workspace_id, enrollment_id, problem_id)
CREATE INDEX student_code_versions_snapshot_idx ON public.student_code_versions USING btree (snapshot_id, problem_id)
CREATE INDEX student_versions_workspace_snapshot_idx ON public.student_code_versions USING btree (workspace_id, snapshot_id)
~~~

### student_feedback (3)

~~~sql
CREATE INDEX student_feedback_author_idx ON public.student_feedback USING btree (author_id)
CREATE UNIQUE INDEX student_feedback_pkey ON public.student_feedback USING btree (id)
CREATE INDEX student_feedback_submission_idx ON public.student_feedback USING btree (submission_id, created_at)
~~~

### student_presence (2)

~~~sql
CREATE UNIQUE INDEX student_presence_pkey ON public.student_presence USING btree (enrollment_id)
CREATE INDEX student_presence_problem_idx ON public.student_presence USING btree (workspace_id, current_problem_id)
~~~

### student_progress (6)

~~~sql
CREATE INDEX progress_workspace_snapshot_idx ON public.student_progress USING btree (workspace_id, snapshot_id)
CREATE INDEX storage_ref_progress_idx ON public.student_progress USING btree (draft_object_key) WHERE (draft_object_key IS NOT NULL)
CREATE UNIQUE INDEX student_progress_pkey ON public.student_progress USING btree (enrollment_id, problem_id)
CREATE INDEX student_progress_problem_idx ON public.student_progress USING btree (workspace_id, problem_id)
CREATE INDEX student_progress_snapshot_idx ON public.student_progress USING btree (snapshot_id, problem_id)
CREATE UNIQUE INDEX student_progress_workspace_id_enrollment_id_problem_id_key ON public.student_progress USING btree (workspace_id, enrollment_id, problem_id)
~~~

### submissions (10)

~~~sql
CREATE INDEX storage_ref_submission_idx ON public.submissions USING btree (manifest_object_key)
CREATE UNIQUE INDEX submissions_enrollment_id_request_id_key ON public.submissions USING btree (enrollment_id, request_id)
CREATE UNIQUE INDEX submissions_id_workspace_id_enrollment_id_problem_id_key ON public.submissions USING btree (id, workspace_id, enrollment_id, problem_id)
CREATE INDEX submissions_official_order_idx ON public.submissions USING btree (enrollment_id, problem_id, submission_order DESC)
CREATE UNIQUE INDEX submissions_order_unique ON public.submissions USING btree (submission_order)
CREATE UNIQUE INDEX submissions_pkey ON public.submissions USING btree (id)
CREATE INDEX submissions_progress_time_idx ON public.submissions USING btree (enrollment_id, problem_id, submitted_at DESC, id)
CREATE INDEX submissions_snapshot_idx ON public.submissions USING btree (snapshot_id, problem_id)
CREATE INDEX submissions_workspace_progress_idx ON public.submissions USING btree (workspace_id, enrollment_id, problem_id)
CREATE INDEX submissions_workspace_snapshot_idx ON public.submissions USING btree (workspace_id, snapshot_id)
~~~

### subscription_addons (4)

~~~sql
CREATE INDEX subscription_addons_catalog_idx ON public.subscription_addons USING btree (plan_code, addon_code)
CREATE UNIQUE INDEX subscription_addons_invoice_item_id_key ON public.subscription_addons USING btree (invoice_item_id)
CREATE UNIQUE INDEX subscription_addons_pkey ON public.subscription_addons USING btree (id)
CREATE INDEX subscription_addons_subscription_terms_idx ON public.subscription_addons USING btree (subscription_id, plan_code, source, billing_cycle)
~~~

### subscription_policies (1)

~~~sql
CREATE UNIQUE INDEX subscription_policies_pkey ON public.subscription_policies USING btree (id)
~~~

### subscriptions (8)

~~~sql
CREATE INDEX subscriptions_account_scope_idx ON public.subscriptions USING btree (billing_account_id, billing_scope)
CREATE UNIQUE INDEX subscriptions_id_billing_account_id_key ON public.subscriptions USING btree (id, billing_account_id)
CREATE UNIQUE INDEX subscriptions_id_plan_code_source_billing_cycle_key ON public.subscriptions USING btree (id, plan_code, source, billing_cycle)
CREATE UNIQUE INDEX subscriptions_last_paid_invoice_unique ON public.subscriptions USING btree (last_paid_invoice_id) WHERE (last_paid_invoice_id IS NOT NULL)
CREATE UNIQUE INDEX subscriptions_one_open_account ON public.subscriptions USING btree (billing_account_id) WHERE (closed_at IS NULL)
CREATE UNIQUE INDEX subscriptions_one_trial_per_account ON public.subscriptions USING btree (billing_account_id) WHERE (source = 'trial'::text)
CREATE UNIQUE INDEX subscriptions_pkey ON public.subscriptions USING btree (id)
CREATE INDEX subscriptions_plan_scope_idx ON public.subscriptions USING btree (plan_code, billing_scope)
~~~

### support_messages (4)

~~~sql
CREATE UNIQUE INDEX support_messages_pkey ON public.support_messages USING btree (id)
CREATE INDEX support_messages_sender_idx ON public.support_messages USING btree (sender_user_id)
CREATE UNIQUE INDEX support_messages_ticket_id_request_id_key ON public.support_messages USING btree (ticket_id, request_id)
CREATE INDEX support_messages_ticket_idx ON public.support_messages USING btree (ticket_id, created_at)
~~~

### support_ticket_events (4)

~~~sql
CREATE INDEX support_events_new_admin_idx ON public.support_ticket_events USING btree (new_admin_id)
CREATE INDEX support_events_old_admin_idx ON public.support_ticket_events USING btree (old_admin_id)
CREATE INDEX support_events_ticket_idx ON public.support_ticket_events USING btree (ticket_id, id)
CREATE UNIQUE INDEX support_ticket_events_pkey ON public.support_ticket_events USING btree (id)
~~~

### support_tickets (7)

~~~sql
CREATE INDEX support_tickets_admin_idx ON public.support_tickets USING btree (assigned_admin_id)
CREATE INDEX support_tickets_billing_idx ON public.support_tickets USING btree (billing_account_id)
CREATE UNIQUE INDEX support_tickets_pkey ON public.support_tickets USING btree (id)
CREATE INDEX support_tickets_plan_idx ON public.support_tickets USING btree (plan_code)
CREATE INDEX support_tickets_queue_idx ON public.support_tickets USING btree (priority DESC, created_at) WHERE (status = ANY (ARRAY['open'::text, 'in_progress'::text]))
CREATE UNIQUE INDEX support_tickets_requester_id_request_id_key ON public.support_tickets USING btree (requester_id, request_id)
CREATE INDEX support_tickets_requester_idx ON public.support_tickets USING btree (requester_id, created_at DESC)
~~~

### trial_claims (2)

~~~sql
CREATE UNIQUE INDEX trial_claims_pkey ON public.trial_claims USING btree (user_id)
CREATE UNIQUE INDEX trial_claims_subscription_id_key ON public.trial_claims USING btree (subscription_id)
~~~

### user_roles (1)

~~~sql
CREATE UNIQUE INDEX user_roles_pkey ON public.user_roles USING btree (user_id, role)
~~~

### workspace_backups (4)

~~~sql
CREATE INDEX workspace_backups_expiry_idx ON public.workspace_backups USING btree (retain_until)
CREATE INDEX workspace_backups_object_idx ON public.workspace_backups USING btree (object_key)
CREATE UNIQUE INDEX workspace_backups_pkey ON public.workspace_backups USING btree (id)
CREATE INDEX workspace_backups_workspace_idx ON public.workspace_backups USING btree (workspace_id, created_at DESC)
~~~

### workspace_libraries (4)

~~~sql
CREATE INDEX storage_ref_libraries_idx ON public.workspace_libraries USING btree (object_key)
CREATE UNIQUE INDEX workspace_libraries_legacy_id ON public.workspace_libraries USING btree (workspace_id, lower(legacy_id)) WHERE (legacy_id IS NOT NULL)
CREATE UNIQUE INDEX workspace_libraries_pkey ON public.workspace_libraries USING btree (id)
CREATE UNIQUE INDEX workspace_libraries_workspace_id_id_key ON public.workspace_libraries USING btree (workspace_id, id)
~~~

### workspace_shares (3)

~~~sql
CREATE INDEX workspace_shares_grantee_idx ON public.workspace_shares USING btree (grantee_user_id)
CREATE INDEX workspace_shares_grantor_idx ON public.workspace_shares USING btree (granted_by)
CREATE UNIQUE INDEX workspace_shares_pkey ON public.workspace_shares USING btree (workspace_id, grantee_user_id, permission)
~~~

### workspace_trash (4)

~~~sql
CREATE INDEX workspace_trash_expiry_idx ON public.workspace_trash USING btree (retain_until) WHERE (restored_at IS NULL)
CREATE UNIQUE INDEX workspace_trash_one_open ON public.workspace_trash USING btree (workspace_id) WHERE (restored_at IS NULL)
CREATE UNIQUE INDEX workspace_trash_pkey ON public.workspace_trash USING btree (id)
CREATE INDEX workspace_trash_workspace_idx ON public.workspace_trash USING btree (workspace_id)
~~~

### workspace_versions (5)

~~~sql
CREATE INDEX workspace_versions_actor_idx ON public.workspace_versions USING btree (created_by)
CREATE INDEX workspace_versions_expiry_idx ON public.workspace_versions USING btree (retain_until)
CREATE INDEX workspace_versions_object_idx ON public.workspace_versions USING btree (object_key)
CREATE UNIQUE INDEX workspace_versions_pkey ON public.workspace_versions USING btree (id)
CREATE UNIQUE INDEX workspace_versions_workspace_id_draft_revision_key ON public.workspace_versions USING btree (workspace_id, draft_revision)
~~~

### workspaces (5)

~~~sql
CREATE UNIQUE INDEX workspace_billing_identity ON public.workspaces USING btree (id, billing_account_id)
CREATE INDEX workspaces_billing_idx ON public.workspaces USING btree (billing_account_id)
CREATE INDEX workspaces_creator_idx ON public.workspaces USING btree (created_by)
CREATE INDEX workspaces_org_idx ON public.workspaces USING btree (organization_id, billing_account_id)
CREATE UNIQUE INDEX workspaces_pkey ON public.workspaces USING btree (id)
~~~

## STEP 8-8 추가 인덱스

~~~sql
CREATE INDEX payments_unresolved_account_idx ON public.payments USING btree (billing_account_id, invoice_id) WHERE status IN ('pending','succeeded');
~~~
