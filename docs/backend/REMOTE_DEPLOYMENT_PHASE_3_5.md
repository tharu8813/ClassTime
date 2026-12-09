# Phase 3.5 원격 환경 적용 및 계정 시스템 통합 검증 기록

> 기준일: 2026-12-08 · 브랜치 `feat/phase-3-5-remote-integration` (기준 커밋 `1639154`)

## 1. 원격 환경 구성 (개발용 `dev`)

| 대상 | 식별자 / URL | 상태 | 비고 |
|---|---|---|---|
| Supabase 프로젝트 | `ubwtikzzocuusknonxwp` (`classtime-dev`) | 적용 완료 | 마이그레이션 38개(마지막 `20261208120300`), Data API 노출 스키마 `["public","graphql_public","api"]`, ES256 JWKS 활성 |
| Cloudflare Worker | `https://classtime-api-dev.classtime.workers.dev` | 배포 완료 | Version `8692987a-7592-4725-8f67-38085f9517df`, `SUPABASE_SECRET_KEY` secret 등록, 기존 R2(`CLASSTIME_STORAGE`)·`RESEND_API_KEY`·`SUPABASE_PUBLISHABLE_KEY` 보존 |
| Cloudflare Pages | `https://classtime-account-dev.pages.dev` | 배포 완료 | `web/account` 정적 자산 배포, `assets/config.js`는 배포 스테이징에만 주입(저장소 파일은 비움) |
| Supabase Auth URL | `site_url` + `additional_redirect_urls` | 설정 완료 | `https://classtime-account-dev.pages.dev` 및 `/auth/confirm/` 허용 |
| Resend | – | 미설정(도메인 0개) | 발송 도메인 미등록 상태 유지 |

## 2. 적용한 Supabase 마이그레이션

1. `20261208120000_classtime_view_privilege_cleanup.sql` (M-01)
2. `20261208120100_classtime_api_schema_foundation.sql` (M-03)
3. `20261208120200_classtime_list_my_sessions.sql` (M-09)
4. `20261208120300_classtime_composite_fk_indexes.sql` (M-11)

- Security / Performance Advisor(`supabase issues --remote --severity warning`): 경고·치명적 이슈 0건.
- 복원 baseline(`20261207144638_classtime_auth_baseline_reconstructed.sql`)은 기존 원격 DB에 적용하지 않고 로컬·CI 재구축용으로만 유지.

## 3. 실제 원격 검증 결과

- **Supabase RPC/RLS**: `api.list_my_sessions`는 `anon` 요청 시 거부(406), `sb_secret_` 요청 시 `200 []` 반환. `public.plans` 공개 읽기 `200`.
- **Worker API**: `GET /v1/health`(200, 바인딩 7개 모두 `true`), `/v1/version`(200), `/v1/client-compat`(200), `/v1/catalog/plans`(200), 무인증/위조 JWT `/v1/me`·`/v1/me/entitlements`(401).
- **Web Account Pages**: `/`, `/signup/`, `/auth/confirm/`, `/recover/`, `/delete/`, `/assets/config.js` 모두 `200`. Supabase Auth CORS(`Access-Control-Allow-Origin: https://classtime-account-dev.pages.dev`) 확인.
- **데스크톱 ↔ 원격 E2E (전용 테스트 계정 생성 후 즉시 삭제)**:
  - `signup` 및 `recovery` `token_hash` OTP 검증 + 웹 세션 즉시 로그아웃
  - `electron/cloud/auth.cjs` 로그인 → `GET /v1/me` 프로필·`student` 역할 조회
  - 재시작 후 `session-store.cjs` 복원(`restore` → `verifyInBackground` refresh token 회전) 및 만료 전 토큰 갱신
  - `PATCH /v1/me/profile` (`If-Match` 200, stale `409 revision_conflict`, 누락 `412 precondition_failed`) 및 Supabase REST와 일관성 확인
  - `GET /v1/me/entitlements` (free 플랜), `GET /v1/me/sessions` (`api.list_my_sessions`, `current: true`, IP 미노출)
  - 계정 간 RLS 격리, 학생의 교사 승격 차단(REST 403 / Worker `POST /v1/me/roles:request-teacher` 403), 교사 역할 구분(`teacher` 역할 반영)
  - `POST /v1/me/sessions:revoke-all` 직후 기존 액세스 토큰 즉시 거부(401/404)
  - 오프라인/네트워크 장애 및 복구, 로그 내 시크릿·JWT 마스킹 검증
  - 테스트 완료 후 테스트 계정 삭제 및 `public.profiles` 0행 확인

## 4. 미검증 / 제한 사항

