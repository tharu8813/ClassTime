# 비공개 온라인 전환 검토 절차

기준 커밋 `c7cf92c1`. **DEVFLOW_STOP · canRestore=false · deploymentAuthorized=false**. 아래는 승인 전 검토 순서다. 원격 DB 이력, 리소스, 설정, 키 등록 상태와 현재 사용량은 모두 미확인이다. 권한이 없는 단계는 실행하지 않는다.

## 로컬 검증과 SQL 의존성

```powershell
node supabase/verify-migration-archive.cjs
node scripts/check-online-release-sql.cjs
node --test tests/online-release-sql.test.cjs
```

[SQL 후보 목록](ONLINE_RELEASE_SQL.json)은 경로와 SHA-256을 고정한다. 마이그레이션 원본은 바이트 그대로, JSON과 검토 SQL은 Git 체크아웃의 CRLF만 LF로 바꾸어 비교한다. 검증기는 파일을 읽고 일회용 Worker CI의 순서와 대조한다. SQL 조립·실행 및 승인 기능은 없다. 파일이나 순서가 달라지면 차이를 검토하고 새로운 근거와 함께 목록을 갱신한다.

| 순서 | 입력과 의존성 | 중단 조건 |
|---|---|---|
| 0 | 저장소 기록상 원격 원본 50개, 마지막 버전 20261209140000. 승인된 조회로 대상 프로젝트 이력과 대조한다. | 재구성한 20261207144638은 빈 로컬 재생 전용이다. 기존 프로젝트에 넣지 않는다. 이력·바이트가 다르면 중단한다. |
| 1 | pending 순서대로 20261209150000 메일 RPC → 20261209150100 개인정보 RPC → 20261209150200 무료 정책 → 20261210042218 단일 소유자 리허설. 마지막 단계 전 기존 계정 API, 이후 단일 교사 저장소 회귀를 확인한다. | 원격 미적용 확정 목록으로 간주하지 않는다. 이미 적용된 버전 재실행, 단일 소유자 임의 지정 금지. |
| 2 | disposableReview 33개는 [일회용 통합 작업](../../.github/workflows/worker-db-integration.yml)의 순서다. 학습 기록 충돌 수정 → 교사 기반·승인·협업 → 관리자 추가 인증과 브리지 → 권한 전환 → 공용 발송·복구·웹훅 → 기존 소유자·성적 → 백업과 복구 검토 순으로 의존한다. | 빈 DB에서 트랜잭션 롤백 전후 지문 일치, 재적용, PostgREST 갱신과 세 역할 E2E를 확인한다. 이 경로는 실제 계정 승계나 운영 마이그레이션을 검증하지 않는다. |
| 3 | separateQuotaReview는 shared_email_budget, shared_email_outbox_lifecycle 이후 [DB 재생 작업](../../.github/workflows/cloud-database-replay.yml)에서 별도 SAVEPOINT로 검증 후 되돌린다. | 2단계에 포함되지 않는다. 전체 스택과 결합한 회귀, 기존 발송 작업 승계, 지문 없는 구 RPC 차단, 예산 수집기와 관리자 대조 검증 전 발송 금지. |

regression SQL, 합성 fixture와 promotion-candidates는 투입 목록에서 제외한다. 운영 전환에는 검토 SQL 중 필요한 범위만 선별한 **새 정식 마이그레이션**, 복구 비활성 증거, 승인 대상 커밋 및 환경별 검토가 따로 필요하다. 최종 승인은 기존 파일을 일괄 실행할 권한을 뜻하지 않는다.

## 설정 대조표

