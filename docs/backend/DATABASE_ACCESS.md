# ClassTime 2.0 DB 접근·권한 설계

> 상태: **설계 확정, Phase 3 접근 계층 구현**(`workers/api/src/db/`, 배포 전) (2026-12-08) · 결정 근거 [ADR-0005](adr/0005-database-access.md)
> 기준 DB: 원격 마이그레이션 34개(마지막 `20261207163617`), 표 78·뷰 17·정책 9·함수 85. 이 문서 작성 중 MCP 읽기 전용 SELECT로 재확인했다.
> **원격 DB는 바뀌지 않았다.** Phase 3에서 M-01·M-03·M-09·M-11 마이그레이션 파일을 저장소에 추가했지만 원격에는 적용하지 않았다(사용자 승인 필요, §6).
> 구현 위치: 등급 P·U `db/user-client.ts`, 등급 S·R `db/privileged.ts`(secret 키를 읽는 유일한 모듈), 오류 매핑 `db/errors.ts`, 요청 문맥 `db/context.ts`. 경계는 `workers/api/test/contract/db-boundary.test.ts`가 검사한다.

## 1. 현재 접근 권한 (확인된 사실)

| 역할 | 표 권한 | 비고 |
|---|---|---|
| `anon` | 카탈로그 6표 SELECT | `plans`, `features`, `plan_features`, `addons`, `plan_addons`, `subscription_policies` |
| `authenticated` | 카탈로그 6표 SELECT, `profiles`·`user_roles` SELECT(본인 + 살아 있는 세션), **`profiles` 열 UPDATE: `display_name`, `avatar_url`, `locale`** | 정책 `profiles_update_own`이 본인·살아 있는 세션만 허용 |
| `service_role` | 표 78 SELECT, INSERT 78, UPDATE 60, DELETE 35, 뷰 17 SELECT | 추가 전용 표는 UPDATE·DELETE 없음 |
| 클라이언트의 `public` 함수 EXECUTE | 없음 | 결제·체험·세션 RPC는 `service_role`만 |

### 1.1 STEP 9 관찰 재조사 결과

| 관찰 | 재조사 결과 (2026-12-08, `pg_class.relacl`·`pg_attribute.attacl`) | 판단 | 조치 |
|---|---|---|---|
| `profiles_update_own` 정책은 있는데 UPDATE 권한이 없다 | **사실과 다름.** 표 단위 UPDATE는 없지만 **열 단위 UPDATE가 `display_name`·`avatar_url`·`locale`에 있다**(`information_schema` 뷰는 조회 역할 때문에 빈 결과를 보여 오판한 것으로 보임). CHECK 제약: 이름 100자·제어 문자 금지, 아바타 `https://` 2048자, 로캘 BCP 47 형식 | 정책과 권한이 **일치**. 본인이 3개 열만 직접 수정 가능 | `DATABASE_SECURITY.md` 2장 정정(이번 변경). 앱은 이 경로 대신 Worker `PATCH /v1/me/profile`을 쓴다(검증·감사 일원화). 직접 수정 경로를 닫을지는 M-02에서 결정 |
| 뷰의 불필요한 TRUNCATE 권한 | `service_role`의 뷰 TRUNCATE는 **`billing_refund_review_queue` 하나**. 그 밖의 뷰 TRUNCATE·INSERT·UPDATE·DELETE·TRIGGER는 소유자 `postgres`의 기본 권한뿐. `service_role`은 모든 뷰에 MAINTAIN도 있음 | 뷰에는 TRUNCATE가 효과가 없어 실제 위험은 없음. 권한 정리 누락 | 마이그레이션 M-01(계획) |
| `avatar_url`을 클라이언트가 임의 URL로 바꿀 수 있음 | 열 권한 + `https://` CHECK | 외부 이미지 추적(IP 노출) 가능성. 데스크톱 렌더러는 네트워크가 막혀 있어 표시되지 않음 | 웹 페이지에서는 R2 로고·아바타만 쓰도록 M-02에서 검토 |

## 2. 접근 등급

