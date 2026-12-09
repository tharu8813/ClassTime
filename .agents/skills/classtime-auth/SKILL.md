---
name: classtime-auth
description: ClassTime 인증·계정 작업 안내. 현재 구현된 파일 단위 로컬 인증(학생 .classtime 비밀번호·잠금·교사 복구, 교사 워크스페이스 비밀번호, 빌드 고정 역할)과, Supabase에 구축만 된 온라인 계정 구조(auth.users 가입 트리거, public.profiles, public.user_roles 학생·교사·관리자, 세션 생존 확인 함수), 데스크톱 Main 프로세스에 구현된 온라인 계정 기반(electron/cloud: 로그인·토큰 갱신·safeStorage 세션·cloud:* IPC, 설치본 엔드포인트 미설정)과 회원가입·이메일 인증·비밀번호 재설정의 규칙을 다룬다. 로그인, 계정, 프로필, 토큰, 역할, 비밀번호 관련 코드를 만들거나 고칠 때 사용한다. Use for ClassTime login, signup, sessions, JWT, roles, password reset.
metadata:
  owner: classtime
  surveyed: "2026-12-09"
  supabase-migration: "20261208120300"
  status: "local file auth implemented; Phase 3.5 dev online account system deployed & E2E verified (Supabase Auth + Worker + Pages + electron/cloud); web account pages on pages.dev and account-dev.class-time.app"
---

# ClassTime 인증과 계정

## 언제 사용하나

- 학생 파일 로그인·비밀번호·교사 복구를 고칠 때
- 온라인 회원가입·로그인·프로필·역할·세션을 설계하거나 구현할 때
- 비밀번호 재설정, 이메일 인증 흐름을 만들 때

## 현재 상태 (2026-12-09 조사)

상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**

- **설계 확정(STEP 10):** 앱 로그인은 Main이 Supabase Auth REST 호출, refresh token만 `safeStorage` 저장, 메일 링크는 웹 페이지의 `token_hash` 확인, Worker는 JWKS 검증 + 세션 생존 확인. 기준: [docs/backend/AUTH_ARCHITECTURE.md](../../../docs/backend/AUTH_ARCHITECTURE.md), ADR-0004.
- **[구현] 데스크톱 온라인 계정 기반(Phase 2A):** `electron/cloud/`(Main 전용) — Supabase Auth REST 비밀번호 로그인·refresh 회전·동시 갱신 1회·로그아웃(local/global), refresh token만 `safeStorage`로 `cloud-session.json`에 암호화 저장(불가하면 저장 안 함), access token 만료는 서버 응답(`expires_in`→`expires_at`→JWT `exp`) 기준, IPC `cloud:auth-state`·`cloud:auth-sign-in`·`cloud:auth-sign-out`·`cloud:auth-open-web`·`cloud:status`, 공통 계정 UI `src/shared/cloud-account.mjs`(앱 설정 › ClassTime 계정, 제목 표시줄 배지). **설치본 엔드포인트는 비어 있어 아직 사용 불가**(운영 주소 미결정), 개발 빌드만 `CLASSTIME_API_URL`·`CLASSTIME_SUPABASE_URL`·`CLASSTIME_SUPABASE_PUBLISHABLE_KEY`·`CLASSTIME_ACCOUNT_WEB_URL`로 지정. 검증은 가짜 서버(`tests/cloud-*.test.cjs`)로만 했다.
- **[구현] 웹 계정 페이지(Phase 2B, dev 배포):** `web/account` — Cloudflare Pages `classtime-account-dev`, 주소 `https://classtime-account-dev.pages.dev`와 `https://account-dev.class-time.app`(둘 다 유지). 회원가입, 메일 링크(`token_hash`+`verifyOtp`), 비밀번호 재설정, 계정 삭제 요청(비활성, Phase 9)을 맡는다. 페이지는 Supabase Auth만 호출하고 Worker API는 부르지 않는다. 보안 헤더는 `web/account/_headers`(다음 Pages 배포부터 적용). 배포 스테이징의 `siteUrl`은 아직 `pages.dev`이므로, `account-dev.class-time.app`으로 바꾸려면 Supabase Auth Site URL·Redirect URLs에 두 주소를 먼저 허용해야 한다. Worker CORS 허용 목록은 열지 않는다(브라우저 호출자 없음).
- **[구현] 로컬:** 파일 단위 인증. [references/local-auth.md](references/local-auth.md). 현재 앱의 "역할"은 계정이 아니라 빌드(Student/Editor) 속성이다.
- **[DB만] Supabase 계정 구조:**
  - `public.profiles`(`id` = `auth.users.id`, `display_name`, `avatar_url`, `locale`)와 `public.user_roles`(`role` ∈ student·teacher·admin, 한 사용자 여러 역할).
  - 가입 시 `private.handle_new_user()` 트리거가 프로필과 **student 역할**을 자동 생성. teacher·admin은 서버가 부여한다.
  - 클라이언트(`authenticated`)는 자기 프로필·역할 **읽기만**. 정책이 `private.current_session_is_live()`로 로그아웃·차단된 세션을 거부한다. `profiles_update_own` 정책은 있지만 UPDATE 권한이 없어 지금은 프로필 수정 불가.
  - 서버용 `public.verify_live_session(user, session)`이 있다.
