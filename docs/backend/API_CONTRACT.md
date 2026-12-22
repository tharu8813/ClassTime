# ClassTime 2.0 API 계약

> 상태: **설계 확정** (2026-12-08) · 기계 판독 계약: [openapi.yaml](openapi.yaml) · 결정 근거 [ADR-0003](adr/0003-api-contract-first.md)
> **구현(`workers/api`, 배포 전):** Phase 1 — GET `/v1/health`, `/v1/version`, `/v1/client-compat`, `/v1/me`. Phase 3 — PATCH `/v1/me/profile`, GET `/v1/me/entitlements`, GET `/v1/me/sessions`, POST `/v1/me/sessions:revoke-all`, POST `/v1/me/roles:request-teacher`(비활성 플래그), GET `/v1/catalog/plans`·`features`·`addons`, POST `/v1/billing/trial:claim`. Phase 4A — `/v1/workspaces*` 12개, `/v1/storage/*` 5개([WORKSPACE_API_CONTRACT.md](WORKSPACE_API_CONTRACT.md)). Phase 5A — 게시·수강 14개. Phase 6A — 학습·제출·채점·성적표·공지 21개([LEARNING_SUBMISSION_API_CONTRACT.md](LEARNING_SUBMISSION_API_CONTRACT.md)). 나머지는 모두 `planned`. 경로를 구현하면 `openapi.yaml`의 `x-status`를 `implemented`로 바꾸고 이 문서 표의 상태 열도 바꾼다.
> 표·함수 이름은 원격 DB(마이그레이션 `20261207163617`)에서 확인한 것만 쓴다. `api.*` 함수는 계획([DATABASE_ACCESS.md](DATABASE_ACCESS.md) 6장).

## 1. 공통 규격

### 1.1 기본 주소와 버전
- dev: `https://api-dev.class-time.app` 및 기존 별칭 `https://classtime-api-dev.classtime.workers.dev`. 두 주소는 `workers/api/wrangler.jsonc`에 보존한다(`workers_dev: true`, 맞춤 도메인 route). 실제 배포는 별도 승인 필요. 설치본의 환경별 설정 원칙은 유지한다.
- 계정 웹 CORS: 정확히 `https://account-dev.class-time.app`, `https://classtime-account-dev.pages.dev`만 허용한다. credentials 및 와일드카드 Origin은 허용하지 않으며 API 인증·인가와 별개다. 데스크톱의 Origin 없는 호출은 유지한다. 운영자 콘솔 Origin `https://admin-dev.class-time.app`은 `/v1/admin/*` 경로에서만 허용하며, 그 `pages.dev` 주소는 허용하지 않는다.
- 모든 경로는 `/v1/…`. 버전 없는 경로는 404.
- 응답 헤더 `ClassTime-Api-Version: 1.<minor>`(하위 호환 추가 시 minor 증가).

### 1.2 경로 명명
- 리소스는 kebab-case 복수 명사: `/v1/workspaces/{workspaceId}/lessons`. ID는 UUID(문자열).
- CRUD로 표현되지 않는 동작은 `:동사`: `/v1/enrollments:join`, `/v1/publications/{id}:publish`.
- 현재 사용자 리소스는 `/v1/me/...`.
- JSON 필드는 camelCase. DB의 snake_case는 Worker가 변환한다.

### 1.3 HTTP 메서드
| 메서드 | 의미 | 멱등 |
|---|---|---|
| GET | 조회 | 예 |
| POST | 생성, 동작 | `Idempotency-Key`로 멱등 |
| PATCH | 부분 수정(JSON Merge Patch) | `If-Match` 필수(동시 수정 대상) |
| PUT | 업로드 본문(저장소)만 | 예(같은 키·해시) |
| DELETE | 삭제·폐기(대부분 상태 변경) | 예 |

### 1.4 요청·응답 형식
- 요청: `Content-Type: application/json; charset=utf-8`(업로드 본문은 `application/octet-stream`).
- 성공: `{ "data": … }` (목록은 `{ "data": [...], "page": { "nextCursor": "…" | null } }`).
- 실패: `{ "error": { "code": "…", "message": "한국어 문장", "requestId": "…", "details": [ { "field": "title", "issue": "too_long" } ] } }`
- 시간은 ISO 8601 UTC(`2026-12-08T03:00:00Z`), 금액은 KRW 정수(`…Krw`), 바이트는 정수.
- `null`과 필드 없음은 구분한다(PATCH에서 `null` = 지우기).

### 1.5 공통 오류 코드와 HTTP 상태
| HTTP | code | 상황 |
|---|---|---|
| 400 | `invalid_request` | 형식·스키마 오류(`details`에 필드) |
| 401 | `unauthorized` / `token_expired` / `session_revoked` | 인증 없음·만료·폐기 |
| 403 | `forbidden` / `role_required` / `plan_required` / `read_only_account` | 권한·역할·요금제 부족, 결제 계정 읽기 전용 |
| 404 | `not_found` | 없음 **또는 볼 권한 없음**(존재 여부를 숨김) |
| 409 | `conflict` / `revision_conflict` / `idempotency_conflict` / `state_conflict` | 동시 수정, 같은 키 다른 본문, 상태 전이 불가 |
| 410 | `gone` | 폐기된 API·만료된 초대 |
| 412 | `precondition_failed` | `If-Match` 누락 |
| 413 | `payload_too_large` | 본문 크기 초과 |
| 415 | `unsupported_media_type` | |
| 422 | `quota_exceeded` / `limit_exceeded` | 저장 용량·게시 수·학생 수 한도 |
| 426 | `client_upgrade_required` | 지원하지 않는 앱 버전 |
| 429 | `rate_limited` | `Retry-After` 포함 |
| 500 | `internal` | 스택·SQL·외부 오류 원문 금지 |
| 502/503 | `upstream_unavailable` / `maintenance` | Supabase·R2·Resend 실패, 유지보수 |
| 504 | `upstream_timeout` | |

