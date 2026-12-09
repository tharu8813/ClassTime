# Phase 8A — 무료 공개 정책·사용량 제한·구독 UI 비활성화

당신은 **Phase 8A** 담당이다. 목표: 기존 구독·결제 DB 구조를 삭제하거나 덮어쓰지 않고, 서버에서 일관되게 무료 공개 정책(`free_launch_mode`)과 현실적인 사용량 제한을 적용하며, 앱·웹의 구독/결제/체험 UI를 비활성화한다.

## 먼저 읽을 것
- `docs/backend/FREE_LAUNCH_POLICY.md` (전체)
- `docs/backend/BILLING_DEFERMENT.md` (전체)
- `docs/backend/DATABASE_SCHEMA.md`, `workers/api/src/services/entitlements.ts`
- Skills: `classtime-license`, `classtime-security`, `classtime-database`

## 선행·병렬 관계
- 선행: Phase 6E 완료, 사용자의 무료 공개 사용량 제한 최종 수치 확정(`FREE_LAUNCH_POLICY.md` 5.1).
- 병렬: Phase 7A, 7B, 8B, 8C, 9B와 완전 병렬.

## 담당 범위 (파일 소유권)
- `supabase/migrations/` (새 마이그레이션: `free_launch_mode` 플래그, `service_launch_policies` 또는 정책 오버라이드 함수/뷰, `storage_objects`·게시·수강 한도 연동)
- `supabase/tests/` (무료 공개 정책 및 기존 플랜 보존 회귀 SQL)
- `workers/api/src/services/entitlements.ts`, `workers/api/src/db/entitlements.ts`, `workers/api/src/routes/billing-trial.ts`
- `packages/api-contract/src/` (`Entitlements` 스키마에 `serviceMode`, `launchNotice` 하위 호환 필드 추가)
- `src/shared/cloud-account.mjs`, `src/shared/cloud-workspace-ui.mjs`, `src/shared/cloud-workspace-client.mjs` (구독/업그레이드 UI 숨김 및 무료 공개 배너)
- `web/account/` (구독/결제 안내 숨김, 무료 공개 안내 배너)
- `tests/cloud-account*.test.cjs`, `workers/api/test/entitlements*.test.ts`

## 세부 과제
1. **서버 무료 공개 정책 오버라이드 (`free_launch_mode`)**:
   - `public.service_feature_flags`에 `free_launch_mode` 추가(기본 `true`).
   - `public.plans`, `public.plan_features`, `public.subscriptions`의 기존 시드/데이터를 절대 덮어쓰지 않는다.
   - `free_launch_mode = true`일 때 무료 공개 기능(`grading.hidden_tests`, `cloud.schedule_publish`, `authoring.database`, `authoring.external_ide`, `authoring.required_gui_controls`, `grading.database_tests` 등 `FREE_LAUNCH_POLICY.md` §2.1 목록)이 허용되도록 DB 정책 및 `buildMyEntitlements`를 구성한다.
   - 동시에 사용자 확정 수치(권장: 사용자당 200 MB, 워크스페이스당 50 MB, 동시 게시 5개, 수업당 학생 40명, 파일 10 MB)를 서버/DB 한도로 강제한다.
2. **체험권 보호 및 UI 비활성화**:
   - `POST /v1/billing/trial:claim`은 `free_launch_mode = true`인 동안 `403`(`trial_disabled_during_free_launch`) 반환.
   - `GET /v1/me/entitlements` 응답에 `serviceMode: 'free_open_launch'` 및 `launchNotice` 포함.
   - 데스크톱 앱(`src/shared/cloud-account.mjs`, `cloud-workspace-ui.mjs`) 및 웹에서 요금제 업그레이드/결제 유도 문구를 숨기고 "무료 공개 기간" 안내 및 현재 저장 용량 사용량만 표시.
3. **보존 정리 정책(`automatic_storage_cleanup`) 작업 구현**:
   - Phase 7A Cron 레지스트리(또는 독립 함수)에 연결할 수 있도록 만료된 휴지통/코드 이력 정리 RPC·서비스 구현(플래그로 안전 제어).

## 테스트·완료 조건
- `free_launch_mode = true`일 때 비공개 테스트(`hidden`) 포함 수업 게시·예약 게시 허용, 저장 용량/게시 수/학생 수 초과 시 422 차단, `free_launch_mode = false` 전환 시 기존 `free`/`pro`/`education` 카탈로그 복귀 테스트.
- `plans`/`plan_features` 기존 시드 불변 확인.
- `npm test`, `npm test --prefix workers/api`, `npm run build:ui`, `npm.cmd run agent:check` 통과.

## 하지 말 것
- `public.plans`·`public.plan_features` 기존 행 삭제/덮어쓰기 금지.
- 모든 사용자에게 영구 Pro 구독(`subscriptions`) 생성 금지.
- 기존 RLS·쿼터 트리거·IPC 역할 경계 완화 금지.

## 공통 규칙 (모든 Phase 공통)
- `AGENTS.md`가 최우선 기준이다. 최신 `origin/main`에서 새 worktree·브랜치를 만든다(`main` 직접 커밋 금지).
- 담당 디렉터리 밖을 고치지 않는다. 원격 변경 금지.
- 완료 보고는 `AGENTS.md` 10장 형식(한국어).