| 대상 | 저장소에서 확인할 이름과 경계 |
|---|---|
| Worker 개발 대상 | `workers/api/wrangler.jsonc`의 classtime-api-dev, api-dev.class-time.app, workers.dev 별칭, CLASSTIME_STORAGE → classtime-dev. API_VERSION, BUILD_COMMIT, MIN_CLIENT_VERSION, RECOMMENDED_CLIENT_VERSION, MAINTENANCE_MODE, RATE_LIMIT_PUBLIC/USER/JOIN, 5분 예약 작업 및 외부 트리거를 함께 확인한다. 런타임 검토 전용 설정은 배포하지 않는다. |
| Supabase와 인증 | SUPABASE_URL과 SUPABASE_PUBLISHABLE_KEY는 같은 프로젝트여야 한다. SUPABASE_SECRET_KEY, JOIN_CODE_HMAC_SECRET, PRIVATE_CLASSROOM_OWNER_ID는 서버에만 둔다. Auth의 사이트·복귀 URL, 세션 만료, 이메일 확인, 관리자 증명, RLS·RPC 권한을 대조한다. 세션 UUID 정책은 미승인 상태다. |
| 계정·관리자 웹 | ACCOUNT_WEB_URL, account-dev.class-time.app, classtime-account-dev.pages.dev의 CORS·CSP·복귀 경로와 Pages 빌드를 대조한다. 관리자 검토 UI의 loopback 제한을 보존한다. 승인된 원격 관리자 주소는 미확인이다. |
| 설치본 | 개발용 CLASSTIME_API_URL, CLASSTIME_SUPABASE_URL, CLASSTIME_SUPABASE_PUBLISHABLE_KEY, CLASSTIME_ACCOUNT_WEB_URL과 설치본 설정을 구분한다. 기본 빌드는 오프라인이다. 비공개 빌드는 저장소 밖 private-classroom 프로필의 apiBaseUrl, supabaseUrl, publishableKey, webAccountUrl만 쓴다. 서버 키와 검토용 값은 제외한다. |
| 메일 | RESEND_API_KEY, RESEND_WEBHOOK_SECRET, 검토 전용 REVIEW_EMAIL_HMAC을 분리한다. EMAIL_FROM_NOTICE의 승인 도메인, EMAIL_REPLY_TO, EMAIL_DAILY_BUDGET_LIMIT과 SMTP·외부 발송 포함 계정 사용량 및 두 초기화 시각을 확인한다. 발송 키 권한을 확대하지 않는다. |

## 승인 순서와 실패 시 복귀

1. **대상 확정.** 담당자, 개발·운영 구분, 정확한 SHA, 변경 창, 승인 유효기간, 예상 중단 시간과 복구 목표를 기록한다. DB·R2 저장 용량, 복사·읽기 요청, 보존 기간, 메일 한도와 플랜을 확인하기 전 비용은 미확정이다. 유료 변경은 별도 승인한다.
2. **접근 주체와 쓰기 동결.** 사용자 승인 후 [보안 검토](../roadmaps/RELEASE_SECURITY_REVIEW.md)의 R2 주체, Auth·DB 관리자, Worker·예약 작업과 외부 도구를 대조한다. 쓰기를 막지 못하거나 미완료 업로드·메일·복구 요청이 불명확하면 중단한다.
3. **보존과 복구 리허설.** 실제 자료 조회·추출·보관·격리 복원은 각각 승인받는다. 같은 기준 시점에 Auth 사용자·연결 ID, 프로필, 강의 소유권, 수강, 학습 이력·제출·성적·피드백, DB 객체 원장과 R2 키·크기·해시·메타데이터를 대조한다. Auth와 외부 인증 연결은 일반 업무 DB 덤프에 포함된다고 가정하지 않는다. 별도 암호화 사본과 키 복구 가능성, 버전·확장·권한 호환성, 격리 복원 후 참조 무결성과 로그인 연속성을 확인한다. 원본·키를 GitHub에 올리지 않는다.
4. **계정 승계.** 기존 사용자 UUID와 소유자 연결을 보존하고 이메일 문자열로 병합하지 않는다. 중복·누락·탈퇴·정지 계정과 미지정 소유자는 보류한다. 기존 권한을 자동 확장하지 않는다. 관리자 지정, 교사 승인·승계, 공동 교사 초대 수락은 분리한다. 전후 건수·고아 참조·교차 강의 거부와 이전 세션 재검사를 대조한다.
5. **전환.** DB 변경, Worker 비활성 배포, Auth·Pages·DNS, 비공개 설치본 배포, 발송 활성화는 각각 별도 승인한다. 우선 합성 계정으로 기존·새 클라이언트와 세 역할을 검증한다. 사고 대응 담당자가 근거를 확인하기 전 쓰기와 예약 발송을 열지 않는다.
6. **중단과 롤백.** 권한 누출, 누락, 해시 불일치, 오류 증가 시 쓰기와 발송을 멈추고 증거를 보존한다. 커밋 전은 트랜잭션을 중단한다. 커밋 후에는 스키마 호환이 확인된 이전 Worker·웹 버전만 승인받아 복귀한다. 호환되지 않으면 유지보수 상태에서 수정 마이그레이션을 검토한다. 새 쓰기와 불확실한 R2 작업은 격리해 차분 재적용과 대조를 먼저 검증한다. 덮어쓰기·삭제·재전송·실제 복구를 자동 실행하지 않는다.

