# ClassTime Supabase 함수·트리거

> **조사일 2026-12-09** · **마지막 확인 마이그레이션 `20261209140000`** (총 50개)
> 함수 86개(`private` 79, `public` 6, `api` 1), 사용자 트리거 111개(`public` 110 + `auth.users` 1), 이벤트 트리거 `ensure_rls`.
> 함수 본문 앞부분만 읽어 요약했다. 정확한 동작은 원격 정의(`pg_get_functiondef`)를 다시 읽어 확인한다. 재검증: [DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md).

## 1. 공통 사항

- 모든 함수는 `search_path`가 고정되어 있다(`""` 또는 `pg_catalog`). 본문은 `public.`·`private.`·`auth.`를 명시한다.
- `private` 함수는 `service_role`만 실행할 수 있다(예외: `private.current_session_is_live()`는 `authenticated`). 트리거 함수는 트리거로만 호출된다.
- 가드 트리거는 대부분 `BEFORE INSERT/UPDATE`에서 **예외를 던져** 잘못된 쓰기를 막는다. 백엔드는 이 예외를 사용자 메시지로 바꿔야 한다(예외 문구는 영어 개발자용).
- 이름이 `a_…`로 시작하는 트리거는 같은 시점의 다른 트리거보다 먼저(알파벳 순) 실행되도록 붙인 것이고, `z_guard_manifest_scope`는 마지막에 실행된다.

## 2. 공개 RPC (`public`, `service_role` 전용)

| 함수 | 반환 | 하는 일 |
|---|---|---|
| `public.claim_pro_trial(p_user_id uuid)` | 구독 ID | 교사 역할 확인 → 개인 결제 계정 생성·조회 → Pro 체험 구독(`source='trial'`) + `trial_claims` 1회 기록 |
| `public.grant_beta_pro(p_user_id uuid, p_admin_id uuid)` | 구독 ID | 관리자 확인 → 대상 교사에게 베타 Pro(`source='beta'`, `beta_pro_months`) + `beta_grants` |
| `public.fulfill_paid_invoice(p_invoice_id uuid)` | 구독 ID | `paid` 청구서를 잠그고 구독 생성·갱신 + 추가 상품 반영 + `billing_invoice_fulfillments`를 한 트랜잭션에서 |
| `public.mark_renewal_payment_failed(p_invoice_id uuid)` | 구독 ID | 열린 갱신 청구서 결제 실패 → 구독 `past_due`, 유예 기한(`payment_grace_days`) 설정 |
| `public.verify_live_session(p_user_id uuid, p_session_id uuid)` | bool | 세션이 살아 있는지(Worker가 JWT 검증 후 추가 확인용) |
| `public.rls_auto_enable()` | event_trigger | `public`에 새 표가 생기면 RLS 자동 활성화 |

### 2.1 `api` 스키마 (Phase 3, 저장소에만 — 원격 미적용)

| 함수 | 반환 | 하는 일 |
|---|---|---|
| `api.list_my_sessions(p_actor_id uuid)` | `table(id, created_at, user_agent)` | 살아 있는(`not_after` 미경과, 사용자 미삭제) 본인 세션을 최신순 100개, user agent 512자. SECURITY DEFINER, `search_path=''`, `service_role`만 실행 |

### 2.2 `api` 스키마 — Phase 6 학습·제출·채점 (원격 dev 적용 2026-12-09)

모두 SECURITY DEFINER, `search_path = ''`, `service_role`만 실행한다. 첫 인자는 Worker가 검증한 JWT `sub`(`p_actor_id`)이고 함수 안에서 수강·편집·채점 권한을 다시 확인한다.

| 영역 | 함수 |
|---|---|
| 학생 진도·초안(M-06B) | `api.list_enrollment_progress`, `api.get_student_progress`, `api.upsert_student_progress`(초안 리비전 낙관적 동시성), `api.list_student_code_versions` |
| 정답 확인·제출(M-06B) | `api.record_problem_attempt`(시도 한도·`practice`), `api.submit`(서버 마감 판정·멱등), `api.list_my_submissions`, `api.get_my_submission`(`hidden` 테스트 제외) |
| 교사 제출 관리·채점(M-06C, M-06E 수정, M-06F 정렬·배지) | `api.list_workspace_submissions`(전체 목록 기준 6가지 정렬, 정렬 키 커서 `p_cursor_k1`·`p_cursor_text`·`p_cursor_k2`·`p_cursor_k3`·`p_cursor_id`, `is_late`·`feedback_count`), `api.get_workspace_submission_detail`, `api.get_workspace_submission_manifest`, `api.record_grading_run`, `api.record_manual_grade`, `api.create_student_feedback`, `api.create_resubmission_request`, `api.close_resubmission_request`, `api.get_workspace_gradebook` |
| 수업 공지(M-06C) | `api.list_announcements`, `api.create_announcement`, `api.withdraw_announcement` |
| 저장소 스코프(M-06A, `private`) | `private.can_student_access_object_key`, `private.can_access_storage_scope` |

