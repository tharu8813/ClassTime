# Phase 10 — 운영 환경·릴리스

당신은 **Phase 10** 담당이다. 사용자가 운영 결정(Supabase 요금제·백업, 도메인, 법률 문서)을 내린 뒤에만 시작한다.

## 먼저 읽을 것
`docs/backend/COST_AND_OPERATIONS.md`(전체), Skills `classtime-deployment`, `classtime-security`, 공식 `wrangler`.

## 담당 범위
`workers/api/wrangler.jsonc`의 env 분리, 배포 워크플로(수동 승인 게이트), `docs/backend/`·Skills 운영 절차, 데스크톱 릴리스 설정의 API 주소.

## 세부 과제
1. prod 리소스 생성 **요청서**(Worker·R2·Supabase·secret 목록) — 생성은 사용자가 승인한 뒤 별도 작업.
2. 원격 마이그레이션 적용 절차서(dev → prod 순서, 사전 백업, 롤백 = 보정 마이그레이션).
3. 배포 전 점검표(바인딩 일치, `redact_query_string`, 로그 개인정보, 비용 한도).
4. DB 백업·복구 훈련 절차.

## 하지 말 것
승인 없는 리소스 생성·배포·secret 등록·DNS 변경.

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