## 온라인 다중 교사 설치 후보 (2026-12-13 추가)

**deploymentAuthorized=false 유지.** 아래 코드는 준비만 되어 있고, 어떤 기능 플래그·환경 변수로도 켜지지 않는다. 켜지는 조건은 설치본 프로필과 서버 배포 두 가지이며, 둘 다 별도 승인 대상이다.

| 구성 요소 | 위치 | 활성 조건과 실패 시 동작 |
|---|---|---|
| 설치본 프로필 `private-multi-teacher-v1` | `electron/cloud/config.cjs` | 무결성 검사된 ASAR 안의 `build-cloud.json`에서만 읽는다. 허용 값은 개발 프로젝트(api-dev, account-dev, ubwtikzzocuusknonxwp)와 CI용 `.invalid` 고정값 두 종류뿐이다. 실행 시 환경 변수는 무시한다. |
| 온라인 전송 검사 | `electron/cloud/online-contract.cjs` | 요청마다 인증 정보 없이 `/v1/health`를 먼저 확인한다. `X-ClassTime-Classroom: private-multi-teacher-v1`이 없거나 리디렉션되면 인증 요청을 보내지 않는다(`upstream_unavailable`). 기존 Worker에 붙으면 로그인 자체가 막힌다. |
| Editor 공동 교사 화면 | `collaboration-review-bootstrap.cjs`의 `allowsInstalledCollaboration` | 패키지된 교사 앱, 위 프로필 설정 객체, 온라인 전송 검사가 모두 있을 때만 등록한다. 권한 재검사는 30초 간격이다. 학생 앱에는 등록하지 않는다. |
| Worker 온라인 진입점 | `workers/api/src/online-entry.ts`, `wrangler.online-candidate.jsonc` | 기본 진입점(`src/index.ts`)은 그대로이다. `REVIEW_ADMIN_CHALLENGE_SECRET`(64자리 16진수)이 없거나 잘못되면 모든 요청에 503을 반환하고 프로필 헤더를 보내지 않는다. 이 후보에서는 실제 관리자 메일 송신 어댑터가 항상 실패를 반환하고 예약 작업도 실행하지 않는다. 합성 E2E만 가짜 송신기를 주입한다. 별도 메일 승격 전에는 관리자 추가 인증을 실사용할 수 없다. |
| CORS | `workers/api/src/online-candidate.ts` | `/v1/health`, `/v1/multi-teacher/admin/*`는 admin-dev.class-time.app만 허용한다. `/v1/multi-teacher/application`은 account-dev.class-time.app만 허용한다. 나머지는 기존 `accountCors`를 쓴다. 관리자 웹 원격 주소는 승인 전까지 미확정이다. |

### 추가로 필요한 서버 비밀값

`wrangler.online-candidate.jsonc`의 `secrets.required`에 다음 이름을 둔다. 값은 저장소에 두지 않는다.
- 기존: RESEND_API_KEY, SUPABASE_PUBLISHABLE_KEY
- 새로 필요: SUPABASE_SECRET_KEY, PRIVATE_CLASSROOM_OWNER_ID, REVIEW_ADMIN_CHALLENGE_SECRET

메일 경로에는 EMAIL_FROM_NOTICE와 RESEND_WEBHOOK_SECRET도 필요하다(위 메일 행).

### 온라인 활성화 실행 순서 (각 단계 별도 승인)

