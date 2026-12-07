# Phase 2B — 웹 계정 페이지

당신은 **Phase 2B** 담당이다. 목표: 메일 링크(가입 확인·비밀번호 재설정)와 가입·계정 삭제 요청을 처리하는 정적 웹 페이지를 만든다. 배포 도메인이 정해지기 전에는 **로컬 미리보기까지만** 한다.

## 먼저 읽을 것
`docs/backend/AUTH_ARCHITECTURE.md` 3장, `docs/backend/EMAIL_ARCHITECTURE.md` 1·2장, `docs/UI_DESIGN_SYSTEM.md`, `site/`(기존 홈페이지 스타일 참고), Skills `classtime-auth`, `classtime-security`, 공식 `supabase`.

## 담당 범위
`web/account/**`(신규), 필요하면 `.github/workflows/`에 웹 빌드 검사 작업 하나.

## 세부 과제
1. supabase-js(공개 키) 기반 가입(`signUp`, `emailRedirectTo`), `/auth/confirm`(`verifyOtp` + `token_hash`, 처리 후 URL에서 매개변수 즉시 제거), `/account/recover`(재설정 요청·새 비밀번호), 완료 후 "앱으로 돌아가 로그인" 안내(웹 세션을 앱에 넘기지 않음).
2. 개인정보·약관 동의와 연령 확인 자리(문구는 사용자 결정 — 자리표시자로 두고 보고).
3. 한국어·접근성(라벨·대비), 외부 스크립트는 고정 버전·SRI.

## 테스트·완료 조건
로컬 미리보기 스크린샷, 링크 처리 단위 테스트(Mock Auth), 비밀값 없음.

## 하지 말 것
서버 전용 표 접근, secret 키, Supabase 대시보드 설정 변경(요청서로 보고), 배포, 데스크톱 코드 수정.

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
