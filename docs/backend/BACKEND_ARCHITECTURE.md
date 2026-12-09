# ClassTime 2.0 백엔드 아키텍처

> 상태: **확정된 설계(2026-12-08)** · 구현: **Phase 1 Worker 기반**(`workers/api`, 배포 전 — 이슈 #96) · 기준 커밋 `9e55613`(PR #93 병합 후 `main`)
> 아래 2026-12-08 조사·구성도는 역사적 설계 기준이며 현재 배포 상태를 나타내지 않는다. 후속 도메인·통합 상태는 [DEV_EXTERNAL_INTEGRATION_RUNBOOK.md](DEV_EXTERNAL_INTEGRATION_RUNBOOK.md), 운영 범위는 [PRIVATE_CLASSROOM_POLICY.md](PRIVATE_CLASSROOM_POLICY.md), 로컬 복구 기록은 [LOCAL_RESCUE_AUDIT_2026-12-10.md](LOCAL_RESCUE_AUDIT_2026-12-10.md)를 우선한다.
> 이 문서는 설계 묶음의 입구다. 세부는 아래 문서와 ADR이 기준이며, 서로 다르면 ADR → 이 문서 → 세부 문서 순으로 따르고 어긋난 쪽을 고친다.

| 문서 | 내용 |
|---|---|
| [API_CONTRACT.md](API_CONTRACT.md) · [openapi.yaml](openapi.yaml) | 공통 API 규격, 기능별 API 목록과 계약 |
| [AUTH_ARCHITECTURE.md](AUTH_ARCHITECTURE.md) | 계정·로그인·세션·토큰 |
| [DATABASE_ACCESS.md](DATABASE_ACCESS.md) | API별 DB 접근 방식과 최소 권한, 계획된 마이그레이션 |
| [STORAGE_ARCHITECTURE.md](STORAGE_ARCHITECTURE.md) | R2 객체 키, 업로드·다운로드, 용량 |
| [OFFLINE_SYNC.md](OFFLINE_SYNC.md) | 오프라인 우선, 기준 원본, 동기화·충돌 |
| [EMAIL_ARCHITECTURE.md](EMAIL_ARCHITECTURE.md) | Resend, Auth 메일, 발송 큐, 결제 공통 구조 |
| [COST_AND_OPERATIONS.md](COST_AND_OPERATIONS.md) | 무료 한도, 비용 절감, 운영·장애·백업 |
| [TEST_STRATEGY.md](TEST_STRATEGY.md) | 테스트·보안 검증 |
| [adr/](adr/README.md) | 아키텍처 결정 기록 |
| [../roadmaps/CLASSTIME_2_DEVELOPMENT.md](../roadmaps/CLASSTIME_2_DEVELOPMENT.md) | 개발 Phase와 에이전트 프롬프트 |

DB 구조 자체는 기존 문서가 기준이다: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md), [DATABASE_SECURITY.md](DATABASE_SECURITY.md), [DATABASE_FUNCTIONS.md](DATABASE_FUNCTIONS.md), [DATABASE_RELATIONSHIPS.md](DATABASE_RELATIONSHIPS.md), [DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md).

## 1. 조사 결과: 무엇이 있고 무엇이 없나 (2026-12-08)

상태 표기: **[구현]** 앱에서 동작 · **[DB만]** Supabase에만 있음 · **[인프라만]** 빈 리소스만 있음 · **[미구현]**