DB 가드 예외 → 오류 코드 매핑은 `workers/api/src/errors.ts`에 표로 둔다(예: `Storage quota exceeded` → 422 `quota_exceeded`, `Billing account is read-only` → 403 `read_only_account`).

### 1.6 헤더
| 헤더 | 방향 | 규칙 |
|---|---|---|
| `Authorization: Bearer <access token>` | 요청 | 인증 API 전부 |
| `X-Request-Id` | 양방향 | 클라이언트가 UUID를 보내면 그대로, 없으면 Worker가 생성. 모든 응답·로그·감사 기록에 포함 |
| `Idempotency-Key` | 요청 | 상태를 바꾸는 POST에 필수(UUID). 24시간 동안 같은 키 + 같은 본문 → 같은 결과, 다른 본문 → 409 `idempotency_conflict` |
| `If-Match: "<revision>"` / `ETag` | 양방향 | 동시 수정 대상 리소스 |
| `ClassTime-Client: student/2.1.0 (win32-x64)` | 요청 | 클라이언트 호환성 판정. 개인정보 없음 |
| `Retry-After` | 응답 | 429·503. 오류를 던진 쪽이 값을 정하지 않으면 공통 오류 처리기가 429는 60초, 503은 30초를 넣는다 |
| `Cache-Control` | 응답 | 카탈로그 `public, max-age=300`, 그 밖 `no-store` |

### 1.7 페이지네이션·검색·필터
- 커서 방식: `?limit=50&cursor=<불투명 문자열>`. `limit` 기본 50, 최대 200. 커서는 (정렬 키, id)를 base64url로 감싼 값이며 클라이언트가 해석하지 않는다.
- 필터는 명시적 쿼리 매개변수만(`?status=active&problemId=…`). 임의 필드 필터·정렬 문자열(`order=`)은 받지 않는다.
- 검색은 `?q=`(최대 100자, 앞뒤 공백 제거) — 이름 검색은 교사·기관 관리자 API에만, 결과는 권한 범위 안에서만.
- **쿼리 문자열에 개인정보·토큰·입장 코드를 넣지 않는다**(Worker 로그 `redact_query_string: false`). 입장 코드·초대 토큰은 본문으로 보낸다.

### 1.8 입력 검증
- 모든 요청 본문·매개변수를 Zod 스키마로 검증(알 수 없는 필드 거부: `strict`).
- 문자열 길이 상한은 DB CHECK와 같게(예: 프로필 이름 100자). 제어 문자 거부.
- UUID 형식 검사 후 DB 호출(잘못된 ID로 DB를 부르지 않음).

### 1.9 요청 크기 제한
| 대상 | 상한 |
|---|---|
| JSON 본문 기본 | 64 KiB |
| 초안 일괄 동기화(`PATCH` 묶음) | 1 MiB |
| 업로드 본문(`PUT /v1/storage/uploads/{id}`) | 25 MB (`core/package-engine.cjs` 압축 상한 25,000,000 bytes와 같음) |
초과 시 413. `Content-Length`가 없거나 상한을 넘으면 본문을 읽기 전에 거부한다.

### 1.10 Rate limiting
- Workers Rate Limiting 바인딩(근사치, 위치별)으로 1차 제한. 키는 `userId`(인증) 또는 `CF-Connecting-IP` 해시(비인증).

| 범주 | 한도(초기값) |
|---|---|
| 비인증(health 제외) | IP당 60회/60초 |
| 인증 일반 | 사용자당 120회/60초 |
| 파일 전송(업로드 예약·본문 PUT·객체 GET) | 사용자당 200회/10초, `Retry-After: 10`. 일반 한도와 따로 센다 |
| 입장 코드 시도 `enrollments:join` | 사용자당 10회/60초 + 코드 실패 누적 시 DB 기록으로 1시간 잠금 |
| 초대 수락·메일 재발송 | 사용자당 5회/60초 |
- 엄격한 전역 제한이 필요해지면 Durable Object로 옮긴다(공식 문서 권고).

### 1.11 Idempotency
- 저장: DB의 `request_id` UNIQUE 열이 있는 리소스는 그 열을 키로 쓴다. 없는 동작은 `automation_runs` 같은 표를 쓰지 않고 Worker Cache API에 24시간 결과를 보관(최선 노력) — 부작용이 큰 동작은 반드시 DB 키가 있는 경로로 설계한다.
- 오프라인 대기열은 처음 만든 키를 재전송 때 그대로 쓴다.
- 비공개 운영의 `POST /v1/enrollments:join`은 캐시 hit 시 동일 키·본문 충돌 검사 이후 현재 본인의 수강 정보를 기존 읽기 RPC로 재조회한다. 이전 성공은 참여 권한 증명이 아니다. active/pending은 현재 DTO와 원래 HTTP 성공 코드, withdrawn/rejected는 현재 DTO와 200, blocked는 403, 없는 등록은 404. 최대 1000개 범위에서 찾지 못하고 페이지가 남거나 DB 조회 실패하면 stale 성공 대신 오류로 종료한다. 캐시 hit에서 재가입/쓰기 RPC를 호출하지 않는다. 캐시 miss/만료는 기존 DB join 정책을 따른다.
- `POST /v1/enrollments/{enrollmentId}:withdraw`의 캐시 hit도 현재 본인 수강 정보를 재조회한다. withdrawn이면 현재 DTO와 200, blocked면 403, 없으면 404, 재참여 등으로 상태가 달라졌으면 409 `state_conflict` (`enrollment_status_changed`). 이전 취소를 다시 실행하지 않으며, 새로운 취소 의도는 새 키를 사용한다. 위 조회 상한 및 오류 처리 동일. 캐시 miss/만료에서 DB 자체의 영구 멱등성을 보장하지 않는다.
- 고객 문의 `POST /v1/support/tickets`·`.../messages`는 `Idempotency-Key`를 DB `request_id`(요청자·문의별 UNIQUE)로도 쓴다. 캐시가 없거나 만료된 재시도에서 이미 저장된 문의·메시지가 있으면 같은 내용일 때 저장된 결과를 돌려주고(문의 첫 메시지가 빠졌으면 채운다), 다른 내용이면 409 `idempotency_conflict`. 캐시 hit 응답에는 `Idempotent-Replayed: true`를 붙인다.

