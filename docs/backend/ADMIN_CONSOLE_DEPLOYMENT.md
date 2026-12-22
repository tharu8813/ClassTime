# 운영자 콘솔(`web/admin`) 배포안

작성 2026-12-14. **배포 전 계획 문서입니다.** 이 문서를 쓰는 동안 Pages 프로젝트 생성, DNS 변경, Access 설정, Worker 배포 같은 원격 쓰기는 하지 않았습니다. 아래 "승인 필요" 단계는 사용자가 채팅에서 하나씩 승인한 뒤에만 진행합니다([AGENTS.md](../../AGENTS.md) 3장).

## 1. 현재 상태 (2026-12-14 확인)

| 항목 | 상태 |
|---|---|
| Worker `classtime-api-dev` (`api-dev.class-time.app`) | `/v1/admin/*` 배포됨. 토큰 없이 부르면 401 |
| Pages 프로젝트 | `classtime-account-dev` 하나뿐. 운영자 콘솔용 프로젝트 없음 |
| `admin-dev.class-time.app` | DNS 레코드 없음(미개설) |
| Worker CORS | `account-dev.class-time.app`, `classtime-account-dev.pages.dev`만 허용. **운영자 콘솔 origin 없음** |

## 2. 콘솔이 다루는 기능 (단일 교사 비공개 운영 기준)

Worker `workers/api/src/routes/admin.ts`의 모든 경로는 `requireAuth({ liveSession: true })`와 `assertServiceAdmin`(전역 `user_roles.role = 'admin'`)을 거칩니다. 화면의 잠금은 보조 표시일 뿐이고 권한은 서버가 판정합니다.

| 화면 | 쓰는 API | 비공개 운영에서의 쓰임 |
|---|---|---|
| 개요 | `GET overview`, `POST usage:collect` | 가입·활성 사용자, 게시 수업, R2 사용량, 대기 문의·메일·멈춘 작업, 무료 한도 경고(80%) |
| 장애·공지 | `GET/PATCH components`, `GET/POST/PATCH incidents`, `GET/POST/PATCH announcements` | 구성 요소 상태 변경, 장애 등록→원인 확인→지켜보는 중→해결, 점검·업데이트 공지 게시/철회. 공지 대상은 전체·교사·학생만(기관 대상은 보류) |
| 운영 플래그 | `GET/PATCH feature-flags/:code` | `maintenance_mode`·`ai_support` 켜고 끄기. `email_dispatch`·`automatic_storage_cleanup`은 끄기만(켜기는 별도 승인). `payment_checkout`·`free_launch_mode`는 잠금 |
| 고객 문의 | `GET/PATCH support-tickets`, `POST support-tickets/:id/messages` | 상태 필터, 내게 배정, 처리 중·답변 대기·해결·종료, 공개 답변·내부 메모(Idempotency-Key) |
| 사용자·탈퇴 | `GET users`, `POST users/:id:suspend|:unsuspend`, `GET/PATCH privacy-requests` | 표시 이름·역할·ID로 검색, 이용 상태 필터(기본 '이용 중', 화면에서 거름), 이용 제한/해제(운영자 계정은 제한 버튼 비활성), 개인정보 요청을 접수→본인 확인→처리 중까지 진행. 완료·거절은 실제 삭제·처리 절차를 마친 뒤 별도로 기록 |
| 오류·감사 로그 | `GET errors`, `GET audit-logs`(cursor) | 마스킹된 최근 오류, 감사 로그 "더 보기" |

