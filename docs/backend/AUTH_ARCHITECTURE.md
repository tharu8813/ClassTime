# ClassTime 2.0 인증·세션 설계

> 상태: **설계 확정, 미구현** (2026-12-08) · 결정 근거 [ADR-0004](adr/0004-desktop-auth.md)
> DB 근거: `public.profiles`, `public.user_roles`, `private.handle_new_user()`, `private.current_session_is_live()`, `public.verify_live_session()` — [DATABASE_SECURITY.md](DATABASE_SECURITY.md)
> Supabase Auth 프로젝트 설정(제공자, JWT 서명 키 종류, 만료, 메일 템플릿, 리디렉션 허용 목록)은 MCP로 읽을 수 없어 **미확인**이다. Phase 1 시작 전에 대시보드에서 사용자와 확인한다(§10).

## 1. 두 가지 "로그인"을 구분한다

| 구분 | 무엇 | 상태 | 이 문서 대상 |
|---|---|---|---|
| 파일 로그인 | `.classtime` 파일을 여는 이름+PIN/비밀번호(파일 DEK 해제), 교사 워크스페이스 비밀번호 | [구현] | 아니오 — 바꾸지 않는다 |
| 온라인 계정 | Supabase Auth 계정. 온라인 게시·참여·동기화·구독에만 필요 | [미구현] | 예 |

- 온라인 계정에 로그인하지 않아도 파일 로그인과 모든 로컬 기능은 그대로 동작한다.
- 두 비밀번호를 연결하거나 같은 값을 쓰도록 유도하지 않는다. 화면 문구도 "수업 파일 비밀번호"와 "ClassTime 계정"으로 구분한다.
- 온라인 수업으로 받은 `.classtime`도 파일 비밀번호를 그대로 설정한다(오프라인으로 계속 쓰기 위해).

## 2. 구성 요소

| 위치 | 역할 |
|---|---|
| 렌더러 `src/shared/cloud-account.mjs` [계획] | 로그인·가입 안내 폼, 계정 상태 표시. 토큰 없음 |
| Main `electron/cloud/auth.cjs` [계획] | Supabase Auth REST 호출, 토큰 보관·갱신, 로그아웃 |
| Main `electron/cloud/session-store.cjs` [계획] | refresh token을 `safeStorage`로 암호화해 앱 데이터 `cloud-session.json`에 저장 |
| IPC `cloud:*` [계획] | 렌더러 ↔ Main. 역할 경계는 §8 |
| ClassTime Web 계정 페이지 `web/account/` [구현 — 로컬 미리보기·Mock, 미배포] | 가입, 메일 링크 처리(가입 확인·재설정·이메일 변경), 계정 삭제 요청(API 전까지 비활성). 경로·보안: [web/account/README.md](../../web/account/README.md) |
| Worker `middleware/auth.ts` [계획] | JWT 검증, 세션 생존 확인, 요청 컨텍스트(`actorId`, `sessionId`, `roles`) |

## 3. 흐름

### 3.1 회원가입
1. 앱 [계정 만들기] → 기본은 **웹 계정 페이지를 브라우저로 연다**(약관·개인정보 동의, 연령 확인을 웹에서 한 번에 처리). 앱 안 가입 폼은 동의 절차가 확정된 뒤 추가.
2. 웹이 `supabase.auth.signUp({ email, password, options: { emailRedirectTo } })`.
3. Supabase가 확인 메일 발송 → 링크는 웹 `/auth/confirm?token_hash=…&type=signup`.
4. 웹이 `verifyOtp({ token_hash, type })`로 확인 → "앱으로 돌아가 로그인하세요" 안내. **웹 세션을 앱으로 넘기지 않는다.**
5. DB 트리거 `private.handle_new_user()`가 `profiles` 행과 `student` 역할을 만든다. 교사 역할은 서버 API(§6)로만.

