---
name: classtime-auth
description: ClassTime 인증·계정 작업 안내. 현재 구현된 파일 단위 로컬 인증(학생 .classtime 비밀번호·잠금·교사 복구, 교사 워크스페이스 비밀번호, 빌드 고정 역할)과, Supabase에 구축만 된 온라인 계정 구조(auth.users 가입 트리거, public.profiles, public.user_roles 학생·교사·관리자, 세션 생존 확인 함수), 데스크톱 Main 프로세스에 구현된 온라인 계정 기반(electron/cloud: 로그인·토큰 갱신·safeStorage 세션·cloud:* IPC, 설치본 엔드포인트 미설정)과 회원가입·이메일 인증·비밀번호 재설정의 규칙을 다룬다. 로그인, 계정, 프로필, 토큰, 역할, 비밀번호 관련 코드를 만들거나 고칠 때 사용한다. Use for ClassTime login, signup, sessions, JWT, roles, password reset.
metadata:
  owner: classtime
  surveyed: "2026-12-08"
  supabase-migration: "20261209140000"
  status: "local file auth implemented; Phase 3.5 dev online account system deployed & E2E verified (Supabase Auth + Worker + Pages + electron/cloud)"
---

# ClassTime 인증과 계정

## 언제 사용하나

- 학생 파일 로그인·비밀번호·교사 복구를 고칠 때
- 온라인 회원가입·로그인·프로필·역할·세션을 설계하거나 구현할 때
- 비밀번호 재설정, 이메일 인증 흐름을 만들 때

## 현재 상태 (2026-12-10)

