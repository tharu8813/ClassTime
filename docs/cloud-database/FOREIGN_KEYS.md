# ClassTime 2.0 실제 스키마 인벤토리

STEP 8-6 완료 시점의 classtime-dev PostgreSQL 카탈로그에서 추출. 사용자 데이터가 아닌 구조 정보만 포함한다. 이 파일은 참고용이며 실행 가능한 마이그레이션은 `supabase/migrations/`에 있다.

## 전체 외래 키 (150)

| 자식 | 부모 | 제약 조건 | 정의 |
|---|---|---|---|
| audit_logs | profiles | audit_logs_actor_user_id_fkey | FOREIGN KEY (actor_user_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| beta_grants | profiles | beta_grants_granted_by_fkey | FOREIGN KEY (granted_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| beta_grants | subscriptions | beta_grants_subscription_id_fkey | FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE RESTRICT |
| beta_grants | profiles | beta_grants_user_id_fkey | FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| billing_accounts | profiles | billing_accounts_owner_user_id_fkey | FOREIGN KEY (owner_user_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| billing_invoice_fulfillments | billing_invoices | billing_invoice_fulfillments_invoice_id_billing_account_id_fkey | FOREIGN KEY (invoice_id, billing_account_id) REFERENCES billing_invoices(id, billing_account_id) ON DELETE RESTRICT |
| billing_invoice_fulfillments | subscriptions | billing_invoice_fulfillments_subscription_id_billing_accou_fkey | FOREIGN KEY (subscription_id, billing_account_id) REFERENCES subscriptions(id, billing_account_id) ON DELETE RESTRICT |
| billing_invoice_items | addons | billing_invoice_items_addon_code_fkey | FOREIGN KEY (addon_code) REFERENCES addons(code) ON DELETE RESTRICT |
| billing_invoice_items | billing_invoices | billing_invoice_items_invoice_id_fkey | FOREIGN KEY (invoice_id) REFERENCES billing_invoices(id) ON DELETE RESTRICT |
| billing_invoices | billing_accounts | billing_invoices_billing_account_id_billing_scope_fkey | FOREIGN KEY (billing_account_id, billing_scope) REFERENCES billing_accounts(id, scope) ON DELETE RESTRICT |
| billing_invoices | plans | billing_invoices_plan_code_billing_scope_fkey | FOREIGN KEY (plan_code, billing_scope) REFERENCES plans(code, billing_scope) ON DELETE RESTRICT |
| billing_invoices | subscriptions | billing_invoices_subscription_id_billing_account_id_fkey | FOREIGN KEY (subscription_id, billing_account_id) REFERENCES subscriptions(id, billing_account_id) ON DELETE RESTRICT |
| billing_payment_methods | billing_accounts | billing_payment_methods_billing_account_id_fkey | FOREIGN KEY (billing_account_id) REFERENCES billing_accounts(id) ON DELETE RESTRICT |
| classroom_announcements | profiles | classroom_announcements_author_id_fkey | FOREIGN KEY (author_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| classroom_announcements | publications | classroom_announcements_publication_id_fkey | FOREIGN KEY (publication_id) REFERENCES publications(id) ON DELETE RESTRICT |
| email_deliveries | profiles | email_deliveries_recipient_user_id_fkey | FOREIGN KEY (recipient_user_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| enrollment_problem_visibility | profiles | enrollment_problem_visibility_changed_by_fkey | FOREIGN KEY (changed_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| enrollment_problem_visibility | enrollments | enrollment_problem_visibility_workspace_id_enrollment_id_fkey | FOREIGN KEY (workspace_id, enrollment_id) REFERENCES enrollments(workspace_id, id) ON DELETE RESTRICT |
| enrollment_problem_visibility | problems | enrollment_problem_visibility_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT |
| enrollments | profiles | enrollments_student_id_fkey | FOREIGN KEY (student_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| enrollments | publications | enrollments_workspace_id_publication_id_fkey | FOREIGN KEY (workspace_id, publication_id) REFERENCES publications(workspace_id, id) ON DELETE RESTRICT |
| grades | grading_runs | grades_grading_run_id_submission_id_fkey | FOREIGN KEY (grading_run_id, submission_id) REFERENCES grading_runs(id, submission_id) ON DELETE RESTRICT |
| grades | profiles | grades_recorded_by_fkey | FOREIGN KEY (recorded_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| grades | submissions | grades_submission_id_fkey | FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE RESTRICT |
| grading_runs | storage_objects | grading_runs_details_object_key_fkey | FOREIGN KEY (details_object_key) REFERENCES storage_objects(object_key) |
| grading_runs | profiles | grading_runs_grader_user_id_fkey | FOREIGN KEY (grader_user_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| grading_runs | submissions | grading_runs_submission_id_fkey | FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE RESTRICT |
| grading_test_results | grading_runs | grading_test_results_grading_run_id_fkey | FOREIGN KEY (grading_run_id) REFERENCES grading_runs(id) ON DELETE RESTRICT |
| help_articles | profiles | help_articles_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| join_codes | profiles | join_codes_issued_by_fkey | FOREIGN KEY (issued_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| join_codes | publications | join_codes_publication_id_fkey | FOREIGN KEY (publication_id) REFERENCES publications(id) ON DELETE RESTRICT |
| lessons | workspaces | lessons_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT |
| licenses | billing_accounts | licenses_billing_account_id_fkey | FOREIGN KEY (billing_account_id) REFERENCES billing_accounts(id) ON DELETE RESTRICT |
| licenses | profiles | licenses_user_id_fkey | FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| organization_academic_years | organizations | organization_academic_years_organization_id_fkey | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT |
| organization_audit_logs | profiles | organization_audit_logs_actor_user_id_fkey | FOREIGN KEY (actor_user_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| organization_audit_logs | organizations | organization_audit_logs_organization_id_fkey | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT |
| organization_class_members | organization_classes | organization_class_members_organization_id_class_id_fkey | FOREIGN KEY (organization_id, class_id) REFERENCES organization_classes(organization_id, id) ON DELETE RESTRICT |
| organization_class_members | organization_members | organization_class_members_organization_id_user_id_role_fkey | FOREIGN KEY (organization_id, user_id, role) REFERENCES organization_members(organization_id, user_id, role) ON DELETE RESTRICT |
| organization_classes | organization_grades | organization_classes_organization_id_academic_year_id_grad_fkey | FOREIGN KEY (organization_id, academic_year_id, grade_id) REFERENCES organization_grades(organization_id, academic_year_id, id) ON DELETE RESTRICT |
| organization_grades | organization_academic_years | organization_grades_organization_id_academic_year_id_fkey | FOREIGN KEY (organization_id, academic_year_id) REFERENCES organization_academic_years(organization_id, id) ON DELETE RESTRICT |
| organization_invitations | profiles | organization_invitations_accepted_by_fkey | FOREIGN KEY (accepted_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| organization_invitations | profiles | organization_invitations_invited_by_fkey | FOREIGN KEY (invited_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| organization_invitations | organizations | organization_invitations_organization_id_fkey | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT |
| organization_members | organizations | organization_members_organization_id_fkey | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT |
| organization_members | profiles | organization_members_user_id_fkey | FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| organizations | billing_accounts | organizations_billing_account_id_billing_scope_fkey | FOREIGN KEY (billing_account_id, billing_scope) REFERENCES billing_accounts(id, scope) ON DELETE RESTRICT |
| organizations | storage_objects | organizations_logo_object_key_fkey | FOREIGN KEY (logo_object_key) REFERENCES storage_objects(object_key) |
| payment_refunds | payments | payment_refunds_payment_id_provider_fkey | FOREIGN KEY (payment_id, provider) REFERENCES payments(id, provider) ON DELETE RESTRICT |
| payments | billing_invoices | payments_invoice_id_billing_account_id_fkey | FOREIGN KEY (invoice_id, billing_account_id) REFERENCES billing_invoices(id, billing_account_id) ON DELETE RESTRICT |
| payments | billing_payment_methods | payments_payment_method_id_billing_account_id_provider_fkey | FOREIGN KEY (payment_method_id, billing_account_id, provider) REFERENCES billing_payment_methods(id, billing_account_id, provider) ON DELETE RESTRICT |
| plan_addons | addons | plan_addons_addon_code_fkey | FOREIGN KEY (addon_code) REFERENCES addons(code) ON DELETE RESTRICT |
| plan_addons | plans | plan_addons_plan_code_fkey | FOREIGN KEY (plan_code) REFERENCES plans(code) ON DELETE RESTRICT |
| plan_features | features | plan_features_feature_code_fkey | FOREIGN KEY (feature_code) REFERENCES features(code) ON DELETE RESTRICT |
| plan_features | plans | plan_features_plan_code_fkey | FOREIGN KEY (plan_code) REFERENCES plans(code) ON DELETE RESTRICT |
| privacy_requests | profiles | privacy_requests_resolved_by_fkey | FOREIGN KEY (resolved_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| privacy_requests | profiles | privacy_requests_subject_user_id_fkey | FOREIGN KEY (subject_user_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| privacy_requests | profiles | privacy_requests_verified_by_fkey | FOREIGN KEY (verified_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| problem_attempts | publication_snapshot_problems | problem_attempts_snapshot_id_problem_id_fkey | FOREIGN KEY (snapshot_id, problem_id) REFERENCES publication_snapshot_problems(snapshot_id, problem_id) ON DELETE RESTRICT |
| problem_attempts | student_progress | problem_attempts_workspace_id_enrollment_id_problem_id_fkey | FOREIGN KEY (workspace_id, enrollment_id, problem_id) REFERENCES student_progress(workspace_id, enrollment_id, problem_id) ON DELETE RESTRICT |
| problem_attempts | publication_snapshots | problem_attempts_workspace_id_snapshot_id_fkey | FOREIGN KEY (workspace_id, snapshot_id) REFERENCES publication_snapshots(workspace_id, id) ON DELETE RESTRICT |
| problem_deadlines | profiles | problem_deadlines_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| problem_deadlines | problems | problem_deadlines_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT |
| problem_deadlines | publications | problem_deadlines_workspace_id_publication_id_fkey | FOREIGN KEY (workspace_id, publication_id) REFERENCES publications(workspace_id, id) ON DELETE RESTRICT |
| problem_libraries | workspace_libraries | problem_libraries_workspace_id_library_id_fkey | FOREIGN KEY (workspace_id, library_id) REFERENCES workspace_libraries(workspace_id, id) ON DELETE RESTRICT |
| problem_libraries | problems | problem_libraries_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT |
| problem_private_materials | storage_objects | problem_private_materials_answer_object_key_fkey | FOREIGN KEY (answer_object_key) REFERENCES storage_objects(object_key) |
| problem_private_materials | problems | problem_private_materials_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT |
| problem_project_nodes | storage_objects | problem_project_nodes_object_key_fkey | FOREIGN KEY (object_key) REFERENCES storage_objects(object_key) |
| problem_project_nodes | problems | problem_project_nodes_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT |
| problem_tests | storage_objects | problem_tests_payload_object_key_fkey | FOREIGN KEY (payload_object_key) REFERENCES storage_objects(object_key) |
| problem_tests | problems | problem_tests_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT |
| problems | lessons | problems_workspace_id_lesson_id_fkey | FOREIGN KEY (workspace_id, lesson_id) REFERENCES lessons(workspace_id, id) ON DELETE RESTRICT |
| profiles | auth.users | profiles_id_fkey | FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE |
| promotion_redemptions | billing_invoices | promotion_redemptions_invoice_id_billing_account_id_fkey | FOREIGN KEY (invoice_id, billing_account_id) REFERENCES billing_invoices(id, billing_account_id) ON DELETE RESTRICT |
| promotion_redemptions | promotions | promotion_redemptions_promotion_code_fkey | FOREIGN KEY (promotion_code) REFERENCES promotions(code) ON DELETE RESTRICT |
| promotions | profiles | promotions_issued_by_fkey | FOREIGN KEY (issued_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| publication_snapshot_problems | problems | publication_snapshot_problems_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT |
| publication_snapshot_problems | publication_snapshots | publication_snapshot_problems_workspace_id_snapshot_id_fkey | FOREIGN KEY (workspace_id, snapshot_id) REFERENCES publication_snapshots(workspace_id, id) ON DELETE RESTRICT |
| publication_snapshots | profiles | publication_snapshots_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| publication_snapshots | storage_objects | publication_snapshots_private_manifest_key_fkey | FOREIGN KEY (private_manifest_key) REFERENCES storage_objects(object_key) |
| publication_snapshots | storage_objects | publication_snapshots_student_manifest_key_fkey | FOREIGN KEY (student_manifest_key) REFERENCES storage_objects(object_key) |
| publication_snapshots | workspaces | publication_snapshots_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT |
| publications | workspaces | publications_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT |
| publications | publication_snapshots | publications_workspace_id_snapshot_id_fkey | FOREIGN KEY (workspace_id, snapshot_id) REFERENCES publication_snapshots(workspace_id, id) ON DELETE RESTRICT |
| resubmission_requests | submissions | resubmission_requests_fulfilled_by_fkey | FOREIGN KEY (fulfilled_by) REFERENCES submissions(id) ON DELETE RESTRICT |
| resubmission_requests | profiles | resubmission_requests_requested_by_fkey | FOREIGN KEY (requested_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| resubmission_requests | submissions | resubmission_requests_submission_id_fkey | FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE RESTRICT |
| service_announcements | profiles | service_announcements_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| service_feature_flags | profiles | service_feature_flags_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| service_incident_updates | profiles | service_incident_updates_author_id_fkey | FOREIGN KEY (author_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| service_incident_updates | service_incidents | service_incident_updates_incident_id_fkey | FOREIGN KEY (incident_id) REFERENCES service_incidents(id) ON DELETE RESTRICT |
| service_incidents | service_components | service_incidents_component_code_fkey | FOREIGN KEY (component_code) REFERENCES service_components(code) |
| service_incidents | profiles | service_incidents_opened_by_fkey | FOREIGN KEY (opened_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| service_usage_budgets | service_components | service_usage_budgets_component_code_fkey | FOREIGN KEY (component_code) REFERENCES service_components(code) |
| service_usage_budgets | profiles | service_usage_budgets_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| service_usage_samples | service_components | service_usage_samples_component_code_fkey | FOREIGN KEY (component_code) REFERENCES service_components(code) |
| storage_object_dependencies | storage_objects | storage_object_dependencies_child_key_fkey | FOREIGN KEY (child_key) REFERENCES storage_objects(object_key) ON DELETE RESTRICT |
| storage_object_dependencies | storage_objects | storage_object_dependencies_parent_key_fkey | FOREIGN KEY (parent_key) REFERENCES storage_objects(object_key) ON DELETE RESTRICT |
| storage_objects | billing_accounts | storage_objects_billing_account_id_fkey | FOREIGN KEY (billing_account_id) REFERENCES billing_accounts(id) ON DELETE RESTRICT |
| storage_objects | workspaces | storage_objects_workspace_id_billing_account_id_fkey | FOREIGN KEY (workspace_id, billing_account_id) REFERENCES workspaces(id, billing_account_id) ON DELETE RESTRICT |
| student_code_versions | storage_objects | student_code_versions_object_key_fkey | FOREIGN KEY (object_key) REFERENCES storage_objects(object_key) ON DELETE RESTRICT |
| student_code_versions | publication_snapshot_problems | student_code_versions_snapshot_id_problem_id_fkey | FOREIGN KEY (snapshot_id, problem_id) REFERENCES publication_snapshot_problems(snapshot_id, problem_id) ON DELETE RESTRICT |
| student_code_versions | student_progress | student_code_versions_workspace_id_enrollment_id_problem_i_fkey | FOREIGN KEY (workspace_id, enrollment_id, problem_id) REFERENCES student_progress(workspace_id, enrollment_id, problem_id) ON DELETE RESTRICT |
| student_code_versions | publication_snapshots | student_code_versions_workspace_id_snapshot_id_fkey | FOREIGN KEY (workspace_id, snapshot_id) REFERENCES publication_snapshots(workspace_id, id) ON DELETE RESTRICT |
| student_feedback | profiles | student_feedback_author_id_fkey | FOREIGN KEY (author_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| student_feedback | submissions | student_feedback_submission_id_fkey | FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE RESTRICT |
| student_presence | problems | student_presence_workspace_id_current_problem_id_fkey | FOREIGN KEY (workspace_id, current_problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT |
| student_presence | enrollments | student_presence_workspace_id_enrollment_id_fkey | FOREIGN KEY (workspace_id, enrollment_id) REFERENCES enrollments(workspace_id, id) ON DELETE RESTRICT |
| student_progress | storage_objects | student_progress_draft_object_key_fkey | FOREIGN KEY (draft_object_key) REFERENCES storage_objects(object_key) |
| student_progress | publication_snapshot_problems | student_progress_snapshot_id_problem_id_fkey | FOREIGN KEY (snapshot_id, problem_id) REFERENCES publication_snapshot_problems(snapshot_id, problem_id) ON DELETE RESTRICT |
| student_progress | enrollments | student_progress_workspace_id_enrollment_id_fkey | FOREIGN KEY (workspace_id, enrollment_id) REFERENCES enrollments(workspace_id, id) ON DELETE RESTRICT |
| student_progress | problems | student_progress_workspace_id_problem_id_fkey | FOREIGN KEY (workspace_id, problem_id) REFERENCES problems(workspace_id, id) ON DELETE RESTRICT |
| student_progress | publication_snapshots | student_progress_workspace_id_snapshot_id_fkey | FOREIGN KEY (workspace_id, snapshot_id) REFERENCES publication_snapshots(workspace_id, id) ON DELETE RESTRICT |
| submissions | storage_objects | submissions_manifest_object_key_fkey | FOREIGN KEY (manifest_object_key) REFERENCES storage_objects(object_key) |
| submissions | publication_snapshot_problems | submissions_snapshot_id_problem_id_fkey | FOREIGN KEY (snapshot_id, problem_id) REFERENCES publication_snapshot_problems(snapshot_id, problem_id) ON DELETE RESTRICT |
| submissions | student_progress | submissions_workspace_id_enrollment_id_problem_id_fkey | FOREIGN KEY (workspace_id, enrollment_id, problem_id) REFERENCES student_progress(workspace_id, enrollment_id, problem_id) ON DELETE RESTRICT |
| submissions | publication_snapshots | submissions_workspace_id_snapshot_id_fkey | FOREIGN KEY (workspace_id, snapshot_id) REFERENCES publication_snapshots(workspace_id, id) ON DELETE RESTRICT |
| subscription_addons | billing_invoice_items | subscription_addons_invoice_item_id_fkey | FOREIGN KEY (invoice_item_id) REFERENCES billing_invoice_items(id) ON DELETE RESTRICT |
| subscription_addons | plan_addons | subscription_addons_plan_code_addon_code_fkey | FOREIGN KEY (plan_code, addon_code) REFERENCES plan_addons(plan_code, addon_code) ON DELETE RESTRICT |
| subscription_addons | subscriptions | subscription_addons_subscription_id_plan_code_source_billi_fkey | FOREIGN KEY (subscription_id, plan_code, source, billing_cycle) REFERENCES subscriptions(id, plan_code, source, billing_cycle) ON DELETE RESTRICT |
| subscriptions | billing_accounts | subscriptions_billing_account_id_billing_scope_fkey | FOREIGN KEY (billing_account_id, billing_scope) REFERENCES billing_accounts(id, scope) ON DELETE RESTRICT |
| subscriptions | billing_invoices | subscriptions_last_paid_invoice_id_fkey | FOREIGN KEY (last_paid_invoice_id) REFERENCES billing_invoices(id) ON DELETE RESTRICT |
| subscriptions | plans | subscriptions_plan_code_billing_scope_fkey | FOREIGN KEY (plan_code, billing_scope) REFERENCES plans(code, billing_scope) ON DELETE RESTRICT |
| support_messages | profiles | support_messages_sender_user_id_fkey | FOREIGN KEY (sender_user_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| support_messages | support_tickets | support_messages_ticket_id_fkey | FOREIGN KEY (ticket_id) REFERENCES support_tickets(id) ON DELETE RESTRICT |
| support_ticket_events | profiles | support_ticket_events_new_admin_id_fkey | FOREIGN KEY (new_admin_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| support_ticket_events | profiles | support_ticket_events_old_admin_id_fkey | FOREIGN KEY (old_admin_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| support_ticket_events | support_tickets | support_ticket_events_ticket_id_fkey | FOREIGN KEY (ticket_id) REFERENCES support_tickets(id) ON DELETE RESTRICT |
| support_tickets | profiles | support_tickets_assigned_admin_id_fkey | FOREIGN KEY (assigned_admin_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| support_tickets | billing_accounts | support_tickets_billing_account_id_fkey | FOREIGN KEY (billing_account_id) REFERENCES billing_accounts(id) ON DELETE RESTRICT |
| support_tickets | plans | support_tickets_plan_code_fkey | FOREIGN KEY (plan_code) REFERENCES plans(code) |
| support_tickets | profiles | support_tickets_requester_id_fkey | FOREIGN KEY (requester_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| trial_claims | subscriptions | trial_claims_subscription_id_fkey | FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE RESTRICT |
| trial_claims | profiles | trial_claims_user_id_fkey | FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| user_roles | auth.users | user_roles_user_id_fkey | FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE |
| workspace_backups | storage_objects | workspace_backups_object_key_fkey | FOREIGN KEY (object_key) REFERENCES storage_objects(object_key) ON DELETE RESTRICT |
| workspace_backups | workspaces | workspace_backups_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT |
| workspace_libraries | storage_objects | workspace_libraries_object_key_fkey | FOREIGN KEY (object_key) REFERENCES storage_objects(object_key) |
| workspace_libraries | workspaces | workspace_libraries_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT |
| workspace_shares | profiles | workspace_shares_granted_by_fkey | FOREIGN KEY (granted_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| workspace_shares | profiles | workspace_shares_grantee_user_id_fkey | FOREIGN KEY (grantee_user_id) REFERENCES profiles(id) ON DELETE RESTRICT |
| workspace_shares | workspaces | workspace_shares_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT |
| workspace_trash | workspaces | workspace_trash_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT |
| workspace_versions | profiles | workspace_versions_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| workspace_versions | storage_objects | workspace_versions_object_key_fkey | FOREIGN KEY (object_key) REFERENCES storage_objects(object_key) ON DELETE RESTRICT |
| workspace_versions | workspaces | workspace_versions_workspace_id_fkey | FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT |
| workspaces | billing_accounts | workspaces_billing_account_id_fkey | FOREIGN KEY (billing_account_id) REFERENCES billing_accounts(id) ON DELETE RESTRICT |
| workspaces | profiles | workspaces_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE RESTRICT |
| workspaces | organizations | workspaces_organization_id_billing_account_id_fkey | FOREIGN KEY (organization_id, billing_account_id) REFERENCES organizations(id, billing_account_id) ON DELETE RESTRICT |