| 영역 | 상태 | 확인한 근거 |
|---|---|---|
| Student·Editor 데스크톱 앱, 공통 엔진(`core/`), 로컬 실행·채점·제출·성적 | [구현] | 저장소 소스, `tests/` 153개 파일 |
| 로컬 파일 `.classworkspace`(SQLite `user_version 4`) `.classtime` `.classresult` | [구현] | `docs/FILE_FORMAT.md` |
| 로컬 파일 인증(학생 파일 비밀번호, 교사 워크스페이스 비밀번호), `safeStorage` 사용 | [구현] | `electron/main.cjs` keyring, `electron/ai-ipc.cjs` |
| 렌더러 네트워크 차단 | [구현] | `electron/main.cjs` `configureOffline()`가 http/https/ws 전부 취소 |
| IPC 역할 경계 | [구현] | `electron/ipc-security.cjs` |
| Supabase 스키마: 표 78·뷰 17·정책 9·함수 85(public 6 + private 79) | [DB만] | MCP 읽기(이 문서 작성일). 원격 마이그레이션 34개 = 저장소 34개 + 저장소 전용 Auth baseline 1개 |
| 클라이언트 접근: 카탈로그 6표 읽기, 자기 `profiles`·`user_roles` 읽기, 자기 `profiles` 3개 열 수정 | [DB만] | `pg_class.relacl`·열 ACL 조회 |
| 서비스 플래그 5개(`maintenance_mode`, `ai_support`, `email_dispatch`, `payment_checkout`, `automatic_storage_cleanup`) 모두 꺼짐 | [DB만] | `public.service_feature_flags` |
| Worker `classtime-api-dev` | [인프라만] | 대시보드 Hello World, 바인딩 `CLASSTIME_STORAGE`·`RESEND_API_KEY`·`SUPABASE_URL`·`SUPABASE_PUBLISHABLE_KEY`, `workers.dev` 켜짐, 로그 `redact_query_string: false` |
| R2 `classtime-dev` | [인프라만] | 객체 0, CORS 없음, 수명 주기 = 기본 "미완료 멀티파트 7일 후 중단" 1개 |
| Resend | [인프라만] | 도메인 0, 웹훅 0 |
| Worker 소스, API, 앱 로그인, 온라인 게시·동기화, 메일, 결제 연동 | [미구현] | 조사 시점(2026-12-08) 저장소에 `workers/`·`packages/`·`wrangler.*` 없음. 이후 Phase 1이 `workers/api`(경로 4개, 배포 전)를 추가 |
| CI에서 DB 재구축 회귀 | [구현] | `.github/workflows/cloud-database-replay.yml`(Supabase 로컬 스택 + `supabase/tests/*.sql`) |

## 2. 전체 구성

```
 ┌───────────── 사용자 PC (오프라인 우선) ─────────────┐
 │ Renderer (src/)  ── 네트워크 차단, 토큰 없음          │
 │     │ 제한된 IPC (cloud:* 채널, 결과만)              │
 │ Main process (electron/)                            │
 │   electron/cloud/ ─ API 클라이언트, 세션 보관(safeStorage),│
 │                     동기화 대기열(앱 데이터 SQLite)    │
 │   core/ 공통 엔진 ─ 실행·채점·파일 형식 (변경 없음)    │
 └──────────────│───────────────────────────────────────┘
                │ HTTPS  Authorization: Bearer <Supabase access token>
 ┌──────────────▼─────────── Cloudflare ────────────────┐
 │ Worker classtime-api(-dev)  (TypeScript + Hono + Zod) │
 │   인증(JWKS 검증) → 권한 → 서비스 → 저장소 계층        │
 │   바인딩: R2 CLASSTIME_STORAGE, Rate Limit, Cron        │
 │ Web(계정 페이지, 정적)  classtime-web(-dev) [계획]       │
 └───────│─────────────────│──────────────│──────────────┘
         │ PostgREST/RPC   │ R2 binding   │ HTTPS
 ┌───────▼────────┐  ┌─────▼─────┐  ┌─────▼─────┐   ┌────────────┐
 │ Supabase Auth  │  │ R2 버킷   │  │ Resend    │   │ 결제 대행사 │
 │ + Postgres 17  │  │ (비공개)  │  │ (발송)    │   │ [미정]      │
 └────────────────┘  └───────────┘  └───────────┘   └────────────┘
```

## 3. 구성 요소별 책임과 신뢰 경계

