# ClassTime Supabase 마이그레이션 현황과 재검증

> **조사일 2026-12-09** (DB 시각 2026-12-07 16:19 UTC) · 프로젝트 `ubwtikzzocuusknonxwp`
> **마지막 확인 마이그레이션 `20261209140000`** — `classtime_phase6e_submission_sort_badges` (총 50개, 2026-12-09 MCP 조회·지문 재검증)
> 기록된 지문: [supabase-snapshot.json](supabase-snapshot.json) · 지문 조회 SQL: [sql/schema-fingerprint.sql](sql/schema-fingerprint.sql)

## 1. 현재 상황

- 원격 마이그레이션 34개가 저장소 `supabase/migrations/`에 원본 그대로 있다. STEP 7(2026-12-08)에 `supabase_migrations.schema_migrations`의 문장을 읽기 전용으로 조회해 34/34 바이트 수·MD5가 `supabase/migration-manifest.json`과 일치함을 확인했다.
- 저장소에는 `20261207144638_classtime_auth_baseline_reconstructed.sql`이 하나 더 있다. 원격 이력에 없는 **복원 baseline**(가입 트리거·`public.profiles`·`public.user_roles`)이며 기존 프로젝트에는 적용하지 않는다(`supabase/README.md`). 새 격리 DB 재구축(CI `cloud-database-replay.yml`)에서만 쓴다.
- 2026-12-07 14:46–16:36 UTC 사이에 연속으로 적용되었다. 이 목록은 계속 늘어날 수 있다. 원격 이력 변경(`migration repair`)·`db push`는 하지 않았다.
- 오프라인 확인: `node scripts/backend-env.cjs migrations` · CLI 로그인 후 원격 비교: `npm.cmd run backend:migrations`(`supabase migration list --remote`, 읽기 전용).

## 2. 적용된 마이그레이션 (버전 순)

| # | 버전 | 이름 | 영역 |
|---|---|---|---|
| 1 | 20261207144639 | classtime_plan_feature_catalog | 요금제·기능 카탈로그 |
| 2 | 20261207144910 | classtime_subscription_license_addon_schema | 구독·라이선스·추가 상품 |
| 3 | 20261207144951 | classtime_effective_billing_entitlements | 유효 권한 뷰 |
| 4 | 20261207145344 | classtime_organization_membership_and_seats | 기관·구성원·좌석 |
| 5 | 20261207145639 | classtime_workspace_lesson_problem_drafts | 워크스페이스 초안 |
| 6 | 20261207145704 | classtime_workspace_integrity_guards | 초안 무결성 |
| 7 | 20261207150002 | classtime_publication_enrollment_schema | 게시·수강 |
| 8 | 20261207150040 | classtime_publication_enrollment_integrity | 게시·수강 무결성 |
| 9 | 20261207150434 | classtime_learning_submission_grading_schema | 학습·제출·채점 |
| 10 | 20261207150530 | classtime_learning_grading_integrity_and_views | 채점 무결성·뷰 |
| 11 | 20261207150615 | classtime_submission_stable_order | 제출 순서 |
| 12 | 20261207150926 | classtime_storage_registry_and_retention_schema | 저장소 등록·보존 |
| 13 | 20261207151010 | classtime_storage_quota_and_reference_integrity | 저장 한도·참조 |
| 14 | 20261207151043 | classtime_storage_history_and_trash_retention | 이력·휴지통 |
| 15 | 20261207151856 | classtime_payment_promotion_ledger_schema | 결제·프로모션 |
| 16 | 20261207151942 | classtime_payment_promotion_integrity | 결제 무결성 |
| 17 | 20261207152005 | classtime_trial_and_beta_grant_functions | 체험·베타 함수 |
| 18 | 20261207152056 | classtime_paid_invoice_fulfillment_tracking | 결제 반영 추적 |
| 19 | 20261207152840 | classtime_support_operations_schema | 지원·운영 |
| 20 | 20261207152920 | classtime_support_operations_integrity | 지원·운영 무결성 |
| 21 | 20261207153010 | classtime_operations_permission_hardening | 운영 권한 강화 |
| 22 | 20261207153732 | classtime_account_role_membership_integrity | 역할·구성원 무결성 |
| 23 | 20261207153844 | classtime_organization_billing_identity_and_archive_access | 기관 결제 식별·보관 |
| 24 | 20261207154312 | classtime_attempt_visibility_snapshot_integrity | 시도·공개 범위 |
| 25 | 20261207154346 | classtime_student_storage_manifest_isolation | 학생 매니페스트 격리 |
| 26 | 20261207155135 | classtime_paid_subscription_invoice_integrity | 유료 구독·청구서 |
| 27 | 20261207155208 | classtime_atomic_invoice_fulfillment_and_renewal_failure | 원자적 반영·갱신 실패 |
| 28 | 20261207155422 | classtime_payment_method_and_checkout_guards | 결제 수단·결제 가드 |
| 29 | 20261207161142 | classtime_session_and_default_privilege_hardening | 세션·기본 권한 강화 |
| 30 | 20261207161232 | classtime_privacy_workflow_and_data_minimization | 개인정보 요청·최소화 |
| 31 | 20261207161245 | classtime_direct_student_file_scope_and_profile_limits | 학생 파일 범위·프로필 제한 |
| 32 | 20261207161957 | classtime_selective_learning_and_billing_indexes | 학습·결제 조회 인덱스(+17, 중복 2개 삭제) |
| 33 | 20261207162011 | classtime_bounded_attempt_and_storage_quota_queries | 시도 한도·저장 한도 검사 쿼리 개선 |
| 34 | 20261207163617 | classtime_unresolved_payment_checkout_serialization | 미해결 결제가 있으면 결제·무료 혜택 거부, 부분 인덱스 `payments_unresolved_account_idx` |