### 3.2 로그인 (이메일+비밀번호)
1. 렌더러 폼 → `cloud:auth-sign-in { email, password }` (IPC 인자는 로그에 남기지 않음).
2. Main → `POST {SUPABASE_URL}/auth/v1/token?grant_type=password` (헤더 `apikey: <publishable key>`). 타임아웃 15초.
3. 성공: access token(메모리), refresh token(암호화 저장), `user.id`, 만료 시각. 실패: 계정 존재 여부를 드러내지 않는 한국어 메시지(`invalid_credentials`, `email_not_confirmed`, `rate_limited`).
4. Main → Worker `GET /v1/me`로 프로필·역할·권한 요약을 받아 렌더러에 전달.

### 3.3 토큰 갱신·만료
- access token 만료 60초 전 또는 401 `token_expired`를 받으면 `grant_type=refresh_token`으로 한 번만 갱신(동시 요청은 하나의 갱신을 기다림). refresh token은 회전되므로 새 값을 즉시 저장한다.
- 갱신 실패(`refresh_token_not_found`, 재사용 감지 등) → 로컬 세션 삭제, "다시 로그인" 표시. 로컬 작업과 동기화 대기열은 그대로 둔다.
- 오프라인이면 갱신하지 않고 기다린다(만료된 토큰으로 서버를 부르지 않음).

### 3.4 로그아웃
- `POST /auth/v1/logout?scope=local`(이 기기 세션만) → 로컬 토큰 삭제. 실패해도 로컬 삭제는 진행.
- [모든 기기에서 로그아웃]은 `scope=global`. `private.current_session_is_live()`와 `verify_live_session`이 폐기된 세션을 즉시 거부하므로 access token 만료를 기다리지 않는다.

### 3.5 비밀번호 재설정
- 앱 [비밀번호를 잊었어요] → 웹 계정 페이지 `/recover/`(설계 초안의 `/account/recover`)를 연다. 웹이 `resetPasswordForEmail` → 메일 링크 `/auth/confirm?token_hash=…&type=recovery` → `verifyOtp` 후 새 비밀번호 설정 → 웹 세션 즉시 로그아웃.
- 앱의 기존 "학생 비밀번호 재설정"(교사가 학생 파일 비밀번호를 바꾸는 로컬 기능)과 이름·화면을 구분한다.

### 3.6 소셜·학교 SSO [후순위]
- Main이 `code_verifier` 생성 → 루프백 서버(`127.0.0.1`, 임의 포트, 1회용, 5분 제한) → 시스템 브라우저로 `/auth/v1/authorize?provider=…&code_challenge=…&redirect_to=http://127.0.0.1:<port>/callback`.
- 콜백에서 `state` 일치 확인 → `grant_type=pkce`로 교환. 리디렉션 URL 허용 목록에 `http://127.0.0.1` 루프백만 등록(포트 와일드카드는 Supabase 설정 지원 여부 **미확인**).
- 사용자 지정 프로토콜(`classtime://`)로 토큰·코드를 받지 않는다.

### 3.7 PKCE 적용 여부 정리
| 흐름 | PKCE | 이유 |
|---|---|---|
| 앱 내 비밀번호 로그인 | 해당 없음 | 리디렉션 없음 |
| 메일 링크(가입 확인·재설정) | 사용 안 함 | `token_hash`+`verifyOtp`는 링크를 연 기기와 요청한 기기가 달라도 동작. 메일 템플릿을 `{{ .TokenHash }}` 링크로 바꿔야 함(§10) |
| 웹 계정 페이지 자체 로그인 | 사용(supabase-js 기본 PKCE) | 브라우저 클라이언트 |
| 데스크톱 소셜·SSO | 사용 | RFC 8252 |

## 4. 토큰 보관