| 구성 요소 | 책임 | 신뢰 수준 | 가질 수 있는 비밀 | 하면 안 되는 일 |
|---|---|---|---|---|
| Renderer (Student/Editor 화면) | 화면, 사용자 입력 | **신뢰 안 함** | 없음 | 네트워크 호출, 토큰 보관, 서버 결과를 권한 근거로 쓰기 |
| Electron Main | 로컬 파일·실행·채점, API 호출, 세션 보관, 동기화 대기열 | 사용자 PC 범위에서 신뢰 | Supabase 공개 키, 사용자 refresh token(`safeStorage` 암호화) | 서버 secret 키 보관, 서버 판정 대신 하기 |
| 공통 API 클라이언트(`electron/cloud/`) | 요청 ID·재시도·타임아웃·오류 변환 | Main과 같음 | 위와 같음 | 렌더러에 토큰 전달 |
| ClassTime Web(계정 페이지) | 이메일 인증 완료, 비밀번호 재설정, 계정 삭제 요청 | **신뢰 안 함**(브라우저) | 공개 키 | 서버 전용 표 접근 |
| 관리자 웹 [후순위] | 운영 조회·조치 | 신뢰 안 함 + `admin` 역할 + MFA | 공개 키 | 학생 코드·개인정보 대량 조회 |
| Worker API | 인증·권한 판정, 업무 규칙, DB·R2·메일 호출 | **신뢰된 서버** | Supabase secret 키, 입장 코드 HMAC 키, Resend 키, 결제 웹훅 secret | 클라이언트가 보낸 사용자 ID·역할 신뢰, 비밀값 로그 |
| Supabase Auth | 계정, 비밀번호, 세션, JWT 발급 | 신뢰 | – | – |
| Supabase Postgres | 무결성(가드 트리거 100여 개), RLS, 감사 | 최종 방어선 | – | – |
| R2 | 파일 본문(비공개) | 신뢰 | – | 공개 접근 |
| Resend | 메일 전달 | 외부 | – | 본문을 DB에 저장 |
| 결제 대행사 [미정] | 결제·환불 | 외부. 웹훅은 서명 검증 후에만 | – | – |

원칙:
1. **권한 판정은 두 번**: Worker가 먼저 판정하고(빠른 403, 한국어 오류), DB 가드 트리거가 다시 막는다(`private.can_edit_workspace` 등). Worker만 믿지 않고 DB만 믿지도 않는다.
2. **사용자 ID는 검증된 JWT `sub`에서만** 온다. 요청 본문의 `userId`·`role`·`billingAccountId`는 대상 지정 용도로만 받고 권한 근거로 쓰지 않는다.
3. **렌더러는 계속 오프라인이다.** `configureOffline()`와 CSP를 바꾸지 않는다. 모든 원격 호출은 Main의 `electron/cloud/`가 한다.
4. **로컬 기능은 백엔드에 의존하지 않는다.** 로그인하지 않아도, 서버가 죽어도 기존 기능은 그대로다([OFFLINE_SYNC.md](OFFLINE_SYNC.md)).

## 4. 데이터 흐름 (대표)

| 흐름 | 경로 |
|---|---|
| 로그인 | Renderer 폼 → IPC `cloud:auth-sign-in` → Main → Supabase Auth `/auth/v1/token` → 토큰은 Main에만, 렌더러엔 프로필 요약만 |
| 일반 API | Main → Worker(`Authorization`) → JWT 검증 → (필요 시) `public.verify_live_session` → 권한 → Supabase(PostgREST/RPC) |
| 파일 업로드 | Main → Worker `POST /v1/storage/uploads`(예약) → `PUT /v1/storage/uploads/{id}`(본문) → R2 put(`sha256` 검증) → `storage_objects.ready` |
| 수업 게시 | Editor → 초안 동기화 → 스냅샷 생성·봉인 → `publications` 상태 변경 → 입장 코드 발급 |
| 학생 참여 | Student → `POST /v1/enrollments:join`(코드, 속도 제한) → 활성 수강 → 게시본 다운로드 → 로컬 `.classtime` 생성 |
| 제출 | Student → 제출 매니페스트 업로드 → `POST /v1/submissions`(`Idempotency-Key`) → 교사 재채점 → `grading_runs`·`grades` |
| 메일 | API가 `email_deliveries`에 `queued` 기록 → Cron Worker가 임대 후 Resend 호출 |

## 5. 장애 시 동작

