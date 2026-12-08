# ClassTime 2.0 Phase 6 데이터베이스 및 저장소 변경 계획

> 상태: **설계 확정** (2026-12-09) · 기준: 적용 완료 마이그레이션 45개(`supabase/migration-manifest.json`, 최신 `20261209100300`)
> 관련 문서: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) · [STORAGE_ARCHITECTURE.md](STORAGE_ARCHITECTURE.md) · [../cloud-database/BILLING_POLICY.md](../cloud-database/BILLING_POLICY.md)

---

## 1. 기존 45개 마이그레이션 스키마 재사용 분석

기존 45개 마이그레이션에 Phase 6 도메인 테이블·제약·트리거·인덱스·뷰가 **이미 구축**되어 있다. **신규 도메인 테이블을 추가하지 않고 기존 스키마를 100% 재사용**한다.

### 1.1 재사용 테이블·뷰 목록 (실제 스키마 명칭 기준)
| 구분 | 객체명 | 핵심 역할 및 기존 보호 장치 |
|---|---|---|
| **학습 진도** | `public.student_progress` | PK `(enrollment_id, problem_id)`, `snapshot_id` FK, `draft_revision` (`old+1` 낙관적 동시성), `active_seconds` 단조 증가, `draft_object_key`/`sha256`/`size_bytes`, `private.learning_context_ok` + `guard_student_draft_scope` + `storage_ref_student_draft` |
| **정답 확인 시도** | `public.problem_attempts` | `UNIQUE (enrollment_id, request_id)` 멱등키, **append-only** (`UPDATE`/`DELETE` 회수), `guard_problem_attempt` + `guard_counted_attempt` (횟수 제한·연습 모드 강제) |
| **제출** | `public.submissions` | `UNIQUE (enrollment_id, request_id)` 멱등키, `submission_order` identity, **append-only**, `manifest_object_key` (`submissions/{ws}/{en}/{pr}/{sub}/`), `guard_submission`(서버 `now()` 마감·재제출 요청 예외), `complete_resubmission` |
| **제출 다중 파일** | `public.storage_object_dependencies` | `submission_files` 별도 테이블 대신 매니페스트 객체 + 자식 R2 객체 의존성으로 관리 (`z_guard_manifest_scope`로 참조 후 불변) |
| **채점 실행** | `public.grading_runs` | `request_id` UNIQUE 멱등키, **append-only**, `source IN ('teacher_local','trusted_server')`, `guard_grading_run` (`can_grade_workspace` + `max_points` 상한) |
| **테스트 결과** | `public.grading_test_results` | PK `(grading_run_id, test_ref)`, **append-only**, `visibility IN ('public','hidden')` |
| **공식 성적** | `public.grades` | **append-only**, `source IN ('manual','verified_run')`, `guard_grade` (`verified_run` 시 `grading_runs` 점수와 일치 강제) |
| **피드백·재제출·이력** | `public.student_feedback`, `public.resubmission_requests`, `public.student_code_versions` | 피드백(append-only, 파일/줄 단위), 재제출 요청(`one_open_resubmission_per_submission` partial unique), 코드 이력(`student_history_days` 보존) |
| **기타 수업** | `public.problem_deadlines`, `public.student_presence`, `public.classroom_announcements` | 마감 시각, 실시간 학습 위치, 수업 공지 |
| **요약 뷰** | `public.current_official_grades`, `public.student_problem_summary`, `public.student_grade_summary` | `security_invoker=true`, 최신 채점된 제출 기준 공식 성적·학습/제출 요약·총점 집계 |

### 1.2 게시 스냅샷 버전 및 문제 버전 추적 구조
- `public.publication_snapshots(id, version_number, source_draft_revision, sealed_at)`와 `public.publication_snapshot_problems(snapshot_id, problem_id, grading_version, max_points, attempt_limit, exhaustion_action)`가 스냅샷·문제 버전을 고정한다.
- `student_progress`, `problem_attempts`, `submissions`, `student_code_versions`는 모두 `snapshot_id`와 `(snapshot_id, problem_id)` 복합 FK를 가진다.
- `grading_runs` 및 `grades`는 `submission_id -> submissions.snapshot_id`를 통해 **제출 당시의 스냅샷·`grading_version`·`max_points`**를 추적한다. `student_problem_summary` 뷰는 현재 게시 버전(`snapshot_id`, `current_max_points`)과 채점된 제출의 버전(`graded_snapshot_id`, `official_max_points`)을 구분해 제공한다.