| 등급 | 클라이언트 | 권한 | 쓰는 조건 |
|---|---|---|---|
| **P** 공개 | Worker가 공개 키로, 또는 캐시 | `anon` RLS | 카탈로그 |
| **U** 사용자 | 요청자 access token | `authenticated` RLS | 본인 프로필·역할 |
| **S** 서버(범위 제한) | secret 키, `workers/api/src/db/*` 저장소 함수만 | RLS 우회 → **함수가 `actorId` 범위 조건을 반드시 건다** | 업무 표 단건 조회·쓰기, 뷰 조회 |
| **R** 원자적 RPC | secret 키로 `api.*` 함수 호출 | 함수 안에서 `private.can_*` 판정, 단일 트랜잭션 | 여러 표를 함께 바꾸는 작업 |
| **A** Auth Admin | secret 키로 Auth Admin API | 계정 정지·삭제 | 관리자·탈퇴 처리만 |

**서버 키가 필요 없는 API**: health, version, client-compat(Phase 1의 `vars` 방식 — 유지보수 플래그를 읽기 시작하면 S), 카탈로그(plans·features·addons), `GET /v1/me`의 프로필·역할 부분, 프로필 수정(열 권한 경로를 쓸 경우).
**서버 키가 필요한 API**: 그 밖의 전부(권한 요약 `billing_entitlements`, 기관, 워크스페이스, 게시, 수강, 제출, 채점, 저장소, 결제, 메일, 운영). API별 등급은 [API_CONTRACT.md](API_CONTRACT.md) 목록의 "DB" 열.

### 2.1 secret 키 사용 규칙
1. Worker secret 이름 `SUPABASE_SECRET_KEY`(Supabase 새 API 키 `sb_secret_…`; 레거시 `service_role` JWT는 쓰지 않음). 생성·등록은 사용자 승인 후([AGENT_PERMISSIONS.md](../AGENT_PERMISSIONS.md)).
2. 클라이언트 생성은 `workers/api/src/db/privileged.ts` 한 곳. 라우트·서비스 코드는 이 클라이언트를 import하지 않고 저장소 함수만 부른다(ESLint `no-restricted-imports` 또는 테스트로 강제).
3. 저장소 함수 시그니처는 항상 `(ctx: { actorId, requestId }, …)`. 조회는 `actorId`로 범위를 거는 조건(`.eq('created_by', actorId)`, 수강·구성원 조인)을 포함한다.
4. 사용자 ID를 넣어야 하는 열(`created_by`, `student_id`, `issued_by`, `invited_by`, `recorded_by`, `requester_id` 등)은 `ctx.actorId`만 쓴다.
5. 가드 트리거 예외(영어 메시지)는 `errors.ts`의 매핑 표로 한국어 오류 코드로 바꾼다. 매핑에 없는 DB 예외는 500 `internal`(원문은 로그에도 해시·코드만).
6. 응답에 서버 전용 열을 넣지 않는다: `problem_private_materials.*`, `grading_test_results`의 hidden 상세, `join_codes.code_digest`, `organization_invitations.token_hash`, `promotions.coupon_digest`, 결제 제공자 참조.

## 3. 역할과 권한 모델

| 축 | 원천 | 판정 위치 |
|---|---|---|
| 전역 역할 student / teacher / admin | `public.user_roles` | Worker(요청 범위 캐시) + DB 트리거 |
| 기관 역할 owner / admin / teacher / student | `public.organization_members`(+ 교사는 `public.licenses` 활성 좌석) | Worker + `private.can_*` |
| 워크스페이스 편집·채점 | 소유자 / 기관 교사 + `workspace_shares`(clone/edit/grade) | `private.can_edit_workspace`, `private.can_grade_workspace` |
| 학생 수업 접근 | `enrollments.status = active` + `publication_status.is_live` + `enrollment_problem_visibility` | `private.learning_context_ok` |
| 구독·기능 | `public.billing_entitlements`(`access_state`, 한도, `can_write`) + `plan_features` | Worker 권한 서비스(§3.2) + DB 한도 트리거 |
| 서비스 관리자 | `private.is_service_admin` | 관리자 API |

### 3.1 데이터 격리
- **사용자별**: 학생 데이터(진행·시도·제출)는 `enrollments.student_id = actorId` 조인으로만 조회. 객체 키 접두사(`student-progress/{ws}/{enrollment}/…`)는 DB 트리거가 강제.
- **기관별**: 기관 데이터 조회는 `organization_members`에서 `actorId`의 활성 역할을 먼저 확인하고 그 `organization_id`로만 범위를 건다. 기관 ID를 바꿔 넣는 요청은 404(존재 여부를 숨김).
- **결제 계정별**: 저장 용량·한도는 `billing_account_id` 단위. 워크스페이스가 다른 결제 계정의 객체를 참조하지 못하게 `private.require_ready_object`가 막는다.