- **[미구현]:** 앱 안 회원가입 폼(웹 페이지로 연결만, Phase 2B), 실제 서버와의 연동 확인(Worker 미배포), 권한 요약(`/v1/me/entitlements`, Phase 3), 역할 부여 API(교사 승격), 실제 메일 발송(Resend 도메인 미등록), 미성년자 동의 절차. Auth 제공자·메일 설정은 MCP로 읽을 수 없어 **미확인**.
- 근거: `docs/backend/DATABASE_SCHEMA.md` 3.1, `docs/backend/DATABASE_SECURITY.md` 2장.
- **[구현·미배포] 계정 API(Phase 3):** `PATCH /v1/me/profile`(If-Match), `GET /v1/me/sessions`(`api.list_my_sessions`, 원격 미적용), `POST /v1/me/sessions:revoke-all`(`logout?scope=global`; 세션 ID 단위 폐기는 Supabase에 없음), 세션 생존 검사 연결. 교사 역할 신청은 정책 미정으로 비활성(항상 403 `teacher_role_request_disabled`). 앱 로그인 UI는 Phase 2A 범위로 미구현.

## 관련 시스템

- 로컬: `core/classtime-file.cjs`, `core/student-files.cjs`, `src/shared/student-auth.mjs`, `electron/learning-ipc.cjs`, `core/workspace-password.cjs`, `electron/role.cjs`
- [DB만]: Supabase Auth(`auth.users`, `auth.sessions`), `public.profiles`, `public.user_roles`, `private.current_session_is_live()`, `public.verify_live_session()`
- [구현] 데스크톱: `electron/cloud/{config,api-client,auth,session-store,status,ipc,errors}.cjs`, `src/shared/cloud-account.mjs`
- [구현] 웹 계정 페이지: `web/account` (Cloudflare Pages `classtime-account-dev`, `account-dev.class-time.app`), `web/account/_headers`
- [미구현]: 역할 부여 API(`classtime-backend`), Resend(인증·재설정 메일, `classtime-email`)

## 작업 절차

### 로컬 인증을 고칠 때
1. `docs/FILE_FORMAT.md`의 "잠긴 상태"와 `references/local-auth.md`를 읽는다.
2. 기존 파일이 계속 열리는지(이전 scrypt 파라미터, 형식 2·3) 호환성을 유지한다.
3. `tests/classtime-file.test.cjs`, `tests/anti-cheat.test.cjs`, `tests/student-ui.test.cjs`로 검증한다.

### 온라인 계정을 처음 만들 때
1. 공식 `supabase` Skill의 Auth 안내를 읽는다(Supabase Auth는 자주 바뀌므로 공식 문서 확인).
2. `classtime-database`의 재검증으로 `public.profiles`·`public.user_roles`·정책이 문서와 같은지 확인한다. Auth 제공자·메일·JWT 만료 설정은 대시보드에서 사용자와 함께 확인한다.
3. 역할은 이미 서버 전용 `public.user_roles`에 있다. `user_metadata`나 클라이언트 입력으로 역할을 정하지 않는다. 교사 승격·관리자 부여는 Worker가 `service_role`로 기록하고 `public.audit_logs`에 남긴다. 기관 내 역할(owner·admin·teacher·student)은 별도 표 `public.organization_members`(`classtime-education`).
4. 데스크톱 앱 로그인은 주 프로세스에서 처리하고, 토큰은 `safeStorage`로 보관한다. 렌더러에는 토큰을 넘기지 않는다.
5. 이메일 인증·재설정 메일은 발송 도메인 등록 이후에만 실사용 가능하다(`classtime-email`).
6. 미성년자 가입 조건(보호자 동의 등)을 정책 문서로 먼저 정한다(`classtime-security`).

## 개발 규칙

- 서버 측 권한 판단은 검증된 JWT의 `sub`(= `auth.uid()`)만 믿는다. 클라이언트가 보낸 사용자 ID·역할 값은 믿지 않는다.
- 세션: access token은 짧게, refresh token은 OS 보호 저장소. 로그아웃 시 로컬 토큰 삭제와 서버 세션 해지.
- 로그인 실패 메시지는 계정 존재 여부를 드러내지 않는다(로컬 로그인과 같은 원칙).
- 온라인 계정이 없어도 로컬 기능(파일 열기, 실행, 제출 파일 만들기)은 그대로 동작해야 한다.

## 금지 사항

- 비밀번호·토큰·OTP를 로그, 오류 메시지, 파일 헤더, 쿼리 문자열에 기록
- 역할을 `user_metadata`나 클라이언트 입력으로 결정
- 학생 파일 비밀번호를 서버로 전송하거나 온라인 계정 비밀번호와 같게 강제
- 데스크톱 앱에 `service_role`/secret 키 포함
- 재검증 없이 프로필·역할 표 구조를 가정하거나, 클라이언트에 `public.user_roles` 쓰기 권한을 주기

## 검증 절차

- 로컬: `node --test tests/classtime-file.test.cjs tests/anti-cheat.test.cjs tests/workspace-password.test.cjs tests/role.test.cjs`
- DB 구조: `node scripts/classtime-skills.cjs docs`(오프라인), 원격 비교는 `classtime-database`
- 온라인(구현 후): 가입→프로필·student 역할 생성 확인→로그인→토큰 갱신→로그아웃 후 같은 토큰으로 `public.profiles` 0행(세션 생존 검사), 다른 사용자 행 0, 만료 토큰 401

## 관련 Skills와 문서

- 공식: `supabase`
- ClassTime: `classtime-database`, `classtime-backend`, `classtime-email`, `classtime-security`, `classtime-license`(역할과 권한의 관계)
- 문서: `docs/FILE_FORMAT.md`, `SECURITY.md`, `docs/backend/DATABASE_SECURITY.md`

## 참조 파일

- `references/local-auth.md`
- `core/classtime-file.cjs`, `src/shared/student-auth.mjs`, `electron/learning-ipc.cjs`, `core/workspace-password.cjs`, `electron/role.cjs`
- `docs/backend/DATABASE_SCHEMA.md`, `docs/backend/DATABASE_FUNCTIONS.md`
