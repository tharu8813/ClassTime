# Phase 6E 온라인 학습·제출·채점 통합, 원격 배포 및 E2E 검증 기록

> 기준일: 2026-12-09 · 브랜치 `feat/phase-6e-integration-e2e`  
> 범위: Phase 6A(백엔드)·6B(Student)·6C(Editor)·6D(무결성·보안) 작업을 한 브랜치로 합쳐 계약을 맞추고, 원격 `dev`에 적용한 뒤 실제 API로 E2E를 검증했다(이슈 #131~#135, 상위 #104).  
> 운영(`prod`) 환경은 없고 바꾸지 않았다. 결제·Resend 도메인·설치본 기본 엔드포인트는 Issue #118로 계속 보류한다.

---

## 1. 원격 개발 환경(`dev`) 적용 결과

| 대상 | 식별자 / URL | 상태 | 비고 |
|---|---|---|---|
| Supabase 프로젝트 | `ubwtikzzocuusknonxwp` (`classtime-dev`) | 적용 완료 | 마이그레이션 **50개**(마지막 `20261209140000`), `public` 표 79개·뷰 17개·함수 91개·트리거 111개(지문 2026-12-09 04:41Z, [supabase-snapshot.json](supabase-snapshot.json)) |
| Cloudflare Worker | `https://classtime-api-dev.classtime.workers.dev` | 배포 완료 | Version `3f51540b-bfe8-48c8-8127-2a85d5cb426d`(2026-12-09 04:32Z), 번들 737.45 KiB(gzip 154.61 KiB), `/v1/health` 200, 바인딩 7개 모두 `true` |
| Cloudflare R2 | `classtime-dev` (`CLASSTIME_STORAGE`) | 검증 완료 | 학생 초안·버전·제출(`(enrollment_id, problem_id)` 스코프)과 채점 비공개 객체 업로드·열람·격리를 E2E로 확인 |
| Cloudflare Pages | `https://classtime-account-dev.pages.dev` | 유지 | 바꾸지 않음 |
| Resend | – | 미설정 | 도메인 미등록 유지(Issue #118) |

### 적용한 Supabase 마이그레이션 (Phase 6, 함수만 변경 · 실행 권한 `service_role`만)

| 순서 | 버전 | 설계 ID | 내용 |
|---|---|---|---|
| 46 | `20261209120000_classtime_storage_phase6_scope_rpcs` | M-06A | 학생·채점 저장소 스코프 판정, 저장소 RPC의 수강·문제 격리 |
| 47 | `20261209120100_classtime_learning_submission_rpcs` | M-06B | 진도·초안 낙관적 갱신, 코드 이력, 정답 확인 기록, 제출 |
| 48 | `20261209120200_classtime_grading_gradebook_rpcs` | M-06C | 교사 제출 목록·상세, 채점 실행, 수동 성적, 피드백, 재제출 요청, 성적표, 공지 |
| 49 | `20261209130000_classtime_phase6e_grading_fixes` | M-06E | E2E에서 찾은 오류 2건 수정(아래 2장 1·2번) |
| 50 | `20261209140000_classtime_phase6e_submission_sort_badges` | M-06F | 교사 제출 목록 정렬·지각·피드백 표시 복구(아래 2장 8번) |

적용 방식: 각 파일과 `supabase_migrations.schema_migrations` 기록을 한 트랜잭션으로 묶어 사용자가 `supabase db query --remote --yes -f`로 실행했다. 적용 후 MCP로 50개·함수 시그니처·실행 권한(`service_role`만)을 확인했고, 저장소 원본과 원격 문장 바이트를 `supabase/migration-manifest.json`(`remote_migrations` 50개, `pending_migrations` 없음)에 기록했다. 지문은 `node scripts/classtime-skills.cjs remote`로 다시 비교해 일치(OK)했다.

Advisors(2026-12-09 04:40Z): 보안 — `rls_enabled_no_policy` INFO 71건(서버 전용 쓰기 설계, 기존과 같음), `auth_leaked_password_protection` WARN 1건(기존, Auth 설정 항목). 성능 — `unused_index` INFO 42건(dev 데이터가 적어 생기는 기존 항목). **새 경고 없음.**

---

## 2. 통합·원격 검증 중 발견하고 고친 문제

| # | 증상 | 원인 | 수정 |
|---|---|---|---|
| 1 | 성적표가 항상 500 | `api.get_workspace_gradebook` 문제 통계가 `jsonb_agg` 안에서 집계를 중첩(SQLSTATE 42803) | M-06E: 하위 질의에서 먼저 집계 |
| 2 | 수동 성적 수정이 항상 500 | 감사 로그 `details` 키가 `private.guard_audit_metadata` 허용 목록 밖 | M-06E: `reason_code` 키만 기록 |
| 3 | 학생 제출이 403 `storage_scope_violation` | 제출 매니페스트의 파일을 `submission` 목적으로 올림(가드는 같은 수강·문제의 `student_draft`만 허용) | `electron/cloud/learning/manifest.cjs`: 파일은 `student_draft`, 매니페스트만 `submission`. 가짜 서버도 같은 규칙 강제 |
| 4 | 학생 API가 400(문제 ID) | `.classtime`의 로컬 문제 ID를 그대로 보냄(5C ↔ 6B 경계) | `withCloudProblemIds`가 클라우드 UUID로 바꿔 보내고 응답은 로컬 ID로 되돌림 |
| 5 | 교사 목록·상세·성적표가 비거나 잘못 표시 | 데스크톱 클라이언트가 가짜 서버 모양을 읽음(`submissionId`, `studentDisplayName`, 상태 값 등) | `electron/cloud/grading/client.cjs`·`learning/client.cjs`를 `packages/api-contract` 모양으로 맞추고 가짜 서버도 계약 모양으로 변경 |
| 6 | 채점 권한 없는 교사 요청이 500 | `Authorized workspace grader required` 문구가 오류 표에 없음 | `workers/api/src/db/errors.ts`: 403 `workspace_permission_required` |
| 7 | 성적표 CSV의 문제 이름이 모두 "문제" | API에 문제 제목이 없음 | 서비스가 교사 초안(`GET /draft`)에서 제목을 채움 |
| 8 | 1차 정렬 때 기능 축소: 학생·문제·점수 정렬과 지각·피드백 배지 제거 | API가 제출 시각 정렬과 표시 필드만 가짐 | **기능을 되살림**(M-06F + 계약 + Worker + IPC + Editor): `sort`에 `student`·`problem`·`score_desc`·`score_asc` 추가, DB가 필터된 **전체 목록**을 정렬하고 정렬 키 커서(`k1`·`t`·`k2`·`k3`·`id`)로 페이지를 이음(페이지 안 정렬 아님). 행 `isLate`·`feedbackCount`, 상세 `dueAt`·`isLate`, 성적표 셀 `isLate`·`feedbackCount` |
| 9 | 성적표에서 제출했지만 아직 채점 안 된 칸이 "미제출" | 셀의 `latestSubmissionId`가 공식 성적이 있는 제출만 가리킴 | M-06F: 채점 전에는 최신 제출 ID를 줌 |

정렬 규칙(`api.list_workspace_submissions`): `submitted_desc`/`submitted_asc` = 전역 제출 순서, `student` = 학생 이름 → 수업·문제 순서 → 최신 제출, `problem` = 수업·문제 순서 → 학생 이름 → 최신 제출, `score_desc`/`score_asc` = 공식 점수(미채점은 뒤) → 최신 제출. 지각 = 문제의 **현재** 마감 이후 제출(제출 가드 `private.guard_learning_record`와 같은 기준). 검색어의 `%`·`_`는 글자로 취급한다.

---

## 3. 검증 구분표 (실제 GUI / 실제 원격 API / Mock)

| 기능 | 실제 GUI | 실제 원격 API(dev) | Mock·단위 |
|---|---|---|---|
| Student 자동 저장·다중 PC·충돌·오프라인 큐·제출 | 미실행(화면 조작 없음) | E2E 1~10 | `tests/cloud-learning-*.test.cjs` |
| Editor 제출 목록 필터·검색·6가지 정렬·페이지 | 미실행 | E2E 11·18(1건씩 페이지 = 전체 순서 확인) | `tests/cloud-grading-ipc.test.cjs`, Worker `submissions.test.ts` |
| 교사 PC 샌드박스 공식 채점·일괄 재채점 | 미실행(Main 서비스 직접 호출) | E2E 12·13(AppContainer `verified`) | `tests/cloud-grading-*.test.cjs` |
| 수동 성적·줄 피드백·공지 | 공지 작성 UI 없음(API만) | E2E 14 | 위 테스트 |
| hidden 테스트 학생 제외·교차 격리 | – | E2E 15·16 | `tests/phase6-*.test.cjs`, Worker 보안 테스트 |
| 플랜 한도 | – | E2E 17 | Worker 단위 |
| 성적표·CSV·지각/피드백 배지 | 미실행 | E2E 18 | `tests/phase6e-contract-alignment.test.cjs` |

E2E는 Electron Main 프로세스 서비스(4B 동기화, 5B 게시, 5C 수강, 6B 학습, 6C 채점)를 화면 없이 실제 원격 API에 연결해 실행했다. **화면(GUI) 조작 검증은 하지 않았다.** 화면 표시는 렌더러 단위 테스트(`tests/cloud-grading-ui.test.cjs` 등)와 `npm run build:ui`로만 확인했다.

### 실제 원격 API E2E 18개 시나리오 결과 (2026-12-09, 18/18 PASS, HTTP 301건, 평균 647 ms)

| # | 시나리오 | 결과 |
|---|---|---|
| 1 | 디바운스 자동 저장 — 변경 파일만 R2 업로드 | PASS |
| 2 | 두 번째 PC에서 수업 열기 → 진도·코드 이어가기 | PASS |
| 3 | 두 PC 동시 수정 409 → 로컬 유지 / 클라우드 적용(스냅샷 백업) | PASS |
| 4 | 오프라인 정답 확인·제출 → 큐 → 재연결 재전송(멱등키, 두 번째 재전송 0건) | PASS |
| 5 | 교사 재게시 후 학생 동기화 — 풀이 코드·진도 보존 | PASS |
| 6 | 다중 파일(추가 파일·폴더) 제출 → 교사가 같은 구조로 열람 | PASS |
| 7 | 문제별·수업 전체 제출 + `.classresult` 로컬 백업 | PASS |
| 8 | 제출 후 코드 수정은 제출본과 분리 | PASS |
| 9 | 정답 확인 횟수 소진 422 → practice 모드 | PASS |
| 10 | 마감 경과 403 → 재제출 요청 → 재제출 성공·요청 자동 종료 | PASS |
| 11 | 교사 제출 목록 필터·검색·6가지 정렬(1건씩 페이지 = 전체 순서) | PASS |
| 12 | 교사 PC 샌드박스 공식 채점(개별) — hidden 포함 결과 기록 | PASS |
| 13 | 일괄 공식 재채점(`:batch`) 5/5 | PASS |
| 14 | 수동 성적·줄 단위 피드백·공지(학생에게 보임) | PASS |
| 15 | hidden 테스트는 학생 응답에서 제외 | PASS |
| 16 | 교차 학생·교사 격리(404/403) | PASS |
| 17 | 무료/Pro 플랜 한도 | PASS |
| 18 | 성적표·CSV(문제 제목 포함)·학생 이력, 채점 후 점수 정렬 재검증, 지각 3행·피드백 1행·지각 셀 2개 | PASS |

이전 실행 기록: 1차 15/18(13 하네스, 14·18 원격 오류 → M-06E), 2차 17/18(11 검색 대상 이름 없음 → 하네스가 학생 본인 `PATCH /v1/me/profile`로 이름 지정), 3차 17/18(11 하네스 비교 함수의 `Infinity - Infinity`), 4차 18/18.

테스트 계정(교사 2·학생 2)과 비밀번호는 저장소 밖 임시 파일에만 있고 문서·로그·커밋에 넣지 않았다. E2E 워크스페이스는 실행 끝에 게시 해제·휴지통 이동한다. 계정 정리는 관리자 키가 필요해 사용자가 직접 실행한다.

---

## 4. 로컬 테스트와 건너뛴 테스트

| 명령 | 결과 |
|---|---|
| `npm test` (번들 JDK를 PATH 앞에 둠) | 1183개 중 1166 통과, 17 건너뜀, 실패 0 |
| `npm test --prefix workers/api` | 317개 중 309 통과, 8 건너뜀, 실패 0 |
| `node --test tests/cloud-grading-ipc.test.cjs` | 13/13 |
| `npm run build:ui` | 통과(Student·Teacher 진입 파일 확인) |

### 루트 테스트에서 건너뛴 17개 (모두 이 PC에 없는 도구·환경 때문, Phase 6 코드와 무관)

| 사유 | 개수 | 대상 | 실행 방법 |
|---|---|---|---|
| GCC/G++ 없음 | 9 | C/C++ 실행·채점·컴파일·격리(`tests/native-runtime.test.cjs` 등) | GCC 루트를 `CLASSTIME_TEST_GCC`로 지정 |
| 실제 LocalDB·MySQL·SQL Server·Xvfb | 4 | 실제 DB GUI 채점, 전용 SQL Server/MySQL 계정 | 해당 서버를 설치하거나 CI(`phase5-db-integration.yml`) |
| JDT LS + JDK 25 이상 | 2 | 실제 Java 언어 서버 진단 | JDK 25+와 JDT LS 준비 |
| Linux 전용 | 1 | 경로 대소문자 충돌 | Linux CI |
| 내장 Temurin 25 조건 | 1 | Java 8 소스 호환 | 내장 Temurin 25 준비 |

### Worker 테스트에서 건너뛴 8개

`workers/api/test/integration/account-api.integration.test.ts`(7개)와 `workspace-storage.integration.test.ts`(1개)는 일회용 로컬 Supabase 스택(`CLASSTIME_INTEGRATION=1`)이 있어야 실행된다. 이 PC에는 Docker·로컬 Postgres가 없어 실행하지 않았고, CI `worker-db-integration.yml`이 실행한다. Phase 6 Worker 동작은 대신 실제 dev API E2E 18개로 확인했다.

### 이 PC에서만 나는 기존 실패 1건 (Phase 6과 무관)

`tests/offline-workflow.test.cjs`의 "교사 배포 → … → 복원" 테스트는 시스템 `java`가 Oracle `javapath` 실행기(`C:\Program Files\Common Files\Oracle\Java\javapath`)일 때 `core/java-engine.cjs`가 JDK 루트를 `…\Oracle\Java`로 잘못 계산해 `ENOENT`로 실패한다. Phase 6 이전 기준(6C 작업 트리)에서도 같고, 번들 JDK를 PATH 앞에 두면 통과한다. 후속 수정 대상으로 남긴다.

---

## 5. 남은 한계

- Editor에 수업 공지 작성 화면이 없다(API·학생 표시만).
- Student 충돌 대화 상자는 첫 번째 충돌 문제만 처리한다.
- 개별 채점 실행 POST는 `GradingRun`만 돌려주므로 데스크톱이 상세를 다시 읽어 공식 성적을 표시한다.
- 지각 표시는 **현재** 마감 기준이다. 마감을 바꾸면 과거 제출의 표시도 바뀐다.
- 실제 GUI 조작 E2E는 하지 않았다(Main 서비스 + 렌더러 단위 테스트).