## 3. 권한 판정 함수 (`private`)

| 함수 | 판정 |
|---|---|
| `private.current_session_is_live()` | JWT `session_id`(UUID 형식) → `private.session_exists_for_user()` |
| `private.session_exists_for_user(user, session)` | `auth.sessions` 존재·`not_after` 미경과, 사용자 미삭제·미차단 (SECURITY DEFINER) |
| `private.is_service_admin(u)` | `user_roles.role='admin'` |
| `private.can_edit_workspace(w, u)` / `private.can_grade_workspace(w, u)` | 워크스페이스 미삭제 + `billing_entitlements.can_write` + 사용자 teacher 역할 + (개인: 결제 계정 소유자 / 기관: 활성 teacher 구성원 + 활성 라이선스 + 작성자이거나 edit·grade 공유) |
| `private.learning_context_ok(w, en, pr, s)` | 수강이 활성이고 게시가 라이브이며 그 스냅샷에 문제가 있고 학생에게 보이는지 |
| `private.require_ready_object(k, a, w, hash, size, purposes)` | 객체가 `ready`이고 같은 결제 계정·워크스페이스·해시·크기·허용 용도인지 |

## 4. 트리거 (영역별)

### 계정·역할
| 트리거 | 시점 | 하는 일 |
|---|---|---|
| `auth.users.classtime_on_auth_user_created` → `private.handle_new_user()` | AFTER INSERT | `profiles` 행과 `student` 역할 생성 (SECURITY DEFINER) |
| `user_roles.guard_role_identity` | BEFORE UPDATE | 역할 행 변경 금지(회수 후 새로 부여) |
| `user_roles.revoke_global_role_dependents` | BEFORE DELETE | teacher/student 역할 회수 시 기관 구성원·라이선스 등 의존 항목 회수 |
| `*.a_lock_*_role` → `private.lock_global_role_for_membership()` | BEFORE INSERT/UPDATE (`enrollments`, `licenses`, `organization_members`, `workspace_shares`) | 전역 역할 행을 잠가 동시 회수와 경합 방지 |

### 결제·구독
| 트리거 | 하는 일 |
|---|---|
| `billing_accounts.guard_billing_identity` | 결제 계정 ID·범위·소유자 불변 |
| `subscriptions.guard_paid_subscription` | 식별 열 불변, paid 구독은 청구서·가격 일치 확인. 무료 혜택(paid 외) 부여는 결제 계정 `payment_revision`으로 직렬화하고 미해결 결제(`pending`·`succeeded`인데 반영 기록 없음)가 있으면 거부(`20261207163617`) |
| `subscriptions.guard_subscription_failure` | `past_due` 전이 시 실제 실패 결제 시각으로 유예 계산 |
| `subscriptions.require_subscription_fulfillment`, `subscription_addons.require_addon_fulfillment` | DEFERRABLE INITIALLY DEFERRED: 커밋 시점에 paid 구독·추가 상품이 `billing_invoice_fulfillments`로 반영되었는지 확인 |
| `subscription_addons.guard_paid_addon` | 청구 항목과 일치, 취소·회수 외 변경 금지 |
| `licenses.guard_teacher_license` / `licenses.guard_license_delete` | 교사 역할·기관 구성원·좌석 한도 확인 / 활성 라이선스 삭제 금지 |
| `trial_claims.guard_trial_claim`·`guard_trial_teacher`, `beta_grants.guard_beta_grant`·`guard_beta_teacher` | 무료 혜택 1회·교사만 |
| `billing_invoices.guard_invoice` / `guard_invoice_period` | 새 청구서는 draft, 합계 재계산 / 기간이 주기와 일치. **`addon_change`(주기 중 추가 상품 결제)는 정책 미정으로 막혀 있음** |
| `billing_invoice_items.guard_invoice_item` | draft 청구서만 수정, 카탈로그 가격 사용 |
| `billing_invoices.finalize_invoice_redemption` | paid → 프로모션 `redeemed`, void → `released` |
| `billing_payment_methods.guard_payment_method_identity` | 새 수단은 active, 참조 불변 |
| `payments.guard_payment` / `payments.guard_checkout_subscription` / `payments.settle_payment_invoice` | open 청구서·금액 일치 / 기간 미경과·구독 상태 확인, 결제 계정 `payment_revision`으로 직렬화, 같은 계정에 다른 미해결 결제가 있으면 거부(`20261207163617`) / 결제 성공 → 청구서 paid |
| `payment_refunds.a_lock_refund_invoice`·`guard_refund` | 청구서 잠금, 성공 결제만·환불 합계 ≤ 결제액 |
| `payment_webhook_events.guard_webhook_event` | 새 이벤트는 received, 식별 열 불변 |
| `promotions.guard_promotion`, `promotion_redemptions.guard_redemption` | 쿠폰은 관리자만, 식별 불변 / 자격·한도·할인 계산 |