---

## 2. 신규 마이그레이션 계획 (Phase 6A 전담, 원격 미적용)

기존 45개 마이그레이션에는 테이블·트리거·뷰만 있고 **Phase 6용 `api.*` RPC와 학생용 Storage 접근 권한이 없다.** Phase 6A에서 다음 3개 마이그레이션을 `supabase/migrations/`에 새 파일로 추가한다(모두 `SECURITY DEFINER`, `SET search_path = ''`, `service_role` 전용 `EXECUTE`).

### 2.1 M-06A: Storage 학생·채점자 스코프 확장 (`classtime_storage_phase6_scope_rpcs.sql`)
1. **`private.can_access_storage_scope` 및 `api.reserve_storage_object` / `api.complete_storage_object` 확장**:
   - 기존 `20261208130000` 구현이 `user_roles.role = 'teacher'`만 허용하던 제한을 풀어, **학생(`student_draft`, `student_version`, `submission`)**과 **채점자(`grading`)**를 지원한다.
   - 학생 업로드 시 `enrollments -> workspaces.billing_account_id`를 조회해 워크스페이스 소유자의 저장 용량을 차감하고, `private.learning_context_ok` 및 경로 접두사(`student-progress/{ws}/{en}/{pr}/...`, `submissions/{ws}/{en}/{pr}/{sub}/...`)를 검증한다.
   - **보안 필수 수정(중복 생략 격리)**: `api.reserve_storage_object`의 SHA-256 중복 생략(`already_stored`)은 `student_draft`·`student_version`의 경우 **반드시 동일 `(enrollment_id, problem_id)` 경로 접두사 내 객체로만 제한**하고, `submission` 매니페스트는 `submission_id`가 고유하므로 중복 생략을 비활성화한다. (타 학생 객체 키가 반환되어 `guard_student_file_scope`에 걸리거나 교차 노출되는 위험 차단)
2. **`api.get_storage_object_for_actor` 확장**:
   - 학생: 본인이 업로드한 `student_draft`, `student_version`, `submission` 객체 읽기 허용 (`private_material`, `test`, `publication_private`, `grading`은 계속 거부).
   - 채점자(`private.can_grade_workspace`): 해당 워크스페이스의 `student_draft`, `student_version`, `submission`, `grading` 읽기 및 `grading` 쓰기 허용.
3. **매니페스트 의존성 등록 (`api.register_storage_dependencies` 또는 `upsert`/`submit` 트랜잭션 내장)**:
   - `z_guard_manifest_scope` 트리거가 부모 객체가 `storage_live_references`에 참조된 뒤 자식 의존성 추가를 금지하므로, `student_progress` 갱신 또는 `submissions` 삽입 **직전 동일 트랜잭션**에서 `public.storage_object_dependencies`를 원자적으로 삽입한다.

### 2.2 M-06B: 학생 온라인 학습·시도·제출 RPC (`classtime_learning_submission_rpcs.sql`)
- `api.list_enrollment_progress(p_actor_id, p_enrollment_id)`: 수강 내 전체 문제 `student_progress` + `draft_revision` + `draft_object_id`(UUID) + 시도 횟수 요약 반환.
- `api.get_student_progress(p_actor_id, p_enrollment_id, p_problem_id)`: 단일 문제 진도·최신 초안 포인터 반환.
- `api.upsert_student_progress(p_actor_id, p_enrollment_id, p_problem_id, p_snapshot_id, p_expected_revision, p_state, p_active_seconds, p_draft_object_request_id, p_record_version)`:
  - 행이 없으면 생성, 있으면 `snapshot_id` 갱신 및 `p_expected_revision` 대조(불일치 시 409 충돌).
  - `draft_object_request_id`가 있으면 `storage_object_dependencies` 등록 후 `draft_object_key` 갱신.
  - 워크스페이스 플랜에 `student_history_days > 0`이 설정되어 있고 `p_record_version = true`이면 `student_code_versions`에 보존 기한(`now() + make_interval(days => student_history_days)`)과 함께 기록.