### 1.12 타임아웃·재시도
| 구간 | 타임아웃 | 재시도 |
|---|---|---|
| 데스크톱 → Worker | 연결 10초, 전체 30초(업로드 120초) | 네트워크 오류·502·503·504·429만, 지수 백오프(1·2·4초 + 지터), 최대 3회. POST는 `Idempotency-Key`가 있을 때만 |
| Worker → Supabase | 8초 | 읽기만 1회 |
| Worker → Resend | 10초 | Cron이 다음 주기에 재시도(`next_attempt_at`) |
| Worker → R2 | 바인딩 기본 | 없음(클라이언트가 재시도) |

### 1.13 동시 수정·충돌
- 대상 리소스는 `revision`(정수)을 응답에 포함하고 `ETag: "<revision>"`을 보낸다. 수정 요청은 `If-Match`가 필수, 다르면 409 `revision_conflict` + `details.currentRevision`.
- 클라이언트는 자동으로 덮어쓰지 않는다([OFFLINE_SYNC.md](OFFLINE_SYNC.md) 6장).

### 1.14 폐기·하위 호환
- 필드 추가·선택 매개변수 추가·새 오류 코드 추가는 하위 호환(클라이언트는 모르는 필드·코드를 무시해야 함).
- 필드 삭제·의미 변경·필수화는 깨지는 변경 → 새 경로 또는 `/v2`.
- 폐기 예정 경로: 응답 헤더 `Deprecation: true`, `Sunset: <날짜>`, `openapi.yaml` `deprecated: true`. 최소 **데스크톱 2개 릴리스 + 90일** 유지 후 410.
- `GET /v1/client-compat`가 최소 지원 앱 버전을 알려 주고, 미만이면 426. 로컬 기능은 계속 동작한다.

## 2. API 목록

열 설명 — **역할**: `public`(비로그인), `user`(로그인 아무나), `student`, `teacher`, `org-admin`(기관 owner/admin), `admin`(서비스 관리자). **DB**: 등급([DATABASE_ACCESS.md](DATABASE_ACCESS.md) 2장) + 표·함수. **클라이언트**: S=Student, E=Editor, W=웹 계정 페이지, A=관리자 웹, C=Cron. **P**: 구현 Phase([로드맵](../roadmaps/CLASSTIME_2_DEVELOPMENT.md)). Phase 1 경로 4개와 Phase 3 경로 9개가 `implemented`(머리말 목록), 나머지는 `planned`.
요청·응답 스키마 이름은 `openapi.yaml`의 `components.schemas`.

### 2.1 시스템 공통
| 메서드·경로 | 목적 | 역할 | DB | 응답 스키마 | 주요 오류 | 클라이언트 | P | 선행 |
|---|---|---|---|---|---|---|---|---|
| GET `/v1/health` | 생존 확인(바인딩 존재만, DB 호출 없음) | public | 없음 | `Health` | – | 모두, 모니터링 | 1 | – |
| GET `/v1/version` | API 버전, 빌드 커밋 | public | 없음 | `ApiVersion` | – | 모두 | 1 | – |
| GET `/v1/client-compat` | 최소·권장 앱 버전, 유지보수 여부 | public | Phase 1: Worker `vars`(DB 없음) / Phase 3부터 S `service_feature_flags`(`maintenance_mode`, 서버 전용 표) | `ClientCompat` | 503 | S, E | 1 | – |
| GET `/v1/service-status` | 구성 요소 상태·공개 장애·공지 | public | S `service_components`, `service_incidents`(public_visible), `active_service_announcements`, `service_feature_flags` | `ServiceStatusResponse` | 429 | S, E, W | **8C (구현)** | 3 |

### 2.2 사용자·인증
로그인·로그아웃·토큰 갱신·가입·재설정은 **Supabase Auth를 직접** 쓴다(Worker 경로 없음, [AUTH_ARCHITECTURE.md](AUTH_ARCHITECTURE.md)).