### 기관
| 트리거 | 하는 일 |
|---|---|
| `organizations.guard_organization_identity` | 기관-결제 계정 연결 불변 |
| `organizations.storage_ref_org_logo` | 로고가 `organization_logo` 용도 객체인지 |
| `organization_members.guard_org_membership` / `guard_membership_delete` / `revoke_institution_shares` | 식별 불변·회수 규칙 / 활성 구성원 삭제 금지 / 교사 회수 시 그 기관 워크스페이스 공유 회수 |
| `organization_class_members.guard_org_class_member` / `guard_class_member_delete` | 식별 불변 / 활성 삭제 금지 |
| `organization_invitations.guard_invitation_redaction` | 새 초대는 이메일 필수, 이메일 지운 뒤 변경 금지 |
| `organization_audit_logs.guard_organization_audit_metadata` | `private.guard_audit_metadata()` — 구조화된 코드만 |

### 워크스페이스 초안
| 트리거 | 하는 일 |
|---|---|
| `workspaces.guard_workspace_owner` | 결제 계정·기관·작성자 불변, 생성 시 권한 확인 |
| `workspaces.bump_workspace_header` | 제목·설명·설정 변경 시 `draft_revision` 증가 |
| `lessons`·`problems`·`problem_*`·`workspace_libraries` `.bump_workspace_draft` | 하위 표 변경 시 `draft_revision` 증가, `workspace_id` 변경 금지 |
| `problems.guard_problem_type_change` | 코드형 → 비코드형 변경 시 남은 프로젝트 파일·테스트 확인 |
| `problem_project_nodes.guard_project_node`, `problem_tests.guard_problem_test`, `problem_libraries.guard_problem_library` | 활성 코드 문제(console/method/class)에만 |
| `*.storage_ref_*` → `private.guard_storage_reference(key, hash, size, purpose)` | 참조 객체의 용도·해시·크기·소유 확인 |
| `workspace_shares.guard_workspace_share` | 공유 식별 불변, edit/grade는 기관 교사만 |
| `workspaces.guard_workspace_trash` / `workspaces.unpublish_trashed_workspace` | 휴지통 기록·보존 기한 / 휴지통으로 가면 게시를 `offline`으로 |