- `api.record_problem_attempt(p_actor_id, p_enrollment_id, p_problem_id, p_snapshot_id, p_request_id, p_outcome, p_practice, p_reported_score, p_duration_ms)`:
  - `student_progress`가 아직 없거나 이전 `snapshot_id`면 먼저 초기화/갱신한 뒤 `(enrollment_id, request_id)` 멱등 삽입 수행. 잔여 횟수·소진 상태 반환.
- `api.submit(p_actor_id, p_enrollment_id, p_problem_id, p_snapshot_id, p_request_id, p_manifest_request_id, p_child_request_ids)`:
  - `(enrollment_id, request_id)` 멱등 검사 후, `student_progress` 보장 → `storage_object_dependencies` 등록 → `submissions` 삽입(마감·재제출 요청·가시성 트리거 자동 검증).
- `api.list_my_submissions(p_actor_id, p_enrollment_id, p_problem_id, p_limit, p_cursor)` 및 `api.get_my_submission(p_actor_id, p_enrollment_id, p_submission_id)`:
  - 공식 성적(`current_official_grades`), `visibility = 'public'`인 `grading_test_results`만 필터링(hidden 제외), `student_feedback`, 열린 `resubmission_requests`, 본인 제출 매니페스트 `objectId` 반환.
- `api.list_student_code_versions(p_actor_id, p_enrollment_id, p_problem_id, p_limit, p_cursor)`:
  - `history.student_history` 플랜 권한 확인 후 이력 반환.

### 2.3 M-06C: 교사 제출 관리·채점·성적표·공지 RPC (`classtime_grading_gradebook_rpcs.sql`)
- `api.list_workspace_submissions(p_actor_id, p_workspace_id, p_problem_id, p_enrollment_id, p_status, p_search, p_sort, p_limit, p_cursor)`: 상태(`unsubmitted`, `submitted`, `pending_grading`, `graded`), 검색, 정렬 지원.
- `api.get_workspace_submission_detail(p_actor_id, p_workspace_id, p_submission_id)`: 매니페스트 `objectId`, 스냅샷/문제 버전, `grading_runs`, 전체 `grading_test_results`(hidden 포함), `grades` 이력, 피드백, 재제출 요청.
- `api.record_grading_run(p_actor_id, p_workspace_id, p_submission_id, p_request_id, p_outcome, p_score, p_passed, p_engine_version, p_details_request_id, p_tests_json, p_record_official_grade)`:
  - `grading_runs` + `grading_test_results` 벌크 삽입 + `p_record_official_grade = true`이고 `outcome = 'completed'`일 때 `grades(source='verified_run')`까지 **단일 트랜잭션**으로 기록.
- `api.record_manual_grade(p_actor_id, p_workspace_id, p_submission_id, p_score, p_passed, p_reason)`: `grades(source='manual')` + `audit_logs` 기록.
- `api.create_student_feedback`, `api.create_resubmission_request`, `api.close_resubmission_request`.
- `api.get_workspace_gradebook(p_actor_id, p_workspace_id)`: `student_grade_summary`, `student_problem_summary`, `current_official_grades` 및 문제별 정확도/풀이 시간 통계(`analytics.problem_accuracy`, `analytics.student_solve_time`) 반환.
- `api.list_announcements`, `api.create_announcement`, `api.withdraw_announcement` (Phase 5에서 이관).

---

## 3. R2 키 접두사 정렬 (`grading_runs.details_object_key`)

- **발견된 불일치**: DB `CHECK` 제약(`20261207150434` 100행)은 `grading/{submission_id}/{grading_run_id}/private/...`를 강제하나, `STORAGE_ARCHITECTURE.md`는 `grading/{ws}/{sub}/{oid}`로 기술되어 있다.
- **조치 계획**: Phase 6A에서 기존 DB `CHECK` 제약(채점 실행 단위로 더 엄격히 분리됨)을 기준으로 `workers/api/src/storage/keys.ts`와 `docs/backend/STORAGE_ARCHITECTURE.md`를 `grading/{submissionId}/{gradingRunId}/private/{oid}`로 정렬한다.

