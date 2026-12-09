# ClassTime 웹 계정 페이지 (`web/account`)

> 상태: **Phase 2B 구현 — dev 배포 완료** (2026-12-08, 이슈 #98 · 2026-12-09 맞춤 도메인 연결)
> 개발용 Cloudflare Pages `classtime-account-dev`: `https://classtime-account-dev.pages.dev`와 `https://account-dev.class-time.app`(둘 다 유지).
> Resend 발송 도메인이 없어 **실제 메일 수신은 미검증**이다.
> 설계 기준: [AUTH_ARCHITECTURE.md](../../docs/backend/AUTH_ARCHITECTURE.md) 3장, [EMAIL_ARCHITECTURE.md](../../docs/backend/EMAIL_ARCHITECTURE.md) 1·2장.

ClassTime 계정의 가입, 메일 링크(가입 확인·비밀번호 재설정·이메일 변경) 처리, 계정 삭제 요청을 맡는 **정적 웹 페이지**다.
빌드 단계가 없다(HTML·CSS·ES 모듈). 데스크톱 앱 코드와 Worker 코드는 건드리지 않는다.

## 1. 경로

이 폴더가 웹 계정 사이트의 루트이며 Cloudflare Pages `classtime-account-dev`로 배포한다.

| 경로 | 화면 | 비고 |
|---|---|---|
| `/` | 계정 홈 | 작업 안내, 약관·처리방침 자리, Mock 모드에서만 예시 메일 링크 |
| `/signup/` | 회원가입 → 메일 확인 안내 | `signUp({ email, password, options: { emailRedirectTo: <루트>/auth/confirm/ } })`, 확인 메일 다시 보내기(`resend`) |
| `/auth/confirm/` | 메일 링크 처리 | `verifyOtp({ token_hash, type })`. 가입·이메일 변경 확인, 재설정이면 새 비밀번호 입력 → `updateUser` → 웹 로그아웃 |
| `/recover/` | 비밀번호 재설정 요청 | `resetPasswordForEmail(email, { redirectTo: <루트>/auth/confirm/ })`. 설계 문서의 `/account/recover`에 해당 |
| `/delete/` | 계정 삭제 요청 | 서버 API(`POST /v1/me/deletion-request`, Phase 9)가 없어 **비활성**. 미리보기에서만 Mock |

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
- **CSP**: 모든 페이지 `<meta http-equiv="Content-Security-Policy">` — `script-src 'self' https://cdn.jsdelivr.net`, `connect-src 'self' https://*.supabase.co`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`. 인라인 스크립트·이벤트 처리기·`style` 속성 없음. `<meta name="referrer" content="no-referrer">`로 토큰이 외부로 새지 않게 한다.
- **호스팅 헤더**: `_headers` 파일을 Cloudflare Pages가 응답에 적용한다 — CSP(response header, `frame-ancestors 'none'` 추가), `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `/auth/confirm`·`/auth/confirm/*` `Cache-Control: no-store`. 값은 `scripts/serve.mjs`의 `SECURITY_HEADERS`와 같고 `check`가 대조한다. 저장소 파일은 **다음 Pages 배포부터** 적용된다.
- **호출 대상과 CORS**: 계정 페이지는 Supabase Auth(`https://*.supabase.co`)만 호출하고 Worker API는 부르지 않는다(계정 삭제 API는 Phase 9). 그래서 Worker의 CORS 허용 목록에 이 Origin을 추가하지 않았고, Worker는 어떤 Origin에도 `Access-Control-Allow-Origin`을 내보내지 않는다(데스크톱은 Main 프로세스에서 호출). 브라우저 호출자가 생기면 그때 Origin 허용 목록을 명시하며 `*`는 쓰지 않는다.
- **Cloudflare 자동 삽입**: 맞춤 도메인(`account-dev.class-time.app`) 응답에는 Cloudflare Web Analytics beacon 스크립트가 자동으로 붙는다(`pages.dev`에는 없음). CSP `script-src`에 그 출처가 없어 실행되지 않으며, `noindex`·메일 토큰 URL 페이지이므로 켜지 않는다.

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
| 웹 계정 페이지 도메인·호스팅 | dev 배포 완료: `classtime-account-dev.pages.dev` + `account-dev.class-time.app` | 다음 Pages 배포에서 `_headers` 적용(승인 필요) |
| 배포 때 주입하는 `siteUrl` | dev 배포본은 아직 `https://classtime-account-dev.pages.dev` — 메일 링크가 기존 주소로 간다 | Auth 허용 목록에 `account-dev.class-time.app`을 추가한 뒤 `siteUrl`을 맞춤 도메인으로 (두 주소 모두 허용해 호환 유지) |
| 이용약관·개인정보 처리방침 문구 | 자리표시자. `policyReady: false`면 **실제 모드에서 가입 버튼 잠김** | 문구 확정 → 화면 반영 → `policyReady: true` |
| 만 14세 미만 가입·법정대리인 동의 | "정책 결정 대기" 안내만, 체크 항목 없음 | 법률 검토·정책 결정([AUTH_ARCHITECTURE.md](../../docs/backend/AUTH_ARCHITECTURE.md) §10-4) |
| 계정 삭제 요청 API | 실제 모드 비활성(양식 잠김, 문의 안내) | Phase 9 `POST /v1/me/deletion-request` 구현 후 연결 + 그때 Worker CORS 허용 목록 검토 |
| Supabase Auth 설정(대시보드, **승인 필요**) | dev는 `pages.dev` 기준 적용([REMOTE_DEPLOYMENT_PHASE_3_5.md](../../docs/backend/REMOTE_DEPLOYMENT_PHASE_3_5.md)) · `account-dev.class-time.app` 허용 여부는 **미확인** | 아래 요청서 |

### Supabase Auth 설정 요청서 (적용은 사용자 승인 후)
1. **Site URL**을 웹 계정 페이지 루트로, **Redirect URLs**에 두 주소의 `<루트>/auth/confirm/`(`https://account-dev.class-time.app/auth/confirm/`, `https://classtime-account-dev.pages.dev/auth/confirm/`, 개발 `http://127.0.0.1:4178/auth/confirm/`)를 추가.
2. 메일 템플릿 링크를 `token_hash` 형식으로 변경:
   - 가입 확인: `{{ .SiteURL }}/auth/confirm/?token_hash={{ .TokenHash }}&type=signup`
   - 비밀번호 재설정: `{{ .SiteURL }}/auth/confirm/?token_hash={{ .TokenHash }}&type=recovery`
   - 이메일 변경: `{{ .SiteURL }}/auth/confirm/?token_hash={{ .TokenHash }}&type=email_change`
3. 이메일 확인 필수 켜기, 최소 비밀번호 길이(권장 10 — `config.js` `minPasswordLength`와 같게), 유출 비밀번호 차단(가능한 플랜이면).
4. 사용자 지정 SMTP(Resend, 발송 도메인 결정 후 — [EMAIL_ARCHITECTURE.md](../../docs/backend/EMAIL_ARCHITECTURE.md) 2장).
