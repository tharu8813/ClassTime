# Phase 9A — Windows GUI E2E·오프라인 회귀·네트워크 안정성 검증

당신은 **Phase 9A** 담당이다. 목표: 출시 직전 품질 게이트로서 실제 Electron 데스크톱 앱(ClassTime Student / Editor)의 GUI E2E, 기존 오프라인 전체 기능 회귀, 네트워크 단절·재연결 안정성을 검증한다.

## 먼저 읽을 것
- `docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md` 3~5장
- `docs/backend/RELEASE_READINESS_TRACKING.md` (REL-13)
- `docs/SHARED_ENGINE.md`, `tests/offline-workflow.test.cjs`
- Skills: `classtime-testing`, `classtime-grading`, `classtime-workspace`

## 선행·병렬 관계
- 선행: Phase 8A, Phase 8B (및 `fix/java-home-javapath-shim` 병합 권장).
- 병렬: Phase 9B와 병렬 가능.

## 담당 범위 (파일 소유권)
- `tests/e2e/**` (신규 GUI E2E 시나리오)
- `tests/offline-workflow.test.cjs` (회귀 보강)
- `scripts/` 내 E2E 실행 스크립트(필요 시)
- `docs/backend/RELEASE_READINESS_TRACKING.md` (REL-13 검증 결과 갱신)

## 세부 과제
1. **실제 Windows Electron GUI E2E 검증**:
   - Student / Editor 실제 창을 띄워(가짜 서버 또는 dev 환경 대상) 핵심 사용자 여정 검증:
     - 로그인 → 무료 공개 안내 확인(구독/결제 UI 비노출 확인) → 교사 워크스페이스 동기화 → 온라인 게시 및 6자리 입장 코드 발급 → 학생 입장 → 코드 작성·정답 확인·제출 → 교사 공지 작성·공식 채점·성적표 확인.
   - 주요 화면 스크린샷 캡처 및 콘솔 오류 0건 확인.
2. **기존 오프라인 기능 전체 회귀 검증**:
   - 비로그인 상태에서 `.classworkspace` 생성, 문제 제작, `.classtime` 배포, 학생 오프라인 풀이·정답 확인, `.classresult` 제출, 교사 가져오기·재채점 전체 통과 확인.
   - 무료 공개 한도 초과/오프라인 상태에서도 로컬 기능이 전혀 막히지 않음을 검증.
3. **네트워크 단절 및 재연결 안정성 검증**:
   - 학습/제출 중 네트워크 차단 → 오프라인 큐 적재 및 상태 배지 확인 → 네트워크 복구 → 중복 없는 재전송 검증.

## 테스트·완료 조건
- `npm test` 전체 통과(건너뛴 테스트 사유 명시), `npm run build:ui` 통과.
- GUI E2E 시나리오 전 항목 통과 및 스크린샷 증적 보고.

## 하지 말 것
- 실패한 테스트를 건너뛰거나 assertion을 완화해 통과시키기 금지.
- 원격 prod DB 변경 금지.

## 공통 규칙 (모든 Phase 공통)
- `AGENTS.md`가 최우선 기준이다. 최신 `origin/main`에서 새 worktree·브랜치를 만든다(`main` 직접 커밋 금지).
- 담당 디렉터리 밖을 고치지 않는다. 원격 변경 금지.
- 완료 보고는 `AGENTS.md` 10장 형식(한국어).