조사 중 변화: 이 문서를 쓰는 동안(16:19 UTC 지문) 다른 세션이 32·33번을 추가했다. 재검증 절차(아래 3.2)의 `remote` 비교가 이를 "새 마이그레이션 2개, 인덱스 285→300, 함수·인덱스 정의 해시 변경"으로 잡았고, 바뀐 범위(인덱스, `private.guard_counted_attempt()`·`private.guard_storage_object()` 본문)만 다시 조사해 반영했다. 표·뷰·정책·함수 이름·트리거·클라이언트 권한은 바뀌지 않았다.

`profiles`·`user_roles`와 가입 트리거는 이 34개 이전에 수동으로 만든 구조다(STEP 7-1, 원격 이력에 없음). 저장소의 복원 baseline은 실제 구조와 후속 마이그레이션에서 거꾸로 만든 것이며 원본 SQL이 아니다.

STEP 7 재검증(2026-12-08, 17:35 UTC 지문): `remote` 비교가 "새 마이그레이션 1개(34번), 인덱스 300→301, 함수·인덱스 정의 해시 변경"을 보고했다. 34번 파일로 범위를 확인해(`private.guard_checkout_subscription()`·`private.guard_paid_subscription()` 본문, 인덱스 1개) 스냅샷을 새 지문으로 갱신했다. 표·뷰·정책·함수 이름·트리거·클라이언트 권한은 바뀌지 않았다.

## 3. 재검증 절차

### 3.1 오프라인 검증 (자격 증명 불필요, CI·로컬)

```powershell
node scripts/classtime-skills.cjs docs
```

