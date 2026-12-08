# ClassTime Supabase 데이터베이스 구조

> **조사일 2026-12-08** (DB 시각 2026-12-07 16:19 UTC) · 프로젝트 `ubwtikzzocuusknonxwp`
> **마지막 확인 마이그레이션 `20261209100300`** (`classtime_publication_detail_student_limit_cast`, 총 45개)
> 방법: 읽기 전용 Supabase MCP, 시스템 카탈로그 SELECT만. 사용자 행은 읽지 않았다.
> 이 문서는 **변할 수 있다.** 다른 세션이 스키마를 계속 만들고 있다. 쓰기 전에 [DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md)의 재검증 절차로 확인한다.

관련 문서: [관계](DATABASE_RELATIONSHIPS.md) · [보안·RLS](DATABASE_SECURITY.md) · [함수·트리거](DATABASE_FUNCTIONS.md) · [마이그레이션](DATABASE_MIGRATIONS.md) · 기록된 지문 [supabase-snapshot.json](supabase-snapshot.json)

## 1. 한눈에 보기

| 항목 | 값 |
|---|---|
| `public` 표 | 78개 (모두 RLS 켜짐) |
| `public` 뷰 | 17개 (모두 `security_invoker=true`) |
| 열 | 859개 (표+뷰) |
| PK / FK / UNIQUE / CHECK | 78 / 150 / 61 / 363 |
| 인덱스 | 301개 (유일 164, 부분 36) |
| `private` 스키마 | 함수 79개(트리거 함수·권한 판정), 표 없음 |
| 확장 | `pgcrypto`, `uuid-ossp`, `pg_stat_statements`, `supabase_vault`, `plpgsql` (pg_cron·pg_net 없음) |
| Edge Functions / Storage 버킷 | 0 / 0 (파일은 Cloudflare R2에 둘 설계) |
| 사용자 데이터 | 0행 (`auth.users` 포함, `pg_class` 추정치). 카탈로그 표만 시드됨 |

**중요:** 데이터베이스가 만들어졌다고 기능이 구현된 것은 아니다. ClassTime 데스크톱 앱(`core/`, `electron/`, `src/`)에는 Supabase 클라이언트 코드가 **없고**, Worker `classtime-api-dev`는 빈 템플릿이다. 아래 표는 모두 "DB 구축 완료, 프로그램 연동 미완료" 상태다.

## 2. 설계 원칙 (스키마와 표 주석에서 확인)

- **신뢰된 백엔드 전용 쓰기.** `anon`·`authenticated`에는 카탈로그 표와 자기 `profiles`·`user_roles` 읽기만 허용된다. 그 밖의 표는 RLS 정책이 없어 클라이언트가 접근할 수 없고, `service_role`(Worker 같은 서버)만 쓴다. 자세한 내용은 [DATABASE_SECURITY.md](DATABASE_SECURITY.md).
- **무결성은 DB가 지킨다.** 복합 FK(`(workspace_id, id)` 형태), CHECK 363개, 트리거 가드 100여 개가 상태 전이·소유 범위·저장소 참조를 강제한다.
- **삭제 대신 기록.** 대부분의 FK는 `ON DELETE RESTRICT`, 상태는 `revoked_at`·`deleted_at`·`archived_at`·`closed_at`로 남긴다. `auth.users` 삭제만 `profiles`·`user_roles`로 CASCADE.
- **파일 본문은 DB 밖.** 파일은 R2 객체 키(`*_object_key`)와 SHA-256·크기만 저장하고, `storage_objects`가 모든 객체를 등록·과금한다.
- **비밀값 미보관.** 결제 수단은 제공자 참조만, 초대·입장 코드는 다이제스트만, 이메일은 템플릿 코드만 저장한다(표 주석).
- **금액은 KRW 정수**(`*_krw bigint`, `monthly_price integer`), 저장 용량은 10진 GB(1 GB = 1,000,000,000 bytes).

## 3. 영역별 표

표기: `열 타입`, `!` = NOT NULL, `=값` = 기본값. `uuid` PK는 대부분 `gen_random_uuid()`.

### 3.1 계정·역할 (`classtime-auth`)

