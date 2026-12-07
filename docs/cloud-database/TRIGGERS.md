# ClassTime 2.0 실제 스키마 인벤토리

STEP 8-6 완료 시점의 classtime-dev PostgreSQL 카탈로그에서 추출. 사용자 데이터가 아닌 구조 정보만 포함한다. 이 파일은 참고용이며 실행 가능한 마이그레이션은 `supabase/migrations/`에 있다.

## public 사용자 정의 트리거 (110)

### audit_logs (2)

~~~sql
CREATE TRIGGER guard_audit_log BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION private.guard_audit_log()
CREATE TRIGGER guard_audit_metadata BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION private.guard_audit_metadata()
~~~

### automation_runs (1)

~~~sql
CREATE TRIGGER guard_automation_run BEFORE INSERT OR UPDATE ON automation_runs FOR EACH ROW EXECUTE FUNCTION private.guard_automation_run()
~~~

### beta_grants (2)

~~~sql
CREATE TRIGGER guard_beta_grant BEFORE INSERT ON beta_grants FOR EACH ROW EXECUTE FUNCTION private.guard_free_benefit_claim()
CREATE TRIGGER guard_beta_teacher BEFORE INSERT ON beta_grants FOR EACH ROW EXECUTE FUNCTION private.guard_benefit_teacher()
~~~

### billing_accounts (1)

~~~sql
CREATE TRIGGER guard_billing_identity BEFORE UPDATE ON billing_accounts FOR EACH ROW EXECUTE FUNCTION private.guard_billing_identity()
~~~

### billing_invoice_fulfillments (1)

~~~sql
CREATE TRIGGER guard_invoice_fulfillment BEFORE INSERT ON billing_invoice_fulfillments FOR EACH ROW EXECUTE FUNCTION private.guard_invoice_fulfillment()
~~~

### billing_invoice_items (1)

~~~sql
CREATE TRIGGER guard_invoice_item BEFORE INSERT OR DELETE OR UPDATE ON billing_invoice_items FOR EACH ROW EXECUTE FUNCTION private.guard_invoice_item()
~~~

### billing_invoices (3)

~~~sql
CREATE TRIGGER finalize_invoice_redemption AFTER UPDATE ON billing_invoices FOR EACH ROW EXECUTE FUNCTION private.finalize_invoice_redemption()
CREATE TRIGGER guard_invoice BEFORE INSERT OR UPDATE ON billing_invoices FOR EACH ROW EXECUTE FUNCTION private.guard_invoice()
CREATE TRIGGER guard_invoice_period BEFORE INSERT ON billing_invoices FOR EACH ROW EXECUTE FUNCTION private.guard_invoice_period()
~~~

### billing_payment_methods (1)

~~~sql
CREATE TRIGGER guard_payment_method_identity BEFORE INSERT OR UPDATE ON billing_payment_methods FOR EACH ROW EXECUTE FUNCTION private.guard_payment_method_identity()
~~~

### classroom_announcements (1)

~~~sql
CREATE TRIGGER guard_announcement BEFORE INSERT OR UPDATE ON classroom_announcements FOR EACH ROW EXECUTE FUNCTION private.guard_classroom_teacher_record()
~~~

### email_deliveries (1)

~~~sql
CREATE TRIGGER guard_email_delivery BEFORE INSERT OR UPDATE ON email_deliveries FOR EACH ROW EXECUTE FUNCTION private.guard_email_delivery()
~~~

### enrollment_problem_visibility (1)

~~~sql
CREATE TRIGGER guard_problem_visibility BEFORE INSERT OR UPDATE ON enrollment_problem_visibility FOR EACH ROW EXECUTE FUNCTION private.guard_problem_visibility()
~~~

### enrollments (2)

~~~sql
CREATE TRIGGER a_lock_enrollment_role BEFORE INSERT OR UPDATE ON enrollments FOR EACH ROW EXECUTE FUNCTION private.lock_global_role_for_membership()
CREATE TRIGGER guard_enrollment BEFORE INSERT OR UPDATE ON enrollments FOR EACH ROW EXECUTE FUNCTION private.guard_enrollment()
~~~

