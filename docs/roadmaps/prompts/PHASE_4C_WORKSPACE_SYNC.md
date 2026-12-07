# Phase 4C — 클라우드 워크스페이스 초안 동기화 (Editor)

당신은 **Phase 4C** 담당이다. 목표: 교사가 로컬 `.classworkspace`를 클라우드 초안과 **명시적으로** 동기화하고, 충돌 시 아무것도 자동으로 덮어쓰지 않게 한다.

## 먼저 읽을 것
`docs/backend/OFFLINE_SYNC.md`(전체), ADR-0007, `docs/backend/API_CONTRACT.md` 2.5(워크스페이스 부분), `docs/FILE_FORMAT.md`, `docs/SHARED_ENGINE.md`, Skills `classtime-workspace`, `classtime-database`(로컬 SQLite 규칙), `classtime-storage`.

## 담당 범위
`workers/api/src/{routes,services,db}/workspaces*`, `supabase/migrations/`(`api.apply_draft_changes` 새 파일), `supabase/tests/`, `electron/cloud/sync/**`(대기열·변경 계산), `core/workspace-store.cjs`의 `user_version 5` 마이그레이션(**새 `cloud_link` 표 추가만**), 교사 화면 동기화 메뉴, 테스트.

## 세부 과제
1. API: 워크스페이스 목록·연결 생성(`legacy_id`), 헤더·초안 조회, 변경 묶음 PATCH(`If-Match`), 휴지통·복원, 버전, 공유.
2. 데스크톱: 로컬↔클라우드 변경 계산, 파일 업로드는 Phase 4A 클라이언트 사용(없으면 Mock), 동기화 대기열(앱 데이터 SQLite), 409 처리 UI(로컬 유지 / 서버본을 새 파일로 / 백업 후 교체).
3. 로컬 SQLite 4→5 마이그레이션과 이전 버전 호환 테스트.

## 테스트·완료 조건
409에서 로컬 파일 바이트 불변, 가져오기 전 자동 백업, 재시작 후 대기열 재전송, 4→5 호환, Editor 회귀 전체.

## 하지 말 것
로컬 파일 자동 덮어쓰기, 기존 로컬 표·형식 변경, 학생 프로그램 수정, 게시·스냅샷(Phase 5), 저장소 API 구현(4A).

## 공통 규칙 (모든 Phase 공통 — 그대로 지킬 것)
- 저장소: ClassTime. 먼저 `AGENTS.md`를 읽고 그 규칙이 이 프롬프트보다 우선한다. 설계 기준은 `docs/backend/BACKEND_ARCHITECTURE.md`, ADR(`docs/backend/adr/`), 로드맵 `docs/roadmaps/CLASSTIME_2_DEVELOPMENT.md`.
- 최신 `origin/main`에서 새 worktree·브랜치를 만든다. `main`에 직접 커밋·병합하지 않는다. 커밋·푸시·PR은 사용자가 요청했을 때만.
- **담당 범위 밖의 기능을 만들지 않는다.** 다른 Phase의 API·화면·마이그레이션이 필요하면 직접 만들지 말고 가짜(Mock)로 대신한 뒤 보고서에 "필요한 선행 작업"으로 적는다. 이미 있는 헬퍼·모듈을 찾은 뒤에 새로 만든다.
- 공유 파일은 로드맵 2.1 표의 규칙만 따른다(소유 Phase가 아니면 항목 추가만).
- API 계약은 `docs/backend/openapi.yaml`이 기준이다. 계약을 바꿔야 하면 같은 PR에서 YAML·`docs/backend/API_CONTRACT.md`를 고치고 이유를 적는다. 구현한 경로만 `x-status: implemented`.
- 금지(원격): 원격 Supabase 쓰기·마이그레이션 적용, secret 생성·등록, Worker 배포, R2 객체 쓰기·삭제·설정 변경, Resend 발송·도메인·API 키, DNS, 결제 서비스 가입, Codex 실행. 필요하면 멈추고 요청 내용을 정리해 보고한다.
- 금지(로컬): 오프라인 기능 제거·변경, 렌더러 네트워크 허용·CSP 완화, IPC 역할 경계 완화, `core/` 이동·대규모 리팩터링, 비밀값 출력·커밋, 학생 개인정보를 로그·테스트 픽스처에 실명으로.
- Supabase 사실은 MCP 읽기 전용 SELECT로 재확인한 것만 쓴다(`classtime-database` Skill). 원격 dev DB를 테스트 대상으로 쓰지 않는다.
- 검증: 변경 범위 테스트 + `npm test`(데스크톱을 건드렸으면) + `npm test --prefix workers/api`(Worker를 건드렸으면) + `npm.cmd run agent:check` + `npm.cmd run agent:sync`. 실행 못 한 검증은 이유와 함께 보고.
- 완료 보고: `AGENTS.md` 10장 형식(한국어).