1. 위 "승인 순서" 1~4단계(대상 확정, 쓰기 동결, 보존·복구 리허설, 계정 승계 계획)를 마친다.
2. 0~2단계 SQL 중 필요한 범위를 고른 **새 정식 마이그레이션**을 리뷰하고, 개발 프로젝트에 적용 승인을 받는다. 적용한 뒤 `/v1/health`가 아직 프로필 헤더를 보내지 않는지 확인한다.
3. 비밀값 3개와 승인된 정확한 BUILD_COMMIT, ONLINE_PROMOTION_APPROVAL_ID, 전용 RATE_LIMIT_PROMOTION 바인딩을 개발 Worker에 등록하는 승인을 받는다. 이 작업만으로는 동작이 바뀌지 않는다(기본 진입점 유지). 승인 행 작성은 별도 사용자 승인 대상이며 현재 작성하지 않는다.
4. `npx wrangler deploy -c wrangler.online-candidate.jsonc` 배포 승인을 받는다. 배포 뒤에는 먼저 비활성 상태와 서버 호환성만 확인한다. 관리자 → 교사 승인 → 공동 교사 초대·수락 → 학생 수강의 실제 온라인 검증은 7단계의 메일 승격 및 별도 승인 이후에 수행한다. 실패 시 쓰기를 중단하고 신규 스키마와 이전 Worker의 호환성 및 보존 조건을 검토한 뒤 승인받아 복귀한다. 자동으로 기본 진입점에 배포하지 않는다. 기존 단일 교사 클라이언트는 프로필 헤더 유무와 관계없이 계속 동작한다.
5. 관리자 웹(admin-dev)과 계정 웹(account-dev)의 Pages·DNS 배포 승인을 받는다.
6. 저장소 밖 프로필 파일(`{"profile":"private-multi-teacher-v1","endpoints":{...}}`)로 `node scripts/package-windows.cjs all --private-config <절대경로>`를 실행해 설치본을 만들고, `verify-package-security.cjs`로 검사한 뒤 배포 승인을 받는다.
7. 메일은 별도 quota SQL 통합·신뢰할 수 있는 사용량 수집기·지문 검증·기존 발송 경로 차단 검증과 별도 코드/배포 승인이 필요하다. 기존 `email_dispatch` 플래그만 켜서는 이 후보에서 실제 메일을 발송할 수 없다. 관리자 추가 인증이 필요한 실제 역할 E2E 및 전환은 이 조건 충족 전 보류한다.

세부 조건은 [백업과 복구](PRIVATE_CLASSROOM_BACKUP_RECOVERY.md), [STEP 16 운영 조건](STEP16_OPERATIONS.md), [메일 운영](EMAIL_OPERATIONS_GUIDE.md)을 따른다.

### 계정 웹 교사 신청 후보

계정 웹의 커밋된 `teacherReview`는 `disabled`를 유지한다. 별도 승인된 개발 배포에서만 `private-multi-teacher-v1`을 지정할 수 있다. 실제 페이지 origin, 고정 개발 API와 Auth 프로젝트, 공개 키 형식이 일치하고 비인증 health 헤더를 확인한 뒤 로그인 필드를 연다. 로그인 직전 및 교사 신청 조회/요청 직전에도 같은 확인을 반복한다. 기존 로컬/Mock 모드는 유지한다. 브라우저에서의 직접 승인은 제공하지 않으며 서버 권한 검사와 관리자 추가 인증이 필수다. 기존 관리자 로컬 페이지는 동일 loopback 전용이다. 별도 온라인 후보는 아래 조건을 따른다. Pages/환경 설정 변경 및 실제 메일 발송 없음.

### 관리자 웹 온라인 후보

`teacher-online/`은 기존 로컬 및 미리보기와 별개이며, 고정 개발 관리자/API/Auth origin과 CSP, 메모리 전용 인증, 경로·메서드 제한을 적용한다. 현재 Worker의 health는 `X-ClassTime-Admin-Auth: disabled`를 반환한다. 명시적 프로필 설정과 실제 페이지 출처가 맞더라도 별도로 검토된 메일 승격에서 준비 상태를 제공하기 전에는 로그인 및 관리자 API 요청이 차단된다. 준비 헤더는 인증이나 권한 증명이 아니며 서버에서 세션과 추가 인증을 매 요청 검증한다. 실제 메일 승격, 관리자 주소/호스팅의 응답 헤더·프레이밍 정책과 사용자 승인이 남아 있다. 현재 커밋 설정은 비활성이다.

### 이메일 수집기 분리 검토

`separateCollectorReview`는 quota 후보의 동일 savepoint에 추가되며 기존 33개 SQL 목록에는 포함하지 않는다. 계정/환경/키 지문을 별도 승인으로 대조하고 owner-only generation begin/finish를 독립 트랜잭션으로 연결하는 수집기가 필요하다. 전체 접근 키가 필요한 공급자 GET /usage는 발송 Worker에서 호출하지 않는다. 신규 quota-aware job은 등록하지 않는다. 외부 SMTP 집계 지연, 실제 계정 binding 및 운영 전환 검증을 완료하기 전 관리자 readiness와 발송은 비활성이다.

