---
name: classtime-database
description: ClassTime 데이터베이스 작업 규칙. 로컬 SQLite(.classworkspace, user_version 4)의 실제 스키마와 마이그레이션 방식, 그리고 Supabase Postgres(프로젝트 ubwtikzzocuusknonxwp, 2026-12-08 확인 — 마이그레이션 34개(저장소 원본과 일치), public 표 78개·뷰 17개, 서버 전용 쓰기 설계, 앱 연동 없음)의 구조·관계·RLS·함수·재검증 절차를 다룬다. 테이블·컬럼·관계·제약 조건을 추가하거나 바꿀 때, Supabase 스키마를 확인하거나 쓸 때, 데이터 무결성 문제를 볼 때 사용한다. Use for ClassTime schema, migrations, RLS, triggers, SQLite workspace DB, Supabase schema drift.
metadata:
  owner: classtime
  surveyed: "2026-12-08"
  supabase-migration: "20261209140000"
  status: "local SQLite v5 implemented; Supabase 50 migrations applied to dev (Phase 6 M-06A/B/C/E/F, 20261209120000~140000); schema fingerprint refreshed 2026-12-09"
---

# ClassTime 데이터베이스

## 언제 사용하나

- 테이블·열·인덱스·제약 조건·RLS 정책·트리거를 만들거나 바꿀 때
- `.classworkspace` SQLite 버전을 올릴 때
- Supabase 표·함수를 코드(Worker, 데스크톱 주 프로세스)에서 쓰려 할 때
- 다른 Skill이 "스키마 확인 필요"라고 할 때, 문서와 실제 DB가 어긋났는지 볼 때

## 현재 상태 (2026-12-08 조사)

상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**

- **STEP 10 재확인(2026-12-08):** `profiles`는 `authenticated`에 열 단위 UPDATE(`display_name`·`avatar_url`·`locale`)가 있어 `profiles_update_own` 정책과 일치한다. 뷰 TRUNCATE는 `service_role`의 `billing_refund_review_queue` 하나. 계획된 마이그레이션 M-01~M-11과 API별 접근 등급: [docs/backend/DATABASE_ACCESS.md](../../../docs/backend/DATABASE_ACCESS.md).
| 저장소 | 상태 |
|---|---|
| `.classworkspace` SQLite | **[구현]** `user_version = 5`, 표 10개(`cloud_link` 추가, 기존 표 유지). [references/local-sqlite.md](references/local-sqlite.md) |
| Supabase Postgres | **[DB만]** 원격 마이그레이션 34개(마지막 `20261207163617`), `public` 표 78·뷰 17·함수 85·트리거 111. 모든 표 RLS 켜짐, 사용자 행 0. 앱·Worker에 연결 코드 없음 |
| 저장소의 Supabase 마이그레이션 파일 | **[구현]** `supabase/migrations/`에 원격 34개 원본(바이트·MD5 일치, `supabase/migration-manifest.json`) + 원격 이력에 없는 복원 baseline `20261207144638` 1개. `supabase/config.toml`은 없다(CI가 `supabase init`으로 만듦) |
| Supabase CLI | **[구현]** `supabase@3.5.0` 개발 의존성(v3: 기본 대상이 로컬, 원격은 `--remote`, 원격 변경은 확인/`--yes` 필요). 로그인은 사용자가 한다. 로컬 스택은 Docker가 필요하며 이 PC에는 아직 없다 |

- 구조·관계·보안·함수·마이그레이션 문서: `docs/backend/DATABASE_SCHEMA.md`, `docs/backend/DATABASE_RELATIONSHIPS.md`, `docs/backend/DATABASE_SECURITY.md`, `docs/backend/DATABASE_FUNCTIONS.md`, `docs/backend/DATABASE_MIGRATIONS.md`
- 접근 모델: `anon`/`authenticated`는 카탈로그와 자기 `public.profiles`·`public.user_roles` 읽기만. 업무 표 쓰기는 `service_role`(신뢰된 백엔드)만. 업무 API는 아직 없다(`classtime-backend`).
- **[원격 dev 적용] Phase 6 마이그레이션 5개 (Phase 6A~6D, 6E 통합 2026-12-09):** `20261209120000_classtime_storage_phase6_scope_rpcs`(M-06A), `…120100_classtime_learning_submission_rpcs`(M-06B, `api.*` 8개), `…120200_classtime_grading_gradebook_rpcs`(M-06C, `api.*` 12개), `…130000_classtime_phase6e_grading_fixes`(M-06E: 수동 성적 감사 메타데이터 키, 성적표 중첩 집계), `…140000_classtime_phase6e_submission_sort_badges`(M-06F: 교사 제출 목록 전체 기준 6가지 정렬·정렬 키 커서, 지각·피드백 표시). 함수만 바꾸고 표·RLS는 그대로이며 실행 권한은 `service_role`뿐이다. 원격 dev(`ubwtikzzocuusknonxwp`) 50개, manifest `remote_migrations` 50개, 지문 재검증 완료([docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md](../../../docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md)). 회귀 SQL: `supabase/tests/phase6_learning_grading_regression.sql`, `supabase/tests/learning_phase6_security_regression.sql`.
- **다른 세션이 스키마를 만드는 중이다.** 쓰기 전에 [references/supabase-verification.md](references/supabase-verification.md)로 재검증한다.
- **[저장소만] Phase 3 마이그레이션 4개(원격 미적용, 2026-12-08):** `20261208120000_classtime_view_privilege_cleanup`(M-01 뷰 TRUNCATE·MAINTAIN 회수), `…120100_classtime_api_schema_foundation`(M-03 `api` 스키마, `service_role`만), `…120200_classtime_list_my_sessions`(M-09), `…120300_classtime_composite_fk_indexes`(M-11, 인덱스 301→307). M-02는 `profiles` 열 UPDATE 유지 결정. 회귀 `supabase/tests/account_access_regression.sql`. 원격 사실(`supabase-snapshot.json`)은 적용 전까지 34개 그대로다. `docs/backend/DATABASE_MIGRATIONS.md` 5장

