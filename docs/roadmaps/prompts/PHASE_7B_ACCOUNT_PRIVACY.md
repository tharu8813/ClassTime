# Phase 7B — 계정 관리·개인정보·회원 탈퇴 요청

당신은 **Phase 7B** 담당이다. 목표: 사용자가 자신의 계정 정보·개인정보 요청 상태를 확인하고 회원 탈퇴(데이터 삭제)를 요청할 수 있는 API와 웹 계정 페이지를 구현한다.

## 먼저 읽을 것
- `docs/backend/AUTH_ARCHITECTURE.md`, `docs/backend/API_CONTRACT.md` 2.2
- `docs/backend/FREE_LAUNCH_POLICY.md`, `docs/backend/RELEASE_READINESS_TRACKING.md` (REL-08)
- `web/account/README.md`
- Skills: `classtime-auth`, `classtime-security`

## 선행·병렬 관계
- 선행: Phase 2B, Phase 3 완료.
- 병렬: Phase 7A, 8A, 8B, 8C, 9B와 완전 병렬.

## 담당 범위 (파일 소유권)
- `workers/api/src/routes/privacy.ts` (신규, `POST /v1/me/deletion-request`, `GET /v1/me/privacy-requests`)
- `workers/api/src/db/privacy.ts` (신규)
- `workers/api/src/index.ts`, `docs/backend/openapi.yaml`, `docs/backend/API_CONTRACT.md` (해당 경로 추가 및 `x-status: implemented`)
- `web/account/privacy/**` (신규: 회원 탈퇴 신청·처리 상태 안내 페이지)
- `web/account/profile/**` (신규: 프로필·기기 세션 관리·전체 로그아웃 화면)
- `workers/api/test/privacy*.test.ts`, `web/account/` 테스트

## 세부 과제
1. **회원 탈퇴 및 개인정보 요청 API**:
   - `POST /v1/me/deletion-request`: `Idempotency-Key` 필수, `public.privacy_requests`에 탈퇴 요청 생성(중복 대기 요청 시 409 `conflict`), 개인정보 처리 결과 안내.
   - `GET /v1/me/privacy-requests`: 본인(`ctx.actorId`)의 개인정보 요청 상태 목록 조회(RLS/액터 격리).
   - 요청 접수 시 Phase 7A outbox(`email_deliveries`)에 `account_deletion_received` 큐 적재 가능하도록 선택적 훅(또는 인터페이스) 제공.
2. **웹 계정 관리 페이지 (`web/account/profile/`, `web/account/privacy/`)**:
   - 프로필 표시 이름 변경(`PATCH /v1/me/profile`), 활성 기기 세션 목록(`GET /v1/me/sessions`), 전체 기기 로그아웃(`POST /v1/me/sessions:revoke-all`).
   - 회원 탈퇴 안내(보존 기간·로컬 파일 백업 안내 포함) 및 탈퇴 요청 폼.
   - 미성년자(만 14세 미만) 안내 문구 자리 표시(최종 법률 문구는 Phase 9B/사용자 결정과 연동).
3. **데이터 보존 안내 및 로컬 안전성**:
   - 탈퇴 요청 시에도 사용자의 로컬 `.classtime`/`.classworkspace` 파일은 영향받지 않음을 명시.

## 테스트·완료 조건
- 타인의 `privacy_requests` 조회 불가, 중복 탈퇴 요청 409, `Idempotency-Key` 멱등성 테스트 통과.
- `web/account/` 정적 빌드/링크/URL 토큰 제거 검사 통과.
- `npm test --prefix workers/api`, `npm.cmd run agent:check` 통과.

## 하지 말 것
- 사용자 계정 즉시 물리 삭제(`auth.users` 하드 딜리트) 구현 금지 — `privacy_requests` 접수 워크플로만 구현.
- `workers/api/src/routes/me.ts`의 기존 라우트 구조 임의 변경 금지.
- 구독/결제/요금제 관련 UI 추가 금지.

## 공통 규칙 (모든 Phase 공통)
- `AGENTS.md`가 최우선 기준이다. 최신 `origin/main`에서 새 worktree·브랜치를 만든다(`main` 직접 커밋 금지).
- 담당 디렉터리 밖을 고치지 않는다. 원격 변경 금지.
- 검증: `npm test --prefix workers/api`, `npm.cmd run agent:check`, `npm.cmd run agent:sync`.
- 완료 보고는 `AGENTS.md` 10장 형식(한국어).