### grades (1)

~~~sql
CREATE TRIGGER guard_grade BEFORE INSERT ON grades FOR EACH ROW EXECUTE FUNCTION private.guard_grading_record()
~~~

### grading_runs (2)

~~~sql
CREATE TRIGGER guard_grading_run BEFORE INSERT ON grading_runs FOR EACH ROW EXECUTE FUNCTION private.guard_grading_record()
CREATE TRIGGER storage_ref_grading BEFORE INSERT OR UPDATE ON grading_runs FOR EACH ROW EXECUTE FUNCTION private.guard_storage_reference('details_object_key', 'details_sha256', '', 'grading')
~~~

### help_articles (1)

~~~sql
CREATE TRIGGER guard_help_article BEFORE INSERT OR UPDATE ON help_articles FOR EACH ROW EXECUTE FUNCTION private.guard_admin_content('updated_by')
~~~

### join_codes (2)

~~~sql
CREATE TRIGGER guard_join_code BEFORE INSERT OR UPDATE ON join_codes FOR EACH ROW EXECUTE FUNCTION private.guard_join_code()
CREATE TRIGGER guard_join_code_issuer BEFORE INSERT ON join_codes FOR EACH ROW EXECUTE FUNCTION private.guard_join_code_issuer()
~~~

### lessons (1)

~~~sql
CREATE TRIGGER bump_workspace_draft AFTER INSERT OR DELETE OR UPDATE ON lessons FOR EACH ROW EXECUTE FUNCTION private.bump_workspace_draft()
~~~

### licenses (3)

~~~sql
CREATE TRIGGER a_lock_license_role BEFORE INSERT ON licenses FOR EACH ROW EXECUTE FUNCTION private.lock_global_role_for_membership()
CREATE TRIGGER guard_license_delete BEFORE DELETE ON licenses FOR EACH ROW EXECUTE FUNCTION private.guard_active_membership_delete()
CREATE TRIGGER guard_teacher_license BEFORE INSERT OR UPDATE ON licenses FOR EACH ROW EXECUTE FUNCTION private.guard_teacher_license()
~~~

### organization_audit_logs (1)

~~~sql
CREATE TRIGGER guard_organization_audit_metadata BEFORE INSERT ON organization_audit_logs FOR EACH ROW EXECUTE FUNCTION private.guard_audit_metadata()
~~~

### organization_class_members (2)

~~~sql
CREATE TRIGGER guard_class_member_delete BEFORE DELETE ON organization_class_members FOR EACH ROW EXECUTE FUNCTION private.guard_active_membership_delete()
CREATE TRIGGER guard_org_class_member BEFORE INSERT OR UPDATE ON organization_class_members FOR EACH ROW EXECUTE FUNCTION private.guard_org_class_member()
~~~

### organization_invitations (1)

~~~sql
CREATE TRIGGER guard_invitation_redaction BEFORE INSERT OR UPDATE ON organization_invitations FOR EACH ROW EXECUTE FUNCTION private.guard_invitation_redaction()
~~~

### organization_members (4)

~~~sql
CREATE TRIGGER a_lock_membership_role BEFORE INSERT OR UPDATE ON organization_members FOR EACH ROW EXECUTE FUNCTION private.lock_global_role_for_membership()
CREATE TRIGGER guard_membership_delete BEFORE DELETE ON organization_members FOR EACH ROW EXECUTE FUNCTION private.guard_active_membership_delete()
CREATE TRIGGER guard_org_membership BEFORE INSERT OR UPDATE ON organization_members FOR EACH ROW EXECUTE FUNCTION private.guard_org_membership()
CREATE TRIGGER revoke_institution_shares AFTER UPDATE OF revoked_at ON organization_members FOR EACH ROW EXECUTE FUNCTION private.revoke_institution_shares()
~~~

### organizations (2)

~~~sql
CREATE TRIGGER guard_organization_identity BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION private.guard_organization_identity()
CREATE TRIGGER storage_ref_org_logo BEFORE INSERT OR UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION private.guard_storage_reference('logo_object_key', '', '', 'organization_logo')
~~~

