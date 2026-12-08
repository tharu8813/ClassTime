# Phase 5B — ClassTime Editor 온라인 게시·입장 코드·수강생 관리 UI/UX

당신은 **Phase 5B(교사 Editor)** 담당이다. 목표: 교사가 ClassTime Editor에서 클라우드 워크스페이스를 검증·게시하고, 6자리 입장 코드를 발급/복사/재발급하며, 참여 학생 목록과 승인 대기를 관리할 수 있는 Main IPC 및 렌더러 UI를 구현한다.

## 먼저 읽을 것
1. `AGENTS.md`, `docs/roadmaps/PHASE_5_DEVELOPMENT_PLAN.md`
2. `docs/backend/PUBLICATION_ENROLLMENT_API_CONTRACT.md` (API 계약 — 가짜 서버로 구현)
3. `docs/backend/CLOUD_PUBLICATION_ENROLLMENT_IPC.md` (교사 `cloud:publish-*` IPC 계약)
4. `docs/UI_DESIGN_SYSTEM.md`, `docs/backend/CLOUD_WORKSPACE_SYNC_IPC.md`

## 담당 범위 (이 밖의 파일 수정 금지)
- `electron/cloud/publish/` (신규: `client.cjs`, `service.cjs`, `validate.cjs`, `ipc.cjs`)
- `electron/main.cjs` (`registerCloudPublishHandlers` 등록 1줄 추가만)
- `electron/preload.cjs` (`allow` Set에 `cloud:publish-*` 추가 및 `onCloudPublishEvent` 노출만)
- `src/shared/cloud-publish-client.mjs`, `src/shared/cloud-publish-ui.mjs` (신규)
- `src/teacher-workspace.mjs`, `src/teacher.html` (게시 버튼·상태 배지·관리 모달/패널 통합)
- `tests/cloud-publish-*.test.cjs`, `tests/helpers/cloud-publish-fake-server.cjs`

## 핵심 구현 요구사항
1. **기존 동기화 UI와 자연스러운 통합**:
   - 워크스페이스 편집 화면 상단에 온라인 게시 버튼 및 상태 배지(게시 중 / 게시 중지 / 미게시 변경 있음) 표시.
   - 교사 초안 자동 저장(`draftRevision`)과 실제 게시된 스냅샷(`publishedDraftRevision`)의 차이를 명확히 구분해 안내.
2. **게시 전 유효성 검사**:
   - 로컬/클라우드 초안에서 빈 문제, `core/assessment-policy.cjs` 기준 평가 모드 충돌 등을 사전 검사해 오류/경고 표시.
3. **입장 코드 및 수강생 관리**:
   - 6자리 입장 코드 발급/재발급(발급 직후 1회 표시, 원클릭 복사, 만료 시각/폐기 안내).
   - 참여 학생 목록(표시 이름·상태·요청 시각) 및 승인(`active`)·거절(`rejected`)·차단(`blocked`) 처리, 학생별 문제 공개/숨김 및 마감 시각 설정.
   - 구독 플랜 제한(`published_workspace_limit`, `student_limit`, `plan_required`, `read_only_account`) 발생 시 한국어 안내.
4. **오프라인 호환 유지**: 기존 `workspace:publish`(.classtime 파일 내보내기)는 변경하거나 제거하지 않는다.

## 금지 사항
- `workers/api/**`, `supabase/**`, `electron/cloud/sync/**`, `src/student*`, `core/` 수정 금지
- `electron/ipc-security.cjs`의 `teacherChannel` 역할 경계 완화 금지
- 원격 API 호출 테스트 금지(반드시 가짜 HTTP 서버 사용)

## 검증 및 보고
- `node --test tests/cloud-publish-*.test.cjs`
- `npm test`, `npm run build:ui`
- `npx electron scripts/check-design-system-gui.cjs` (UI 변경 확인)
- `npm.cmd run agent:check`
- 완료 보고는 `AGENTS.md` 10장 형식(한국어)으로 작성.