### 게시·수강·학습·채점
| 트리거 | 하는 일 |
|---|---|
| `publication_snapshots.guard_publication_snapshot` | unsealed로 생성, 봉인 후 불변·삭제 금지 |
| `publication_snapshot_problems.guard_publication_snapshot_problem` / `capture_snapshot_learning_settings` | 수정 금지 / 문제→수업→워크스페이스 설정에서 `attemptLimit`(기본 10)·`exhaustionAction` 복사 |
| `publications.guard_publication` | 게시 한도(`max_published_workspaces`), 일정, 라이브 전이 |
| `join_codes.guard_join_code` / `guard_join_code_issuer` | 식별 불변·회수 후 변경 금지 / 발급자는 `can_edit_workspace` |
| `enrollments.guard_enrollment` | 학생 수 한도(`max_students_per_workspace`), 승인 필요 여부, 상태 전이 |
| `enrollment_problem_visibility.guard_problem_visibility`, `problem_deadlines.guard_deadline`, `classroom_announcements.guard_announcement` | 편집 권한 교사만 |
| `student_presence.guard_presence` | 활성 수강 + 라이브 게시만 |
| `student_progress.guard_student_progress` / `guard_student_draft_scope` / `storage_ref_student_draft` | 식별 불변·초안 리비전 증가 / 객체 키가 본인 범위 / 객체 검증 |
| `problem_attempts.guard_problem_attempt`·`guard_counted_attempt` | 학습 맥락 확인 / 시도 한도와 소진 동작(auto·manual·practice). `20261207162011`부터 `student_progress` 행을 잠그고 `offset (한도-1) limit 1`로 한도 도달만 확인(전체 COUNT 없음), 연습 모드 점수 기록 금지 |
| `submissions.guard_submission`·`guard_submission_scope`·`storage_ref_submission`·`complete_resubmission` | 마감·맥락 / 키 범위 / 객체 검증 / 열린 재제출 요청 완료 처리 |
| `student_code_versions.guard_student_version_scope`·`guard_student_version_retention` | 키 범위 / 보존 기한 전 삭제 금지 |
| `grading_runs.guard_grading_run`, `grades.guard_grade` (`private.guard_grading_record()`) | 채점 권한·만점 이하·같은 제출의 실행만 근거 |
| `grading_runs.storage_ref_grading` | 채점 상세 객체 검증 |
| `student_feedback.guard_feedback`, `resubmission_requests.guard_resubmission` | 채점 권한 교사만 |

학생 파일 객체 키 규칙(트리거 `guard_student_file_scope`, `guard_manifest_scope`가 강제):
- 제출: `submissions/{workspace_id}/{enrollment_id}/{problem_id}/{submission_id}/…`
- 초안·코드 이력: `student-progress/{workspace_id}/{enrollment_id}/{problem_id}/…`

### 저장소
| 트리거 | 하는 일 |
|---|---|
| `storage_objects.guard_storage_object` | 새 객체는 `reserved`+유효 예약, 결제 계정 `storage_revision`으로 직렬화·한도 확인(`20261207162011`부터 `public.storage_usage` 뷰 대신 그 계정 객체만 직접 합산), 읽기 전용 계정 거부, 상태 전이(ready 후 24시간 정리 유예, 살아 있는 참조가 있으면 삭제 거부) |
| `storage_object_dependencies.guard_storage_dependency` / `z_guard_manifest_scope` | 부모 존재·계정 일치 / 학생 매니페스트는 같은 학생 범위의 객체만 |
| `workspace_versions`·`workspace_backups`·`student_code_versions` `.guard_*_retention` → `private.guard_version_retention()` | 요금제 이력 일수로 `retain_until` 계산, 기한 전 삭제 금지 |

### 지원·운영·개인정보
| 트리거 | 하는 일 |
|---|---|
| `support_tickets.guard_support_ticket` / `record_support_event` | 새 티켓은 open·미배정, 플랜 코드 서버가 결정 / 상태·담당 변경 이력 |
| `support_messages.guard_support_message` / `touch_support_ticket` | 닫힌 티켓 금지 / 요청자 답장 시 다시 open |
| `help_articles`·`service_announcements`·`service_feature_flags`·`service_incidents`·`service_incident_updates`·`service_usage_budgets` `.guard_*` → `private.guard_admin_content(col)` | 작성자가 서비스 관리자인지 |
| `email_deliveries.guard_email_delivery` | 새 메일은 queued·시도 0, 식별 열 불변 |
| `automation_runs.guard_automation_run` | 유효 임대(lease), 시도 번호 연속 |
| `audit_logs.guard_audit_log`·`guard_audit_metadata` | admin 이벤트는 관리자만, `created_at=now()`, 구조화 코드·민감 키 금지 |
| `privacy_requests.guard_privacy_request` | 새 요청은 received, 검증·처리 단계 순서 |

## 5. 없는 것

- `pg_cron`·`pg_net` 미설치 → **DB 안에 예약 작업이 없다.** 예약 게시 시작, 보존 기한 정리, 메일 재시도, 유예 만료는 외부 작업자(Worker Cron 등)가 해야 한다(표 주석: "Scheduled start requires trusted worker").
- Edge Functions 0개.
- Supabase Storage 정책·버킷 0개(파일은 R2).