### payment_refunds (2)

~~~sql
CREATE TRIGGER a_lock_refund_invoice BEFORE INSERT OR UPDATE ON payment_refunds FOR EACH ROW EXECUTE FUNCTION private.lock_refund_invoice()
CREATE TRIGGER guard_refund BEFORE INSERT OR UPDATE ON payment_refunds FOR EACH ROW EXECUTE FUNCTION private.guard_refund()
~~~

### payment_webhook_events (1)

~~~sql
CREATE TRIGGER guard_webhook_event BEFORE INSERT OR UPDATE ON payment_webhook_events FOR EACH ROW EXECUTE FUNCTION private.guard_webhook_event()
~~~

### payments (3)

~~~sql
CREATE TRIGGER guard_checkout_subscription BEFORE INSERT ON payments FOR EACH ROW EXECUTE FUNCTION private.guard_checkout_subscription()
CREATE TRIGGER guard_payment BEFORE INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION private.guard_payment()
CREATE TRIGGER settle_payment_invoice AFTER UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION private.settle_payment_invoice()
~~~

### privacy_requests (1)

~~~sql
CREATE TRIGGER guard_privacy_request BEFORE INSERT OR UPDATE ON privacy_requests FOR EACH ROW EXECUTE FUNCTION private.guard_privacy_request()
~~~

### problem_attempts (2)

~~~sql
CREATE TRIGGER guard_counted_attempt BEFORE INSERT ON problem_attempts FOR EACH ROW EXECUTE FUNCTION private.guard_counted_attempt()
CREATE TRIGGER guard_problem_attempt BEFORE INSERT ON problem_attempts FOR EACH ROW EXECUTE FUNCTION private.guard_learning_record()
~~~

### problem_deadlines (1)

~~~sql
CREATE TRIGGER guard_deadline BEFORE INSERT OR UPDATE ON problem_deadlines FOR EACH ROW EXECUTE FUNCTION private.guard_classroom_teacher_record()
~~~

### problem_libraries (2)

~~~sql
CREATE TRIGGER bump_workspace_draft AFTER INSERT OR DELETE OR UPDATE ON problem_libraries FOR EACH ROW EXECUTE FUNCTION private.bump_workspace_draft()
CREATE TRIGGER guard_problem_library BEFORE INSERT OR UPDATE ON problem_libraries FOR EACH ROW EXECUTE FUNCTION private.guard_problem_project_child()
~~~

### problem_private_materials (2)

~~~sql
CREATE TRIGGER bump_workspace_draft AFTER INSERT OR DELETE OR UPDATE ON problem_private_materials FOR EACH ROW EXECUTE FUNCTION private.bump_workspace_draft()
CREATE TRIGGER storage_ref_private_material BEFORE INSERT OR UPDATE ON problem_private_materials FOR EACH ROW EXECUTE FUNCTION private.guard_storage_reference('answer_object_key', 'answer_sha256', '', 'private_material')
~~~

### problem_project_nodes (3)

~~~sql
CREATE TRIGGER bump_workspace_draft AFTER INSERT OR DELETE OR UPDATE ON problem_project_nodes FOR EACH ROW EXECUTE FUNCTION private.bump_workspace_draft()
CREATE TRIGGER guard_project_node BEFORE INSERT OR UPDATE ON problem_project_nodes FOR EACH ROW EXECUTE FUNCTION private.guard_problem_project_child()
CREATE TRIGGER storage_ref_project_node BEFORE INSERT OR UPDATE ON problem_project_nodes FOR EACH ROW EXECUTE FUNCTION private.guard_storage_reference('object_key', 'sha256', 'size_bytes', 'workspace_file')
~~~

### problem_tests (3)

