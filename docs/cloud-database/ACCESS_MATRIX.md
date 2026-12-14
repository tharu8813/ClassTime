# ClassTime 2.0 실제 스키마 인벤토리

> [#201 다중 교사 전환 설계](../backend/MULTI_TEACHER_CLASSROOM_DESIGN.md)의 권한 표는 목표이며 아래 실제 스키마 인벤토리를 변경하지 않는다. 새 교사 승인/초대 상태와 기존 workspace_shares 활성 권한의 분리, 관리자 인증 및 전환 후 검증 필요.

STEP 8-6 완료 시점의 classtime-dev PostgreSQL 카탈로그에서 추출. 사용자 데이터가 아닌 구조 정보만 포함한다. 이 파일은 참고용이며 실행 가능한 마이그레이션은 `supabase/migrations/`에 있다.

## 테이블 및 View 권한

RLS는 테이블 기준, View는 security_invoker 옵션 참조. 아래 권한은 객체 전체 권한이며 authenticated의 profiles 세 컬럼(display_name, avatar_url, locale) UPDATE는 별도 허용된다(마이그레이션 20261215090000부터 역할별 열 school_name, grade_level, class_name, student_number, subject, bio도 열 UPDATE 허용 — 어느 역할이 어느 열을 고칠지는 Worker `PATCH /v1/me/profile`이 검사, 원격 미적용). 서비스 권한은 RLS 우회 가능하므로 API에서 반드시 사용자 신원과 업무 권한을 검증한다.

| 객체 | 유형 | RLS / 옵션 | anon | authenticated | service_role |
|---|---|---|---|---|---|
| addons | r | true | SELECT | SELECT | SELECT,INSERT,UPDATE,DELETE |
| audit_logs | r | true | — | — | SELECT,INSERT |
| automation_runs | r | true | — | — | SELECT,INSERT,UPDATE |
| beta_grants | r | true | — | — | SELECT,INSERT |
| billing_accounts | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| billing_invoice_fulfillments | r | true | — | — | SELECT,INSERT |
| billing_invoice_items | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| billing_invoices | r | true | — | — | SELECT,INSERT,UPDATE |
| billing_payment_methods | r | true | — | — | SELECT,INSERT,UPDATE |
| classroom_announcements | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| email_deliveries | r | true | — | — | SELECT,INSERT,UPDATE |
| enrollment_problem_visibility | r | true | — | — | SELECT,INSERT,UPDATE |
| enrollments | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| features | r | true | SELECT | SELECT | SELECT,INSERT,UPDATE,DELETE |
| grades | r | true | — | — | SELECT,INSERT |
| grading_runs | r | true | — | — | SELECT,INSERT |
| grading_test_results | r | true | — | — | SELECT,INSERT |
| help_articles | r | true | — | — | SELECT,INSERT,UPDATE |
| join_codes | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| lessons | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| licenses | r | true | — | — | SELECT,INSERT,UPDATE |
| organization_academic_years | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| organization_audit_logs | r | true | — | — | SELECT,INSERT |
| organization_class_members | r | true | — | — | SELECT,INSERT,UPDATE |
| organization_classes | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| organization_grades | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| organization_invitations | r | true | — | — | SELECT,INSERT,UPDATE |
| organization_members | r | true | — | — | SELECT,INSERT,UPDATE |
| organizations | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| payment_refunds | r | true | — | — | SELECT,INSERT,UPDATE |
| payment_webhook_events | r | true | — | — | SELECT,INSERT,UPDATE |
| payments | r | true | — | — | SELECT,INSERT,UPDATE |
| plan_addons | r | true | SELECT | SELECT | SELECT,INSERT,UPDATE,DELETE |
| plan_features | r | true | SELECT | SELECT | SELECT,INSERT,UPDATE,DELETE |
| plans | r | true | SELECT | SELECT | SELECT,INSERT,UPDATE,DELETE |
| privacy_requests | r | true | — | — | SELECT,INSERT,UPDATE |
| problem_attempts | r | true | — | — | SELECT,INSERT |
| problem_deadlines | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| problem_libraries | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| problem_private_materials | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| problem_project_nodes | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| problem_tests | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| problems | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| profiles | r | true | — | SELECT | SELECT,INSERT,UPDATE |
| promotion_redemptions | r | true | — | — | SELECT,INSERT,UPDATE |
| promotions | r | true | — | — | SELECT,INSERT,UPDATE |
| publication_snapshot_problems | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| publication_snapshots | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| publications | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| resubmission_requests | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| service_announcements | r | true | — | — | SELECT,INSERT,UPDATE |
| service_components | r | true | — | — | SELECT,INSERT,UPDATE |
| service_feature_flags | r | true | — | — | SELECT,INSERT,UPDATE |
| service_incident_updates | r | true | — | — | SELECT,INSERT |
| service_incidents | r | true | — | — | SELECT,INSERT,UPDATE |
| service_usage_budgets | r | true | — | — | SELECT,INSERT,UPDATE |
| service_usage_samples | r | true | — | — | SELECT,INSERT,UPDATE |
| storage_object_dependencies | r | true | — | — | SELECT,INSERT |
| storage_objects | r | true | — | — | SELECT,INSERT,UPDATE |
| student_code_versions | r | true | — | — | SELECT,INSERT,DELETE |
| student_feedback | r | true | — | — | SELECT,INSERT |
| student_presence | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| student_progress | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| submissions | r | true | — | — | SELECT,INSERT |
| subscription_addons | r | true | — | — | SELECT,INSERT,UPDATE |
| subscription_policies | r | true | SELECT | SELECT | SELECT,INSERT,UPDATE,DELETE |
| subscriptions | r | true | — | — | SELECT,INSERT,UPDATE |
| support_messages | r | true | — | — | SELECT,INSERT |
| support_ticket_events | r | true | — | — | SELECT,INSERT |
| support_tickets | r | true | — | — | SELECT,INSERT,UPDATE |
| trial_claims | r | true | — | — | SELECT,INSERT |
| user_roles | r | true | — | SELECT | SELECT,INSERT,UPDATE,DELETE |
| workspace_backups | r | true | — | — | SELECT,INSERT,DELETE |
| workspace_libraries | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| workspace_shares | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| workspace_trash | r | true | — | — | SELECT,INSERT,UPDATE |
| workspace_versions | r | true | — | — | SELECT,INSERT,DELETE |
| workspaces | r | true | — | — | SELECT,INSERT,UPDATE,DELETE |
| active_service_announcements | v | security_invoker=true | — | — | SELECT |
| billing_entitlements | v | security_invoker=true | — | — | SELECT |
| billing_fulfillment_queue | v | security_invoker=true | — | — | SELECT |
| billing_payment_summary | v | security_invoker=true | — | — | SELECT |
| billing_refund_review_queue | v | security_invoker=true | — | — | SELECT,TRUNCATE |
| current_official_grades | v | security_invoker=true | — | — | SELECT |
| operations_queue_summary | v | security_invoker=true | — | — | SELECT |
| organization_license_summary | v | security_invoker=true | — | — | SELECT |
| publication_status | v | security_invoker=true | — | — | SELECT |
| service_budget_status | v | security_invoker=true | — | — | SELECT |
| storage_cleanup_candidates | v | security_invoker=true | — | — | SELECT |
| storage_live_references | v | security_invoker=true | — | — | SELECT |
| storage_retention_status | v | security_invoker=true | — | — | SELECT |
| storage_usage | v | security_invoker=true | — | — | SELECT |
| student_grade_summary | v | security_invoker=true | — | — | SELECT |
| student_problem_summary | v | security_invoker=true | — | — | SELECT |
| support_queue | v | security_invoker=true | — | — | SELECT |

## 함수 실행 권한 (85)

| 함수 | 인자 | 반환 | Definer | anon | authenticated | service_role |
|---|---|---|---|---|---|---|
| private.bump_workspace_draft |  | trigger | false | false | false | true |
| private.bump_workspace_header |  | trigger | false | false | false | true |
| private.can_edit_workspace | w uuid, u uuid | boolean | false | false | false | true |
| private.can_grade_workspace | w uuid, u uuid | boolean | false | false | false | true |
| private.capture_snapshot_learning_settings |  | trigger | false | false | false | true |
| private.complete_resubmission |  | trigger | false | false | false | true |
| private.current_session_is_live |  | boolean | true | false | true | false |
| private.finalize_invoice_redemption |  | trigger | false | false | false | true |
| private.guard_active_membership_delete |  | trigger | false | false | false | true |
| private.guard_admin_content |  | trigger | false | false | false | true |
| private.guard_audit_log |  | trigger | false | false | false | true |
| private.guard_audit_metadata |  | trigger | false | false | false | true |
| private.guard_automation_run |  | trigger | false | false | false | true |
| private.guard_benefit_teacher |  | trigger | false | false | false | true |
| private.guard_billing_identity |  | trigger | false | false | false | true |
| private.guard_checkout_subscription |  | trigger | false | false | false | true |
| private.guard_classroom_teacher_record |  | trigger | false | false | false | true |
| private.guard_counted_attempt |  | trigger | false | false | false | true |
| private.guard_email_delivery |  | trigger | false | false | false | true |
| private.guard_enrollment |  | trigger | false | false | false | true |
| private.guard_feedback_request |  | trigger | false | false | false | true |
| private.guard_free_benefit_claim |  | trigger | false | false | false | true |
| private.guard_grading_record |  | trigger | false | false | false | true |
| private.guard_invitation_redaction |  | trigger | false | false | false | true |
| private.guard_invoice |  | trigger | false | false | false | true |
| private.guard_invoice_fulfillment |  | trigger | false | false | false | true |
| private.guard_invoice_item |  | trigger | false | false | false | true |
| private.guard_invoice_period |  | trigger | false | false | false | true |
| private.guard_join_code |  | trigger | false | false | false | true |
| private.guard_join_code_issuer |  | trigger | false | false | false | true |
| private.guard_learning_record |  | trigger | false | false | false | true |
| private.guard_manifest_scope |  | trigger | false | false | false | true |
| private.guard_org_class_member |  | trigger | false | false | false | true |
| private.guard_org_membership |  | trigger | false | false | false | true |
| private.guard_organization_identity |  | trigger | false | false | false | true |
| private.guard_paid_addon |  | trigger | false | false | false | true |
| private.guard_paid_subscription |  | trigger | false | false | false | true |
| private.guard_payment |  | trigger | false | false | false | true |
| private.guard_payment_method_identity |  | trigger | false | false | false | true |
| private.guard_presence |  | trigger | false | false | false | true |
| private.guard_privacy_request |  | trigger | false | false | false | true |
| private.guard_problem_project_child |  | trigger | false | false | false | true |
| private.guard_problem_type_change |  | trigger | false | false | false | true |
| private.guard_problem_visibility |  | trigger | false | false | false | true |
| private.guard_promotion |  | trigger | false | false | false | true |
| private.guard_publication |  | trigger | false | false | false | true |
| private.guard_publication_snapshot |  | trigger | false | false | false | true |
| private.guard_publication_snapshot_problem |  | trigger | false | false | false | true |
| private.guard_redemption |  | trigger | false | false | false | true |
| private.guard_refund |  | trigger | false | false | false | true |
| private.guard_role_identity |  | trigger | false | false | false | true |
| private.guard_storage_dependency |  | trigger | false | false | false | true |
| private.guard_storage_object |  | trigger | false | false | false | true |
| private.guard_storage_reference |  | trigger | false | false | false | true |
| private.guard_student_file_scope |  | trigger | false | false | false | true |
| private.guard_student_progress |  | trigger | false | false | false | true |
| private.guard_subscription_failure |  | trigger | false | false | false | true |
| private.guard_support_message |  | trigger | false | false | false | true |
| private.guard_support_ticket |  | trigger | false | false | false | true |
| private.guard_teacher_license |  | trigger | false | false | false | true |
| private.guard_version_retention |  | trigger | false | false | false | true |
| private.guard_webhook_event |  | trigger | false | false | false | true |
| private.guard_workspace_owner |  | trigger | false | false | false | true |
| private.guard_workspace_share |  | trigger | false | false | false | true |
| private.guard_workspace_trash |  | trigger | false | false | false | true |
| private.handle_new_user |  | trigger | true | false | false | false |
| private.is_service_admin | u uuid | boolean | false | false | false | true |
| private.learning_context_ok | w uuid, en uuid, pr uuid, s uuid | boolean | false | false | false | true |
| private.lock_global_role_for_membership |  | trigger | false | false | false | true |
| private.lock_refund_invoice |  | trigger | false | false | false | true |
| private.record_support_event |  | trigger | false | false | false | true |
| private.require_ready_object | k text, a uuid, w uuid, expected_hash text, expected_size bigint, allowed_purposes text[] | void | false | false | false | true |
| private.require_subscription_fulfillment |  | trigger | false | false | false | true |
| private.revoke_global_role_dependents |  | trigger | false | false | false | true |
| private.revoke_institution_shares |  | trigger | false | false | false | true |
| private.session_exists_for_user | p_user_id uuid, p_session_id uuid | boolean | true | false | false | true |
| private.settle_payment_invoice |  | trigger | false | false | false | true |
| private.touch_support_ticket |  | trigger | false | false | false | true |
| private.unpublish_trashed_workspace |  | trigger | false | false | false | true |
| public.claim_pro_trial | p_user_id uuid | uuid | false | false | false | true |
| public.fulfill_paid_invoice | p_invoice_id uuid | uuid | false | false | false | true |
| public.grant_beta_pro | p_user_id uuid, p_admin_id uuid | uuid | false | false | false | true |
| public.mark_renewal_payment_failed | p_invoice_id uuid | uuid | false | false | false | true |
| public.rls_auto_enable |  | event_trigger | true | false | false | false |
| public.verify_live_session | p_user_id uuid, p_session_id uuid | boolean | false | false | false | true |


## 실시간 학습 현황 (2026-12-14, 원격 미적용)

- `public.live_review_snapshots`, `public.live_review_grades`: RLS 활성, anon·authenticated 권한 없음, service_role은 select·insert만(수정·삭제 불가).
- 함수 6개(`api.touch_student_presence` 등)는 service_role만 실행. 학생은 `enrollments.student_id = actor`, 교사는 `private.can_grade_workspace`로 매 호출 판정한다.
- 데스크톱 IPC: `cloud:learning-presence`·`cloud:learning-live-grades`·`cloud:learning-ack-live-grade`(학생 전용), `cloud:grading-live-*` 5개(교사 전용). 기존 접두사 경계(`electron/ipc-security.cjs`)를 그대로 쓰며 넓히지 않았다. 상세: [LIVE_LEARNING_MONITOR.md](../backend/LIVE_LEARNING_MONITOR.md).
