# ClassTime Supabase 테이블 관계

> **조사일 2026-12-08** · **마지막 확인 마이그레이션 `20261209100300`** (총 45개) · FK 151개
> 읽기 전용 카탈로그 조사(`pg_constraint`). 바뀌었을 수 있으니 쓰기 전에 [DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md)의 재검증 절차를 따른다.

열 정의는 [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md). 이 문서는 "무엇이 무엇을 가리키는가"와 그 규칙만 다룬다.

## 1. 공통 규칙

- **삭제 동작:** 거의 모든 FK가 `ON DELETE RESTRICT`(또는 기본 NO ACTION)다. 예외는 `auth.users` → `profiles.id`, `auth.users` → `user_roles.user_id`의 `CASCADE` 둘뿐이다. 즉 Auth 사용자를 지우면 프로필·역할은 지워지지만, 그 프로필을 참조하는 업무 기록이 있으면 삭제가 막힌다.
- **사람 참조는 `profiles(id)`로.** `created_by`, `granted_by`, `recorded_by`, `author_id`, `student_id`, `updated_by` 등 사람을 가리키는 열은 `auth.users`가 아니라 `public.profiles`를 참조한다.
- **복합 FK로 범위 고정.** 하위 표는 `(workspace_id, id)`, `(organization_id, id)`, `(billing_account_id, scope)`, `(snapshot_id, problem_id)` 같은 복합 키로 부모를 참조한다. 다른 워크스페이스·기관·결제 계정의 행을 섞어 연결할 수 없다.
- **파일 참조는 `storage_objects(object_key)`로.** `*_object_key`, `*_manifest_key`, `logo_object_key`는 모두 등록된 객체를 가리키고, 트리거가 해시·크기·용도를 다시 확인한다([DATABASE_FUNCTIONS.md](DATABASE_FUNCTIONS.md)).

## 2. 계정과 결제 계정

```
auth.users ─┬─(CASCADE)─ profiles ──< 거의 모든 "사람" 열
            └─(CASCADE)─ user_roles (user_id, role)

billing_accounts (id, scope) ── owner_user_id → profiles   [개인 계정: 소유자 1명, UNIQUE]
   ├──< subscriptions (billing_account_id, billing_scope) ── plan_code,billing_scope → plans
   │       ├──< subscription_addons (subscription_id, plan_code, source, billing_cycle)
   │       │        └─ (plan_code, addon_code) → plan_addons ; invoice_item_id → billing_invoice_items
   │       ├──1 trial_claims (user_id PK)     ── user_id → profiles
   │       └──1 beta_grants  (user_id PK)     ── user_id, granted_by → profiles
   ├──< licenses (user_id → profiles)         [교사 좌석]
   ├──< billing_payment_methods (id, billing_account_id, provider)
   ├──< billing_invoices (id, billing_account_id) ── subscription_id ; plan_code,billing_scope → plans
   │       ├──< billing_invoice_items ── addon_code → addons
   │       ├──1 billing_invoice_fulfillments ── (subscription_id, billing_account_id) → subscriptions
   │       ├──1 promotion_redemptions ── promotion_code → promotions
   │       └──< payments ── (payment_method_id, billing_account_id, provider) → billing_payment_methods
   │               └──< payment_refunds (payment_id, provider)
   ├──1 organizations (billing_account_id UNIQUE, billing_scope='organization')
   ├──< workspaces
   ├──< storage_objects
   └──< support_tickets
subscriptions.last_paid_invoice_id → billing_invoices
payment_webhook_events: FK 없음 (PK provider, event_id)
```

카탈로그: `plans` ──< `plan_features` >── `features`, `plans` ──< `plan_addons` >── `addons`. `support_tickets.plan_code` → `plans`.

## 3. 교육기관

```
organizations ── logo_object_key → storage_objects
   ├──< organization_members (organization_id, user_id, role) ── user_id → profiles
   │        └──< organization_class_members (organization_id, user_id, role)  [역할까지 일치해야 함]
   ├──< organization_invitations ── invited_by, accepted_by → profiles
   ├──< organization_academic_years (organization_id, id)
   │        └──< organization_grades (organization_id, academic_year_id, id)
   │                 └──< organization_classes (organization_id, academic_year_id, grade_id)
   │                          └──< organization_class_members (organization_id, class_id)
   ├──< organization_audit_logs ── actor_user_id → profiles
   └──< workspaces (organization_id, billing_account_id) → organizations(id, billing_account_id)
```

`workspaces`의 `(organization_id, billing_account_id)` FK 때문에 기관 워크스페이스는 반드시 그 기관의 결제 계정에 속한다.

## 4. 워크스페이스 초안

