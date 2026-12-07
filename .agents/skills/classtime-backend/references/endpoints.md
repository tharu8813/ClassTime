# 구현된 Worker API 경로

> 기준: [docs/backend/openapi.yaml](../../../../docs/backend/openapi.yaml)의 `x-status: implemented`. 이 표와 YAML이 다르면 YAML을 따르고 이 표를 고친다.
> 소스: `workers/api/src/routes/`. **배포 전**(원격 `classtime-api-dev`는 아직 기본 템플릿).

| 메서드·경로 | Phase | 인증 | 속도 제한 | DB | 소스 |
|---|---|---|---|---|---|
| GET `/v1/health` | 1 | 없음 | 없음 | 없음(바인딩 존재만) | `workers/api/src/routes/system.ts` |
| GET `/v1/version` | 1 | 없음 | IP 60/60 s | 없음 | `workers/api/src/routes/system.ts` |
| GET `/v1/client-compat` | 1 | 없음 | IP 60/60 s | 없음(Worker vars, Phase 3부터 `service_feature_flags`) | `workers/api/src/routes/system.ts` |
| GET `/v1/me` | 1 | JWT(JWKS) | 사용자 120/60 s | U: 사용자 토큰으로 `profiles`·`user_roles`(RLS) | `workers/api/src/routes/me.ts` |

## 공통 동작 (Phase 1 미들웨어, 다른 Phase는 변경 금지)

| 동작 | 파일 | 규칙 |
|---|---|---|
| 요청 ID | `workers/api/src/middleware/request-id.ts` | 클라이언트 UUID 유지, 없거나 형식이 틀리면 생성. 모든 응답에 `X-Request-Id`, `ClassTime-Api-Version`, 기본 `Cache-Control: no-store` |
| 오류 형식 | `workers/api/src/middleware/errors.ts`, `workers/api/src/errors.ts` | `throw new ApiError(code, …)`. 500은 `internal` + 고정 한국어 문구. 로그에는 요청 ID·코드·오류 클래스 이름만 |
| 본문 크기 | `workers/api/src/middleware/body-limit.ts`, `workers/api/src/http/body.ts` | 기본 64 KiB. `Content-Length` 초과 413, 본문이 있는데 길이 없음 411. 본문은 `readJsonBody(c, z.strictObject(…), max)`로 읽는다(스트리밍 중에도 상한, 415·400 `details`) |
| 클라이언트 버전 | `workers/api/src/middleware/client-version.ts` | `ClassTime-Client: student|editor|web/x.y.z (플랫폼)`. 형식 오류 400, `MIN_CLIENT_VERSION` 미만 426. health·version·client-compat은 제외 |
| 속도 제한 | `workers/api/src/middleware/rate-limit.ts` | 비인증은 `CF-Connecting-IP` 해시, 인증은 사용자 ID. 429 + `Retry-After: 60`. 인증 실패도 IP 한도에 센다 |
| 인증 | `workers/api/src/middleware/auth.ts`, `workers/api/src/auth/jwt.ts` | ES256·RS256만(HS256·none 거부). `iss`·`aud=authenticated`·`exp`(30 s)·`sub`·`session_id` UUID·`role=authenticated`. 만료 401 `token_expired`, JWKS 장애 503. JWKS는 isolate 메모리 + Cache API 10분 |
| 세션 생존 | `workers/api/src/auth/live-session.ts` | `requireAuth({ liveSession: true })` 인터페이스만. Phase 3에서 `verify_live_session` 연결 전까지는 **503으로 닫힘**(조용히 통과하지 않음) |

## 측정 (2026-12-08, 로컬)

- 인증 경로(`parseBearer` + ES256 검증 + 클레임 검사): p95 0.15 ms(Node 26, 5000회, 워밍 후). 콜드 isolate의 JWKS 가져오기·키 가져오기는 제외.
- 번들(`wrangler deploy --dry-run`, minify): 625.97 KiB / gzip 129.53 KiB. 대부분 zod(locale 네임스페이스가 트리 셰이킹되지 않음).