| 메서드·경로 | 목적 | 역할 | DB | 요청 → 응답 | 주요 오류 | 클라이언트 | P | 선행 |
|---|---|---|---|---|---|---|---|---|
| GET `/v1/me` | 내 프로필·역할 | user(세션 생존 확인) | U `profiles`, `user_roles` | → `Me` | 401(`session_revoked` 포함) | S, E, W | 1 | Auth 설정 확인 |
| PATCH `/v1/me/profile` | 표시 이름·로캘·아바타 변경 | user | U(열 권한, M-02 유지) `profiles` | `ProfilePatch` + `If-Match` → `Me` | 400, 404, 409 `revision_conflict`, 412 | S, E, W | 3 | 1 |
| GET `/v1/me/entitlements` | 요금제·기능·한도 요약 | user | S `billing_entitlements`, `licenses`, `organization_members`, `organizations` + P `plans`·`plan_features` | → `Entitlements` | 401, 503 | S, E | 3 | 1 |
| GET `/v1/me/sessions` | 로그인된 기기 목록 | user | R `api.list_my_sessions`(M-09, 원격 미적용) | → `SessionList` | 401, 503 | E, W | 3 | M-09 |
| POST `/v1/me/sessions:revoke-all` | 모든 기기 로그아웃 | user | U Auth `logout?scope=global`(사용자 토큰) | → 204 | 401 | S, E, W | 3 | 1 |
| POST `/v1/me/roles:request-teacher` | 교사 역할 신청 | student | 없음(정책 미정, 비활성) | → 403 `teacher_role_request_disabled` | 403 | E, W | 3 | 승인 방식 결정 |
| POST `/v1/me/deletion-request` | 탈퇴 요청 | user | R `api.create_deletion_request` (`privacy_requests`, `audit_logs`, 필수 `Idempotency-Key`) | `DeletionRequestCreate` → `PrivacyRequest` | 400, 401, 409 `conflict`·`idempotency_conflict` | W | 7B | 3 |
| GET `/v1/me/privacy-requests` | 내 개인정보 요청 상태 | user | S `privacy_requests` | → `PrivacyRequestList` | 401 | W | 7B | 3 |
| GET `/v1/me/privacy-export` | 내 개인정보 요약 내보내기 | user | U+R+S `profiles`, `user_roles`, `api.list_my_sessions`, `privacy_requests`, `api.get_my_privacy_export_summary` | → `PrivacyExportSummary` | 401, 404 | W | 7B | 3 |

### 2.3 구독·라이선스
> **[보류 — 추후 버전]**: 무료 온라인 우선 출시 전략([FREE_LAUNCH_POLICY.md](FREE_LAUNCH_POLICY.md), [BILLING_DEFERMENT.md](BILLING_DEFERMENT.md))에 따라 아래 결제·구독 변경 경로(`/v1/billing/checkout`, `:cancel`, `/invoices`, `/webhooks/payments/*`)는 **추후 버전으로 보류**되었다. 무료 공개 기간(`free_launch_mode = true`) 동안 `GET /v1/me/entitlements`는 무료 공개 권한과 `serviceMode: 'free_open_launch'`를 반환하며, `POST /v1/billing/trial:claim`은 1회성 체험권 소진을 막기 위해 비활성화된다.

| 메서드·경로 | 목적 | 역할 | DB | 응답 | 주요 오류 | 클라이언트 | P | 선행 |
|---|---|---|---|---|---|---|---|---|
| GET `/v1/catalog/plans` | 요금제·한도 | public | P `plans`, `plan_features`, `plan_addons` | `PlanList` | – | E, W | 3 | 1 |
| GET `/v1/catalog/features` | 기능 카탈로그 | public | P `features` | `FeatureList` | – | E, W | 3 | 1 |
| GET `/v1/catalog/addons` | 추가 상품 | public | P `addons` | `AddonList` | – | W | 3 | 1 |
| GET `/v1/billing/accounts/me` | 내 개인 결제 계정·구독 | teacher | S `billing_accounts`, `subscriptions`, `subscription_addons`, `billing_entitlements` | `BillingAccount` | 404 | E, W | 8 | 3 |
| POST `/v1/billing/trial:claim` | Pro 체험 장기 보류 | 인증 및 live session | 신청 RPC 호출 없음 (필수 `Idempotency-Key`) | 기존 응답 계약 보존 | 403 `trial_disabled_during_free_launch` (무료 한도 플래그와 무관) | E, W | 3 | 3 |
| POST `/v1/billing/checkout` | 결제 시작(청구서·결제 의도) | teacher, org-admin | R `billing_invoices`, `payments` + 결제 어댑터 | `CheckoutRequest` → `CheckoutSession` | 403 `payment_disabled`(플래그), 409 | W | 8 | 결제사 결정 |
| POST `/v1/billing/subscriptions/{id}:cancel` | 기간 말 해지 | 소유자 | S `subscriptions.cancel_at_period_end` | → `Subscription` | 409 | W | 8 | 8 |
| GET `/v1/billing/invoices` | 청구서 목록 | 소유자 | S `billing_payment_summary` | → 목록 | – | W | 8 | 8 |
| POST `/v1/webhooks/payments/{provider}` | 결제 웹훅 | 서명 검증 | R `payment_webhook_events`, `public.fulfill_paid_invoice`, `public.mark_renewal_payment_failed` | 원문 → 200 | 400 서명 실패 | 결제사 | 8 | 결제사 결정 |
| GET `/v1/organizations/{orgId}/licenses` | 좌석 현황·배정 | org-admin | S `licenses`, `organization_license_summary` | `LicenseSummary` | 404 | W, E | 4B | 4B |
| POST `/v1/organizations/{orgId}/licenses` | 교사 좌석 배정 | org-admin | S `licenses`(트리거가 좌석 한도 검사) | `LicenseAssign` → `License` | 422 `limit_exceeded` | W | 4B | 4B |
| DELETE `/v1/organizations/{orgId}/licenses/{licenseId}` | 좌석 회수(`revoked_at`) | org-admin | S `licenses` | → 204 | 409 | W | 4B | 4B |