## 관련 시스템

- 로컬: `core/workspace-database.cjs`, `core/workspace-store.cjs`, `core/workspace-integrity.cjs`, `core/gradebook.cjs`
- 원격: Supabase 프로젝트 `ubwtikzzocuusknonxwp` (`.mcp.json`, 읽기 전용), Worker 바인딩 `SUPABASE_URL`·`SUPABASE_PUBLISHABLE_KEY` (`classtime-backend`)
- 기록·검사: `docs/backend/supabase-snapshot.json`, `docs/backend/sql/schema-fingerprint.sql`, `scripts/classtime-skills.cjs` (`docs`, `remote`)

## 작업 절차

1. 대상이 로컬 SQLite인지 Supabase인지 정한다. 둘은 독립된 스키마다(대응 관계는 `docs/backend/DATABASE_SCHEMA.md` 6장).
2. Supabase라면 `node scripts/classtime-skills.cjs docs`로 문서 일관성을 보고, [supabase-verification.md](references/supabase-verification.md)대로 MCP 지문을 받아 `remote --input`으로 원격과 비교한다.
3. 쓰려는 표·열·함수가 문서에 있는지 확인한다. 서버 전용 표에 클라이언트 접근을 추가하려면 정책·권한 설계부터(`classtime-security`).
4. 스키마 변경은 공식 `supabase-postgres-best-practices`와 [migration-rules.md](references/migration-rules.md)로 마이그레이션 파일을 쓴다. 새 파일은 `npx.cmd supabase migration new <이름>`으로 만들고, 먼저 `node scripts/backend-env.cjs migrations --remote`로 원격에만 있는 버전이 없는지 확인한다(있으면 그 파일부터 보관).
5. 새 표에는 같은 파일에서 RLS·권한·가드 트리거를 둔다. 기존 패턴(복합 FK, `ON DELETE RESTRICT`, `search_path=""`, `private` 함수는 `service_role`만)을 따른다.
6. 원격 적용은 `classtime-deployment` 절차와 사용자 승인으로만. 적용 후 지문·문서·`survey.json`을 한 변경으로 갱신한다.

## 개발 규칙

- 데이터 무결성은 DB 제약(PK, FK, `CHECK`, `NOT NULL`, 유일 인덱스)과 가드 트리거로 먼저 지킨다. 앱 코드 검사는 보조다.
- 로컬 SQLite: `STRICT` 표, 단일 트랜잭션 마이그레이션, 이전 DB 읽기 전용.
- Supabase: 마이그레이션 파일로만 변경, 새 표는 RLS 켜짐(이벤트 트리거 `ensure_rls`가 강제), 사람 참조는 `public.profiles(id)`, 파일 참조는 `public.storage_objects(object_key)`.
- 클라우드 스키마가 있어도 `.classworkspace` 파일 형식은 그대로 동작해야 한다(오프라인 우선). `legacy_id` 열은 로컬 ID 매핑용이며 동기화 코드는 아직 없다.
- 문서에서 DB 객체를 가리킬 때는 `public.표`·`private.함수()`로 쓴다. 검사 스크립트가 이 형태를 스냅샷과 대조한다.

## 금지 사항

- 원격 Supabase에 DDL/DML 실행(MCP `apply_migration`, `execute_sql`의 쓰기, 대시보드 SQL)
- 재검증 없이 이 Skill이나 `docs/backend`의 표·열 이름을 근거로 코드를 쓰기(다른 세션이 바꾸는 중)
- "DB에 표가 있다"를 "기능이 구현되었다"로 기록하기
- 이미 적용된 마이그레이션 수정, 정책 없는 클라이언트 접근 권한 추가, `service_role`을 데스크톱 앱에 넣기
- 실제 사용자 행 조회(스키마 조사는 카탈로그만, 공개 카탈로그 표는 예외)