```
workspaces (id, billing_account_id) ── created_by → profiles
   ├──< lessons (workspace_id, id)
   │       └──< problems (workspace_id, lesson_id) → lessons(workspace_id, id)
   │               ├──1 problem_private_materials (workspace_id, problem_id) ── answer_object_key → storage_objects
   │               ├──< problem_project_nodes ── object_key → storage_objects
   │               ├──< problem_tests ── payload_object_key → storage_objects
   │               └──< problem_libraries >── workspace_libraries (workspace_id, library_id)
   ├──< workspace_libraries ── object_key → storage_objects
   ├──< workspace_shares ── grantee_user_id, granted_by → profiles
   ├──< workspace_versions ── object_key → storage_objects ; created_by → profiles
   ├──< workspace_backups ── object_key → storage_objects
   ├──< workspace_trash
   └──< storage_objects (workspace_id, billing_account_id)
```

## 5. 게시·수강·학습·채점

```
workspaces
   ├──< publication_snapshots (workspace_id, id) ── student_manifest_key, private_manifest_key → storage_objects
   │       └──< publication_snapshot_problems (snapshot_id, problem_id) ── (workspace_id, problem_id) → problems
   └──1 publications (UNIQUE workspace_id) ── (workspace_id, snapshot_id) → publication_snapshots
           ├──< join_codes ── issued_by → profiles
           ├──< classroom_announcements ── author_id → profiles
           ├──< problem_deadlines (publication_id, problem_id)
           └──< enrollments (workspace_id, id) ── student_id → profiles   [UNIQUE publication, student]
                   ├──< enrollment_problem_visibility (enrollment_id, problem_id)
                   ├──1 student_presence
                   └──< student_progress (workspace_id, enrollment_id, problem_id)
                           │   ── (snapshot_id, problem_id) → publication_snapshot_problems
                           │   ── draft_object_key → storage_objects
                           ├──< problem_attempts
                           ├──< student_code_versions ── object_key → storage_objects
                           └──< submissions ── manifest_object_key → storage_objects
                                   ├──< grading_runs (id, submission_id) ── details_object_key → storage_objects
                                   │       └──< grading_test_results
                                   ├──< grades ── (grading_run_id, submission_id) → grading_runs
                                   ├──< student_feedback ── author_id → profiles
                                   └──< resubmission_requests ── fulfilled_by → submissions (UNIQUE)
```

- 학습 기록(`student_progress`, `problem_attempts`, `submissions`, `student_code_versions`)은 모두 `(snapshot_id, problem_id)`로 **게시본의 문제**를 가리킨다. 초안 문제를 바꿔도 이미 게시된 기록은 흔들리지 않는다.
- `grades`는 같은 제출의 채점 실행(`grading_runs`)만 근거로 쓸 수 있다(`(grading_run_id, submission_id)` 복합 FK).

## 6. 저장소 객체

```
storage_objects (object_key) ── billing_account_id → billing_accounts ; (workspace_id, billing_account_id) → workspaces
   └──< storage_object_dependencies (parent_key → child_key)  [매니페스트가 하위 객체를 고정]
```

참조하는 쪽: `organizations.logo_object_key`, `problem_private_materials.answer_object_key`, `problem_project_nodes.object_key`, `problem_tests.payload_object_key`, `workspace_libraries.object_key`, `publication_snapshots.*_manifest_key`, `student_progress.draft_object_key`, `submissions.manifest_object_key`, `grading_runs.details_object_key`, `workspace_versions.object_key`, `student_code_versions.object_key`, `workspace_backups.object_key`. 어떤 행이 객체를 쓰고 있는지는 `storage_live_references` 뷰로 본다.

## 7. 지원·운영

```
support_tickets ── requester_id, assigned_admin_id → profiles ; billing_account_id ; plan_code → plans
   ├──< support_messages ── sender_user_id → profiles
   └──< support_ticket_events ── old_admin_id, new_admin_id → profiles
service_components (code)
   ├──< service_incidents ── opened_by → profiles
   │       └──< service_incident_updates ── author_id → profiles
   ├──< service_usage_samples
   └──< service_usage_budgets ── updated_by → profiles
help_articles, service_announcements, service_feature_flags ── updated_by → profiles
email_deliveries ── recipient_user_id → profiles
privacy_requests ── subject_user_id, verified_by, resolved_by → profiles
audit_logs ── actor_user_id → profiles
automation_runs: FK 없음
```

## 8. 인덱스와 FK

성능 진단(2026-12-08)에서 **복합 FK 18개에 맞는 인덱스가 없다**는 INFO가 나왔다(예: `submissions (workspace_id, enrollment_id, problem_id)`, `problem_attempts (workspace_id, snapshot_id)`, `subscriptions (billing_account_id, billing_scope)`). 대부분 다른 유일 키의 앞부분이 같은 열을 덮지만 열 순서가 달라 진단에 걸린다. 데이터가 없는 지금은 영향이 없으며, 실제 조회 패턴이 생긴 뒤 판단한다. 목록은 [DATABASE_SECURITY.md §6](DATABASE_SECURITY.md#6-진단-결과-2026-12-08).