---

## 4. 구독제(Free / Pro / Education) 권한·한도 매트릭스

기존 `plans` 및 `plan_features` 정책을 변경 없이 그대로 적용한다.

| 항목 | Free | Pro | Education | Phase 6 적용 위치 |
|---|---|---|---|---|
| **저장 용량 (`storage_bytes`)** | 3 GB | 10 GB | 50 GB | 워크스페이스 소유자 `billing_account_id` 기준 학생 초안/제출 포함 차감 |
| **학생 인원 (`max_students_per_workspace`)** | 30명 | 50명 | 무제한 | Phase 5 수강 승인 시 강제됨 (유지) |
| **제출 보존 (`submission_retention_days`)** | 무기한(`NULL`) | 무기한(`NULL`) | 무기한(`NULL`) | 모든 플랜 제출본 영구 보존 |
| **코드 이력 (`student_history_days` / `history.student_history`)** | **0일 (미지원)** | **90일** | **365일** | Free는 최신 `student_progress.draft_object_key`만 유지, Pro+는 `student_code_versions` 기록 |
| **온라인 제출·성적표·일괄 재채점·피드백·재제출·공지** | **허용** | **허용** | **허용** | `grades.*`, `classroom.*`, `cloud.autosave`, `cloud.device_sync` 모두 Free 포함 |
| **비공개 테스트·DB 채점 (`grading.hidden_tests`, `grading.database_tests`)** | 미지원 | 허용 | 허용 | 게시/채점 권한 검증 유지 |
| **기본 통계 (`analytics.problem_accuracy`, `analytics.student_solve_time`)** | **허용** | **허용** | **허용** | 성적표 요약 API 기본 포함 |
| **고급 통계 (`analytics.student_attempts`, `weakness`, `achievement`)** | 미지원 | 허용 | 허용 | 플랜 게이트 적용 |
| **공동 채점 (`collaboration.shared_grading`)** | 미지원 | 미지원 | 허용 | 기관 워크스페이스 `workspace_shares.permission = 'grade'` 연동 |

---

## 5. Supabase 및 R2 운영 비용 최적화 방안

1. **파일 단위 SHA-256 해시 중복 생략**: 다중 파일 프로젝트에서 학생이 1개 파일만 수정하면, 변경된 파일 1개와 소형 `student_draft` JSON 매니페스트만 R2에 업로드한다(미변경 파일은 동일 `(enrollment_id, problem_id)` 스코프 내 `alreadyStored: true`로 재사용).
2. **제출 시 `student_draft` 파일 객체 재참조**: DB 트리거 `z_guard_manifest_scope`가 `submission` 매니페스트의 자식으로 동일 `(ws, en, pr)`의 `student_draft` 객체를 허용한다. 따라서 학생이 "제출"을 누를 때 **소스 파일을 다시 업로드할 필요 없이** 수 KB 크기의 `submission` 매니페스트 1개만 업로드해 R2 PUT 횟수와 용량을 절감한다.
3. **자동 저장 디바운스·조건부 플러시**:
   - 타이핑 유휴 15~30초 디바운스 + 동일 문제 최소 60초 간격 제한 + 로컬 SHA-256 비교로 변경 없으면 업로드 생략.
   - 문제 전환, 정답 확인, 제출, 앱 종료 시에만 즉시 플러시.
4. **교사 일괄 재채점 배치 API**: `POST /v1/workspaces/{wsId}/grading-runs:batch` (최대 25건/요청) + `recordAsOfficialGrade: true` 결합으로 30명×5문제(150건) 재채점 시 쓰기 요청을 300회에서 **6회**로 줄여 Worker `RATE_LIMIT_USER`(120 req/60s)와 Supabase 왕복을 대폭 절감한다.
5. **단일 트랜잭션 RPC**: 제출·채점 기록·진도 보고 모두 1~2회 DB 왕복 내에서 완료해 `COST_AND_OPERATIONS.md`의 3회 이하 기준을 준수한다.
