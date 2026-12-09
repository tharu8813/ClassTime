# Phase 8B — Phase 6 후속 개선·충돌 해결·공지 UI·안정화

당신은 **Phase 8B** 담당이다. 목표: Phase 6E 완료 후 남은 데스크톱 UX·정책 한계(다중 충돌 해결, 교사 공지 작성 UI, 마감 변경 지각 판정 정책, 네트워크 단절·재연결 안정성)를 해결한다.

> **중요 경고**: `Oracle javapath 환경의 JDK 탐색 오류`는 이미 별도 세션(`fix/java-home-javapath-shim`)에서 진행 중이다. **`core/java-engine.cjs`, `core/runtime/java-home.cjs`, `core/grading-environment.cjs`, `core/runtime/adapters/java.cjs`, `core/external-ide/adapters/eclipse.cjs`는 절대 수정하지 않는다.**

## 먼저 읽을 것
- `docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md` 5장(남은 한계)
- `docs/backend/CLOUD_LEARNING_GRADING_IPC.md`, `docs/backend/OFFLINE_SYNC.md` 6장
- `docs/UI_DESIGN_SYSTEM.md`, `docs/SHARED_ENGINE.md`
- Skills: `classtime-workspace`, `classtime-grading`, `classtime-testing`

## 선행·병렬 관계
- 선행: Phase 6E 완료. 지각 판정 정책은 사용자 결정 확인 후 반영.
- 병렬: Phase 7A, 7B, 8A, 8C, 9B와 완전 병렬.

## 담당 범위 (파일 소유권)
- `electron/cloud/learning/*`, `electron/cloud/grading/*`
- `src/shared/cloud-learning-*`, `src/shared/cloud-grading-*`
- `src/student-workspace.mjs`, `src/teacher-workspace.mjs` (온라인 동기화/공지 UI 연결부만)
- `supabase/migrations/` (지각 판정 스냅샷 정책 채택 시 필요 최소 마이그레이션)
- `tests/cloud-learning*.test.cjs`, `tests/cloud-grading*.test.cjs`

## 세부 과제
1. **Student 다중 문제 충돌 해결 개선**:
   - 현재 첫 번째 충돌 문제만 처리하는 대화 상자를 개선해, 충돌이 발생한 모든 문제 목록을 순차 또는 일괄(로컬 유지 / 클라우드 적용 선택) 처리하고 스냅샷 백업을 남긴다.
2. **Editor 수업 공지 작성·관리 UI**:
   - 기존 공지 API(`POST/PATCH/DELETE .../announcements`)와 연결되는 교사 작성·수정·삭제 UI를 추가한다(기존 디자인 토큰 사용, 학생 화면 표시와 일관).
3. **마감 시간 변경에 따른 지각 제출 판정 정책 반영**:
   - 사용자 결정(제출 시점 마감 기준 스냅샷 저장 vs 현재 마감 기준 유지)에 따라 DB/API 또는 UI 안내 문구를 정리한다.
4. **네트워크 단절 및 재연결 안정성 강화**:
   - 오프라인 큐(`learning` 동기화·제출 큐)가 장시간 단절, 앱 재시작, 일시적 502/503/1027 오류 후 재연결 시 중복 없이 멱등 재전송되고 사용자에게 명확한 상태를 표시하는지 검증·보완한다.
   - 개별 채점 실행 POST 후 교사 UI가 상세를 즉시 갱신해 공식 성적이 바로 반영되도록 보완한다.

## 테스트·완료 조건
- 다중 문제 충돌(3문제 동시 충돌 시 모두 해결), 공지 작성→학생 조회, 오프라인→재연결 멱등 재전송 단위·통합 테스트 추가 및 통과.
- `npm test`, `npm run build:ui`, `npm.cmd run agent:check` 통과.

## 하지 말 것
- **`fix/java-home-javapath-shim` 작업 파일(`core/java-engine.cjs` 등 Java 엔진) 수정 금지.**
- 오프라인 `.classtime`/`.classworkspace` 기본 흐름 변경 금지.
- 공통 엔진(`core/gradebook.cjs`, `core/learning.cjs`) 임의 변경 금지.

## 공통 규칙 (모든 Phase 공통)
- `AGENTS.md`가 최우선 기준이다. 최신 `origin/main`에서 새 worktree·브랜치를 만든다(`main` 직접 커밋 금지).
- 담당 디렉터리 밖을 고치지 않는다. 원격 변경 금지.
- 완료 보고는 `AGENTS.md` 10장 형식(한국어).
