# 구현된 Worker API 경로

> 기준: [docs/backend/openapi.yaml](../../../../docs/backend/openapi.yaml)의 `x-status: implemented`. 이 표와 YAML이 다르면 YAML을 따르고 이 표를 고친다.
> 소스: `workers/api/src/routes/`. **배포 전**(원격 `classtime-api-dev`는 아직 기본 템플릿).

| 메서드·경로 | Phase | 인증 | 속도 제한 | DB | 소스 |
|---|---|---|---|---|---|
| GET `/v1/health` | 1 | 없음 | 없음 | 없음(바인딩 존재만) | `workers/api/src/routes/system.ts` |
| GET `/v1/version` | 1 | 없음 | IP 60/60 s | 없음 | `workers/api/src/routes/system.ts` |
| GET `/v1/client-compat` | 1·3 | 없음 | IP 60/60 s | var `MAINTENANCE_MODE` OR S `service_feature_flags.maintenance_mode`(isolate 30 s 캐시, 오류 시 마지막 값/false) | `workers/api/src/routes/system.ts`, `src/services/maintenance.ts` |
| GET `/v1/me` | 1 | JWT(JWKS) | 사용자 120/60 s | U: 사용자 토큰으로 `profiles`·`user_roles`(RLS) | `workers/api/src/routes/me.ts` |
| PATCH `/v1/me/profile` | 3 | JWT + 세션 생존 | 사용자 | U: `profiles` 3개 열(RLS·열 권한, M-02 유지). `If-Match` 필수(없음 412, 형식 오류 400, 불일치 409 `revision_conflict`) | `routes/me.ts`, `db/profiles.ts` |
| GET `/v1/me/entitlements` | 3 | JWT + 세션 생존 | 사용자 | S: `billing_entitlements`(개인·라이선스가 있는 기관), `licenses`, `organization_members`, `organizations` — 모두 actor 필터. 계정 없으면 free 기본값 | `services/entitlements.ts`, `db/entitlements.ts` |
| GET `/v1/me/sessions` | 3 | JWT + 세션 생존 | 사용자 | R: `api.list_my_sessions(p_actor_id)`(M-09, 원격 미적용이면 503) | `db/sessions.ts` |
| POST `/v1/me/sessions:revoke-all` | 3 | JWT + 세션 생존 | 사용자 | U: Auth `POST /auth/v1/logout?scope=global`(사용자 토큰) → 204 | `db/sessions.ts` |
| POST `/v1/me/roles:request-teacher` | 3 | JWT | 사용자 | 없음. 정책 미정 → 항상 403 `teacher_role_request_disabled`(`services/teacher-role.ts`) | `routes/me.ts` |
| GET `/v1/catalog/plans`·`features`·`addons` | 3 | 없음 | IP | P: 카탈로그 표(anon RLS). Cache API 300 s, `Cache-Control: public, max-age=300` | `routes/catalog.ts`, `services/catalog.ts` |
| POST `/v1/billing/trial:claim` | 3 | JWT + 세션 생존 | 사용자 | 비공개 정책: `Idempotency-Key`(UUID) 검증 후 403 `trial_disabled_during_free_launch`, 신청 RPC/캐시 재생 없음. 상용 구현은 테스트 전용으로 보존 | `routes/billing-trial.ts`, `db/billing.ts`, `services/idempotency.ts` |
| GET/POST `/v1/workspaces`, GET `/v1/workspaces/trash` | 4A | JWT + 세션 생존 | 사용자 | R: `api.list_workspaces`, `api.list_workspace_languages`, `api.create_workspace`, `api.list_workspace_trash` | `routes/workspaces.ts`, `db/workspaces.ts` |
| GET/PATCH/DELETE `/v1/workspaces/{wsId}`, `:clone`, `:restore`, `:purge`(영구 삭제) | 4A | JWT + 세션 생존 | 사용자 | R: `api.get_workspace`, `api.update_workspace`, `api.trash_workspace`, `api.purge_workspace`, `api.clone_workspace`, `api.restore_workspace` | `routes/workspaces.ts`, `db/workspaces.ts` |
| GET/PATCH `/v1/workspaces/{wsId}/draft`, GET/POST `/versions` | 4A | JWT + 세션 생존 | 사용자 | R: `api.get_workspace_draft`, `api.apply_draft_changes`(1 MiB), `api.list_workspace_versions`, `api.create_workspace_version` | `routes/workspaces.ts`, `db/workspaces.ts` |
| POST/PUT `/v1/storage/uploads*`, GET/DELETE `/objects/*`, GET `/usage` | 4A | JWT + 세션 생존 | 사용자 | R: `api.reserve_storage_object`, `api.complete_storage_object`, `api.get_storage_object_for_actor`, `api.request_delete_storage_object`, `api.get_storage_usage` + R2(`CLASSTIME_STORAGE`) | `routes/storage.ts`, `db/storage.ts`, `storage/keys.ts` |
| GET/POST `/v1/workspaces/{wsId}/snapshots`, GET/PATCH `/publication`, `:publish`, `:unpublish` | 5A | JWT + 세션 생존 | 사용자 | R: `api.create_publication_snapshot`, `api.list_publication_snapshots`, `api.get_publication_detail`, `api.set_publication_state` + R2(`published/...`) | `routes/publications.ts`, `services/publications.ts`, `db/publications.ts` |
| POST `/v1/workspaces/{wsId}/publication/join-codes`, DELETE `/{joinCodeId}` | 5A | JWT + 세션 생존 | 사용자 | R: `api.issue_join_code`, `api.revoke_join_code` (`JOIN_CODE_HMAC_SECRET`) | `routes/publications.ts`, `services/publications.ts`, `db/publications.ts` |
| GET/PATCH `/v1/workspaces/{wsId}/enrollments*`, PUT `.../visibility/{problemId}`, PUT `.../deadlines/{problemId}` | 5A | JWT + 세션 생존 | 사용자 | R: `api.list_workspace_enrollments`, `api.update_enrollment_status`, `api.set_enrollment_visibility`, `api.set_problem_deadline` | `routes/publications.ts`, `db/publications.ts` |
| POST `/v1/enrollments:join`, GET `/v1/enrollments`, POST `/{id}:withdraw`, GET `/{id}/lesson` | 5A | JWT + 세션 생존 | 사용자 + 입장코드(`RATE_LIMIT_JOIN` 10/60 s) | R: `api.join_publication`(10회 실패 1시간 잠금), `api.list_my_enrollments`, `api.withdraw_enrollment`, `api.get_student_lesson` | `routes/enrollments.ts`, `db/enrollments.ts` |
| GET `/v1/service-status` | 8C | 없음 | IP 60/60 s | S: `service_components`, `service_incidents`(public_visible), `active_service_announcements`, `service_feature_flags` (`Cache-Control: public, max-age=60`) | `routes/service-status.ts`, `db/service-status.ts` |
| POST/GET `/v1/support/tickets`, GET `/{ticketId}`, POST `/{ticketId}/messages` | 8C | JWT + 세션 생존 | 사용자 | S: `support_tickets`, `support_messages`(`visibility='customer'`만 반환, `requester_id = ctx.actorId` 격리) | `routes/support.ts`, `services/support.ts`, `db/support.ts` |
| GET `/v1/admin/overview`, `/errors`, `/audit-logs`, `/users`, `/support-tickets*`, `/privacy-requests*`, `/feature-flags*`, `/components*`, `/incidents*`, `/announcements*`, POST `/users/{id}:suspend|:unsuspend`, `/usage:collect` | 8C | JWT + 세션 생존 + `admin` 역할 | 사용자 | S + A: 모든 변경 `audit_logs` 기록 필수, `payment_checkout` 전환 차단, 학생 코드·제출·성적 열람 경로 없음 | `routes/admin.ts`, `services/{admin,usage}.ts`, `db/admin.ts` |