확인하는 것:
- `docs/backend/` 문서 5개와 `supabase-snapshot.json`, `sql/schema-fingerprint.sql`이 있는지
- 각 문서 머리말에 조사일과 **스냅샷의 마지막 마이그레이션 버전**이 적혀 있는지(스냅샷만 고치고 문서를 잊으면 실패)
- `classtime-architecture/assets/survey.json`의 Supabase 기록이 스냅샷과 같은지
- Skills와 문서에서 `public.이름`·`private.이름()` 형태로 쓴 DB 객체가 스냅샷에 실제로 있는지(오타·삭제된 표 감지)
- 스냅샷의 모든 표가 `DATABASE_SCHEMA.md`에 나오는지(문서 누락 감지)
- 저장소에 `supabase/migrations/`가 생기면 파일 목록이 스냅샷 버전과 같은지

### 3.2 원격 검증 (읽기 전용 MCP 필요)

1. Supabase MCP가 `read_only=true`로 연결되었는지 본다(`node scripts/agent-env.cjs check`). 안 되어 있으면 사용자에게 `/mcp` 재인증을 요청한다.
2. `list_migrations`로 마지막 버전만 먼저 본다. 스냅샷의 `20261207162011`와 같으면 3으로, 다르면 새 마이그레이션이 있다는 뜻이다.
3. [sql/schema-fingerprint.sql](sql/schema-fingerprint.sql)을 MCP `execute_sql`로 실행한다(카탈로그 SELECT만). 결과 JSON(`fingerprint` 값)을 스크래치 파일로 저장한다. 저장소에 커밋하지 않는다.
4. 비교한다:
   ```powershell
   node scripts/classtime-skills.cjs remote --input <저장한 파일>
   ```
   새·삭제된 마이그레이션, 표, 뷰, 정책, 함수, 트리거, 클라이언트 권한, 열·제약·인덱스 해시 차이를 보여 준다. 차이가 없으면 문서가 최신이다.
5. 차이가 있으면 바뀐 영역만 다시 조사해 `docs/backend/*.md`, `supabase-snapshot.json`(새 지문으로 교체), `survey.json`, 관련 Skill의 "현재 상태"를 **한 변경으로** 고친다. 그 뒤 `node scripts/classtime-skills.cjs`를 실행한다.

`remote` 명령도 네트워크에 접속하지 않는다. MCP로 받은 JSON 파일만 읽는다.

### 3.3 변경 가능성이 큰 정보

| 정보 | 이유 | 다시 볼 곳 |
|---|---|---|
| 마이그레이션 목록·표·함수 | 다른 세션이 스키마 작업 중 | `list_migrations`, 지문 |
| RLS 정책·클라이언트 권한 | 지금은 서버 전용 설계. 클라이언트 기능이 생기면 바뀜 | `pg_policies`, `clientGrants` |
| 카탈로그 값(가격·한도) | 출시 전 조정 가능, 프로모션 비활성 | `plans`, `addons`, `subscription_policies` SELECT |
| 기능 플래그 | 모두 꺼짐 | `service_feature_flags` SELECT |
| 진단 결과 | 데이터·스키마에 따라 변함 | `get_advisors` |
| Auth 설정 | MCP로 읽을 수 없음 | Supabase 대시보드 |

## 4. 시드된 카탈로그 값

공개 카탈로그(사용자 데이터 아님). 2026-12-08 기준, 원화.

### 요금제 (`plans`)
| 코드 | 범위 | 월/연 | 교사 좌석 | 동시 게시 | 워크스페이스당 학생 | 저장 | 휴지통/백업 | 워크스페이스 이력 | 학생 코드 이력 | 추가 상품 |
|---|---|---|---|---|---|---|---|---|---|---|
| `free` | individual | 0 / 0 | 1 | 5 | 30 | 3 GB | 30 / 30일 | 없음 | 없음 | 불가 |
| `pro` | individual | 9,900 / 99,000 | 1 | 20 | 50 | 10 GB | 90 / 60일 | 90일 | 90일 | 가능 |
| `education` | organization | 69,000 / 690,000 | 10 | 무제한 | 무제한 | 50 GB | 90 / 90일 | 180일 | 365일 | 가능 |

