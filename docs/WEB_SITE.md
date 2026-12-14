# ClassTime 웹사이트 (홈페이지 + 계정 페이지 한 사이트)

2026-12-15 사용자 결정으로 홈페이지와 계정 관리 사이트를 **같은 도메인의 한 사이트**로 합쳤습니다. 웹 로그인 상태가 홈페이지·계정 관리·고객지원 어디서나 이어지게 하기 위해서입니다. 인증 설계는 [AUTH_ARCHITECTURE.md](backend/AUTH_ARCHITECTURE.md) 3.9를 따릅니다.

## 1. 구조

| 경로 | 원본 | 내용 |
|---|---|---|
| `/` | `site/` | 홈페이지, 학생·교사 안내, 고객지원 안내, `status/`(서버 상태) |
| `/account/` | `web/account/` | 로그인, 회원가입, 비밀번호 재설정, 계정 관리, 개인정보·탈퇴, 고객지원 문의, 메일 링크 확인 |

- 모든 페이지 상단 오른쪽에 계정 메뉴가 있습니다. 로그인 전에는 [로그인]·[회원가입], 로그인 뒤에는 이름을 누르거나 마우스를 올리면 계정 정보, [계정 관리], [고객지원], [로그아웃]이 보입니다.
- 계정 관리는 역할에 따라 학생 정보(학교·학년·반·번호) 또는 교사 정보(학교·기관, 담당 과목, 소개)를 고칩니다.
- 서버 상태(`/status/`)는 `GET /v1/service-status`를 1분마다 읽습니다. 구성 요소 상태는 Worker가 직접 측정하며(API·데이터베이스·로그인·파일 저장소), 운영자는 점검 표시와 공지만 더할 수 있습니다.
- ClassTime 프로그램의 [계정 관리]·[고객지원]은 일회용 링크로 이 사이트를 로그인된 상태로 엽니다.

## 2. 빌드

```powershell
node scripts/build-web-site.cjs
```

- 결과는 `dist/web-site`(git 제외)입니다. 계정 페이지의 테스트·스크립트·문서는 복사하지 않습니다.
- `_headers`를 만듭니다. 홈페이지는 인라인 부트스트랩 스크립트 하나만 sha256 해시로 허용하는 CSP, `/account/*`는 원래의 엄격한 계정 CSP·`no-referrer`·`no-store`로 바꿉니다.
- `_redirects`는 예전 계정 사이트 주소(`/signup`, `/recover`, `/profile`, `/privacy`, `/delete`, `/auth/confirm`, `/legal`, `/login`)를 `/account/...`로 보냅니다(301). 예전 메일 링크도 그대로 동작합니다.
- 테스트: `node --test tests/web-site-build.test.cjs tests/site-and-legal-docs.test.cjs`, `npm.cmd test --prefix web/account`.

## 3. 배포 (모두 사용자 승인 필요)

1. Cloudflare Pages 프로젝트(현재 `account-dev.class-time.app`)에 `dist/web-site`를 배포합니다. `web/account/_headers`·`_redirects`는 단독 계정 사이트용이며 합친 사이트에서는 빌드가 만든 파일을 씁니다.
2. 계정 설정 `account/assets/config.js`의 사이트 주소(확인 메일 링크 기준)는 `https://<사이트>/account`로 둡니다.
3. Supabase Auth 리디렉션 허용 목록에 `https://<사이트>/account/auth/confirm/`을 더합니다.
4. Worker에 `WEB_SITE_URL`(선택)을 맞추고 배포합니다. 일회용 로그인 링크에는 Worker `SUPABASE_SECRET_KEY`가 필요하며, 없으면 앱은 로그인 없이 일반 페이지를 엽니다.
5. 마이그레이션 `20261215090000_classtime_role_profile_fields.sql`을 적용해야 역할별 정보를 저장할 수 있습니다. 적용 전에는 계정 관리가 해당 칸을 숨깁니다.

GitHub Pages(`tharu8813.github.io/ClassTime`)는 홈페이지만 계속 배포하며, 그쪽 계정 메뉴는 합친 사이트의 로그인·회원가입 페이지로 연결합니다(다른 도메인이라 로그인 상태는 공유되지 않습니다).
