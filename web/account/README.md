# ClassTime 웹 계정 페이지 (`web/account`)

> 상태: **Phase 2B 구현 — 로컬 미리보기·Mock 검증까지** (2026-12-08, 이슈 #98)
> 웹 도메인·호스팅과 Resend 발송 도메인이 정해지지 않아 **배포하지 않았고 실제 메일도 보내지 않았다.**
> 설계 기준: [AUTH_ARCHITECTURE.md](../../docs/backend/AUTH_ARCHITECTURE.md) 3장, [EMAIL_ARCHITECTURE.md](../../docs/backend/EMAIL_ARCHITECTURE.md) 1·2장.

ClassTime 계정의 가입, 메일 링크(가입 확인·비밀번호 재설정·이메일 변경) 처리, 계정 삭제 요청을 맡는 **정적 웹 페이지**다.
빌드 단계가 없다(HTML·CSS·ES 모듈). 데스크톱 앱 코드와 Worker 코드는 건드리지 않는다.

## 1. 경로

이 폴더가 웹 계정 사이트의 루트다(배포 위치는 미정).

| 경로 | 화면 | 비고 |
|---|---|---|
| `/` | 계정 홈 | 작업 안내, 약관·처리방침 자리, Mock 모드에서만 예시 메일 링크 |
| `/signup/` | 회원가입 → 메일 확인 안내 | `signUp({ email, password, options: { emailRedirectTo: <루트>/auth/confirm/ } })`, 확인 메일 다시 보내기(`resend`) |
| `/auth/confirm/` | 메일 링크 처리 | `verifyOtp({ token_hash, type })`. 가입·이메일 변경 확인, 재설정이면 새 비밀번호 입력 → `updateUser` → 웹 로그아웃 |
| `/recover/` | 비밀번호 재설정 요청 | `resetPasswordForEmail(email, { redirectTo: <루트>/auth/confirm/ })`. 설계 문서의 `/account/recover`에 해당 |
| `/profile/` | 프로필·세션 관리 | 표시 이름·언어 변경(`PATCH /v1/me/profile`), 재인증 후 이메일·비밀번호 변경, 활성 기기 목록·전체 로그아웃 |
| `/privacy/` | 개인정보·회원 탈퇴 | 개인정보 요약 조회·JSON 내보내기(`GET /v1/me/privacy-export`), 요청 상태(`GET /v1/me/privacy-requests`), 최종 탈퇴 신청(`POST /v1/me/deletion-request`) |
| `/delete/` | 계정 삭제 빠른 요청 | `POST /v1/me/deletion-request` 연결(`apiUrl` 미설정 시 비활성, 미리보기에서는 Mock) |

화면 틀은 두 가지다(2026-12-22). **계정 관리 화면**(`/`, `/profile/`, `/privacy/`)은 상단 탭(홈·내 계정·개인정보·탈퇴)을 같이 쓰고, 탭 끝의 **계정 만들기 ↗**는 별도 페이지로 넘어간다. **단독 화면**(`/signup/`, `/login/`, `/recover/`, `/delete/`, `/auth/confirm/`)은 탭 없이 가운데 카드만 보이고 머리글에 계정 홈 링크가 있다. 로그인 상태에 따라 달라지는 페이지(`/profile/`, `/privacy/`, `/login/`)와 상단 계정 메뉴는 세션을 읽는 동안 로딩 표시만 보여 주고, 로그인 양식이나 [로그인][회원가입] 버튼이 잠깐 보였다 바뀌지 않게 한다(`tests/service-tabs.test.mjs`).

앱(Phase 2A `cloud:auth-open-web`)이 열 수 있는 경로는 `/signup/`, `/recover/`, `/delete/` 세 개다.
**웹 세션은 앱으로 넘기지 않는다.** 모든 완료 화면은 "ClassTime 프로그램으로 돌아가 로그인" 안내로 끝난다.

## 2. 실행·검증

```powershell
node web/account/scripts/serve.mjs            # http://127.0.0.1:4178/ (Mock 모드, 계정 삭제 Mock 켜짐)
node web/account/scripts/serve.mjs --live     # 디스크의 assets/config.js 그대로(비어 있으면 Mock, 삭제는 비활성)
npm.cmd run check --prefix web/account        # 정적 검사: CSP·SRI·접근성 기본·비밀값·console·브라우저 저장소
npm.cmd test --prefix web/account             # node:test 단위 테스트(Mock Auth, 링크 처리, 미리보기 서버)
```

CI: `.github/workflows/web-account.yml`(`web/account/**` 변경 시 위 두 명령). 원격 서비스 자격 증명을 쓰지 않는다.
스크린샷: [docs/screenshots/](docs/screenshots/) (미리보기 서버는 `docs/`·`scripts/`·`tests/`를 내주지 않는다).

### Mock 시나리오

| 입력 | 결과 |
|---|---|
| 이메일 `ratelimit…@…` | 메일 요청 제한(`over_email_send_rate_limit`) |
| 이메일 `offline…@…` | 연결 실패(`network_error`) |
| 이메일 `blocked…@…` | 가입 중지(`signup_disabled`) |
| 이메일 `wrong…@…` / `unconfirmed…@…` (삭제 요청 본인 확인) | `invalid_credentials` / `email_not_confirmed` |
| 비밀번호 `password1234`, `1234567890`, `qwerty123456` | 쉬운·유출 비밀번호(`weak_password`) |
| 새 비밀번호 `mock-same-password` | 이전과 같음(`same_password`) |
| `token_hash=mock-valid…` | 확인 성공 |
| `token_hash=mock-offline…` | 연결 실패 → [다시 확인] |
| 그 밖의 `token_hash` | 만료·이미 사용(`otp_expired`) |

계정 홈(`/`)의 "미리보기용 메일 링크" 목록에서 링크 처리 화면 10가지를 바로 열 수 있다.

## 3. 보안 설계

- **공개 키만**: `assets/config.js`에는 Supabase 주소와 publishable(또는 레거시 anon) 키만 넣는다. `sb_secret_`·`service_role` 키가 들어 있으면 페이지가 "설정 오류"로 멈춘다(`config.mjs` `inspectKey`). 저장소의 `config.js`는 비워 두고(검사기가 강제) 배포 때 값을 넣는다.
- **링크 매개변수 즉시 제거**: `/auth/confirm/`의 `<head>`에서 동기 실행되는 `assets/link-capture.js`가 글꼴·SDK·모듈보다 먼저 `token_hash`·`type`·오류 매개변수·`#access_token` 등을 메모리로 옮기고 `history.replaceState`로 주소창과 방문 기록에서 지운다. 값은 한 번만 꺼낼 수 있다. 같은 문서에서 `#`만 바뀌면 다시 읽어 지운다. 지우기에 실패하면 링크를 처리하지 않는다.
- **열린 리디렉션 없음**: `next`·`redirect_to` 같은 이동 매개변수를 따르지 않는다. 화면 안의 링크는 모두 고정 경로다.
- **토큰 형식 검사**: `token_hash`가 형식에 맞지 않거나 `type`이 `signup`·`email`·`recovery`·`email_change`가 아니면 서버를 부르지 않고 "잘못된 링크" 화면을 보여 준다. `invite`·`magiclink`·PKCE `code`·암시적 토큰 링크는 지원하지 않는다.
- **웹 세션 최소화**: supabase-js를 `persistSession: false`, `autoRefreshToken: false`, `detectSessionInUrl: false`로 만든다. 세션은 탭 메모리에만 있고 가입·이메일 변경 확인 직후, 비밀번호 변경 직후, 삭제 요청 직후 `signOut({ scope: 'local' })`한다. 어댑터는 세션·토큰을 밖으로 내보내지 않는다(`{ ok, error: { code, status } }`만).
- **`flowType: 'implicit'`**: 메일 링크는 `token_hash` + `verifyOtp`로 처리하므로 링크를 다른 기기·브라우저에서 열어도 동작해야 한다. PKCE `code_verifier`(요청한 브라우저에만 있음)에 묶지 않는다([AUTH_ARCHITECTURE.md](../../docs/backend/AUTH_ARCHITECTURE.md) 3.7).
- **계정 존재 여부 비노출**: 가입(이미 가입된 주소)과 재설정 요청(없는 주소)은 성공과 같은 안내를 보여 준다. 서버 오류 `message` 원문은 쓰지 않고 코드로 한국어 문구를 고른다(`errors.mjs`).
- **로그·저장 금지**: 브라우저 코드에 `console` 출력, `localStorage`·`sessionStorage`·`indexedDB`·`document.cookie`가 없다(검사기가 강제). 이메일·비밀번호를 URL에 넣지 않는다(화면 전환은 같은 페이지 안에서). 화면에는 이메일을 가려서 보여 준다.
- **외부 자원**: jsDelivr의 고정 버전 + SRI(`sha384`) + `crossorigin="anonymous"` + `referrerpolicy="no-referrer"`만 쓴다. supabase-js UMD `2.120.0`은 실제 모드에서만 동적으로 불러온다(Mock은 외부 요청 없음). Pretendard 글꼴 CSS는 jsDelivr가 즉석 압축하지 않은 원본 파일을 쓴다(SRI 유지).
- **CSP**: 모든 페이지 `<meta http-equiv="Content-Security-Policy">` — `script-src 'self' https://cdn.jsdelivr.net`, `connect-src 'self' https://*.supabase.co https://*.workers.dev https://api-dev.class-time.app`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`. 인라인 스크립트·이벤트 처리기·`style` 속성 없음. `<meta name="referrer" content="no-referrer">`로 토큰이 외부로 새지 않게 한다.
- **호스팅 헤더**: Cloudflare Pages 정적 출력 루트에 `_headers`를 포함한다. `scripts/serve.mjs`의 `SECURITY_HEADERS`와 HTML CSP에 맞추고, `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, Permissions-Policy 및 모든 계정 페이지 응답의 `Cache-Control: no-store`를 검사한다. `npm run check` 및 `npm test`가 불일치를 검출한다. 실제 Pages 배포 및 응답 검증은 별도 승인 후 수행한다.
- **Worker CORS**: 프로필·개인정보·문의 기능은 Worker API를 사용한다. 서버는 `https://account-dev.class-time.app`과 `https://classtime-account-dev.pages.dev`만 허용하고, 와일드카드 Origin·쿠키 credentials는 허용하지 않는다. 인증과 권한 검사는 별도로 유지한다.

### supabase-js 버전 올리기
```bash
v=2.x.y; curl -sf "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@$v/dist/umd/supabase.js" | openssl dgst -sha384 -binary | openssl base64 -A
```
결과를 `assets/js/config.mjs`의 `SUPABASE_JS`(version·src·integrity)에 넣고 `check`·`test`를 다시 돌린다.

## 4. 접근성·화면

- 모든 입력란에 `<label>`, 도움말·오류는 `aria-describedby`, 오류 칸은 `aria-invalid`. 제출 실패 시 오류 요약(`role="alert"`)과 첫 오류 칸으로 초점 이동. 화면이 바뀌면 새 제목으로 초점 이동하고 문서 제목을 바꾼다.
- 본문 바로가기, 키보드만으로 모든 작업 가능, 비밀번호 보기 버튼(`aria-pressed`), 처리 중 `aria-busy`, 메일 재요청 60초 대기.
- 색은 홈페이지(`site/assets/ct.css`) 토큰을 따른다. 본문·오류·경고 문구는 흰 배경 대비 4.5:1 이상. 애니메이션 없음, 강제 색상 모드 테두리 보완. 375px 폭에서 가로 스크롤 없음(스크린샷 12·13).

## 5. 결정·요청이 필요한 항목 (이번 작업에서 바꾸지 않음)

| 항목 | 현재 처리 | 필요한 것 |
|---|---|---|
| 웹 계정 페이지 도메인·호스팅 | 로컬 미리보기만 | 사용자 결정 후 배포 PR(헤더 포함) |
| 이용약관·개인정보 처리방침 문구 | 자리표시자. `policyReady: false`면 **실제 모드에서 가입 버튼 잠김** | 문구 확정 → 화면 반영 → `policyReady: true` |
| 만 14세 미만 가입·법정대리인 동의 | "정책 결정 대기" 안내만, 체크 항목 없음 | 법률 검토·정책 결정([AUTH_ARCHITECTURE.md](../../docs/backend/AUTH_ARCHITECTURE.md) §10-4) |
| 계정 삭제 요청 API | 실제 모드 비활성(양식 잠김, 문의 안내) | Phase 9 `POST /v1/me/deletion-request` 구현 후 연결 |
| Supabase Auth 설정(대시보드, **승인 필요**) | 미확인·미변경 | 아래 요청서 |

### Supabase Auth 설정 요청서 (적용은 사용자 승인 후)
1. **Site URL**을 웹 계정 페이지 루트로, **Redirect URLs**에 `<루트>/auth/confirm/`(개발: `http://127.0.0.1:4178/auth/confirm/`)를 추가.
2. 메일 템플릿 링크를 `token_hash` 형식으로 변경:
   - 가입 확인: `{{ .SiteURL }}/auth/confirm/?token_hash={{ .TokenHash }}&type=signup`
   - 비밀번호 재설정: `{{ .SiteURL }}/auth/confirm/?token_hash={{ .TokenHash }}&type=recovery`
   - 이메일 변경: `{{ .SiteURL }}/auth/confirm/?token_hash={{ .TokenHash }}&type=email_change`
3. 이메일 확인 필수 켜기, 최소 비밀번호 길이(권장 10 — `config.js` `minPasswordLength`와 같게), 유출 비밀번호 차단(가능한 플랜이면).
4. 사용자 지정 SMTP(Resend, 발송 도메인 결정 후 — [EMAIL_ARCHITECTURE.md](../../docs/backend/EMAIL_ARCHITECTURE.md) 2장).

## Dev external integration checkpoint (2026-12-10 KST)

User-reported custom domains, SMTP, eight Auth templates and Resend webhook configuration are recorded in [DEV_EXTERNAL_INTEGRATION_RUNBOOK.md](../../docs/backend/DEV_EXTERNAL_INTEGRATION_RUNBOOK.md). This checkpoint supersedes older domain-not-configured statements; deployment identity, remote DB migration status, signed webhook/outbox and desktop login E2E remain unverified. No remote deployment, mail dispatch or secret changes authorized by this checkpoint.


### 교사 승인 화면 로컬 인증 통합 검토

기본 배포 설정에서는 실제 교사 승인 페이지가 잠겨 있습니다. 검토 전용으로
`features.teacherReview: 'local'` 및 live 설정을 지정할 수 있지만, 페이지의 실제
출처와 Auth/API 주소가 모두 동일한 정확한 loopback origin이어야 합니다.
기존 CSP를 완화하지 않습니다. 별도의 폐기 가능한 로컬 reverse proxy에서
정적 페이지, 테스트 Auth의 /auth/v1 경로 및 검토 Worker의 /v1 경로를 제공해야
합니다. 기존 preview 서버는 이러한 proxy를 제공하지 않습니다.
실제 계정이나 운영 데이터를 사용하지 마세요. Mock 상태 전환은 local 모드에서
표시하거나 실행하지 않습니다. 로컬 브라우저 통합 실측과 배포 승인은 별도 단계입니다.