워크스페이스 수·수업 수·문제 수·제출 보존은 세 요금제 모두 무제한(NULL). 지원 우선순위 0/1/2.

### 기능 (`features` 101개, `plan_features`)
범주: ai 12, analytics 8, authoring 15, classroom 9, cloud 12, collaboration 7, grades 8, grading 9, history 7, institution 10, institution_analytics 4. 켜진 기능: free 57, pro 83, education 101.

### 추가 상품 (`addons` 17개, 모두 active)
- 저장 공간: 5 GB(990) · 10 GB(1,900) · 25 GB(3,900) · 50 GB(6,900) · 100 GB(11,900) · 500 GB(49,900) — 월 가격, 연 가격은 10배
- 동시 게시 +5(1,900) · +10(3,500) — Pro만
- 워크스페이스당 학생 +10(1,900) · +30(4,900) · +50(6,900) — Pro만
- 교사 라이선스 +1(6,900) · +5(29,900) · +10(54,900) — Education만
- 휴지통 +90일(990), 워크스페이스 이력 +90일(1,900), 학생 코드 이력 +90일(2,900)
- Pro 12종, Education 12종(`plan_addons` 24행). Pro에는 100/500 GB와 교사 좌석이 없고, Education에는 게시·학생 추가가 없다.

### 구독 정책 (`subscription_policies`)
결제 유예 7일, 기관 유예 30일, Pro 체험 30일(결제 수단 불필요, 자동 갱신 없음, 추가 상품 불가), 출시 첫 결제 할인 30%, 베타 Pro 3개월.

### 프로모션·플래그·구성 요소
- `promotions`: `launch_first_payment`(first_payment, 30%, base_plan) **비활성**, 쿠폰 없음.
- `service_feature_flags` 5개 모두 꺼짐: `ai_support`, `automatic_storage_cleanup`, `email_dispatch`, `maintenance_mode`, `payment_checkout`.
- `service_components` 6개(api, auth, database, email, payment, storage) 모두 `unknown`.

## 5. 저장소에만 있는 마이그레이션 (원격 미적용)