| 비교 | Main 메모리 + `safeStorage` 파일 (채택) | OS 자격 증명 관리자(keytar) | 렌더러 localStorage |
|---|---|---|---|
| 렌더러 노출 | 없음 | 없음 | **있음(XSS·확장 위험)** |
| 새 의존성 | 없음(이미 사용) | 네이티브 모듈 | 없음 |
| PC 간 이동 | 불가(DPAPI) — 재로그인 | 불가 | 가능(위험) |
| 결정 | **채택** | 보류 | 금지 |

- access token은 디스크에 쓰지 않는다. refresh token만 암호화 저장.
- `safeStorage.isEncryptionAvailable()`가 거짓이면 저장하지 않고 "이 PC에서는 로그인 상태를 기억할 수 없습니다"를 표시.
- 로그·오류 보고·크래시 덤프에 토큰을 쓰지 않는다. `electron/cloud/` 로거는 `Authorization` 헤더를 지운다.

## 5. Worker 쪽 검증

요청마다:
1. `Authorization: Bearer <jwt>` 형식 확인. 없으면 401 `unauthorized`.
2. **JWKS 검증**: `{SUPABASE_URL}/auth/v1/.well-known/jwks.json`을 `jose`의 원격 키셋으로 캐시(Worker 인스턴스 메모리 + Cache API 10분). 서명, `iss = {SUPABASE_URL}/auth/v1`, `aud = authenticated`, `exp`(시계 오차 30초), `sub`(UUID), `session_id`(UUID), `role = authenticated` 확인.
   - 프로젝트가 아직 대칭(HS256) 레거시 JWT secret을 쓰면 비대칭 서명 키로 전환한다(사용자 결정 §10). Worker에 JWT secret을 넣는 방식은 쓰지 않는다.
3. **세션 생존**(`public.verify_live_session(sub, session_id)`, 등급 S — Phase 3에서 `db/live-session.ts`로 연결, secret 키가 없으면 503 fail-closed): 쓰기 요청, 개인정보·성적 조회, 관리자 API에서 매번. 단순 읽기(카탈로그 등)는 생략. 결과를 같은 요청 안에서만 재사용(캐시하지 않음 — 로그아웃 즉시 반영).
4. 역할: `public.user_roles`에서 읽는다(등급 S, 요청 범위 캐시). JWT의 `user_metadata`·`app_metadata` 역할 값은 쓰지 않는다.
5. 계정 상태: 탈퇴 처리 중(`privacy_requests` deletion 진행) 또는 차단(`auth.users.banned_until`)이면 `verify_live_session`이 거짓 → 401 `session_revoked`.

## 6. 역할 부여·계정 상태

| 동작 | 누가 | 방법 |
|---|---|---|
| student 역할 | 자동 | 가입 트리거 |
| teacher 역할 | 본인 신청 → 자동 승인(개인 교사) 또는 기관 관리자 초대 수락 | `POST /v1/me/roles:request-teacher` [경로만 구현, 승인 정책 미정으로 비활성 — 항상 403 `teacher_role_request_disabled`], `public.audit_logs` 기록. 교사 인증 절차(학교 메일 확인 등)는 **사용자 결정** |
| admin 역할 | 기존 관리자 | 관리자 API + 감사 로그. 최초 관리자는 운영자가 마이그레이션 밖 수동 절차(승인 필요) |
| 정지 | 관리자 | Supabase Auth Admin API `ban_duration`(등급 S, 서버 전용) + 감사 로그 |
| 탈퇴 | 본인 | `POST /v1/me/deletion-request` → `privacy_requests(kind=deletion)` → 보존 정책 확인 후 처리(§[DATABASE_ACCESS.md](DATABASE_ACCESS.md) 8장). 즉시 삭제하지 않는다 |