~~~sql
CREATE TRIGGER bump_workspace_draft AFTER INSERT OR DELETE OR UPDATE ON problem_tests FOR EACH ROW EXECUTE FUNCTION private.bump_workspace_draft()
CREATE TRIGGER guard_problem_test BEFORE INSERT OR UPDATE ON problem_tests FOR EACH ROW EXECUTE FUNCTION private.guard_problem_project_child()
CREATE TRIGGER storage_ref_test BEFORE INSERT OR UPDATE ON problem_tests FOR EACH ROW EXECUTE FUNCTION private.guard_storage_reference('payload_object_key', 'sha256', 'size_bytes', 'test')
~~~

### problems (2)

~~~sql
CREATE TRIGGER bump_workspace_draft AFTER INSERT OR DELETE OR UPDATE ON problems FOR EACH ROW EXECUTE FUNCTION private.bump_workspace_draft()
CREATE TRIGGER guard_problem_type_change BEFORE UPDATE ON problems FOR EACH ROW EXECUTE FUNCTION private.guard_problem_type_change()
~~~

### promotion_redemptions (1)

~~~sql
CREATE TRIGGER guard_redemption BEFORE INSERT OR UPDATE ON promotion_redemptions FOR EACH ROW EXECUTE FUNCTION private.guard_redemption()
~~~

### promotions (1)

~~~sql
CREATE TRIGGER guard_promotion BEFORE INSERT OR UPDATE ON promotions FOR EACH ROW EXECUTE FUNCTION private.guard_promotion()
~~~

### publication_snapshot_problems (2)

~~~sql
CREATE TRIGGER capture_snapshot_learning_settings BEFORE INSERT ON publication_snapshot_problems FOR EACH ROW EXECUTE FUNCTION private.capture_snapshot_learning_settings()
CREATE TRIGGER guard_publication_snapshot_problem BEFORE INSERT OR DELETE OR UPDATE ON publication_snapshot_problems FOR EACH ROW EXECUTE FUNCTION private.guard_publication_snapshot_problem()
~~~

### publication_snapshots (3)

~~~sql
CREATE TRIGGER guard_publication_snapshot BEFORE INSERT OR DELETE OR UPDATE ON publication_snapshots FOR EACH ROW EXECUTE FUNCTION private.guard_publication_snapshot()
CREATE TRIGGER storage_ref_publication_private BEFORE INSERT OR UPDATE ON publication_snapshots FOR EACH ROW EXECUTE FUNCTION private.guard_storage_reference('private_manifest_key', 'private_manifest_sha256', '', 'publication_private')
CREATE TRIGGER storage_ref_publication_student BEFORE INSERT OR UPDATE ON publication_snapshots FOR EACH ROW EXECUTE FUNCTION private.guard_storage_reference('student_manifest_key', 'student_manifest_sha256', '', 'publication_student')
~~~

### publications (1)

~~~sql
CREATE TRIGGER guard_publication BEFORE INSERT OR UPDATE ON publications FOR EACH ROW EXECUTE FUNCTION private.guard_publication()
~~~

### resubmission_requests (1)

~~~sql
CREATE TRIGGER guard_resubmission BEFORE INSERT OR UPDATE ON resubmission_requests FOR EACH ROW EXECUTE FUNCTION private.guard_feedback_request()
~~~

### service_announcements (1)

~~~sql
CREATE TRIGGER guard_service_announcement BEFORE INSERT OR UPDATE ON service_announcements FOR EACH ROW EXECUTE FUNCTION private.guard_admin_content('updated_by')
~~~

### service_feature_flags (1)

~~~sql
CREATE TRIGGER guard_service_flag BEFORE INSERT OR UPDATE ON service_feature_flags FOR EACH ROW EXECUTE FUNCTION private.guard_admin_content('updated_by')
~~~

### service_incident_updates (1)

~~~sql
CREATE TRIGGER guard_incident_update BEFORE INSERT ON service_incident_updates FOR EACH ROW EXECUTE FUNCTION private.guard_admin_content('author_id')
~~~

### service_incidents (1)

~~~sql
CREATE TRIGGER guard_service_incident BEFORE INSERT OR UPDATE ON service_incidents FOR EACH ROW EXECUTE FUNCTION private.guard_admin_content('opened_by')
~~~

### service_usage_budgets (1)