### 정식 마이그레이션 준비: 전체 스택 롤백 검토

기존 33개 검토 SQL 뒤에 quota, collector, 기존 promotion gate 및 합성 차단 회귀를 순서대로 적용하는 검토 후보를 추가한다. 일회용 DB의 ROLLBACK 패스에만 포함되고 기존 COMMIT 패스와 연결 E2E는 기존 33개를 유지한다. 승인 행, 계정 binding, 발송 플래그 또는 복구 권한을 생성하지 않는다. 전후 카탈로그 지문 및 비활성 상태, RLS·RPC ACL을 검증한다. 신규 CI 결과는 별도 확인한다. `separatePromotionReview`로 기존 gate 파일의 SHA-256을 고정한다.

이는 정식 마이그레이션으로 승격할 SQL의 조합과 의존성을 검토하기 위한 리허설이며, 새 버전 파일을 `supabase/migrations/`에 추가하지 않는다. 실제 승계·운영 환경 증거, 복구/외부 쓰기 경계와 메일 승인, 승인 기록에 결합한 Worker 요청 차단 및 전체 스택의 연결 E2E가 남았다. gate RPC의 온라인 Worker 연결 후보를 추가했지만 실제 승인 행이나 배포 권한은 생성하지 않는다. 승인 전 DEVFLOW_STOP, canRestore=false, deploymentAuthorized=false.

### 온라인 진입점의 승격 승인 검사

기본값 `BUILD_COMMIT=dev`, 빈 `ONLINE_PROMOTION_APPROVAL_ID`는 거부한다. 온라인 진입점은 고정 개발 Auth/DB origin, 정확한 40자리 소문자 commit, nil이 아닌 approval UUID, 유효한 challenge secret 및 별도 rate limiter를 요구한다. 매 요청에서 owner-only 승격 기록의 RPC 결과가 엄격하게 true일 때만 후보 라우터를 호출한다. 요청 헤더·쿼리 값은 승인 식별자로 사용하지 않는다. 오류, 거부, 비정상 응답, 리디렉션, 제한기 장애 시 닫힌 상태를 유지한다. 기본 진입점·메일 및 예약 작업은 변경하지 않는다. 승인 철회는 이후 요청에 적용되며 이미 진행 중인 쓰기를 취소하지 않는다.

커밋 변수는 코드 자체의 서명이나 불변 빌드 증명이 아니다. 실제 배포 산출물의 SHA와 대상 프로젝트를 검증한 뒤 승인자가 기록을 생성하고, 외부 설정 변경 권한을 통제해야 한다. 현재 RPC는 한 프로젝트의 승인 행 및 역할·필수 RPC 존재 여부를 확인하며 실제 운영 근거, 메일 준비, R2 쓰기 통제의 증명은 별도이다. 전용 IP 제한(600/60초)은 합성 후보 값이며 학교 NAT 환경의 처리량과 DB 비용/부하 검증이 필요하다. 승인 행, 원격 설정, 배포, 발송 없음.

### 기존 자료가 있는 DB에서 정식 마이그레이션 조합 검토

`scripts/build-online-migration-review.cjs`는 고정된 33개 검토 SQL + quota/collector/promotion gate 3개(총 36개)의 SHA-256과 순서를 검사하고, 검증한 동일 바이트를 합성 fixture 전용 BEGIN/ROLLBACK 검토 파일로 조립한다. 기존 4개 pending은 선행 조건이며 재실행하지 않는다. CI는 기존 단일 교사 API 테스트가 만든 계정·강의·초안·객체 원장 기록이 있는 일회용 DB에서 실행한다. 원래 auth/public/private 일반 테이블의 원래 열과 행 수·정렬된 행 해시를 트랜잭션 안에서 비교한다. 계정/권한/발송 승격이 자동 생성되지 않고 기존 단일 교사 접근은 롤백 이후 복귀해야 한다. 해시·사용자 행·키는 산출물에 넣지 않는다. SQL 검토 파일만 artifact로 남긴다.

