# Phase 5C — ClassTime Student 입장 코드 참여·온라인 수업 동기화 UI/UX

당신은 **Phase 5C(학생 Student)** 담당이다. 목표: 로그인한 학생이 별도의 `.classtime` 파일 전달 없이 6자리 입장 코드로 온라인 수업에 참여하고, 참여 중인 수업 목록·로컬 캐시 다운로드·수업 변경 자동 동기화(기존 풀이 코드·진도 보존)를 사용할 수 있도록 구현한다.

## 먼저 읽을 것
1. `AGENTS.md`, `docs/roadmaps/PHASE_5_DEVELOPMENT_PLAN.md`
2. `docs/backend/PUBLICATION_ENROLLMENT_API_CONTRACT.md` (학생 API 계약 — 가짜 서버로 구현)
3. `docs/backend/CLOUD_PUBLICATION_ENROLLMENT_IPC.md` (`cloud:enrollment-*` IPC 및 로컬 캐시 정책)
4. `core/classtime-file.cjs`, `core/assessment-policy.cjs`, `electron/learning-ipc.cjs` (`updateLesson` 흐름)

## 담당 범위 (이 밖의 파일 수정 금지)
- `electron/cloud/enrollment/` (신규: `client.cjs`, `cache.cjs`, `lesson-builder.cjs`, `service.cjs`, `ipc.cjs`)
- `electron/ipc-security.cjs` (`cloud:enrollment-*` 학생 전용 경계 규칙 추가만; `teacher`·`preview` 거부)
- `electron/main.cjs` (`registerCloudEnrollmentHandlers` 등록 1줄 추가만)
- `electron/preload.cjs` (`allow` Set에 `cloud:enrollment-*` 추가 및 `onCloudEnrollmentEvent` 노출만)
- `src/shared/cloud-enrollment-client.mjs`, `src/shared/cloud-enrollment-ui.mjs` (신규)
- `src/student-workspace.mjs`, `src/student.html` (시작 화면 입장 코드 입력·참여 수업 목록·최근 수업 열기·동기화 배지)
- `tests/cloud-enrollment-*.test.cjs`, `tests/helpers/cloud-enrollment-fake-server.cjs`

## 핵심 구현 요구사항
1. **입장 코드 참여 및 상태 표시**:
   - 시작 화면에 6자리 숫자 입장 코드 입력 UI 추가(오류 시 `404` / `429` / `422` / `403 blocked` 한국어 안내).
   - 참여 중인 수업 목록 및 상태 배지(승인 대기 `pending`, 참여 중 `active`, 거절 `rejected`, 차단 `blocked`, 게시 종료)와 최근 수업 다시 열기 제공.
2. **온라인 수업 다운로드 → 표준 `.classtime` 조립**:
   - `GET /v1/enrollments/{enrollmentId}/lesson` + `student_manifest` + 공개 파일(`workspace_file`, `library`)을 내려받아 SHA-256 검증 후 `core/assessment-policy.cjs`(`projectPublicProblem`, `assertPublicProblem`)를 거쳐 `core/classtime-file.cjs`로 표준 `.classtime` 파일을 `userData/cloud-lessons/<accountIdHash>/<enrollmentId>.classtime`에 저장한다.
   - 교사 비공개 자료(`teacherNotes`, `referenceCode`, `officialOnly` 테스트)가 절대 포함되지 않음을 검증한다.
3. **변경 사항 자동 동기화 및 진도 보존**:
   - 게시 버전(`versionNumber`) 변경 시 기존 `updateLesson` 병합 정책을 재사용해 학생의 기존 풀이 코드, 학습 진도, 정답 확인 횟수를 보존한다.
4. **오프라인 및 기존 기능 호환**:
   - 오프라인 상태에서도 로컬 캐시 `.classtime`으로 열기·실행·정답 확인·클리오 AI 연동이 동작해야 하며, 기존 로컬 `.classtime` 파일 직접 열기는 그대로 유지한다.

## 금지 사항
- `workers/api/**`, `supabase/**`, `electron/cloud/sync/**`, `src/teacher*`, `core/` 수정 금지
- `electron/ipc-security.cjs`에서 교사/미리보기 창에 `cloud:enrollment-*` 허용 금지
- 학생 로컬 `.classtime` 평문 헤더에 학생 이름/이메일 등 개인정보 기록 금지

## 검증 및 보고
- `node --test tests/cloud-enrollment-*.test.cjs`
- `npm test`, `npm run build:ui`
- `npx electron scripts/check-design-system-gui.cjs`
- `npm.cmd run agent:check`
- 완료 보고는 `AGENTS.md` 10장 형식(한국어)으로 작성.