학생 소스 코드·제출 본문·성적, 결제·환불, 다중 교사 승인(`teacher-review/`, `teacher-local/`, #201 보류)은 콘솔과 배포물에 들어가지 않습니다.

## 3. 배포 구성

| 항목 | 값 |
|---|---|
| Pages 프로젝트 이름 | `classtime-admin-dev` |
| 프로덕션 브랜치 | `main` (직접 업로드 방식. Git 연동 자동 배포는 쓰지 않음) |
| 사용자 도메인 | `admin-dev.class-time.app` (Pages 사용자 도메인 → `classtime-admin-dev.pages.dev` CNAME, 프록시) |
| 연결 API | `https://api-dev.class-time.app` (CSP `connect-src`에 이 origin만 허용) |
| 업로드 폴더 | `web/admin/dist` (`build-pages.mjs` 출력, git 제외) |

### 3.1 `config.js` 주입

저장소의 `web/admin/assets/config.js`는 항상 빈 값입니다(`npm run check`가 강제). 배포 때는 저장소 파일을 바꾸지 않고 출력 폴더에만 새 `config.js`를 씁니다.

```bash
node web/admin/scripts/build-pages.mjs \
  --api-base-url https://api-dev.class-time.app \
  --auth-base-url https://ubwtikzzocuusknonxwp.supabase.co \
  --publishable-key <Worker의 SUPABASE_PUBLISHABLE_KEY와 같은 sb_publishable_ 공개 키> \
  --password-reset-url https://account-dev.class-time.app/recover/
# → web/admin/dist/ : index.html, _headers, assets/{admin.css, admin.mjs, admin-auth.mjs, classtime.svg, config.js}
```

`build-pages.mjs`가 지키는 것:

- API 주소는 https origin만 받고, CSP `connect-src`에 있는 origin(현재 `https://api-dev.class-time.app`)이 아니면 거부합니다. API 주소를 바꾸려면 `index.html`·`_headers`·`scripts/check.mjs`의 CSP를 같은 변경에서 고칩니다.
- `config.js`에는 API 주소, Supabase Auth 주소, **publishable(공개) 키**, 비밀번호 재설정 주소만 넣습니다. `sb_publishable_`가 아닌 키(secret·service_role)는 거부합니다. `teacherReview`는 항상 `'disabled'`입니다.
- `teacher-review/`, `teacher-local/`, 그 스크립트, `tests/`, `scripts/`, README는 복사하지 않습니다.

### 3.2 보안 헤더

`web/admin/_headers`가 Pages 응답에 붙습니다(`npm run check`가 `index.html` CSP와 일치하는지 검사).

- CSP: 페이지 meta CSP + `frame-ancestors 'none'`
- `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`
- `X-Robots-Tag: noindex, nofollow`, `Cache-Control: no-store`

### 3.3 앞단 Cloudflare Access

운영자 콘솔 앞에 Cloudflare Access(Zero Trust) 자체 호스팅 애플리케이션을 둡니다. Access는 **추가 방어층**이고, API 권한은 그대로 Worker의 운영자 역할 검사가 판정합니다.

| 설정 | 값 |
|---|---|
| 애플리케이션 유형 | Self-hosted |
| 보호 도메인 | `admin-dev.class-time.app`, `classtime-admin-dev.pages.dev`, `*.classtime-admin-dev.pages.dev` (pages.dev 주소와 미리보기 배포로 Access를 우회하지 못하게 함께 묶음) |
| 정책 | Allow · Include: 운영자 본인 이메일 1개(Emails 목록). 그 밖은 기본 거부 |
| 로그인 방법 | One-time PIN(이메일) 또는 사용자가 이미 쓰는 IdP. 새 IdP 연결은 별도 승인 |
| 세션 시간 | 8시간 |
| 기타 | "Instant Auth" 끔, 앱 런처 표시 끔 |

Access는 Pages 정적 파일만 보호합니다. `api-dev.class-time.app`은 데스크톱 앱과 계정 페이지가 함께 쓰므로 Access 뒤에 두지 않습니다.

### 3.4 운영자 로그인

- 기존 Supabase Auth 이메일·비밀번호 로그인(`/auth/v1/token?grant_type=password`)을 씁니다. 운영자 계정은 기존 계정 그대로입니다.
- 응답의 `email_confirmed_at`이 없으면 세션을 바로 끝내고 거부합니다.
- 운영자 여부는 서버가 판정합니다. 로그인 후 `/v1/admin/*` 호출에서 Worker가 활성 세션, 비공개 수업 소유자 일치(`PRIVATE_CLASSROOM_OWNER_ID` + DB), 전역 `admin` 역할을 모두 확인하고, 아니면 403과 감사 로그(`admin.access.denied`)를 남깁니다. 콘솔은 403이면 즉시 로그아웃합니다.
- 액세스 토큰은 메모리에만 두고 리프레시 토큰은 보관하지 않습니다. 토큰 만료 시각에 세션을 끝내고 다시 로그인하게 합니다. 401도 같은 처리입니다. 로그아웃은 `/auth/v1/logout?scope=local`을 부릅니다.
- 추가 인증은 앞단 Cloudflare Access(허용된 운영자 이메일 One-time PIN)입니다. 다중 교사용 이메일 코드(`/v1/multi-teacher/admin/*`)는 #201 보류 대상이라 쓰지 않습니다.
- 비밀번호 재설정은 계정 페이지(`/recover/`)로 연결합니다.

### 3.5 Worker CORS

`workers/api/src/middleware/account-cors.ts`의 `ADMIN_ORIGINS`가 운영자 콘솔 origin을 허용합니다.

- `/v1/admin/*`에 한해 `https://admin-dev.class-time.app` 하나만 허용합니다(와일드카드·`pages.dev` 주소·credentials 없음). 계정 페이지 origin과 데스크톱(Origin 없음) 동작은 그대로입니다.
- 회귀 테스트: `workers/api/test/unit/account-cors.test.ts`(허용·거부 origin, preflight, 관리자 외 경로 거부).
- 배포 기준: 운영 중인 Worker는 `BUILD_COMMIT` 커밋에서 빌드되었습니다. `main`에 아직 승인되지 않은 Worker 변경(예: 실시간 모니터링, 원격 마이그레이션 미적용)이 있으면, 운영 중인 커밋에 CORS 변경만 얹어 배포합니다.

## 4. 배포 순서 (각 단계 사용자 승인 필요)

1. **로컬 확인**(승인 불필요): `npm run check --prefix web/admin`, `npm test --prefix web/admin`, `node web/admin/scripts/build-pages.mjs --api-base-url https://api-dev.class-time.app`.
2. **Worker CORS 변경 배포**(승인 필요): 3.5절.
3. **Pages 프로젝트 생성**(승인 필요): `npx wrangler pages project create classtime-admin-dev --production-branch main`
4. **Access 애플리케이션 생성**(승인 필요): 3.3절. 첫 업로드 **전에** 만들어 공개 노출 구간을 없앱니다.
5. **업로드**(승인 필요): `npx wrangler pages deploy web/admin/dist --project-name classtime-admin-dev --branch main`
6. **사용자 도메인 연결**(승인 필요, DNS 변경): Pages 프로젝트 → Custom domains → `admin-dev.class-time.app`. 같은 영역(`class-time.app`)이라 CNAME이 자동으로 만들어집니다.
7. **확인**(읽기만):
   - 로그인하지 않은 브라우저로 `https://admin-dev.class-time.app`과 `https://classtime-admin-dev.pages.dev`를 열면 Access 로그인 화면이 나오는지
   - Access 통과 후 응답 헤더가 3.2절과 같은지
   - 토큰 없이 연결하면 "토큰을 입력하세요", 만료 토큰이면 401 안내, 운영자가 아닌 계정이면 403 안내가 나오는지
   - 운영자 토큰으로 연결해 각 탭이 열리는지(쓰기 버튼은 누르지 않음)

## 5. 롤백

| 상황 | 방법 |
|---|---|
| 새 배포 화면 오류 | Pages → Deployments에서 직전 정상 배포의 "Rollback to this deployment". 또는 직전 커밋으로 `build-pages.mjs`를 다시 돌려 `wrangler pages deploy` 재업로드 |
| 콘솔을 당장 닫아야 함 | Access 정책을 모든 사용자 거부(Block everyone)로 바꾸면 즉시 접근 차단. 이어서 사용자 도메인을 분리 |
| 완전 철거 | 사용자 도메인 제거 → Pages 프로젝트 삭제(승인 필요, 되돌릴 수 없음) → Access 애플리케이션 삭제 |
| CORS 변경 문제 | Worker를 직전 버전으로 롤백(`wrangler rollback` 또는 대시보드 Deployments). 계정 페이지·데스크톱 앱 흐름은 CORS 변경 전과 같아야 함 |

콘솔은 정적 파일만 배포하므로 DB 상태를 바꾸지 않습니다. 롤백해도 데이터 복구 작업은 없습니다.

## 6. 남은 위험과 결정 사항

- **Access 계정**: 정책에 넣을 운영자 이메일과 로그인 방법은 사용자가 정합니다.
- **CSP 범위**: 이전 CSP는 `https://*.workers.dev` 전체를 허용했습니다. 이번에 `https://api-dev.class-time.app` 하나로 좁혔으므로 workers.dev 주소로는 연결하지 않습니다.