기존 소유자 자료가 보존되어도 신규 권한 모델의 별도 승인 전에는 해당 강의 접근이 차단될 수 있다. 이 차이를 정식 전환 승인 조건으로 유지한다. 합성 fixture의 테이블 해시 비교는 실제 학습 전체 데이터/물리 R2 백업과 복원 시험을 대신하지 않는다. 정식 timestamp migration 생성과 ledger 검증, 실제 자료 보존 및 별도 승계·메일 승인까지는 남아 있다. 신규 CI 미확인. 실제 운영 배포 및 원격 DB 작업 금지.

- #371 첫 실행에서 SQL 조립 테스트 2/2는 통과했으나 populated fixture의 precondition이 `w.local_workspace_id`를 조회하여 중단됐다. 원본 테이블과 create/list RPC의 alias를 대조해 실제 열 `w.legacy_id`로 적용 전·후·롤백 확인을 모두 수정하고 원본 DDL 대조 회귀를 추가했다. 데이터 보존 검증의 성공 여부는 새 CI에서 확인한다.

### 버전 파일과 로컬 migration ledger 리허설

#371의 커밋 30866548은 4/4 CI를 통과했다. 일회용 populated DB의 원래 105개 테이블 데이터/열 해시가 일치하고 미승인 소유자의 자동 승격 없이 롤백 후 기존 접근이 복귀했다. [CI](https://github.com/tharu8813/ClassTime/actions/runs/49084710772). 후속 검증은 동일한 일회용 스택에서 고정 Supabase CLI 2.79.0의 migration new로 버전을 생성한다. 검증된 36개 SQL과 합성 전후 검증을 그대로 포함하고 마지막 ROLLBACK만 COMMIT으로 바꾼 fixture 전용 파일을 local migration up으로 적용한다. ledger에 정확히 한 버전이 추가되고 두 번째 up이 재실행하지 않는지, 승인·발송이 닫혀 있는지 검증한다. 파일은 CI artifact로 이동하며 저장소의 정식 migrations 파일은 원본 그대로 유지한다. 이후 기존 local reset 및 연결 E2E를 수행한다. 신규 CI는 아직 미확인이다. 이 artifact는 합성 fixture 검증을 내장한 리허설 파일이므로 운영 적용 대상이 아니다. 실제 배포용 버전 확정과 운영 적용은 별도 검토·승인 대상이다.

### 승인 RPC와 온라인 진입점 연결 검증

#372의 버전 이력 리허설은 3/3 CI 통과(105개 기존 테이블 보존, CLI 생성 버전 20261213081459 기록 1회, 재실행 없음). 후속 CI는 이 합성 DB를 reset하기 전에 실제 PostgREST 승격 RPC를 온라인 진입점과 연결한다. 고정 개발 프로젝트 식별은 유지하되 테스트 전용 fetch 주입이 정확히 한 승인 RPC만 loopback으로 전달하며 다른 outbound 요청은 모두 거부한다. 기존 합성 관리자에게만 임시 승인 행을 작성하고 승인 전 거부, 정확한 빌드/승인 일치, 다른 식별 거부, 미인증 사용자 차단, 철회 후 즉시 다음 요청 거부, 메일/정리 비활성 및 승인 행 삭제를 확인한다. 실제 개발 프로젝트·메일·R2 접근은 없으며 기존 reset 및 E2E를 유지한다. 신규 CI 결과는 별도 확인한다. 실제 호스팅 부하, 계정 승계, 사용자 승인, 운영 마이그레이션은 여전히 미완료다.

- #373 첫 CI는 기존 account 테스트 관리자와 singleton 소유자가 다른 상태에서 `private.is_service_admin`을 만족하는 사용자를 찾으려 하여 실패했다. singleton 정책을 완화하지 않고, 합성 비소유 관리자 승인 행 거부를 추가하며 기존 합성 소유자에게만 임시 admin 역할을 부여한다. 승인 철회와 역할/승인 행 정리를 확인한다. 실제 계정 변경 없음. 수정 후 CI 미확인.

### 운영 형태의 버전 SQL 후보 (미승인)