### 3.2 기능별 권한 판정 (entitlement)
- `GET /v1/me/entitlements`가 `billing_entitlements` + `plan_features`를 합쳐 `{ planCode, accessState, canWrite, limits, features: string[] }`를 돌려준다. 데스크톱은 이것을 **화면 표시용**으로만 쓰고, 실제 허용 여부는 각 API가 다시 판정한다.
- 기능 코드는 `public.features.code`(101개)를 그대로 쓴다. 새 기능 코드를 앱에서 만들지 않는다.
- **로컬 기능은 구독과 무관**하다(MIT 무료 배포). 구독은 온라인 기능(클라우드 저장 용량, 게시 수, 학생 수 등)에만 적용한다.

## 4. 트랜잭션과 동시성
| 상황 | 방법 |
|---|---|
| 여러 표를 함께 쓰기 | `api.*` RPC 하나(등급 R). PostgREST 요청 하나 = 트랜잭션 하나 |
| 초안 편집 충돌 | `workspaces.draft_revision` 비교 후 갱신(`If-Match` → RPC 인자 `p_expected_revision`). 불일치 409 `revision_conflict` |
| 수강 인원·좌석·저장 용량 경합 | 이미 DB에 있는 카운터 행 잠금(`billing_accounts.*_revision`, `publications.enrollment_revision`)과 트리거 |
| 결제 중복 | `payments.idempotency_key`, `billing_invoices(billing_account_id, request_id)` UNIQUE, `payment_webhook_events(provider, event_id)` PK |
| 같은 요청 재전송 | `request_id` UNIQUE 열(`submissions`, `problem_attempts`, `storage_objects`, `email_deliveries`, `support_tickets` …)에 `Idempotency-Key`를 그대로 저장 → 중복이면 기존 결과 반환 |

## 5. 감사 로그
- `public.audit_logs`(전역)와 `public.organization_audit_logs`(기관)는 추가 전용. Worker가 다음에 기록한다: 역할 부여·회수, 관리자 조치, 기관 구성원 변경, 게시·게시 중지, 입장 코드 발급·폐기, 성적 수동 변경, 결제 상태 변경, 개인정보 요청 처리, 계정 정지.
- `details`에는 구조화된 코드·ID만(`private.guard_audit_metadata` 검사). 이름·이메일·코드 본문·토큰 금지.
- 모든 기록에 `request_id`를 넣어 Worker 로그와 연결한다.

## 6. 계획된 마이그레이션 (적용하지 않음)

Phase 3 상태(2026-12-08): **M-01·M-03·M-09·M-11 파일 작성, 원격 미적용.** M-02는 **열 UPDATE 유지**로 결정(마이그레이션 없음 — Worker도 같은 RLS·열 권한 경로(등급 U)로 고치므로 쓰기 경로가 하나다. 회귀: `supabase/tests/account_access_regression.sql`).

| ID | 파일 |
|---|---|
| M-01 | `20261208120000_classtime_view_privilege_cleanup.sql` |
| M-03 | `20261208120100_classtime_api_schema_foundation.sql` (PostgREST `api` 노출은 대시보드 설정 — 승인 필요) |
| M-09 | `20261208120200_classtime_list_my_sessions.sql` |
| M-11 | `20261208120300_classtime_composite_fk_indexes.sql` |


