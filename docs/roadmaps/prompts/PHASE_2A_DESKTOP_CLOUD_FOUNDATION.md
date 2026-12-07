# Phase 2A — 데스크톱 클라우드 기반 (로그인·세션·IPC)

당신은 **Phase 2A** 담당이다. 목표: Student·Editor 앱이 온라인 계정에 안전하게 로그인하고 API를 호출할 Main 프로세스 기반과 최소 계정 UI를 만든다. Phase 1(Worker)과 병렬로 진행하므로 **가짜 HTTP 서버**로 개발·테스트한다.

## 먼저 읽을 것
`docs/backend/AUTH_ARCHITECTURE.md`(전체), `docs/backend/API_CONTRACT.md` 1장, `docs/backend/OFFLINE_SYNC.md` 1·4장, ADR 0004·0007, `docs/UI_DESIGN_SYSTEM.md`, Skills `classtime-auth`, `classtime-security`, `electron/main.cjs`(`configureOffline`, keyring), `electron/ai-ipc.cjs`(safeStorage 사용 예), `electron/ipc-security.cjs`.

## 담당 범위
`electron/cloud/**`(신규: `api-client.cjs`, `auth.cjs`, `session-store.cjs`, `status.cjs`), `electron/ipc-security.cjs`(`cloud:` 규칙만), `electron/preload.cjs`(`cloud` 노출), `electron/main.cjs`(등록 몇 줄), `src/shared/cloud-account.mjs`(신규)와 학생·교사 화면의 계정 진입점, `tests/cloud-*.test.cjs`.

## 세부 과제
1. API 클라이언트: Electron `net.fetch`, 타임아웃(연결 10초·전체 30초), 재시도 규칙(API_CONTRACT 1.12), `X-Request-Id`, `ClassTime-Client`, 오류를 계약의 오류 코드로 변환, `Authorization` 헤더를 지우는 로거.
2. Supabase Auth REST: 비밀번호 로그인, refresh 회전 저장, 동시 401 시 갱신 1회, 로그아웃(local/global). 공개 키만 사용.
3. 세션 저장: refresh token만 `safeStorage` 암호화로 앱 데이터 `cloud-session.json`(원자적 쓰기 `core/atomic-file.cjs`). 불가 시 저장 안 함 + 안내.
4. IPC `cloud:auth-state`, `cloud:auth-sign-in`, `cloud:auth-sign-out`, `cloud:auth-open-web`(허용 경로만), `cloud:status`. 미리보기·AI 튜터 창 거부. 렌더러에 토큰을 보내지 않는다.
5. UI: 계정 패널(로그인 폼·상태·로그아웃·웹 열기), 온라인/오프라인 표시. 기존 디자인 토큰·용어. "수업 파일 비밀번호"와 "ClassTime 계정"을 구분하는 문구.
6. API 기본 주소: 설치본 고정, 개발 빌드에서만 환경 변수로 변경.

## 테스트·완료 조건
- 가짜 서버로 로그인·갱신·회전·만료·오프라인·`safeStorage` 불가·로그아웃.
- IPC 응답·로그 캡처에 토큰 문자열이 없음. 역할 경계 테스트.
- 로그인하지 않은 상태에서 기존 `npm test` 전부 통과, `npm run build:ui` 통과, 계정 패널 스크린샷.

## 하지 말 것
렌더러 네트워크·CSP 변경, 새 런타임 의존성, `core/` 변경, 기존 학생 파일 로그인·교사 비밀번호 변경, 워크스페이스 동기화·게시·제출 기능(4C·5·6 담당).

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