DB 접근 규칙(Phase 3): 라우트는 `db/*` 저장소 함수만 부른다. 저장소 함수는 첫 인자로 `DbContext`(검증된 `actorId`)를 받는다. `SUPABASE_SECRET_KEY`는 `db/privileged.ts`만 읽고(없으면 503), DB 오류는 `db/errors.ts`의 `mapDbError`로 공통 오류 코드가 된다(가드 트리거 P0001 문구 표 포함). 경계는 `test/contract/db-boundary.test.ts`가 검사한다.

## 공통 동작 (Phase 1 미들웨어, 다른 Phase는 변경 금지)

| 동작 | 파일 | 규칙 |
|---|---|---|
| 요청 ID | `workers/api/src/middleware/request-id.ts` | 클라이언트 UUID 유지, 없거나 형식이 틀리면 생성. 모든 응답에 `X-Request-Id`, `ClassTime-Api-Version`, 기본 `Cache-Control: no-store` |
| 오류 형식 | `workers/api/src/middleware/errors.ts`, `workers/api/src/errors.ts` | `throw new ApiError(code, …)`. 500은 `internal` + 고정 한국어 문구. 로그에는 요청 ID·코드·오류 클래스 이름만 |
| 본문 크기 | `workers/api/src/middleware/body-limit.ts`, `workers/api/src/http/body.ts` | 기본 64 KiB. `Content-Length` 초과 413, 본문이 있는데 길이 없음 411. 본문은 `readJsonBody(c, z.strictObject(…), max)`로 읽는다(스트리밍 중에도 상한, 415·400 `details`) |
| 클라이언트 버전 | `workers/api/src/middleware/client-version.ts` | `ClassTime-Client: student|editor|web/x.y.z (플랫폼)`. 형식 오류 400, `MIN_CLIENT_VERSION` 미만 426. health·version·client-compat은 제외 |
| 속도 제한 | `workers/api/src/middleware/rate-limit.ts` | 비인증은 `CF-Connecting-IP` 해시, 인증은 사용자 ID. 429 + `Retry-After: 60`. 파일 전송(업로드 예약·PUT·객체 GET)은 `transferRateLimit` 200/10 s, `Retry-After: 10`. 인증 실패도 IP 한도에 센다 |
| 인증 | `workers/api/src/middleware/auth.ts`, `workers/api/src/auth/jwt.ts` | ES256·RS256만(HS256·none 거부). `iss`·`aud=authenticated`·`exp`(30 s)·`sub`·`session_id` UUID·`role=authenticated`. 만료 401 `token_expired`, JWKS 장애 503. JWKS는 isolate 메모리 + Cache API 10분 |
| 세션 생존 | `workers/api/src/auth/live-session.ts`, `workers/api/src/db/live-session.ts` | `requireAuth({ liveSession: true })` → `public.verify_live_session`(등급 S). secret 키가 없거나 DB 오류면 **503으로 닫힘**(조용히 통과하지 않음), 거짓이면 401 `session_revoked` |

## 측정 (2026-12-08, 로컬)

- 인증 경로(`parseBearer` + ES256 검증 + 클레임 검사): p95 0.15 ms(Node 26, 5000회, 워밍 후). 콜드 isolate의 JWKS 가져오기·키 가져오기는 제외.
- 번들(`wrangler deploy --dry-run`, minify): 674.32 KiB / gzip 141.59 KiB(Phase 4A 포함). 대부분 zod(locale 네임스페이스가 트리 셰이킹되지 않음).
