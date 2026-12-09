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

## 후속 개발 도메인 기록 (백업에서 복원, 2026-12-09 관찰)

백업 커밋 `bc99b3e`에 따르면 `api-dev.class-time.app`과 기존 Workers 주소의 `/v1/health`는 당시 200이었고, 맞춤 도메인 TLS 검증 및 계정 Pages 양쪽 주소의 기본 경로 응답도 확인되었다. 이는 당시 에이전트 기록을 보존한 것이며 이번 복구에서 재실측하지 않았다. 당시 웹은 Supabase Auth만 사용하여 Worker CORS를 열지 않았지만, 이후 프로필·개인정보·문의 기능이 추가되어 두 정확한 계정 Origin만 허용하는 정책으로 변경되었다. 이전 CSP/CORS 정책을 복원하지 않는다.

백업에는 당시 맞춤 계정 도메인 응답에 Cloudflare Web Analytics beacon이 삽입되었고 CSP가 실행을 막았다는 관찰도 있다. 인증 링크 페이지에서 분석을 켜지 않는 원칙을 유지하고 현재 동작은 승인된 배포 이후 확인한다. Supabase Site URL/Redirect URL과 SMTP의 후속 사용자 보고, 원격 배포 버전 및 승인 절차는 [DEV_EXTERNAL_INTEGRATION_RUNBOOK.md](DEV_EXTERNAL_INTEGRATION_RUNBOOK.md)를 우선한다. #161은 저장소 route 및 `_headers`만 복구했으며 실제 서버에 배포하지 않았다.