## 7. 기기별 세션
- Supabase 세션 1개 = 기기 1대 로그인. `GET /v1/me/sessions`(Phase 3 구현)는 전용 RPC `api.list_my_sessions`(M-09, 등급 R)로 본인 세션의 `id`·`created_at`·`user_agent`(512자)만 보여 준다. IP는 내보내지 않는다(개인정보 최소화).
- 개별 기기 로그아웃: Supabase Auth의 로그아웃 범위는 `global`·`local`·`others`뿐이고 Admin `signOut`도 **대상 사용자의 JWT**를 받으므로 임의 세션 ID 폐기 API가 없다(Supabase 문서 확인 2026-12-08). 그래서 `DELETE /v1/me/sessions/{id}`는 만들지 않고 **`POST /v1/me/sessions:revoke-all`**(사용자 토큰으로 `logout?scope=global`)만 제공한다. 이미 발급된 access token은 `exp`까지 서명상 유효하지만 Worker의 세션 생존 검사가 즉시 거부한다.
- 데스크톱은 기기 이름을 따로 저장하지 않는다(개인정보 최소화).

## 8. IPC 경계 (계획)

| 채널 | 허용 페이지 | 반환 | 비고 |
|---|---|---|---|
| `cloud:auth-state` | student, teacher | 로그인 여부, 표시 이름, 역할, 권한 요약 | 토큰 없음 |
| `cloud:auth-sign-in` | student, teacher | 성공/오류 코드 | 비밀번호 인자 로그 금지 |
| `cloud:auth-sign-out` | student, teacher | – | `scope` 선택 |
| `cloud:auth-open-web` | student, teacher | – | 허용된 웹 경로(가입·재설정·계정)만 `shell.openExternal` |
| `cloud:status` | student, teacher | 온라인 여부, 대기열 개수 | |

- `electron/ipc-security.cjs`에 `cloud:` 접두사를 등록하고, 교사 전용 기능(`cloud:workspace-*`, `cloud:publish-*`)은 기존 `teacher:`/`workspace:` 경계와 같은 규칙으로 막는다. 미리보기·AI 튜터 창에서는 `cloud:*` 전부 거부.
- 학생 프로그램은 교사 전용 클라우드 채널을 등록조차 하지 않는다(빌드 역할로 분기).

## 9. 오류 코드 (인증)
| 코드 | HTTP | 사용자 문구 예 |
|---|---|---|
| `unauthorized` | 401 | 로그인이 필요합니다. |
| `token_expired` | 401 | (자동 갱신 후 재시도, 사용자에게 안 보임) |
| `session_revoked` | 401 | 다른 곳에서 로그아웃되었거나 계정이 정지되었습니다. 다시 로그인하세요. |
| `invalid_credentials` | 400(Auth) | 이메일 또는 비밀번호가 올바르지 않습니다. |
| `email_not_confirmed` | 400(Auth) | 메일함에서 가입 확인을 먼저 완료하세요. |
| `forbidden` | 403 | 이 작업을 할 권한이 없습니다. |
| `role_required` | 403 | 교사 계정에서만 사용할 수 있습니다. |

## 10. 사용자 결정·확인이 필요한 항목
1. Supabase Auth: JWT 서명 키가 비대칭(ES256/RS256)인지, access token 만료(권장 1시간), refresh token 재사용 간격, 유출 비밀번호 차단, 최소 비밀번호 길이(권장 10자 이상), 이메일 확인 필수 여부.
2. 메일 템플릿을 `token_hash` 링크로 바꾸는 것(대시보드 설정 변경 — 승인 필요).
3. 웹 계정 페이지의 도메인·호스팅([EMAIL_ARCHITECTURE.md](EMAIL_ARCHITECTURE.md) 발송 도메인과 함께).
4. 만 14세 미만 가입 허용 여부와 법정대리인 동의 절차(법률 검토 필요, 임의로 정하지 않음). 정해지기 전에는 **학생 온라인 계정 가입을 교사·기관 초대 경유로만 연다**는 안을 기본값으로 제안.
5. 교사 역할 승인 방식.
6. 관리자 계정 MFA 필수화.