~~~sql
CREATE TRIGGER guard_usage_budget BEFORE INSERT OR UPDATE ON service_usage_budgets FOR EACH ROW EXECUTE FUNCTION private.guard_admin_content('updated_by')
~~~

### storage_object_dependencies (2)

~~~sql
CREATE TRIGGER guard_storage_dependency BEFORE INSERT ON storage_object_dependencies FOR EACH ROW EXECUTE FUNCTION private.guard_storage_dependency()
CREATE TRIGGER z_guard_manifest_scope BEFORE INSERT ON storage_object_dependencies FOR EACH ROW EXECUTE FUNCTION private.guard_manifest_scope()
~~~

### storage_objects (1)

~~~sql
CREATE TRIGGER guard_storage_object BEFORE INSERT OR UPDATE ON storage_objects FOR EACH ROW EXECUTE FUNCTION private.guard_storage_object()
~~~

### student_code_versions (2)

~~~sql
CREATE TRIGGER guard_student_version_retention BEFORE INSERT OR DELETE ON student_code_versions FOR EACH ROW EXECUTE FUNCTION private.guard_version_retention()
CREATE TRIGGER guard_student_version_scope BEFORE INSERT ON student_code_versions FOR EACH ROW EXECUTE FUNCTION private.guard_student_file_scope()
~~~

### student_feedback (1)

~~~sql
CREATE TRIGGER guard_feedback BEFORE INSERT ON student_feedback FOR EACH ROW EXECUTE FUNCTION private.guard_feedback_request()
~~~

### student_presence (1)

~~~sql
CREATE TRIGGER guard_presence BEFORE INSERT OR UPDATE ON student_presence FOR EACH ROW EXECUTE FUNCTION private.guard_presence()
~~~

### student_progress (3)

~~~sql
CREATE TRIGGER guard_student_draft_scope BEFORE INSERT OR UPDATE ON student_progress FOR EACH ROW EXECUTE FUNCTION private.guard_student_file_scope()
CREATE TRIGGER guard_student_progress BEFORE INSERT OR UPDATE ON student_progress FOR EACH ROW EXECUTE FUNCTION private.guard_student_progress()
CREATE TRIGGER storage_ref_student_draft BEFORE INSERT OR UPDATE ON student_progress FOR EACH ROW EXECUTE FUNCTION private.guard_storage_reference('draft_object_key', 'draft_sha256', 'draft_size_bytes', 'student_draft')
~~~

### submissions (4)

~~~sql
CREATE TRIGGER complete_resubmission AFTER INSERT ON submissions FOR EACH ROW EXECUTE FUNCTION private.complete_resubmission()
CREATE TRIGGER guard_submission BEFORE INSERT ON submissions FOR EACH ROW EXECUTE FUNCTION private.guard_learning_record()
CREATE TRIGGER guard_submission_scope BEFORE INSERT ON submissions FOR EACH ROW EXECUTE FUNCTION private.guard_student_file_scope()
CREATE TRIGGER storage_ref_submission BEFORE INSERT OR UPDATE ON submissions FOR EACH ROW EXECUTE FUNCTION private.guard_storage_reference('manifest_object_key', 'manifest_sha256', 'size_bytes', 'submission')
~~~

### subscription_addons (2)

~~~sql
CREATE TRIGGER guard_paid_addon BEFORE INSERT OR UPDATE ON subscription_addons FOR EACH ROW EXECUTE FUNCTION private.guard_paid_addon()
CREATE CONSTRAINT TRIGGER require_addon_fulfillment AFTER INSERT ON subscription_addons DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.require_subscription_fulfillment()
~~~

### subscriptions (3)

~~~sql
CREATE TRIGGER guard_paid_subscription BEFORE INSERT OR UPDATE ON subscriptions FOR EACH ROW EXECUTE FUNCTION private.guard_paid_subscription()
CREATE TRIGGER guard_subscription_failure BEFORE UPDATE ON subscriptions FOR EACH ROW EXECUTE FUNCTION private.guard_subscription_failure()
CREATE CONSTRAINT TRIGGER require_subscription_fulfillment AFTER INSERT OR UPDATE ON subscriptions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.require_subscription_fulfillment()
~~~

