# Phase 4A — R2 저장소

당신은 **Phase 4A** 담당이다. 목표: 예약→업로드→검증→다운로드→삭제 요청의 저장소 API와 데스크톱 업로드 클라이언트를 만든다.

## 먼저 읽을 것
`docs/backend/STORAGE_ARCHITECTURE.md`(전체), ADR-0006, `docs/backend/API_CONTRACT.md` 2.7, Skills `classtime-storage`, `classtime-security`, 공식 `wrangler`, `workers-best-practices`.

## 담당 범위
`workers/api/src/storage/**`, `workers/api/src/routes/storage.ts`와 서비스·저장소 함수, `supabase/migrations/`(M-08 `api.reserve_storage_object`·`api.complete_storage_object` 새 파일), `supabase/tests/`, `electron/cloud/storage.cjs`(신규), 매니페스트 모듈(Worker `storage/manifest.ts`, 데스크톱 `electron/cloud/manifest.cjs`), 테스트.

## 세부 과제
1. 키 생성기(용도 14종, 문서 2장 표 그대로) + 단위 테스트.
2. `POST /v1/storage/uploads`(범위별 권한, 25 MB 상한, `alreadyStored`), `PUT /v1/storage/uploads/{id}`(R2 `put`의 `sha256` 검증, 크기 확인, 완료 RPC), `GET /v1/storage/objects/{id}`(권한 후 스트리밍, ETag=SHA-256), `DELETE`(delete_pending), `GET /v1/storage/usage`.
3. 불투명 `objectId` 변환.
4. 매니페스트 v1 형식과 양쪽 구현, 계약 테스트로 일치.
5. 정리·예약 만료 작업 함수(Cron 등록은 Phase 7의 작업 레지스트리에 한 줄, 플래그 꺼짐 상태).
6. 데스크톱: 해시 계산, 업로드·재시도·다운로드 후 해시 재검증.

## 테스트·완료 조건
로컬 R2 에뮬레이션으로 왕복·해시 일치, 실패 시나리오(TEST_STRATEGY 2.4), 다른 학생·기관 범위 거부.

## 하지 말 것
원격 R2 쓰기·설정 변경·공개 접근·CORS, 서명 URL 도입(새 ADR 없이), 워크스페이스 초안·게시·제출 로직(4C·5·6).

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