**[후속 설계 #201]** [관리자 승인형 다중 교사 전환](../../../docs/backend/MULTI_TEACHER_CLASSROOM_DESIGN.md)이 새 목표다. 이메일 확인+관리자 승인 교사, 강의별 초대 수락, 별도 관리자 비밀번호/이메일 확인 및 live session/UUID/DB role을 검증한다. 아래 단일 교사 기록은 현재 구현/전환 전 보안 기준이며 새 정책의 CI 및 원격 승인 전까지 유지한다. 기존 admin/teacher role이나 legacy share만으로 새 권한을 활성화하지 않는다. DEVFLOW_STOP.

**[미구현/검증 필요]** [비공개 운영 정책](../../../docs/backend/PRIVATE_CLASSROOM_POLICY.md)과 #140을 우선한다. 단일 승인 교사 겸 관리자 계정, 공개 교사 가입·승격 차단, 학생 가입/로그인 및 강의 참여 승인, 기존 인증·세션·IPC 경계 유지가 목표다. Worker의 교사 전용 API 및 관리자 API에는 `PRIVATE_CLASSROOM_OWNER_ID` 일치 검사(1차)를 추가한다. 기존 역할/세션/소유권 검사는 유지하며, 저장소 혼합 경계·DB 역할 제한·승인 필수화 및 원격 검증 전 전체 정책 완료로 간주하지 않는다. 운영자 ID/비밀값은 저장소에 넣지 않는다. **[구현]** #152 계정 기능은 main 병합되었으나 최신 원격 검증은 #105/#118에서 추적한다. 아래 조사 기록의 미구현/미배포 표시는 당시 상태이며 현재 상태는 개발 현황 및 실제 코드를 우선한다.

## 기존 조사 및 구현 기록 (2026-12-08 이후)

상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**

- **설계 확정(STEP 10):** 앱 로그인은 Main이 Supabase Auth REST 호출, refresh token만 `safeStorage` 저장, 메일 링크는 웹 페이지의 `token_hash` 확인, Worker는 JWKS 검증 + 세션 생존 확인. 기준: [docs/backend/AUTH_ARCHITECTURE.md](../../../docs/backend/AUTH_ARCHITECTURE.md), ADR-0004.
- **[구현] 데스크톱 온라인 계정 기반(Phase 2A):** `electron/cloud/`(Main 전용) — Supabase Auth REST 비밀번호 로그인·refresh 회전·동시 갱신 1회·로그아웃(local/global), refresh token만 `safeStorage`로 `cloud-session.json`에 암호화 저장(불가하면 저장 안 함), access token 만료는 서버 응답(`expires_in`→`expires_at`→JWT `exp`) 기준, IPC `cloud:auth-state`·`cloud:auth-check`(창 활성화 시 세션 재확인, 60초 제한)·`cloud:auth-sign-in`·`cloud:auth-sign-out`·`cloud:auth-open-web`·`cloud:status`, 공통 계정 UI `src/shared/cloud-account.mjs`(독립 팝업 `openCloudAccountDialog` — 앱 설정의 탭이 아님, 제목 표시줄 배지), 원격 로그아웃·비밀번호 변경·계정 전환 대응은 `src/shared/cloud-session-guard.mjs`(학생·교사 공통). **설치본 엔드포인트는 비어 있어 아직 사용 불가**(운영 주소 미결정), 개발 빌드만 `CLASSTIME_API_URL`·`CLASSTIME_SUPABASE_URL`·`CLASSTIME_SUPABASE_PUBLISHABLE_KEY`·`CLASSTIME_ACCOUNT_WEB_URL`로 지정. 검증은 가짜 서버(`tests/cloud-*.test.cjs`)로만 했다.
- **[구현] 로컬:** 파일 단위 인증. [references/local-auth.md](references/local-auth.md). 현재 앱의 "역할"은 계정이 아니라 빌드(Student/Editor) 속성이다.
- **[DB만] Supabase 계정 구조:**
  - `public.profiles`(`id` = `auth.users.id`, `display_name`, `avatar_url`, `locale`)와 `public.user_roles`(`role` ∈ student·teacher·admin, 한 사용자 여러 역할).
  - 가입 시 `private.handle_new_user()` 트리거가 프로필과 **student 역할**을 자동 생성. teacher·admin은 서버가 부여한다.
  - 클라이언트(`authenticated`)는 자기 프로필·역할 **읽기만**. 정책이 `private.current_session_is_live()`로 로그아웃·차단된 세션을 거부한다. `profiles_update_own` 정책은 있지만 UPDATE 권한이 없어 지금은 프로필 수정 불가.
  - 서버용 `public.verify_live_session(user, session)`이 있다.
- **[미구현]:** 앱 안 회원가입 폼(웹 페이지로 연결만, Phase 2B), 실제 서버와의 연동 확인(Worker 미배포), 권한 요약(`/v1/me/entitlements`, Phase 3), 역할 부여 API(교사 승격), 이메일 인증·비밀번호 재설정 메일, 미성년자 동의 절차. Auth 제공자·메일 설정은 MCP로 읽을 수 없어 **미확인**.
- 근거: `docs/backend/DATABASE_SCHEMA.md` 3.1, `docs/backend/DATABASE_SECURITY.md` 2장.
- **[구현·미배포] 계정 API(Phase 3·7B):** `PATCH /v1/me/profile`(If-Match), `GET /v1/me/sessions`(`api.list_my_sessions`), `POST /v1/me/sessions:revoke-all`(`logout?scope=global`), `POST /v1/me/deletion-request`(Phase 7B, `Idempotency-Key`, `privacy_requests` 접수 전용), `GET /v1/me/privacy-requests`, `GET /v1/me/privacy-export`, 세션 생존 검사 연결. 웹 계정 페이지(`web/account/profile/`, `web/account/privacy/`, `web/account/delete/`)에 프로필·이메일/비밀번호 재인증 변경·세션·내보내기·탈퇴 신청 UI 구현(Mock 검증). 교사 역할 신청은 정책 미정으로 비활성(항상 403 `teacher_role_request_disabled`).
- **[구현·미배포] 웹사이트 로그인·일회용 링크(2026-12-15):** 홈페이지+계정 페이지 한 사이트(`scripts/build-web-site.cjs`), 웹 세션은 그 사이트 localStorage에 유지(데스크톱은 그대로 safeStorage), 상단 계정 메뉴, 고객지원은 웹 세션 사용. 앱 [계정 관리]·[고객지원]은 `POST /v1/me/web-sign-in-link`(Auth `generate_link` magiclink, 메일 없음, 같은 사이트 확인 페이지만)로 로그인된 상태로 연다. 역할별 프로필 열(마이그레이션 20261215090000, 원격 미적용). 기준: [AUTH_ARCHITECTURE](../../../docs/backend/AUTH_ARCHITECTURE.md) 3.9, [WEB_SITE](../../../docs/WEB_SITE.md).

## 관련 시스템

- 로컬: `core/classtime-file.cjs`, `core/student-files.cjs`, `src/shared/student-auth.mjs`, `electron/learning-ipc.cjs`, `core/workspace-password.cjs`, `electron/role.cjs`
- [DB만]: Supabase Auth(`auth.users`, `auth.sessions`), `public.profiles`, `public.user_roles`, `private.current_session_is_live()`, `public.verify_live_session()`
- [구현] 데스크톱: `electron/cloud/{config,api-client,auth,session-store,status,ipc,errors}.cjs`, `src/shared/cloud-account.mjs`
- [미구현]: 역할 부여 API(`classtime-backend`), Resend(인증·재설정 메일, `classtime-email`)

## 작업 절차

### 로컬 인증을 고칠 때
1. `docs/FILE_FORMAT.md`의 "잠긴 상태"와 `references/local-auth.md`를 읽는다.
2. 기존 파일이 계속 열리는지(이전 scrypt 파라미터, 형식 2·3) 호환성을 유지한다.
3. `tests/classtime-file.test.cjs`, `tests/anti-cheat.test.cjs`, `tests/student-ui.test.cjs`로 검증한다.

### 온라인 계정을 처음 만들 때
1. 공식 `supabase` Skill의 Auth 안내를 읽는다(Supabase Auth는 자주 바뀌므로 공식 문서 확인).
2. `classtime-database`의 재검증으로 `public.profiles`·`public.user_roles`·정책이 문서와 같은지 확인한다. Auth 제공자·메일·JWT 만료 설정은 대시보드에서 사용자와 함께 확인한다.
3. 역할은 이미 서버 전용 `public.user_roles`에 있다. `user_metadata`나 클라이언트 입력으로 역할을 정하지 않는다. 교사·관리자 권한은 승인된 단일 운영자로 제한하는 정책을 적용할 예정이며 공개 승격 경로는 만들지 않는다. 권한 변경은 서버 측 승인·감사 로그로 관리한다. 기관 내 역할(owner·admin·teacher·student)은 별도 표 `public.organization_members`(`classtime-education`).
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

## 개발 계정 도메인 및 현재 웹 정책

- 개발 계정 웹 주소는 `account-dev.class-time.app` 및 `classtime-account-dev.pages.dev`를 유지한다. 실제 Site URL/Redirect URL/SMTP 상태는 [개발 통합 기록](../../../docs/backend/DEV_EXTERNAL_INTEGRATION_RUNBOOK.md)을 우선한다.
- 최신 웹은 Worker API도 호출한다. 정확한 두 Origin만 허용하며 인증·인가 및 no-store/no-referrer CSP 정책을 유지한다. Pages `_headers`는 저장소에 복구되었으며 실제 배포 여부는 별도 검증한다. 자세한 기준은 [인증 설계](../../../docs/backend/AUTH_ARCHITECTURE.md) 3.8과 [계정 웹 README](../../../web/account/README.md) 3장.