"라이선스 검증"은 별도 키 검증 API를 두지 않는다. 앱 기능 잠금은 `GET /v1/me/entitlements`로 표시만 하고, 온라인 기능 API가 서버에서 판정한다. 오프라인 기능은 잠그지 않는다.

### 2.4 교육기관
| 메서드·경로 | 목적 | 역할 | DB | 주요 오류 | 클라이언트 | P |
|---|---|---|---|---|---|---|
| POST `/v1/organizations` | 기관 생성(기관 결제 계정 함께) | teacher | R(계획) `billing_accounts`, `organizations`, `organization_members`(owner) | 403, 409 | W | 4B |
| GET `/v1/organizations` | 내가 속한 기관 | user | S `organization_members` 조인 | – | E, W | 4B |
| GET/PATCH `/v1/organizations/{orgId}` | 기관 정보·이름·종류 | 구성원 / org-admin | S `organizations` | 404, 412 | W | 4B |
| POST `/v1/organizations/{orgId}:archive` | 보관(읽기 전용) | owner | S `organizations.archived_at` | 409 | W | 4B |
| GET `/v1/organizations/{orgId}/members` | 구성원 목록(`?role=&q=`) | org-admin, teacher(학생 목록은 자기 반만) | S `organization_members`, `profiles` | 404 | E, W | 4B |
| PATCH/DELETE `/v1/organizations/{orgId}/members/{userId}/roles/{role}` | 역할 회수(`revoked_at`) | org-admin | S `organization_members` + `organization_audit_logs` | 409(마지막 owner) | W | 4B |
| POST `/v1/organizations/{orgId}/invitations` | 초대 생성(메일 큐) | org-admin | S `organization_invitations`(`token_hash`), `email_deliveries` | 422, 429 | W | 4B |
| GET `/v1/organizations/{orgId}/invitations` | 대기 초대 | org-admin | S | – | W | 4B |
| DELETE `/v1/organizations/{orgId}/invitations/{id}` | 초대 취소 | org-admin | S `revoked_at` | 409 | W | 4B |
| POST `/v1/invitations:accept` | 초대 수락(본문에 토큰) | user | R `api.accept_invitation`(계획 M-07) | 410 만료, 409 | W, E, S | 4B |
| CRUD `/v1/organizations/{orgId}/academic-years`, `/grades`, `/classes` | 학년도·학년·반 | org-admin | S `organization_academic_years`, `organization_grades`, `organization_classes` | 409 | W | 4B |
| GET/POST/DELETE `/v1/organizations/{orgId}/classes/{classId}/members` | 반 구성원 | org-admin, 반 교사(조회) | S `organization_class_members` | 409 | W, E | 4B |
| GET `/v1/organizations/{orgId}/audit-logs` | 기관 감사 기록 | org-admin | S `organization_audit_logs` | – | W | 9 |

### 2.5 워크스페이스·수업
상세 계약은 [WORKSPACE_API_CONTRACT.md](WORKSPACE_API_CONTRACT.md) 참조.