| 표 | 열 |
|---|---|
| `profiles` | `id uuid!`(PK, → `auth.users`, CASCADE), `display_name text! =''`, `avatar_url text`, `locale text! ='ko-KR'`, `created_at timestamptz!` |
| `user_roles` | `user_id uuid!`(→ `auth.users`, CASCADE), `role text!` ∈ {student, teacher, admin}, `created_at`. PK (`user_id`, `role`) — 한 사용자 여러 역할 가능 |

가입 시 `auth.users` AFTER INSERT 트리거가 `profiles` 행과 `student` 역할을 만든다(`private.handle_new_user()`).

### 3.2 요금제·기능 카탈로그 (`classtime-license`) — 시드됨

| 표 | 열 | 행 |
|---|---|---|
| `plans` | `code text!`(PK), `name`, `billing_scope` ∈ {individual, organization}, `currency ='KRW'`, `monthly_price int!`, `annual_price int!`, `teacher_seats int!`, `max_workspaces`, `max_published_workspaces`, `max_students_per_workspace`, `max_lessons_per_workspace`, `max_problems_per_lesson` (NULL = 무제한), `storage_bytes bigint!`, `trash_retention_days`, `backup_retention_days`, `workspace_history_days`, `student_history_days`(0 = 제공 안 함), `submission_retention_days`(NULL = 무제한), `addons_allowed bool!`, `support_priority smallint!`, `sort_order`, `updated_at` | 3 |
| `features` | `code text!`(PK), `category text!`, `name_ko text!`, `sort_order int!`(UNIQUE) | 101 |
| `plan_features` | `plan_code`(→ plans), `feature_code`(→ features), `enabled bool!`. PK (plan, feature) | 303 |
| `addons` | `code text!`(PK), `name_ko`, `metric`, `increment bigint!`, `monthly_price`, `annual_price`, `active bool =true` | 17 |
| `plan_addons` | `plan_code`, `addon_code`. PK 둘 다 | 24 |
| `subscription_policies` | 단일 행(`id bool =true`): `payment_grace_days`, `organization_grace_days`, `pro_trial_days`, `trial_requires_payment_method`, `trial_auto_renews`, `trial_addons_allowed`, `launch_first_payment_discount_percent`, `beta_pro_months` | 1 |