#373은 4/4 CI를 통과했고 실제 disposable PostgREST 승격 승인/철회와 기존 연결 E2E도 통과했다. 후속 후보는 `build-online-migration-review.cjs --versioned-review`로 합성 fixture 전후 SQL을 제외하고 동일한 36개 검증 DDL 본문을 생성한다. 기본 전환 전제와 발송/정리 OFF를 확인하되 자동으로 역할·승인·플래그를 변경하지 않는다. 롤백 산출물과 버전 후보 본문 일치 테스트, CLI 생성 버전의 1회 ledger 등록, 원래 열 projection을 커밋 전후 동일하게 조회한 해시 대조, 기존 승인 철회 테스트를 수행한다. 산출물은 미승인 CI artifact이며 정식 migrations 트리에 커밋하지 않는다. 실제 쓰기 동결/백업/계정 승계/대상 프로젝트 확인/관리자 추가 인증 및 승인 전 적용 금지. 신규 CI 결과 미확인.

### 전체 SQL 연결 lifecycle 후보

#374의 정식 형태 후보는 3/3 CI 통과했다. 동일 36개 SQL의 CLI commit 전후 기존 105개 테이블 projection digest가 일치하고 승인 철회 및 이력 중복 방지 검증도 통과했다. 후속 CI는 reset 후 기존 rollback/catalog 검증을 유지하고, 33개 baseline 대신 검증한 36개 버전 후보를 일회용 DB에 적용하여 기존 다중 교사 Auth/브라우저/Electron/R2 lifecycle을 실행한다. 합성 usage source, 실제 owner-only begin/finish 트랜잭션, 합성 provider 응답과 service-role permit을 연결한다. 최초 표본 없이 발송 허가를 거부하고 refresh 중 이전 표본 무효화, 중복 허가 거부, 실제 허가 수와 합성 발송 수 일치 및 종료 후 source/flag 비활성화를 검사한다. 실제 provider 요청/키, hosted 승인, 운영 migration 등록 없음. 실제 연결 CI는 미확인이다. 온라인 entry 승인 테스트는 별도로 유지하며 실제 발송 Worker에는 수집기를 import하지 않는다.

### 기존 운영자 승계의 전체 후보 DB 리허설

#375의 Worker DB integration은 전체 36개 SQL과 합성 usage collector, 공유 permit, 연결 lifecycle을 통과했다. 나머지 CI는 확인 후 통합한다. 후속 검증은 full versioned schema를 커밋한 기존 singleton 합성 DB에서 기존 로그인 세션/강의 ID를 사용한다. 미승인·추가 인증 누락 거부, 합성 usage sample 및 실제 quota-aware challenge/proof 절차, 별도의 합성 결정 참조를 통한 1회 승계, 일반 자가 승인 차단, 타 교사/세션 거부, 역할 삭제 후 영구 은퇴를 확인한다. 기존 강의/수업/문제/저장소 원장 행의 해시를 대조한다. 트랜잭션 전체 롤백 후 승인·증명·사용량·발송이 남지 않음을 검사한다. 실제 관리자 자격, 승인 참조, 이메일, 사용자 자료 및 원격 작업은 없다. 신규 CI 미확인. 실제 운영자 신원 확인과 독립 승인, 백업은 별도 조건이다.

- #376 첫 실행에서 실제 저장소 원장의 `id` 열을 잘못 참조해 계정 승계 리허설이 중단됐다. 원본 DDL의 기본 키 `object_key`로 두 해시 정렬을 수정하고 회귀 테스트를 추가했다. 상태 변경을 수반하는 permit/bind/delivery/consume 호출은 별도 순차 SQL 문으로 분리했다. 운영 스키마 변경 없음; 새 CI 미확인.

### 번들 커밋 식별 및 운영자 승계 검증 결과

#376의 수정 커밋 0c3d0101은 4/4 CI 통과했다. 기존 합성 데이터와 추가 인증·1회 승계·영구 은퇴·롤백을 실제 일회용 DB에서 검증했다. 후속 Worker는 runtime BUILD_COMMIT이 코드에 포함된 onlineBuildCommit과 동일하지 않으면 DB 호출 전 거부한다. 소스 기본값은 unbound이므로 일반 빌드나 환경 변수만 등록한 번들은 항상 닫혀 있다. Worker API CI는 tracked checkout의 정확한 HEAD(일반 PR checkout의 경우 merge ref commit일 수 있음)를 일시적으로 코드에 기록해 dry-run 번들을 생성하고 SHA-256과 정확한 checkout SHA를 산출물로 보존한다. CI는 소스를 복원한다. 기존 단순 deploy 명령으로는 활성화할 수 없으며, 실제 배포는 승인된 정확한 번들과 source identity/해시를 독립 검증할 별도 절차가 필요하다. 빌드 커밋 내장은 서명 또는 공급망 인증이 아니며, 임의 번들 제작자나 클라우드 배포 권한을 가진 관리자의 조작을 방지하지 못한다. 승인 ID·실제 호스팅 대상·쓰기 통제·메일 및 운영 자료 검증은 별도. 새 CI 미확인. 원격 작업 없음.