| 메서드·경로 | 목적 | 역할 | DB | 주요 오류 | 클라이언트 | P |
|---|---|---|---|---|---|---|
| GET `/v1/workspaces` | 내 클라우드 워크스페이스 | teacher | R `api.list_workspaces`, `api.list_workspace_languages` | 403 | E | 4A |
| POST `/v1/workspaces` | 클라우드 워크스페이스 생성(로컬 `legacy_id` 매핑) | teacher | R `api.create_workspace` | 403 `role_required`·`read_only_account` | E | 4A |
| GET `/v1/workspaces/trash` | 휴지통 목록 | teacher | R `api.list_workspace_trash` | 403 | E | 4A |
| GET `/v1/workspaces/{wsId}` | 헤더 + `draftRevision` + 권한 | 읽기 권한 | R `api.get_workspace` | 404 | E | 4A |
| PATCH `/v1/workspaces/{wsId}` | 이름·설명·설정 수정(`If-Match`) | 편집 권한 | R `api.update_workspace` | 409 `revision_conflict`, 412 | E | 4A |
| POST `/v1/workspaces/{wsId}:clone` | 워크스페이스 복제 | 읽기 + 쓰기 | R `api.clone_workspace` | 403, 404, 409 | E | 4A |
| DELETE `/v1/workspaces/{wsId}` | 휴지통으로 | 소유자 | R `api.trash_workspace` | 409 | E | 4A |
| POST `/v1/workspaces/{wsId}:restore` | 휴지통 복원 | 소유자 | R `api.restore_workspace` | 410 `gone` | E | 4A |
| POST `/v1/workspaces/{wsId}:purge` | 휴지통의 워크스페이스 영구 삭제 | 소유자 | R `api.purge_workspace` | 404 | E | 4A |
| GET `/v1/workspaces/{wsId}/draft` | 초안 전체(수업·문제·노드·테스트·라이브러리·비공개 자료, `If-None-Match` 304) | 읽기 권한 | R `api.get_workspace_draft` | 404 | E | 4A |
| PATCH `/v1/workspaces/{wsId}/draft` | 변경 묶음 적용(`If-Match: draftRevision`) | 편집 권한 | R `api.apply_draft_changes` | 409 `revision_conflict`, 413 | E | 4A |
| GET `/v1/workspaces/{wsId}/versions` | 초안 버전 목록 | 읽기 권한 | R `api.list_workspace_versions` | 404 | E | 4A |
| POST `/v1/workspaces/{wsId}/versions` | 현재 초안 버전 저장(매니페스트, `If-Match`) | 편집 권한 | R `api.create_workspace_version` | 403 `plan_required`, 409, 412 | E | 4A |
| GET/POST/DELETE `/v1/workspaces/{wsId}/shares` | 공유(clone/edit/grade) | 소유자 | S `workspace_shares` | 403 | E | 4C |
| POST `/v1/workspaces/{wsId}/snapshots` | 게시본 생성(`If-Match`) | 편집 권한 | R `api.create_publication_snapshot`(계획 M-05) | 409, 422 | E | 5 |
| GET `/v1/workspaces/{wsId}/snapshots` | 게시 버전 목록 | 편집 권한 | S `publication_snapshots` | – | E | 5 |
| GET/PATCH `/v1/workspaces/{wsId}/publication` | 게시 상태·승인 필요·참여 허용·예약 | 편집 권한 | S `publications`, `publication_status` | 409 | E | 5 |
| GET `/v1/workspaces/{wsId}/publication/lessons` | 현재 봉인된 수업 UUID 집합 복원 | 단일 승인 교사 및 스냅샷 작성자 | R `api.get_publication_detail`, S `publication_snapshots` (actor/workspace/snapshot 범위) | 403, 404, 502, 503 | E | 5 |
| POST `/v1/workspaces/{wsId}/publication:publish` / `:unpublish` | 게시·중지(스냅샷 지정) | 편집 권한 | R `api.set_publication_state`(계획) | 409, 422 `limit_exceeded` | E | 5 |
| POST `/v1/workspaces/{wsId}/publication/join-codes` | 입장 코드 발급(원문은 이 응답에서 한 번만) | 편집 권한 | S `join_codes`(HMAC) | 429 | E | 5 |
| DELETE `/v1/workspaces/{wsId}/publication/join-codes/{id}` | 코드 폐기 | 편집 권한 | S `revoked_at` | – | E | 5 |
| POST `/v1/enrollments:join` | 입장 코드로 참여(본문에 코드) | student | R `api.join_publication`(계획 M-04) | 404(코드 불일치와 동일), 429, 422 정원 | S | 5 |
| GET `/v1/enrollments` | 내 수강 목록 | student | S `enrollments`, `publication_status` | – | S | 5 |
| POST `/v1/enrollments/{enrollmentId}:withdraw` | 수강 취소 | student | S `enrollments.status` | 409 | S | 5 |
| GET `/v1/enrollments/{enrollmentId}/lesson` | 학생용 게시본 매니페스트·다운로드 링크(Worker 경로) | student(활성) | S `publication_snapshots.student_manifest_key`, `enrollment_problem_visibility`, `problem_deadlines` | 403, 404 | S | 5 |
| GET `/v1/workspaces/{wsId}/enrollments` | 수강생 목록·승인 대기 | 채점 권한 | S `enrollments`, `profiles`(표시 이름만) | – | E | 5 |
| PATCH `/v1/workspaces/{wsId}/enrollments/{enrollmentId}` | 승인·거절·차단 | 편집 권한 | S `enrollments.status` | 409, 422 | E | 5 |
| PUT `/v1/workspaces/{wsId}/enrollments/{enrollmentId}/visibility/{problemId}` | 학생별 문제 공개 | 편집 권한 | S `enrollment_problem_visibility` | – | E | 5 |
| PUT `/v1/workspaces/{wsId}/publication/deadlines/{problemId}` | 마감 | 편집 권한 | S `problem_deadlines` | – | E | 5 |
| GET/POST/DELETE `/v1/workspaces/{wsId}/publication/announcements` | 수업 공지 | 편집 권한(작성) / 수강생(조회) | S `classroom_announcements` | – | E, S | 6 |

### 2.6 학습·채점
상세 계약은 [LEARNING_SUBMISSION_API_CONTRACT.md](LEARNING_SUBMISSION_API_CONTRACT.md) 참조.