| 장애 | 데스크톱 | Worker |
|---|---|---|
| 인터넷 없음 | 로컬 기능 전부 동작. 온라인 메뉴는 "오프라인" 표시, 동기화는 대기열에 보관 | – |
| Worker 다운·5xx | 재시도(지수 백오프, 최대 3회) 후 대기열 유지. 사용자 작업은 로컬에 저장됨 | – |
| Supabase 다운 | 위와 같음 | `503 upstream_unavailable`, `Retry-After` |
| Supabase 무료 프로젝트 일시 중지(1주 비활성) | 위와 같음 | 같음. 운영 환경은 일시 중지되지 않게 해야 함([COST_AND_OPERATIONS.md](COST_AND_OPERATIONS.md)) |
| R2 실패 | 업로드 재시도(예약 만료 전), 다운로드는 다음 실행 때 | 예약은 만료 후 정리 대상 |
| Resend 실패 | 영향 없음 | `email_deliveries` 재시도, 한도 초과 시 다음 날로 |
| 토큰 만료·세션 폐기 | 재로그인 요청. 로컬 작업 영향 없음 | 401 `session_expired`/`session_revoked` |
| 유지보수 모드(`maintenance_mode`) | 온라인 기능만 안내 | 읽기 전용 응답 또는 503 |
| 클라이언트가 너무 오래됨 | 업데이트 안내, 로컬 기능 유지 | 426 `client_upgrade_required` |

## 6. 기술 스택 결정 요약 (근거: [adr/](adr/README.md))

| 결정 | 선택 | ADR |
|---|---|---|
| API 런타임 | Cloudflare Workers, TypeScript, Hono, Zod | [ADR-0001](adr/0001-worker-stack.md) |
| 저장소 구조 | `workers/api/`(독립 npm 프로젝트), `packages/api-contract/`(TS 소스), 데스크톱 클라이언트는 `electron/cloud/`(CJS) | [ADR-0002](adr/0002-repository-layout.md) |
| API 계약 | REST + OpenAPI 3.1 설계 우선(`docs/backend/openapi.yaml`이 기준) | [ADR-0003](adr/0003-api-contract-first.md) |
| 인증 | Supabase Auth, 앱 내 비밀번호 로그인은 Main에서, 메일 링크는 웹 페이지(`token_hash`), 소셜 로그인은 루프백 PKCE | [ADR-0004](adr/0004-desktop-auth.md) |
| DB 접근 | 사용자 JWT+RLS(공개·본인 데이터) / secret 키 + 범위 제한 저장소 계층 + 원자적 `api` RPC(업무 데이터) | [ADR-0005](adr/0005-database-access.md) |
| 파일 업로드 | Worker 경유 + R2 `sha256` 검증, 서명 URL은 보류 | [ADR-0006](adr/0006-storage-upload.md) |
| 오프라인·동기화 | 로컬 우선, 명시적 동기화, 낙관적 동시성(revision), 자동 덮어쓰기 금지 | [ADR-0007](adr/0007-offline-first-sync.md) |
| 비동기 작업 | Cron + DB 임대(outbox). Queues는 보류 | [ADR-0008](adr/0008-background-jobs.md) |

## 7. 환경

| 환경 | Worker | R2 | Supabase | 상태 |
|---|---|---|---|---|
| local | `wrangler dev`(로컬 R2 에뮬레이션) | `.wrangler/state` | 로컬 스택 또는 Mock(아래) | Phase 1에서 구성 |
| dev | `classtime-api-dev` | `classtime-dev` | 현재 프로젝트 `ubwtikzzocuusknonxwp` | 리소스만 있음 |
| prod | `classtime-api`(계획) | `classtime-prod`(계획) | 별도 프로젝트(계획) | 사용자 결정 필요 |

Docker·WSL2가 없는 개발 PC에서는 Supabase를 **Mock**(Worker 단위 테스트)으로, 실제 DB 동작은 **CI의 일회용 Supabase 스택**으로 검증한다([TEST_STRATEGY.md](TEST_STRATEGY.md)). 원격 dev DB를 테스트로 초기화하거나 오염시키지 않는다.

## 8. 하지 않기로 한 것

- 렌더러에서 Supabase·Worker 직접 호출(CSP·`configureOffline` 유지)
- 데스크톱 앱에 secret 키 포함, Supabase 클라이언트로 서버 전용 표 직접 쓰기
- 모든 API를 하나의 광범위한 서버 권한 함수로 처리
- 기존 `.classworkspace`·`.classtime`·`.classresult` 형식 변경, 오프라인 배포·제출 제거
- 공통 엔진(`core/`)의 이동·대규모 리팩터링