## 검증 절차

- 로컬 SQLite: `node --test tests/workspace-store.test.cjs tests/workspace-database.test.cjs tests/gradebook.test.cjs`
- 문서·스냅샷 일관성(오프라인): `node scripts/classtime-skills.cjs docs`
- 원격 비교(MCP 지문 필요): `node scripts/classtime-skills.cjs remote --input <파일>`
- 마이그레이션 원본·이력: `node scripts/backend-env.cjs migrations`(오프라인), 로그인 후 `npm.cmd run backend:migrations`(`supabase migration list --remote`, 읽기 전용)
- 새 DB 재구축: CI `cloud-database-replay.yml`, 또는 Docker가 있는 PC에서 `npx.cmd supabase start` 후 `npx.cmd supabase db reset`(v3는 인자 없이 로컬만 대상) — 원격에는 절대 `--remote`로 reset하지 않는다
- 타입 생성: `npx.cmd supabase gen types --remote --schema public`(로그인 필요) 또는 MCP `generate_typescript_types`
- RLS: `classtime-testing`의 정책 테스트(다른 사용자 행 0)

## 관련 Skills와 문서

- 공식: `supabase`, `supabase-postgres-best-practices`
- ClassTime: `classtime-security`(RLS·권한), `classtime-deployment`(적용·롤백), `classtime-testing`, `classtime-license`·`classtime-education`·`classtime-workspace`·`classtime-grading`·`classtime-storage`(영역별 표)
- 문서: `docs/backend/DATABASE_SCHEMA.md`, `docs/FILE_FORMAT.md`

## 참조 파일

- `references/local-sqlite.md`, `references/supabase-verification.md`, `references/migration-rules.md`
- `docs/backend/DATABASE_MIGRATIONS.md`, `docs/backend/supabase-snapshot.json`, `docs/backend/sql/schema-fingerprint.sql`
- `core/workspace-store.cjs`, `core/workspace-database.cjs`, `core/workspace-integrity.cjs`
- `../classtime-architecture/assets/survey.json`

- 비공개 운영 DB 전환: Cloud database replay의 disposable CI에서 기존 54개 SQL 및 기존 회귀를 먼저 실행하고 고정 Supabase CLI로 신규 승인/owner 결합 리허설 파일을 생성한다. 기존 데이터 보존 rollback 검증 후 local migration up, 신규 owner 미설정/설정·학생 승인·격리 회귀와 local ledger 검증. 생성 SQL은 CI artifact이며 정식 pending migration/원격 배포가 아니다. [전환 계획](../../../docs/backend/PRIVATE_CLASSROOM_DB_TRANSITION.md)을 따른다. 실제 owner ID 및 원격 설정은 별도 승인 전 변경 금지.

- CLI 생성 리허설 파일은 명시적 BEGIN/COMMIT으로 LOCK TABLE과 전환을 함께 수행한다. legacy fixture의 외부 rollback에 넣을 때 검증된 첫/마지막 트랜잭션 경계만 제거한다. `api.classroom_owner_matches(uuid)` 검토본은 service_role 전용 boolean 응답이며 운영자 UUID를 반환하지 않는다. Worker 연동 및 실제 원격 적용은 별도 작업이다.

- #188 성공한 CLI 생성 SQL `20261210042218_classtime_private_classroom_rehearsal.sql`을 동일 SHA-256으로 복원해 pending 등록. 역사적 54개 SQL 회귀 후 정확한 파일을 복원하고 local migration up 및 비공개 회귀를 검증한다. 원격 이력/owner는 변경하지 않는다.


- F3e 승격 승인 게이트 후보는 `supabase/review/promotion-candidates/`에 보관하고 일회용 복구 DB에서 배포 승인 일치, ACL 및 철회와 롤백을 검증한다. 기존 마이그레이션 파일은 그대로 보존한다.

- Review-only storage registry insert guard candidate rejects same-account unreleased restore target IDs/keys/workspace under existing billing row lock. No applied migration edited; cross-account and other entity writer serialization remain promotion gates. CI pending; DEVFLOW_STOP.

- Global review storage INSERT fence candidate uses pg_try_advisory_xact_lock(260601::bigint) to avoid waiting behind restore while caller holds billing/entity locks. Global unreleased identity check, account-local quota. Contention may reject unrelated writes. No physical R2 or other entity fence. CI pending; DEVFLOW_STOP.

- #346 first CI snapshot regression: ordinary registry inserts must use shared try advisory lock, not exclusive; restore uses exclusive namespace lock. Shared compatibility and exclusive exclusion tested in disposable sessions; CI pending.