### support_messages (2)

~~~sql
CREATE TRIGGER guard_support_message BEFORE INSERT ON support_messages FOR EACH ROW EXECUTE FUNCTION private.guard_support_message()
CREATE TRIGGER touch_support_ticket AFTER INSERT ON support_messages FOR EACH ROW EXECUTE FUNCTION private.touch_support_ticket()
~~~

### support_tickets (2)

~~~sql
CREATE TRIGGER guard_support_ticket BEFORE INSERT OR UPDATE ON support_tickets FOR EACH ROW EXECUTE FUNCTION private.guard_support_ticket()
CREATE TRIGGER record_support_event AFTER INSERT OR UPDATE ON support_tickets FOR EACH ROW EXECUTE FUNCTION private.record_support_event()
~~~

### trial_claims (2)

~~~sql
CREATE TRIGGER guard_trial_claim BEFORE INSERT ON trial_claims FOR EACH ROW EXECUTE FUNCTION private.guard_free_benefit_claim()
CREATE TRIGGER guard_trial_teacher BEFORE INSERT ON trial_claims FOR EACH ROW EXECUTE FUNCTION private.guard_benefit_teacher()
~~~

### user_roles (2)

~~~sql
CREATE TRIGGER guard_role_identity BEFORE UPDATE ON user_roles FOR EACH ROW EXECUTE FUNCTION private.guard_role_identity()
CREATE TRIGGER revoke_global_role_dependents BEFORE DELETE ON user_roles FOR EACH ROW EXECUTE FUNCTION private.revoke_global_role_dependents()
~~~

### workspace_backups (1)

~~~sql
CREATE TRIGGER guard_workspace_backup_retention BEFORE INSERT OR DELETE ON workspace_backups FOR EACH ROW EXECUTE FUNCTION private.guard_version_retention()
~~~

### workspace_libraries (2)

~~~sql
CREATE TRIGGER bump_workspace_draft AFTER INSERT OR DELETE OR UPDATE ON workspace_libraries FOR EACH ROW EXECUTE FUNCTION private.bump_workspace_draft()
CREATE TRIGGER storage_ref_library BEFORE INSERT OR UPDATE ON workspace_libraries FOR EACH ROW EXECUTE FUNCTION private.guard_storage_reference('object_key', 'sha256', 'size_bytes', 'library')
~~~

### workspace_shares (2)

~~~sql
CREATE TRIGGER a_lock_share_role BEFORE INSERT OR UPDATE ON workspace_shares FOR EACH ROW EXECUTE FUNCTION private.lock_global_role_for_membership()
CREATE TRIGGER guard_workspace_share BEFORE INSERT OR UPDATE ON workspace_shares FOR EACH ROW EXECUTE FUNCTION private.guard_workspace_share()
~~~

### workspace_versions (1)

~~~sql
CREATE TRIGGER guard_workspace_version_retention BEFORE INSERT OR DELETE ON workspace_versions FOR EACH ROW EXECUTE FUNCTION private.guard_version_retention()
~~~

### workspaces (4)

~~~sql
CREATE TRIGGER bump_workspace_header BEFORE UPDATE ON workspaces FOR EACH ROW EXECUTE FUNCTION private.bump_workspace_header()
CREATE TRIGGER guard_workspace_owner BEFORE INSERT OR UPDATE ON workspaces FOR EACH ROW EXECUTE FUNCTION private.guard_workspace_owner()
CREATE TRIGGER guard_workspace_trash BEFORE UPDATE OF deleted_at ON workspaces FOR EACH ROW EXECUTE FUNCTION private.guard_workspace_trash()
CREATE TRIGGER unpublish_trashed_workspace AFTER UPDATE OF deleted_at ON workspaces FOR EACH ROW EXECUTE FUNCTION private.unpublish_trashed_workspace()
~~~

인증 생성 트리거 `classtime_on_auth_user_created`는 auth.users에 있으며 위 public 집계에 포함하지 않는다. 자동 RLS event trigger는 별도 플랫폼 영역이다.
