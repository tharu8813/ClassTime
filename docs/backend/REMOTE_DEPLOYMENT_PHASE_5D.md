# Phase 5D 온라인 게시·입장 코드·수강 통합, 원격 배포 및 E2E 검증 기록

> 기준일: 2026-12-09 · 브랜치 `feat/phase-5d-online-publication-integration`  
> 통합 PR: #125(계획·계약), #126(Perf #124), #127(Phase 5A #120), #128(Phase 5B #121), #129(Phase 5C #122) → `main` 병합 후 Phase 5D 통합 정렬 및 원격 `dev` 검증

---

## 1. 원격 개발 환경(`dev`) 적용 결과

| 대상 | 식별자 / URL | 상태 | 비고 |
|---|---|---|---|
| Supabase 프로젝트 | `ubwtikzzocuusknonxwp` (`classtime-dev`) | 적용 완료 | 마이그레이션 **45개**(마지막 `20261209100300`), `public` 표 **79개**, `api` 함수 **32개** |
| Cloudflare Worker | `https://classtime-api-dev.classtime.workers.dev` | 배포 완료 | Version `093096a8-e166-4c7d-b8e2-fa24db5ba03f`, 번들 `698.47 KiB`(gzip `147.18 KiB`), `JOIN_CODE_HMAC_SECRET`·`RATE_LIMIT_JOIN`(10/60s) 활성, `/v1/health` 200 (바인딩 7개 모두 `true`) |
| Cloudflare R2 | `classtime-dev` (`CLASSTIME_STORAGE`) | 검증 완료 | `published/{ws}/{snap}/student|private/{oid}` 매니페스트 및 공개/비공개 객체 분리·무결성 검증 완료 |
| Cloudflare Pages | `https://classtime-account-dev.pages.dev` | 유지 | Phase 3.5 배포 상태 유지 |
| Resend | – | 미설정(0개) | 도메인 미등록 상태 유지 ([RELEASE_READINESS_TRACKING.md](RELEASE_READINESS_TRACKING.md), Issue #118) |

### 적용된 Supabase 마이그레이션 (Phase 5A + 5D)
1. `20261209100000_classtime_join_code_guard_and_rpc.sql` (M-04: `public.join_code_attempt_guards` 표 및 `api.join_publication` RPC — 연속 10회 실패 시 1시간 잠금)
2. `20261209100100_classtime_publication_enrollment_rpcs.sql` (M-05: 스냅샷·게시·입장 코드·수강·문제 공개/마감·학생 수업 조회 RPC 13개 및 `api.get_storage_object_for_actor` 활성 수강생 읽기 확장)
3. `20261209100200_classtime_publication_rpc_variable_conflict.sql` (Phase 5D: `api.set_publication_state`, `api.set_enrollment_visibility`, `api.set_problem_deadline`에 `#variable_conflict use_column` 추가)
4. `20261209100300_classtime_publication_detail_student_limit_cast.sql` (Phase 5D: `api.get_publication_detail`의 `billing_entitlements.max_students_per_workspace::integer` 캐스팅)

---

## 2. 교차 리뷰 및 원격 통합 중 발견·수정한 버그

1. **Phase 5A M-04 재신청 트리거 충돌**: `api.join_publication`이 `withdrawn`/`rejected` 상태에서 재신청할 때 불변 컬럼인 `requested_at = now()`를 갱신해 `guard_enrollment` 예외가 발생하던 문제 수정.
2. **Phase 5B `POST /snapshots` 계약 정렬**: `electron/cloud/publish/service.cjs`에서 `If-Match` 초안 리비전 헤더를 전달하도록 수정하고, `client.cjs`의 `settingsRevision`, `statusChangedAt`, 선택 날짜 필드 직렬화를 API 계약에 맞춤.
3. **Phase 5C Phase 5A flat 매니페스트 호환 (`electron/cloud/enrollment/lesson-builder.cjs`)**: Phase 5A가 생성하는 flat `WorkspaceDraft` 형식 `publication_student` 매니페스트(`problems`, `projectNodes`, `tests`, `libraries`, `problemLibraries`)를 `reconstructWorkspaceFromDraft`로 복원하고 `test.config`를 언팩하며 숨김 문제를 필터링하도록 수정.
4. **Phase 5D 스냅샷 생성 타임스탬프·공개 테스트 인라인 (`workers/api/src/routes/publications.ts`, `services/publications.ts`)**: `getWorkspaceDraft`의 Postgres 타임스탬프를 `isoTimestamp`로 정규화하고, 학생이 `purpose = 'test'` R2 객체에 접근할 수 없으므로 공개 테스트(`visibility = 'public'`, `officialOnly = false`) 페이로드를 스냅샷 생성 시 `student_manifest`에 인라인하도록 수정.
5. **Phase 5D SQL `42702` / `42804` 수정**: `20261209100200` (`#variable_conflict use_column`) 및 `20261209100300` (`max_students_per_workspace::integer` 캐스트) 적용.

---

## 3. 검증 구분표 (실제 GUI / 실제 원격 API / Mock)

| 검증 구분 | 대상 및 방법 | 결과 |
|---|---|---|
| **실제 원격 API E2E** | `classtime-api-dev` + `classtime-dev` Supabase + `classtime-dev` R2 대상 임시 계정(교사 A·B, 학생 C·D) 16개 시나리오 실행 | **16/16 PASS** (`122` HTTP 요청, 평균 `756 ms`) |
| **실제 GUI** | `npx.cmd electron scripts/check-design-system-gui.cjs` (실제 Electron 창 216개 뷰포트·테마·글자 크기·강조색 조합) | **PASS** (216/216) |
| **Mock / 단위·계약** | `workers/api` (`vitest` + Redocly OpenAPI lint), `cloud-publish-*.test.cjs`, `cloud-enrollment-*.test.cjs`, `cloud-workspace-sync.test.cjs`, `ipc-security.test.cjs`, `backend-env.test.cjs` | **Worker 224 PASS (8 skipped), Desktop 42/42 PASS, UI Build PASS** |

### 실제 원격 API E2E 16개 시나리오 결과
1. 교사 로그인 및 역할 확인 (`GET /v1/me` → `student,teacher`) — **PASS**
2. 워크스페이스 생성 및 클라우드 동기화 (`draftRevision=10`) — **PASS**
3. 수업 게시 (검증·스냅샷 생성·게시) — **PASS**
4. 6자리 입장 코드 생성 및 1회 노출 검증 (`GET /publication` 원문 미포함) — **PASS**
5. 학생 로그인 및 입장 코드 입력 (`status=pending`) — **PASS**
6. 학생 참여 및 교사 승인 (`status=active`) — **PASS**
7. 게시된 수업 다운로드 및 교사 비공개 자료(`teacherNotes`, `referenceCode`, `private_material` R2 객체) 차단 — **PASS**
8. 학생 문제 풀이 및 로컬 `.classtime` 진도(`used=2`, `everPassed=true`) 저장 — **PASS**
9. 교사 수업 수정 및 재게시 (`version=2`) — **PASS**
10. 학생 프로그램 수업 업데이트 반영 (`v1 -> v2`) — **PASS**
11. 업데이트 이후 기존 학생 풀이 코드 및 학습 진도 보존 — **PASS**
12. 잘못된 입장 코드(`404`) 및 10회 연속 실패 무차별 대입 잠금(`429`) — **PASS**
13. 타 교사·타 학생 데이터 접근 차단 (`TeacherB=404`, `StudentD=404`) — **PASS**
14. 게시 종료(`offline`), 재게시 및 입장 코드 재발급(구 코드 `404`) — **PASS**
15. 플랜별 게시 제한 (무료 플랜 예약 게시 `403 plan_required`) — **PASS**
16. 네트워크 단절 시 로컬 캐시 열기(`offlineCached=true`) 및 재연결 동기화 — **PASS**

---

## 4. 성능 개선 실측 비교 (Issue #124: 1.2 MB = 10 × 120,000 B)

| 측정 항목 | 소요 시간 | 평균 블롭 시간 | 요청 수 | 중복 생략(재조회 3건) | 비고 |
|---|---|---|---|---|---|
| Phase 4D 기준선 (순차 업로드) | **21,892 ms** | ~2,189 ms | 20회 | – | Phase 4D 실측 기록 |
| 동일 세션 순차 업로드 (동시성 1) | **17,691 ms** | 1,769 ms | 20회 | 3/3 (`alreadyStored`) | 비교군 실측 |
| **동일 세션 병렬 업로드 (동시성 3)** | **6,913 ms** | 1,838 ms | 20회 | 3/3 (`alreadyStored`) | **순차 대비 60.9% 단축 (2.56×), 4D 대비 68.4% 단축** |
| **`syncEngine.uploadWorkspace` 전체 (동시성 3)** | **7,880 ms** | – | – | – | 워크스페이스 생성 + 10블롭 병렬 + 초안 PATCH 포함 (**4D 대비 64.0% 단축**) |

- **불필요한 요청 없음**: 순차와 병렬 모두 예약 10회 + R2 PUT 10회 = 총 20회로 동일하며 `RATE_LIMIT_USER`(120 req/60s) 이내에서 동작함.
- **테스트 데이터 정리**: E2E/벤치마크에 사용한 임시 테스트 계정 4개는 `ban_duration: 876000h`로 비활성화하고, 생성된 테스트 워크스페이스는 정리 완료함.