- #346 shared lock correction passed 5/5. Registry-first race candidate observes actual restore allocation waiting behind ordinary reservation, then commit conflict / rollback success. Test-only, CI pending; no hosted changes.

- Draft identity fence candidate protects lessons/problems INSERT and changed-ID UPDATE against all unreleased restore UUIDs with shared try advisory lock. No-op ID updates and normal content edits unaffected. Workspace insertion precedes hold release and is excluded. CI pending; DEVFLOW_STOP.

- When editing SQL remotely through JavaScript, use slicing or a replacement callback rather than a replacement string for dollar-quoted bodies. #348 first CI failed due to `$$` collapsing to `$`; explicit tagged quote correction requires new CI. Keep OLD access inside UPDATE branch.

- #348 corrected head passed 5/5 after Docker retry. Review draft UUID guard extension candidate attaches to project nodes, tests and libraries; INSERT/changed-ID UPDATE only, restore after hold release. CI pending; workspace excluded.

- #349 passed 5/5. Publication/snapshot/enrollment identity fence candidate reuses shared try guard on INSERT and changed-ID UPDATE; own restore hold released first. Existing immutability guards retained. CI pending.

- #350 passed 5/5. Learning identity fence candidate reuses shared try guard on student_code_versions, problem_attempts, submissions INSERT and changed-ID UPDATE. Restore after own hold release; request_id not covered. CI pending.

- #351 corrected head passed 5/5. Grading/feedback/resubmission ID guard candidate reuses shared try namespace fence after own hold release. Use explicit INSERT columns for generated identity tables; do not copy submission_order. CI pending.

- #352 passed 5/5. Classroom announcement/workspace version UUID guard candidate reuses shared try fence after own hold release. Workspace insert precedes release and remains excluded. CI pending.

- #353 passed 5/5. Workspace identity guard candidate uses private xid8-scoped exact-row single-use permit before registry transfer, not a caller GUC or role bypass. Existing owner guards retained. CI pending.


- #354 (65ad793) passed all five workflows. Application account identity candidate applies the existing review shared try UUID guard to profiles, billing_accounts and organizations INSERT and changed-ID UPDATE. Rollback fixture rejects held IDs and checks ordinary profile edits and unchanged account/hold/usage/inventory evidence. Profile creation is also invoked by Auth signup; contention can fail closed and requires lifecycle regression. Auth users/sessions themselves remain unfenced; provider compatibility, request IDs, higher isolation and physical R2 remain open. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #355 (c5a2f89) passed all five workflows. Auth boundary candidate tests real disposable Admin create-user under exclusive restore namespace contention (expected fail closed via profile trigger and no partial auth user), existing password login during contention, same-email account creation after release, profile/student role creation, password login, refresh and local logout. Do not modify provider-managed auth.users/auth.sessions in this patch. Session UUID exclusion remains uncertified: final evidence recheck alone cannot serialize an unfenced session writer. Hosted compatibility, supported mitigation or explicit risk/availability policy, public signup variants, higher isolation, request IDs and physical R2 remain gates. See https://supabase.com/docs/guides/auth/managing-user-data and https://supabase.com/kb/troubleshooting/database-error-saving-new-user-RU_EwB. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #356 (19e4097) passed all four triggered workflows, including disposable Auth lifecycle during restore contention. Session collision evidence candidate checks an existing other-user session UUID, rejects the authorizing session UUID as invalid input, and observes a synthetic session insertion after an earlier available result in a rollback fixture. No provider-managed trigger or hosted Auth changes. Evidence detects already-visible collisions but does not serialize provider session allocation with final restore; this remains a promotion blocker until an approved supported mitigation or namespace policy is certified. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #357 corrected head 9a159d6 passed all four triggered workflows. Isolation fence candidate requires READ COMMITTED at the three shared namespace guard paths and nine exclusive restore namespace lock sites. Reject transaction-wide snapshots before lock acquisition; retain unchanged-ID update early return. Rollback tests exercise REPEATABLE READ and SERIALIZABLE rejection of independent registry/lesson/workspace creation and reservation/claim, preserving hold/usage/inventory. Existing READ COMMITTED lifecycle remains required. This is not a proof of every mutation path or provider session/R2 serialization; request IDs, higher-isolation availability impact, stale-snapshot interleaving and remaining promotion gates require separate review. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #358 (1ffe62f) passed all five workflows. Stale snapshot regression candidate establishes REPEATABLE READ and SERIALIZABLE snapshots before separate real PostgREST hold allocation commits; observes backend_xmin, verifies stale invisibility and available shared namespace lock, requires exact conflict on registry and lesson UUID writes, and verifies held state/usage/inventory after rollback and fixture teardown. No SQL changes. This does not certify every writer, provider-managed session allocation or physical R2 concurrency. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.