### 승격 RPC의 실제 ACL 검증

#377은 4/4 CI 통과, exact checkout stamp 산출물 생성 완료(검토 artifact, PR merge commit). #376/#377은 통합 후보에 포함했다. 후속 변경은 승인 행/커밋 일치뿐 아니라 필수 RPC의 실제 service-role 실행 권한, anon/authenticated 차단, 폐기된 permit/owner-only collector·bootstrap 실행 거부, 민감 원장의 RLS 및 세 역할의 직접 테이블 ACL을 확인한다. 존재만으로 승격하지 않는다. 실제 일회용 PostgREST 테스트에서 정상 승인 유지 상태로 5종 ACL/RLS 장애를 만들고 다음 요청 차단 및 복구 후 허용을 검증한다. gate SQL SHA-256을 갱신한다. 이는 제한된 catalog 검증이며 함수 본문·모든 정책·외부 작성자·실제 운영 승인이나 성능 검증을 대신하지 않는다. 신규 CI 미확인, 실제 권한/배포/메일 변경 없음.

- #378 첫 CI에서 Worker DB integration은 통과했지만 restored backup replay의 기존 gate 회귀가 quota/collector 없는 baseline에서 정상 승격을 기대하여 실패했다. 기존 legacy proof 회귀는 baseline에서 유지하고 그 뒤 quota 및 collector를 적용한 다음 strengthened gate를 검증한다. 전체는 기존 ROLLBACK에 포함한다. 복원 경로에서도 필수 grant 제거/복구를 검증하고 SQL inventory checker와 순서 변조 회귀를 추가했다. 보안 조건·gate SQL 및 pin은 변경하지 않았다. 수정 후 CI 미확인.

- #378의 6d88f296에서는 restored backup replay와 Worker DB integration이 통과했으나 Windows ClassTime CI의 순서 변조 회귀가 CRLF 줄바꿈에서 LF 문자열 치환을 하지 못해 실패했다. 입력을 LF로 정규화한 뒤 실제 LF 및 CRLF로 각각 정상/변조 경계를 검사하고 quota/collector의 순서 교환을 직접 검증한다. DB SQL과 승인 정책은 변경하지 않는다. 신규 CI 미확인.

### 검토 산출물 무결성 및 운영 승인 경계

#378 수정 커밋 c16aa212는 5/5 CI 통과, #369에 fast-forward 통합되었다. 기존 복원 경로의 quota/collector 의존성과 LF/CRLF 회귀를 검증했다. 후속 검토에서는 stamped Worker bundle 및 버전 SQL artifact 각각 정확한 checkout-commit.txt, STATUS.txt, SHA256SUMS와 단일 payload를 보존한다. CI는 복사/이동 전 계산한 payload digest와 비교하고, SQL은 동일한 checkout의 pinned source에서 재생성한 전체 바이트와 비교한다. 파일을 실행하거나 연결하지 않는다.

다운로드·추출한 artifact의 오프라인 검증: `node scripts/verify-online-review-artifact.cjs <bundle|sql> <extracted-directory> <independently-verified-checkout-commit> <independently-verified-payload-sha256>`. SQL 검증은 동일 검토 소스 checkout에서 수행한다. 두 artifact의 checkout commit이 동일한지, PR merge checkout인지, 해당 CI 성공 및 정확한 artifact ID/출처인지 별도로 대조한다. digest는 검증 대상과 독립된 신뢰 가능한 CI 실행 기록에서 확인해야 한다. 같은 ZIP 안의 SHA256SUMS만 신뢰하거나 파일에 stamp가 있다는 이유로 서명/배포 가능성을 인정하지 않는다. 검증 중에는 로컬 artifact 디렉터리에 다른 작성자가 없어야 한다. 결과는 review_artifact_verified, deploymentAuthorized=false, canRestore=false에 한한다. 실제 운영 백업, 외부 쓰기 통제, Auth 정책 결정, 독립 운영자 승인, 메일 및 배포는 여전히 별도 조건이다. 신규 CI 미확인.