| ID | 내용 | 이유 | Phase |
|---|---|---|---|
| M-01 | `revoke truncate on public.billing_refund_review_queue from service_role;` 및 모든 뷰에서 `service_role`의 MAINTAIN 회수 검토 | 권한 정리(§1.1) | 3 |
| M-02 | `profiles` 열 UPDATE를 유지할지 결정. 유지하면 회귀 테스트(본인만, 3개 열만, 다른 사용자 0행), 회수하면 `revoke update (display_name, avatar_url, locale) on public.profiles from authenticated` | 쓰기 경로 일원화 여부 | 3 |
| M-03 | `create schema api;` + 기본 권한: `api` 함수는 `service_role`만 EXECUTE, `anon`/`authenticated` 회수, PostgREST 노출 스키마에 `api` 추가(대시보드 설정 — 승인 필요) | 등급 R 기반 | 3 |
| M-04 | `api.join_publication(p_actor_id, p_code_digest, p_request_id)` | 코드 확인·인원·승인 대기를 한 트랜잭션 | 5 |
| M-05 | `api.create_publication_snapshot(p_actor_id, p_workspace_id, p_expected_revision, …)` / `api.seal_snapshot` / `api.set_publication_state` | 게시 원자성 | 5 |
| M-06 | `api.submit(p_actor_id, p_enrollment_id, p_problem_id, p_request_id, p_manifest_key, p_sha256, p_size)` | 제출·횟수·마감 검사 | 6 |
| M-07 | `api.accept_invitation(p_actor_id, p_token_hash)` | 초대 수락 + 구성원 + 이메일 삭제 | 4B |
| M-08 | `api.reserve_storage_object(…)` / `api.complete_storage_object(…)` | 예약·완료·조회·삭제·사용량 (`20261208130000_classtime_storage_api_rpcs.sql`, 저장소만) | 4A |
| Phase 4A | `api.create_workspace` 외 11개 (`20261208130100_classtime_workspace_api_rpcs.sql`, 저장소만) | 워크스페이스·초안·복제·휴지통·버전 | 4A |
| 영구 삭제·언어 | `api.purge_workspace`(security definer, 소유자·휴지통 조건을 함수가 검사), `api.list_workspace_languages`, `api.list_enrollment_languages` (`20261215090002`·`20261215090003`, 원격 미적용) | service_role만 실행. 제출·성적 표의 DELETE 권한은 service_role에 주지 않음. 봉인된 게시본과 보존 기한 내 이력의 삭제 금지 트리거는 이 함수만 쓸 수 있는 `workspace_trash.purged_at` 표시가 있는 워크스페이스에서만 예외를 둠 |
| M-09 | `api.list_my_sessions(p_actor_id)` — `auth.sessions`에서 본인 세션의 생성 시각·user agent만 | 기기 관리 | 3 |
| M-10 | `api.lease_email_deliveries(p_limit)` / `api.lease_automation(…)` | Cron 임대 | 7 |
| M-11 | 성능 INFO의 복합 FK 인덱스 6건 처리 | 데이터가 쌓이기 전 | 3 |

규칙: 새 파일만 추가(`supabase/migrations/<timestamp>_classtime_*.sql`), `supabase/tests/`에 회귀 SQL 추가, CI `Cloud database replay`가 일회용 스택에서 검증. 원격 적용은 사용자 승인 후 별도 작업.

## 7. 권한 상승 방지 점검표 (모든 API PR)
- [ ] 사용자 ID·역할·결제 계정·기관 ID를 요청 값에서 권한 근거로 쓰지 않았다.
- [ ] secret 키 클라이언트를 저장소 계층 밖에서 쓰지 않았다.
- [ ] 다른 사용자·다른 기관으로 호출하면 404/403, 0행인 테스트가 있다.
- [ ] 응답에 서버 전용 열이 없다(§2.1-6).
- [ ] 역할·권한을 바꾸는 작업은 감사 로그를 남긴다.
- [ ] 관리자 API는 `admin` 역할 + 살아 있는 세션 + (결정 시) MFA `aal2`를 요구한다.

## 8. 데이터 삭제·보존
| 데이터 | 기본 | 근거 |
|---|---|---|
| 계정 | 탈퇴 요청 → `privacy_requests` 워크플로 → 보존 의무가 없는 데이터 삭제, 성적·결제 기록은 법정·기관 보존 기간 후 | 보존 기간은 **사용자 결정(법률 검토)** |
| 워크스페이스 | 휴지통(`workspace_trash`, 요금제 `trash_retention_days`) 동안 복구 가능. 이후에도 자동으로 지우지 않으며 소유자가 `api.purge_workspace`로 영구 삭제 | DB 트리거 |
| 학생 제출·성적 | 요금제 `submission_retention_days`(NULL = 무제한) | 카탈로그 |
| 저장 객체 | `delete_pending` → 참조 없음 확인 → R2 삭제 → `deleted` | [STORAGE_ARCHITECTURE.md](STORAGE_ARCHITECTURE.md) |
| 감사 로그 | 추가 전용, 보존 기간 **미정** | 사용자 결정 |
| 메일 기록 | 수신자 ID·템플릿·상태만 | 표 주석 |

`privacy_requests` 상태 변경만으로 실제 삭제·내보내기가 일어나지 않는다(표 주석). 실제 처리 작업은 Phase 9에서 관리자 확인과 함께 구현한다.