시드된 카탈로그 값(가격·한도)은 [DATABASE_MIGRATIONS.md §4](DATABASE_MIGRATIONS.md#4-시드된-카탈로그-값)에 있다.

### 3.3 구독·라이선스·결제 (`classtime-license`)

| 표 | 핵심 열과 제약 |
|---|---|
| `billing_accounts` | `id`, `scope` ∈ {individual, organization}, `owner_user_id`(→ profiles, UNIQUE, 개인 계정일 때), 동시성 카운터 `seat_revision`·`publication_revision`·`storage_revision`·`payment_revision`. UNIQUE (`id`, `scope`) |
| `subscriptions` | `billing_account_id`, `billing_scope`, `plan_code`, `source` ∈ {paid, trial, beta, manual}, `billing_cycle` ∈ {monthly, annual, none}, `status` ∈ {active, past_due, ended, revoked}, `period_start`·`period_end`, `payment_failed_at`, `payment_grace_until`, `cancel_at_period_end`, `ended_at`, `closed_at`, `unit_price_krw`, `last_paid_invoice_id`. paid ⇔ monthly/annual |
| `subscription_addons` | `subscription_id`, `plan_code`, `source ='paid'`, `billing_cycle`, `addon_code`, `quantity`, `unit_price_krw`, 기간, `cancel_at_period_end`, `revoked_at`, `invoice_item_id`(UNIQUE) |
| `licenses` | 교사 좌석 배정: `billing_account_id`, `user_id`, `assigned_at`, `revoked_at` |
| `trial_claims` | 계정당 1회 Pro 체험: PK `user_id`, `subscription_id`(UNIQUE) |
| `beta_grants` | 베타 Pro 지급: PK `user_id`, `subscription_id`(UNIQUE), `granted_by` |
| `billing_payment_methods` | `provider`, `provider_customer_ref`, `provider_method_ref`(제공자 참조만), `status` ∈ {active, revoked} |
| `billing_invoices` | `billing_account_id`, `billing_scope`, `plan_code`, `subscription_id`, `request_id`, `kind` ∈ {initial, renewal, addon_change}, `billing_cycle`, `status` ∈ {draft, open, paid, void}, `currency`, 기간, `subtotal_krw`, `discount_krw`, `total_krw`(생성 열), `issued_at`, `paid_at`, `voided_at`. UNIQUE (`billing_account_id`, `request_id`) |
| `billing_invoice_items` | `invoice_id`, `item_type` ∈ {base_plan, addon}, `addon_code`, `quantity`, `unit_price_krw`, `line_total_krw`(생성 열) |
| `billing_invoice_fulfillments` | PK `invoice_id`, `billing_account_id`, `subscription_id`, `applied_at` — 결제 확인 후 구독 반영 1회 보장 |
| `payments` | `invoice_id`, `provider`, `payment_method_id`, `idempotency_key uuid!`, `provider_payment_ref`, `status` ∈ {pending, succeeded, failed, cancelled}, `amount_krw`, `failure_code`, `retry_after` |
| `payment_refunds` | `payment_id`, `provider`, `idempotency_key`, `provider_refund_ref`, `amount_krw`, `status`, `reason` |
| `payment_webhook_events` | PK (`provider`, `event_id`), `event_type`, `payload_sha256`, `verified_at!`, `status` ∈ {received, processed, failed, ignored} — 원문 미저장 |
| `promotions` | `code`(PK), `kind` ∈ {first_payment, coupon}, `discount_percent`, `discount_scope` ∈ {base_plan, invoice}, `eligible_plan`, `eligible_cycle`, `coupon_digest`(UNIQUE), `active =false`, 기간, `max_redemptions`, `revision` |
| `promotion_redemptions` | `invoice_id`(UNIQUE), `promotion_code`, `promotion_kind`, `discount_krw`, `status` ∈ {reserved, redeemed, released} |

### 3.4 교육기관·학급 (`classtime-education`)

| 표 | 핵심 열과 제약 |
|---|---|
| `organizations` | `billing_account_id`(UNIQUE, 기관 결제 계정과 1:1), `billing_scope ='organization'`, `name`, `organization_type` ∈ {school, university, academy, other}, `logo_object_key`(→ storage_objects), `archived_at` |
| `organization_members` | PK (`organization_id`, `user_id`, `role`), `role` ∈ {owner, admin, teacher, student}, `joined_at`, `revoked_at`. 한 사람이 여러 역할 가능. 교사 활동에는 teacher 구성원 + `licenses` 필요 |
| `organization_invitations` | `invited_by`, `email`(수락 후 지움: `email_redacted_at`), `role` ∈ {admin, teacher, student}, `token_hash`(UNIQUE, SHA-256), `expires_at!`, `accepted_at`·`accepted_by`, `revoked_at` |
| `organization_academic_years` | `name`, `starts_on date!`, `ends_on date!`, `archived_at`. UNIQUE (org, name) |
| `organization_grades` | 학년: `academic_year_id`, `name`, `sort_order` |
| `organization_classes` | 반: `academic_year_id`, `grade_id`, `name`, `archived_at`. UNIQUE (org, year, grade, name) |
| `organization_class_members` | PK (org, class, user, role), `role` ∈ {teacher, student}, `revoked_at`. FK (org, user, role) → `organization_members` |
| `organization_audit_logs` | `organization_id`, `actor_user_id`, `action`, `target_type`, `target_id`, `details jsonb` |

### 3.5 워크스페이스 초안 (`classtime-workspace`)

데스크톱 `.classworkspace`의 클라우드 대응 구조다. 모든 하위 표는 `(workspace_id, …)` 복합 FK로 같은 워크스페이스 안에서만 연결된다. 하위 표가 바뀌면 `workspaces.draft_revision`이 올라간다.

| 표 | 핵심 열 |
|---|---|
| `workspaces` | `billing_account_id`, `organization_id`(기관 소유면), `created_by`, `title`, `description`, `settings jsonb`, `source_schema_version`, `legacy_id`(로컬 ID 매핑), `draft_revision =1`, `deleted_at` |
| `lessons` | `workspace_id`, `legacy_id`, `title`, `settings jsonb`, `position`, `deleted_at` |
| `problems` | `lesson_id`, `legacy_id`, `title`, `description`, `problem_type` ∈ {choice, blank, short, theory, console, method, class}, `language`, `points =10`, `position`, `difficulty`, `learning_objectives`, `hint`, `examples jsonb`, `settings jsonb`, `quiz_prompt jsonb`, `project_settings jsonb`, `assessment_mode` ∈ {learning, assignment, assessment}, `require_identity_confirmation`, `ai_help`, `ai_tutor_guidance`, `deferred_grading`, `grading_version`, `allow_student_create_file/folder`, `deleted_at` |
| `problem_private_materials` | PK `problem_id`: `teacher_notes`, `answer_object_key`, `answer_sha256`, `grading_settings jsonb` — 학생에게 나가면 안 되는 자료 |
| `problem_project_nodes` | 프로젝트 파일 트리: `path`, `node_type` ∈ {file, folder}, `object_key`, `sha256`, `size_bytes`, `read_only`, `allow_student_delete/rename`, `required_gui_form jsonb` |
| `problem_tests` | `test_type` ∈ {console, method, junit, unittest, gui}, `visibility` ∈ {public, hidden}, `official_only`, `weight`, `required`, `position`(문제 안 UNIQUE), `payload_object_key!`, `sha256!`, `size_bytes!` |
| `workspace_libraries` | `name`, `purpose` ∈ {junit, classpath, assembly}(.jar/.dll 이름 CHECK), `object_key`, `sha256`, `size_bytes` |
| `problem_libraries` | PK (`problem_id`, `library_id`) |
| `workspace_shares` | PK (workspace, grantee, permission), `permission` ∈ {clone, edit, grade}, `granted_by`, `revoked_at`. edit/grade는 Education 기관 교사만(표 주석) |

### 3.6 게시·수강 (`classtime-workspace`, `classtime-education`)

| 표 | 핵심 열 |
|---|---|
| `publication_snapshots` | 불변 게시본: `workspace_id`, `version_number`(워크스페이스 안 UNIQUE), `source_draft_revision`, `created_by`, `student_manifest_key/sha256`, `private_manifest_key/sha256`, `sealed_at` |
| `publication_snapshot_problems` | PK (`snapshot_id`, `problem_id`): `grading_version`, `max_points`, `attempt_limit =10`, `exhaustion_action` ∈ {auto, manual, practice} |
| `publications` | 워크스페이스당 1개(UNIQUE `workspace_id`): `snapshot_id`, `status` ∈ {offline, scheduled, published}, `approval_required`, `join_enabled`, `scheduled_start_at/end_at`, `published_at`, `enrollment_revision` |
| `join_codes` | `publication_id`, `code_digest`(HMAC-SHA256, 6자리 코드), `issued_by`, `expires_at`, `revoked_at` |
| `join_code_attempt_guards` | 입장 코드 10회 연속 실패 잠금(1시간, Phase 5A M-04) |
| `enrollments` | `publication_id`, `workspace_id`, `student_id`(→ profiles), `status` ∈ {pending, active, blocked, withdrawn, rejected}, `requested_at`, `approved_at`. UNIQUE (publication, student) |
| `enrollment_problem_visibility` | PK (enrollment, problem): `visible`, `changed_by` |
| `problem_deadlines` | PK (publication, problem): `due_at`, `updated_by` |
| `classroom_announcements` | `publication_id`, `author_id`, `title`, `body`, `withdrawn_at` |
| `student_presence` | PK `enrollment_id`: `current_problem_id`, `last_seen_at` |

### 3.7 학습·제출·채점 (`classtime-grading`)

| 표 | 핵심 열 |
|---|---|
| `student_progress` | PK (enrollment, problem): `snapshot_id`, `state` ∈ {not_started, in_progress, locally_passed, completed}, `draft_revision`, `draft_object_key/sha256/size_bytes`, `active_seconds`(클라이언트 보고값), `started_at`, `updated_at` — **공식 채점 근거 아님**(표 주석) |
| `problem_attempts` | `enrollment_id`, `problem_id`, `snapshot_id`, `request_id`(UNIQUE per enrollment), `outcome` ∈ {passed, failed, compile_error, runtime_error, validation_error, cancelled}, `counted`, `practice`, `reported_score`, `duration_ms` |
| `submissions` | `enrollment_id`, `problem_id`, `snapshot_id`, `request_id`, `manifest_object_key/sha256`, `size_bytes`, `submitted_at`, `submission_order`(전역 UNIQUE, 안정 순서) |
| `grading_runs` | `submission_id`, `request_id`(UNIQUE), `source` ∈ {teacher_local, trusted_server}, `grader_user_id`, `outcome` ∈ {completed, failed}, `score`, `passed`, `engine_version`, `details_object_key/sha256` |
| `grading_test_results` | PK (run, `test_ref`): `visibility` ∈ {public, hidden}, `outcome` ∈ {passed, failed, skipped, error}, `earned_points`, `max_points`, `duration_ms` |
| `grades` | `id bigint`(identity), `submission_id`, `grading_run_id`, `source` ∈ {manual, verified_run}, `recorded_by`, `score numeric(12,4)`, `passed`, `reason` — 추가만, 최신 행이 현재 성적(`current_official_grades` 뷰) |
| `student_feedback` | `submission_id`, `author_id`, `body`, `file_path`, `line_start/end` |
| `resubmission_requests` | `submission_id`, `requested_by`, `message`, `expires_at`, `fulfilled_by`(→ submissions, UNIQUE), `closed_at` |

### 3.8 저장소 등록·보존 (`classtime-storage`)

| 표 | 핵심 열 |
|---|---|
| `storage_objects` | PK `object_key`: `billing_account_id`, `workspace_id`, `request_id`, `purpose` ∈ {workspace_file, private_material, test, library, publication_student, publication_private, student_draft, submission, grading, workspace_version, student_version, backup, attachment, organization_logo}, `status` ∈ {reserved, ready, delete_pending, deleted}, `reserved_bytes`, `size_bytes`, `sha256`, `reservation_expires_at`, `verified_at`, `delete_requested_at`, `deleted_at` |
| `storage_object_dependencies` | PK (`parent_key`, `child_key`): 매니페스트 → 하위 객체 고정 |
| `workspace_versions` | `workspace_id`, `draft_revision`(UNIQUE), `object_key`, `created_by`, `retain_until`, `label` |
| `student_code_versions` | `enrollment_id`, `problem_id`, `snapshot_id`, `draft_revision`, `object_key`, `retain_until` |
| `workspace_backups` | `draft_revision`, `object_key`, `kind` ∈ {automatic, pre_restore, manual}, `retain_until` |
| `workspace_trash` | `workspace_id`, `deleted_at`, `retain_until`, `restored_at` |

### 3.9 지원·운영·개인정보 (`classtime-security`, `classtime-email`)

| 표 | 핵심 열 |
|---|---|
| `support_tickets` | `requester_id`, `billing_account_id`, `request_id`, `category` ∈ {question, bug, feature, billing, account, security, other}, `subject`, `status` ∈ {open, in_progress, waiting_user, resolved, closed}, `plan_code`, `priority`, `assigned_admin_id` |
| `support_messages` | `ticket_id`, `request_id`, `sender_kind` ∈ {requester, admin, ai, system}, `sender_user_id`, `visibility` ∈ {customer, internal}, `body`, `ai_model` |
| `support_ticket_events` | 상태·담당자 변경 이력(트리거가 기록) |
| `help_articles` | `slug`+`locale` UNIQUE, `category`, `title`, `body`, `status` ∈ {draft, published, archived} |
| `service_announcements` | `audience` ∈ {all, student, teacher, institution}, `kind` ∈ {general, release, maintenance, security}, `status` ∈ {draft, published, withdrawn}, 기간 |
| `service_components` | `code`(PK), `name`, `status` ∈ {unknown, operational, degraded, outage, maintenance} — 6행 시드 |
| `service_incidents` / `service_incident_updates` | 장애 기록, `severity` ∈ {minor, major, critical}, `public_visible` |
| `service_feature_flags` | `code`(PK), `description`, `enabled =false` — 5행 시드, 모두 꺼짐 |
| `service_usage_samples` / `service_usage_budgets` | 구성 요소별 사용량·예산, `source` ∈ {provider, estimate, internal} |
| `email_deliveries` | `recipient_user_id`, `template_code`, `request_id`(UNIQUE), `provider ='resend'`, `provider_message_id`, `status` ∈ {queued, sending, sent, delivered, failed, bounced, cancelled}, `attempt_count`, `next_attempt_at`, `lease_until`, `last_error_code` — 본문·토큰 미저장 |
| `automation_runs` | `job_code`, `idempotency_key`, `attempt_number`, `status` ∈ {running, succeeded, failed, cancelled}, `lease_until`, `processed_count` |
| `audit_logs` | `id bigint`, `actor_user_id`, `actor_kind` ∈ {user, admin, system}, `action`, `target_type`, `target_id`, `result`, `request_id`, `details jsonb` — 추가 전용, 비밀값·코드 금지 |
| `privacy_requests` | `subject_user_id`, `request_id`, `kind` ∈ {access, correction, deletion, restriction, withdrawal}, `status` ∈ {received, verified, processing, completed, denied, withdrawn}, 검증·처리자 — 상태 변경만으로 실제 삭제·내보내기가 일어나지 않음 |

## 4. 뷰 (17개, 모두 `security_invoker=true`, `service_role`만 SELECT)

| 뷰 | 용도 |
|---|---|
| `billing_entitlements` | 결제 계정별 **유효 권한**: `access_state`, `effective_plan_code`, 한도(좌석·게시·학생·저장·이력·보존), `can_purchase_addons`, `can_write` |
| `organization_license_summary` | 기관 좌석: 배정·가용·초과, `can_write` |
| `storage_usage` | 계정별 한도·사용·예약·정리 대기·초과 바이트 |
| `storage_live_references`, `storage_cleanup_candidates`, `storage_retention_status` | 객체 참조 추적, 정리 후보, 보존 기한 |
| `publication_status` | 게시 상태, `is_live`, `can_join`, 학생 수 한도·활성·대기 수 |
| `current_official_grades` | 제출별 최신 공식 성적 |
| `student_problem_summary`, `student_grade_summary` | 학생·문제별 진행·시도·성적 요약 |
| `billing_payment_summary`, `billing_fulfillment_queue`, `billing_refund_review_queue` | 결제·반영·환불 검토 |
| `support_queue`, `operations_queue_summary`, `service_budget_status`, `active_service_announcements` | 운영 대시보드용 |

## 5. Supabase 기본 스키마

- `auth`: Supabase Auth 표(사용자·세션·MFA·SSO·OAuth 등) 0행. Auth 제공자·메일 설정은 MCP로 읽을 수 없어 **미확인**(대시보드 확인 필요).
- `storage`: Supabase Storage 표, 버킷 0개, 정책 0개.
- `realtime`, `vault`, `graphql`, `supabase_migrations`: 기본값.

## 6. 로컬 SQLite와의 관계

| 데스크톱(구현됨) | Supabase(DB만 있음) |
|---|---|
| `.classworkspace` SQLite 표 `revisions`·`current`·`deployments`·`students`·`submissions`·`verifications`·`approvals`·`imports`·`secrets` (`user_version 4`) | `workspaces`·`lessons`·`problems`·… (정규화된 초안), `publication_snapshots`, `submissions`, `grading_runs`, `grades` |
| 워크스페이스 문서 JSON 하나에 수업·문제 | 수업·문제·테스트를 별도 표로 분리, 파일은 R2 키 |
| 학생 명단 `students`(학생이 입력한 이름·반) | `profiles` + `enrollments` + 기관 `organization_class_members` |
| `.classtime`/`.classresult` 파일 전달 | `publications` + `join_codes` + `submissions` |

`legacy_id` 열(`workspaces`, `lessons`, `problems`, `problem_project_nodes`, `problem_tests`, `workspace_libraries`)이 로컬 ID와의 매핑용으로 준비되어 있지만, 매핑·동기화 코드는 없다. 로컬 구조는 `.agents/skills/classtime-database/references/local-sqlite.md`.