- **실제 메일 수신함 전달**: Resend 발송 도메인 미등록(0개) 및 Supabase 기본 메일 제한(시간당 2건)으로 실제 외부 메일함 수신은 미검증(OTP 검증은 `generate_link` + `/auth/v1/verify`로 대체 검증).
- **설치본 기본 엔드포인트**: `electron/cloud/config.cjs`의 `DEFAULT_ENDPOINTS`는 운영 환경 확정(Phase 10) 전까지 빈 값 유지(개발 빌드 환경변수로 dev 원격 연결).

## 5. 후속 변경: 개발 Worker 맞춤 도메인 (2026-12-09)

- `classtime-api-dev`에 `https://api-dev.class-time.app`을 연결했습니다(Cloudflare Workers Domains API `PUT /accounts/{account_id}/workers/domains`, zone `class-time.app`).
- 기존 `https://classtime-api-dev.classtime.workers.dev`는 유지합니다. Worker 코드·바인딩·secret은 변경하지 않았습니다.
- TLS: Let's Encrypt `*.class-time.app`(TLS 1.3), chain 검증 통과.
- 검증: `GET /v1/health`가 두 주소 모두 `200`, 바인딩 7개 `true`로 동일. DNS는 `api-dev.class-time.app` → Cloudflare 프록시 IP.
- 저장소 설정: `workers/api/wrangler.jsonc`의 `routes`에 `{ "pattern": "api-dev.class-time.app", "custom_domain": true }` 추가.

## 6. 후속 변경: 계정 페이지 맞춤 도메인과 인증·CORS 호환성 (2026-12-09)

- Cloudflare Pages `classtime-account-dev`의 도메인은 `https://classtime-account-dev.pages.dev`와 `https://account-dev.class-time.app`이며, `/`·`/signup/`·`/auth/confirm/`·`/recover/`·`/delete/`·`/assets/config.js`가 두 주소 모두 `200`이다. DNS는 두 주소 모두 Cloudflare 프록시 IP를 가리킨다.
- 계정 페이지의 실제 호출 대상은 **Supabase Auth뿐**이다(`web/account/assets/js/auth-client.mjs`). Worker API 호출은 없다(계정 삭제 API는 Phase 9). 따라서 Worker CORS 허용 목록을 열지 않았고, Worker 코드·배포도 바꾸지 않았다.
- Supabase Auth CORS: `POST /auth/v1/signup`·`/auth/v1/verify`가 두 Origin 모두에서 응답하며 `Access-Control-Allow-Origin`은 요청 Origin을 돌려준다. preflight는 Supabase Auth 기본값으로 `Access-Control-Allow-Origin: *`다(우리 Worker 설정이 아니다). 허용 헤더는 `apikey, content-type, x-client-info`.
- Worker: `OPTIONS /v1/me`에 CORS 헤더가 없고 Origin을 되돌려 주지 않는다. 데스크톱은 Electron Main에서 호출하므로 CORS가 필요 없다. 회귀 방지는 `workers/api/test/unit/cors.test.ts`가 한다.
- CSP: 계정 페이지의 `connect-src`는 `'self'`와 `https://*.supabase.co`만이라 두 도메인 모두 Auth를 호출할 수 있다. Worker 주소는 넣지 않았다.
- 맞춤 도메인 응답 HTML에는 Cloudflare Web Analytics beacon(`https://static.cloudflareinsights.com/...`)이 자동 삽입된다(`pages.dev`에는 없음). CSP `script-src`에 그 출처가 없어 실행되지 않는다. 계정 페이지는 `noindex`이고 메일 토큰이 URL을 거치므로 분석을 켜지 않는다. 끄려면 zone 설정 변경이 필요하다(원격 변경, 사용자 승인).
- 호스팅 헤더: 저장소에 `web/account/_headers`를 추가했다. 다음 Pages 배포부터 CSP(response header, `frame-ancestors 'none'`), `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Permissions-Policy` 최소화, `/auth/confirm*` `Cache-Control: no-store`가 적용된다. 현재 배포 응답에는 아직 없다.
- 남은 작업(모두 사용자 승인 필요):
  1. Pages 재배포로 `_headers` 적용.
  2. 배포 스테이징의 `assets/config.js` `siteUrl`이 아직 `https://classtime-account-dev.pages.dev`다. 메일 링크가 기존 주소로 가도 동작하지만, Supabase Auth Site URL·Redirect URLs에 `https://account-dev.class-time.app/auth/confirm/`을 먼저 추가한 뒤 `siteUrl`을 맞춤 도메인으로 바꾼다(두 주소 모두 허용해 기존 링크 호환 유지).
  3. Supabase Auth의 Site URL·Redirect URLs 실제 값은 대시보드 접근 권한이 없어 **미확인**이다. `redirect_to`를 임의 주소로 보낸 요청이 `200`을 돌려주는 것은 Supabase가 허용 목록 밖 값을 조용히 Site URL로 바꾸는 동작이라, 허용 목록 존재 여부를 이 방법으로 판별할 수 없다.