| 메서드·경로 | 목적 | 역할 | DB | 주요 오류 | 클라이언트 | P |
|---|---|---|---|---|---|---|
| GET `/v1/enrollments/{enrollmentId}/progress` | 수강 전체 진도 목록 | student | R `api.list_enrollment_progress` | 403, 404 | S | 6A |
| GET `/v1/enrollments/{enrollmentId}/progress/{problemId}` | 단일 문제 진도·초안 포인터 | student | R `api.get_student_progress` | 403, 404 | S | 6A |
| PUT `/v1/enrollments/{enrollmentId}/progress/{problemId}` | 진행 상태·초안 객체 보고(`If-Match`) | student | R `api.upsert_student_progress` | 409 `revision_conflict`, 403 | S | 6A |
| GET `/v1/enrollments/{enrollmentId}/progress/{problemId}/versions` | 학생 코드 이력 목록 | student (Pro+) | R `api.list_student_code_versions` | 403 `plan_required` | S | 6A |
| POST `/v1/enrollments/{enrollmentId}/attempts` | 정답 확인 시도 기록 | student | R `api.record_problem_attempt` | 422 `attempt_limit` | S | 6A |
| POST `/v1/enrollments/{enrollmentId}/submissions` | 제출(매니페스트 객체 지정) | student | R `api.submit` | 409, 422, 403 `deadline_passed` | S | 6A |
| GET `/v1/enrollments/{enrollmentId}/submissions` | 내 제출 목록(hidden 테스트 제외) | student | R `api.list_my_submissions` | – | S | 6A |
| GET `/v1/enrollments/{enrollmentId}/submissions/{submissionId}` | 내 제출 상세(hidden 테스트 제외) | student | R `api.get_my_submission` | 404 | S | 6A |
| GET `/v1/workspaces/{wsId}/submissions` | 제출 목록(`?problemId=&enrollmentId=&status=&search=&sort=`). `sort`: `submitted_desc`·`submitted_asc`·`student`·`problem`·`score_desc`·`score_asc` — 필터된 전체 목록을 정렬하고 정렬 키 커서로 페이지를 잇는다. 행에 `isLate`·`feedbackCount` | 채점 권한 | R `api.list_workspace_submissions` | 403 | E | 6A |
| GET `/v1/workspaces/{wsId}/submissions/{submissionId}` | 제출 상세(hidden 테스트 포함, `dueAt`·`isLate`) | 채점 권한 | R `api.get_workspace_submission_detail` | 403, 404 | E | 6A |
| GET `/v1/workspaces/{wsId}/submissions/{submissionId}/manifest` | 제출 다운로드(교사 로컬 재채점용) | 채점 권한 | R `api.get_workspace_submission_manifest` | 404 | E | 6A |
| POST `/v1/workspaces/{wsId}/submissions/{submissionId}/grading-runs` | 교사 로컬 재채점 결과 기록(`source=teacher_local`) | 채점 권한 | R `api.record_grading_run` | 403, 409 | E | 6A |
| POST `/v1/workspaces/{wsId}/grading-runs:batch` | 일괄 재채점 결과 기록(최대 25건) | 채점 권한 | R `api.record_grading_run` | 403 | E | 6A |
| POST `/v1/workspaces/{wsId}/submissions/{submissionId}/grades` | 수동 공식 성적 기록(사유 필수) | 채점 권한 | R `api.record_manual_grade` | 400, 403 | E | 6A |
| POST `/v1/workspaces/{wsId}/submissions/{submissionId}/feedback` | 피드백 작성 | 채점 권한 | R `api.create_student_feedback` | 403, 404 | E | 6A |
| POST `/v1/workspaces/{wsId}/submissions/{submissionId}/resubmission-requests` | 재제출 요청 생성 | 채점 권한 | R `api.create_resubmission_request` | 409 `resubmission_already_open` | E | 6A |
| DELETE `/v1/workspaces/{wsId}/submissions/{submissionId}/resubmission-requests/{requestId}` | 재제출 요청 종료 | 채점 권한 | R `api.close_resubmission_request` | 403, 404 | E | 6A |
| GET `/v1/workspaces/{wsId}/gradebook` | 성적표·통계(셀에 `isLate`·`feedbackCount`, 미채점 셀은 최신 제출 ID) | 채점 권한 | R `api.get_workspace_gradebook` | 403 | E | 6A |
| GET/POST/DELETE `/v1/workspaces/{wsId}/publication/announcements` | 수업 공지 | 편집 권한(작성/철회) / 수강생(조회) | R `api.*_announcement*` | 403, 404 | E, S | 6A |

서버 채점(`source=trusted_server`)은 **계획하지 않는다**(학생 코드 실행 격리를 서버에 두지 않음). 공식 채점은 기존처럼 교사 PC의 공통 엔진(`core/gradebook.cjs`)이 하고 결과만 기록한다.

### 2.7 파일·저장소
| 메서드·경로 | 목적 | 역할 | DB | 주요 오류 | 클라이언트 | P |
|---|---|---|---|---|---|---|
| POST `/v1/storage/uploads` | 업로드 예약(용도·크기·SHA-256·범위) | 범위별 권한 | R `api.reserve_storage_object` | 422 `quota_exceeded`, 403 | S, E | 4A |
| PUT `/v1/storage/uploads/{objectKeyId}` | 본문 업로드(R2 `sha256` 검증) | 예약한 사용자 | R2 + R `api.complete_storage_object` | 400 해시 불일치, 410 예약 만료, 413 | S, E | 4A |
| GET `/v1/storage/objects/{objectKeyId}` | 다운로드(권한 확인 후 스트리밍, `ETag`=SHA-256, `If-None-Match` 304) | 범위별 권한 | R `api.get_storage_object_for_actor` | 404 | S, E | 4A |
| DELETE `/v1/storage/objects/{objectKeyId}` | 삭제 요청(`delete_pending`) | 소유 범위 | R `api.request_delete_storage_object` | 409 참조 중 | E | 4A |
| GET `/v1/storage/usage` | 결제 계정 사용량 | 계정 소유자·기관 staff | R `api.get_storage_usage` | – | E, W | 4A |
| GET `/v1/workspaces/{wsId}/backups` / POST | 클라우드 백업 목록·생성 | 소유자 | S `workspace_backups` | 422 | E | 4C |

`objectKeyId`는 객체 키를 그대로 노출하지 않는 불투명 ID(=`storage_objects.request_id` 기반 base64url)다. 상세는 [STORAGE_ARCHITECTURE.md](STORAGE_ARCHITECTURE.md).

### 2.8 이메일·알림
| 메서드·경로 | 목적 | 역할 | DB | 클라이언트 | P |
|---|---|---|---|---|---|
| (Supabase Auth) | 가입 확인·비밀번호 재설정 메일 | – | `auth.*` | W | 2(웹), 7(SMTP) |
| (내부) 큐 기록 | 보안·공지·탈퇴·수업 핵심 알림 | API 내부 (`enqueueEssentialEmail`) | R `api.enqueue_email_delivery` (M-10) | – | 7A |
| Cron `*/5 * * * *` | 발송 처리 | C (`email_dispatch` + 일일 예산 가드) | R `api.lease_email_deliveries` / `complete_email_delivery` (M-10) | Resend | 7A |
| POST `/v1/webhooks/resend` | 전달·반송 이벤트 | Svix 서명 검증 (`RESEND_WEBHOOK_SECRET`) | R `api.apply_resend_webhook` (M-10) → `email_deliveries`, `email_suppressions`, `email_webhook_events` | Resend | 7A |
| GET/PATCH `/v1/me/notification-settings` | 알림 수신 설정 | user | **DB에 표 없음 → 설계상 차이**(계획 마이그레이션 필요) | S, E, W | 7 |