Phase 3(이슈 #99, 2026-12-08)에서 추가했다. **원격에는 적용하지 않았다.** 적용 전까지 원격 사실(34개, [supabase-snapshot.json](supabase-snapshot.json))이 기준이고, CI `cloud-database-replay.yml`·`worker-db-integration.yml`의 일회용 스택에서만 검증한다.

| 순서 | 버전 | 이름 | 설계 ID | 내용 |
|---|---|---|---|---|
| 35 | 20261208120000 | classtime_view_privilege_cleanup | M-01 | 뷰·구체화 뷰에서 `service_role`의 TRUNCATE·MAINTAIN 회수(SELECT 등은 유지) |
| 36 | 20261208120100 | classtime_api_schema_foundation | M-03 | `api` 스키마, `service_role`만 USAGE, 새 함수·표의 기본 권한을 클라이언트에 닫음 |
| 37 | 20261208120200 | classtime_list_my_sessions | M-09 | `api.list_my_sessions(p_actor_id)` — 살아 있는 본인 세션의 id·생성 시각·user agent(512자), 최대 100개, `service_role` 전용 |
| 38 | 20261208120300 | classtime_composite_fk_indexes | M-11 | 복합 FK 인덱스 6개(인덱스 301→307) |
| 39 | 20261208130000 | classtime_storage_api_rpcs | M-08 | Phase 4A 저장소 예약·완료·조회·삭제·사용량 `api.*` RPC 및 인덱스 (`pending_migrations`, Phase 4D 적용 예정) |
| 40 | 20261208130100 | classtime_workspace_api_rpcs | Phase-4A | Phase 4A 워크스페이스·초안·복제·휴지통·버전 `api.*` RPC (`pending_migrations`, Phase 4D 적용 예정) |

네 파일은 `supabase/migration-manifest.json`의 `pending_migrations`에 바이트·MD5로 기록되어 있어 검토 후 바뀌면 `backend-env.cjs` 검사가 실패한다.

M-02(`profiles` 열 UPDATE)는 **유지**로 결정해 마이그레이션이 없다. 회귀: `supabase/tests/account_access_regression.sql`, `schema_contract.sql`.

원격 적용(사용자 승인 후 별도 작업):
1. 위 4개를 버전 순서대로 적용(`supabase db push` 또는 리뷰된 `apply_migration`). 기존 34개·복원 baseline은 건드리지 않는다.
2. 대시보드 API 설정의 노출 스키마에 `api`를 추가한다(없으면 `GET /v1/me/sessions`가 503).
3. 3.2의 `remote` 재검증으로 지문을 갱신하고, manifest 항목을 `pending_migrations`에서 `remote_migrations`로 옮기며, 이 절을 2장 표로 옮긴다.

## 6. Phase 6 마이그레이션 (2026-12-09 원격 dev 적용, 총 50개)

Phase 6A가 작성하고 Phase 6E가 검토해 `ubwtikzzocuusknonxwp`에 적용했다. 세 파일 모두 **함수만** 추가하며 표·열·RLS 정책은 바꾸지 않는다. 새 `api.*` 함수는 `service_role`만 실행할 수 있고(`authenticated` 실행 권한 없음 확인), 모두 `search_path = ''`다. 적용 방식: 각 파일과 `supabase_migrations.schema_migrations` 기록을 한 트랜잭션으로 묶어 `supabase db query --remote --yes -f`로 실행(사용자가 직접 실행). 기록은 [REMOTE_DEPLOYMENT_PHASE_6E.md](REMOTE_DEPLOYMENT_PHASE_6E.md).

| 순서 | 버전 | 이름 | 설계 ID | 내용 |
|---|---|---|---|---|
| 46 | 20261209120000 | classtime_storage_phase6_scope_rpcs | M-06A | 학생 초안·버전·제출·채점 객체 스코프 판정(`private.can_student_access_object_key`, `private.can_access_storage_scope`)과 저장소 RPC의 `(enrollment_id, problem_id)` 격리 |
| 47 | 20261209120100 | classtime_learning_submission_rpcs | M-06B | 학생 진도·초안 낙관적 갱신, 코드 이력, 정답 확인 기록(시도 한도), 제출·내 제출 조회 `api.*` 8개 |
| 48 | 20261209120200 | classtime_grading_gradebook_rpcs | M-06C | 교사 제출 목록·상세·매니페스트, 채점 실행·수동 성적·피드백·재제출 요청, 성적표, 수업 공지 `api.*` 12개 |
| 49 | 20261209130000 | classtime_phase6e_grading_fixes | M-06E | 원격 E2E에서 찾은 오류 수정: `api.record_manual_grade` 감사 메타데이터를 허용 키(`reason_code`)로 바꿈(모든 수동 성적이 500), `api.get_workspace_gradebook` 문제 통계의 중첩 집계(42803) 제거 |
| 50 | 20261209140000 | classtime_phase6e_submission_sort_badges | M-06F | 교사 제출 목록 정렬 복구(`student`·`problem`·`score_desc`·`score_asc`, 필터된 전체 목록을 정렬하고 정렬 키 커서로 페이지 연결), 목록 `is_late`·`feedback_count`, 상세 `dueAt`·`isLate`, 성적표 셀 `isLate`·`feedbackCount`(미채점 셀은 최신 제출 ID). 함수만 바꾸며 표·RLS는 그대로 |

적용 후 `remote` 재검증으로 [supabase-snapshot.json](supabase-snapshot.json) 지문을 교체했다(이전 지문은 Phase 5A의 표 추가 전 해시가 남아 있었다). 회귀 SQL: `supabase/tests/phase6_learning_grading_regression.sql`, `supabase/tests/learning_phase6_security_regression.sql`.