### 2.9 관리자·고객 문의 (Phase 8C 최소 운영 구현)
모든 관리자 API: `admin` 역할(`user_roles.role = 'admin'`) + 살아 있는 세션. 감사 로그(`audit_logs`) 필수. 학생 코드·제출 본문 조회 API는 두지 않는다. 결제·환불 검토(`/v1/admin/billing/*`) 및 `payment_checkout` 플래그 활성화는 비공개 교육 운영에서는 비활성/보류된다. 단일 승인 교사 권한 강제는 #140에서 별도로 검증한다.

| 메서드·경로 | 목적 | DB | P |
|---|---|---|---|
| GET `/v1/admin/overview` | 가입·활성 사용자, 게시 수업, R2 사용량, 큐·예산·비정상 요청 지표 | S `operations_queue_summary`, `service_budget_status`, `service_components`, `profiles`, `publications`, `storage_objects` | **8C (구현)** |
| GET `/v1/admin/errors` | 비밀값·개인정보가 마스킹된 오류·장애 로그 조회 | S `automation_runs`, `email_deliveries`, `audit_logs` | **8C (구현)** |
| POST `/v1/admin/usage:collect` | 일일 사용량 집계(`service_usage_samples`) 및 80%/90% 한도 경보 큐 등록 | S `service_usage_samples`, `service_budget_status`, `email_deliveries`, `audit_logs` | **8C (구현)** |
| GET `/v1/admin/users?q=` | 사용자 최소 메타데이터 검색(표시 이름·로캘·역할만, 학생 코드 없음) | S `profiles`, `user_roles` | **8C (구현)** |
| POST `/v1/admin/users/{userId}:suspend` / `:unsuspend` | 이용 제한/해제(Auth ban, 자기 자신 및 다른 admin 정지 금지) | A + `audit_logs` | **8C (구현)** |
| POST/DELETE `/v1/admin/users/{userId}/roles/{role}` | 역할 부여·회수 | S `user_roles` + `audit_logs` | 9 (보류) |
| POST `/v1/admin/users/{userId}/beta-pro` | 베타 Pro 지급 | R `public.grant_beta_pro` | 9 (보류) |
| GET/PATCH `/v1/admin/feature-flags` (`/{code}`) | 서비스 플래그 조회·전환(`payment_checkout`·`free_launch_mode` 전환 차단, `email_dispatch`·`automatic_storage_cleanup` 활성화 차단; 비활성화 허용) | S `service_feature_flags` + `audit_logs` | **8C (구현)** |
| GET/POST/PATCH `/v1/admin/incidents`, `/updates`, `/announcements`, `/components` | 서비스 상태·장애·공지 관리 | S `service_incidents`, `service_incident_updates`, `service_announcements`, `service_components` + `audit_logs` | **8C (구현)** |
| GET `/v1/admin/audit-logs` | 운영·보안 감사 로그 조회 | S `audit_logs` | **8C (구현)** |
| GET/PATCH `/v1/admin/support-tickets` (`/{ticketId}`, `/messages`) | 신고·문의·답변·내부 메모 처리 | S `support_tickets`, `support_messages` + `audit_logs` | **8C (구현)** |
| GET `/v1/admin/billing/*` | 구독·결제·환불 검토 | S `billing_payment_summary`, `billing_fulfillment_queue`, `billing_refund_review_queue` | 8–9 (보류) |
| GET/PATCH `/v1/admin/privacy-requests` (`/{requestId}`) | 개인정보·회원 탈퇴 요청 상태 처리 | S `privacy_requests` + `audit_logs` | **8C (구현)** |

사용자용 지원 API(`POST /v1/support/tickets`, `GET /v1/support/tickets`, `GET /v1/support/tickets/{ticketId}`, `POST /v1/support/tickets/{ticketId}/messages`)는 **Phase 8C 구현 완료**(`support_tickets`·`support_messages`, `visibility='customer'`만 반환).

## 3. 현재 DB와 맞지 않는 설계상 차이

| 항목 | 차이 | 처리 |
|---|---|---|
| 알림 수신 설정 | 표 없음 | Phase 7에서 마이그레이션 제안 |
| 입장 코드 실패 누적 잠금 | 실패 기록 표 없음 | Rate Limiting 바인딩으로 시작, 부족하면 표 추가 제안 |
| 기기별 세션 개별 폐기 | Supabase Auth에 세션 ID 단위 폐기 API 없음(Phase 3 확인) | `sessions:revoke-all`만 제공 |
| 서버 채점(`grading_runs.source='trusted_server'`) | DB는 허용하지만 구현 계획 없음 | 교사 로컬 채점만 |
| `billing_invoices.kind='addon_change'` | DB 트리거가 정책 미정으로 막음 | 결제 Phase에서 정책 결정 후 |
| 원자적 다중 표 작업 | `api.*` 함수 없음 | M-03~M-10 |
| 학생 표시 이름 | 온라인은 `profiles.display_name`, 오프라인은 파일 속 이름 | 연결하지 않음([OFFLINE_SYNC.md](OFFLINE_SYNC.md)) |
