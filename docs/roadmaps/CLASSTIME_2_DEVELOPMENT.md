# ClassTime 2.0 실제 개발 로드맵

> 작성 2026-12-08 · 개발 준비(STEP 1~10) 종료. **추가 준비 단계 없이 Phase 1부터 실제 개발을 시작한다.**
> 설계 기준: [docs/backend/BACKEND_ARCHITECTURE.md](../backend/BACKEND_ARCHITECTURE.md)와 ADR. API 계약: [docs/backend/openapi.yaml](../backend/openapi.yaml).
> 각 Phase의 에이전트 전달 프롬프트: [prompts/](prompts/README.md). 상태가 바뀌면 이 표를 같은 PR에서 고친다.

## 1. 한눈에 보기

| Phase | 이름 | 선행 | 병렬 가능 | 상태 |
|---|---|---|---|---|
| 1 | Worker 기반·인증 계약 | Auth 설정 확인(§3) | Phase 2A와 병렬(계약 고정 후) | 완료 (Phase 3.5 원격 배포) |
| 2A | 데스크톱 클라우드 기반(로그인·세션·IPC) | 계약 고정(이 문서 시점) | Phase 1과 병렬 | 완료 (Phase 3.5 E2E 검증) |
| 2B | 웹 계정 페이지(메일 링크·재설정) | 웹 도메인 결정 | Phase 1·2A와 병렬 | 완료 (dev Pages 배포) |
| 3 | DB 접근 계층·계정/권한 API | 1, secret 키 등록 승인 | – | 완료 (Phase 3.5 원격 배포) |
| 4A | 저장소(R2 업로드·다운로드) 및 워크스페이스 API | 3 | 4B·4C·7·9와 병렬 | 완료 (Phase 4D 원격 배포) |
| 4B | 교육기관·구성원·초대 (및 클라우드 동기화 엔진 통합) | 3 | 4A·4C·7·9와 병렬 | 동기화 엔진 완료 (4D 통합) · 기관 UI 대기 |
| 4C | 클라우드 워크스페이스 초안 동기화·교사 UI(Editor) | 3, 2A, 4A의 업로드 API 계약 | 4A(구현)·4B·7과 병렬 | 완료 (Phase 4D 원격 E2E 검증) |
| 5 | 온라인 게시·입장 코드·수강 (5A·5B·5C·5D) | 4A, 4C | 5A·5B·5C 병렬, 7·8·9와 병렬 | 완료 ([Phase 5D 원격 검증](../backend/REMOTE_DEPLOYMENT_PHASE_5D.md)) |
| 6 | 온라인 학습·제출·교사 재채점 (6A·6B·6C·6D·6E) | 5 | 6A·6B·6C 병렬(6D 부분 병렬), 7·8·9와 병렬 | 완료 ([Phase 6E 원격 검증](../backend/REMOTE_DEPLOYMENT_PHASE_6E.md), dev E2E 18/18) |
| 7 | 이메일 발송(outbox·Cron·웹훅) | 3 (초대 템플릿은 4B 계약) | 4·5·6과 병렬 | 대기 |
| 8 | 결제 어댑터·구독 | 3, **결제 대행사 결정** | 4~7과 병렬 | 결정 대기 |
| 9 | 관리자·운영·지원·개인정보 처리 | 3 | 4~8과 병렬 | 대기 |
| 10 | 운영 환경 구축·릴리스 | 필요한 Phase 완료, 운영 결정 | – | 결정 대기 |

```
1 ──┬─▶ 3 ──┬─▶ 4A ─┬─▶ 5 ─▶ 6
2A ─┘       ├─▶ 4C ─┘
2B          ├─▶ 4B
            ├─▶ 7
            ├─▶ 8 (결제사 결정)
            └─▶ 9            ──▶ 10
```

## 2. 공통 규칙 (모든 Phase)
- 브랜치·worktree 하나 = Phase 하나(또는 그 하위 과제). 이름 `feat/<phase>-<주제>`. `main` 직접 커밋 금지, 병합은 사용자 승인.
- **담당 디렉터리 밖을 고치지 않는다.** 공유 파일(아래 표)은 그 파일의 "소유 Phase"만 구조를 바꾸고, 다른 Phase는 항목 추가만 한다.
- API를 구현하면 `openapi.yaml`의 해당 경로 `x-status: implemented`, `API_CONTRACT.md` 상태 갱신, 계약 테스트 통과.
- 원격 변경(마이그레이션 적용, secret 등록, 배포, R2 쓰기, 메일 발송, DNS)은 하지 않는다. 필요하면 작업을 멈추고 사용자에게 요청 내용을 정리해 보고한다.
- 완료 보고는 `AGENTS.md` 10장 형식.

### 2.1 공유 파일과 소유자
| 파일 | 소유 Phase | 다른 Phase가 할 수 있는 일 |
|---|---|---|
| `docs/backend/openapi.yaml` | 1(공통 components) | 자기 영역 `paths`·schemas 추가·수정, `x-status` 변경 |
| `packages/api-contract/src/errors.ts`(오류 코드) | 1 | 코드 추가만(삭제·의미 변경 금지) |
| `workers/api/src/index.ts`(라우트 등록) | 1 | 자기 라우트 모듈 한 줄 등록 |
| `workers/api/src/middleware/*` | 1 | 변경 금지(필요 시 Phase 1 담당에게 요청) |
| `workers/api/src/db/privileged.ts`, `db/errors.ts` | 3 | 매핑 항목 추가만 |
| `workers/api/wrangler.jsonc` | 1 | 바인딩 추가는 PR에 명시하고 `classtime-backend` worker-state 갱신 |
| `electron/cloud/api-client.cjs`, `session-store.cjs`, `auth.cjs` | 2A | 변경 금지(래퍼 함수 추가 요청) |
| `electron/ipc-security.cjs` | 2A(`cloud:` 규칙) | 자기 채널 등록만, 역할 경계 완화 금지 |
| `supabase/migrations/` | 각 Phase | 새 파일만, 타임스탬프 충돌 시 나중 PR이 다시 생성 |
| `supabase/tests/`, `.github/workflows/cloud-database-replay.yml` 목록 | 각 Phase | 자기 SQL 추가 |

## 3. Phase 1 시작 전 필수 조건 (사용자 확인)
1. Supabase Auth 대시보드 확인: JWT 서명 키가 **비대칭(ES256/RS256)** 인지(아니면 전환 여부 결정), access token 만료, 이메일 확인 필수 여부. → Phase 1은 JWKS 검증을 전제로 한다.
2. Phase 1에서 원격 배포는 하지 않는다. 로컬 `wrangler dev`와 CI만으로 완료 조건을 판정한다.
(그 밖의 결정은 §5. Phase 1 착수를 막지 않는다.)

## 4. Phase 상세

### Phase 1 — Worker 기반·인증 계약
- **목표**: 모든 API가 올라탈 Worker 뼈대와 공통 규격(오류·요청 ID·인증·속도 제한·클라이언트 호환)을 코드로 확정.
- **선행**: §3. **공유 계약**: `openapi.yaml` components, 오류 코드, 헤더 규칙.
- **담당 디렉터리**: `workers/api/**`, `packages/api-contract/**`, `.github/workflows/worker-api.yml`(신규), `docs/backend/openapi.yaml`(components·system·`/v1/me`), `.agents/skills/classtime-backend/**`(상태 갱신), `.gitignore`(`.dev.vars`, `.wrangler/`).
- **세부 과제**: ① `workers/api` npm 프로젝트(TS strict, Hono, Zod, jose, Vitest pool) ② `wrangler.jsonc`(이름 `classtime-api-dev`, 원격과 같은 바인딩 4개, `compatibility_date` 고정, `observability`) ③ 미들웨어: request-id, 오류 처리(공통 형식·한국어), 크기 제한, client-version(426), rate limit(바인딩), auth(JWKS·클레임 검증, `verify_live_session`는 인터페이스만 — 서버 키는 Phase 3) ④ 라우트: `/v1/health`, `/v1/version`, `/v1/client-compat`(vars), `/v1/me`(U 등급, 사용자 토큰) ⑤ `packages/api-contract`: 오류 코드·공통 스키마 ⑥ 계약 테스트(라우트 ↔ YAML) ⑦ CI 워크플로 ⑧ `.dev.vars.example`(이름만).
- **금지**: 배포, secret 등록, secret 키 사용 코드 활성화, 데스크톱 코드 수정, 루트 `package.json` 의존성 추가.
- **테스트**: 인증 실패 7종(§TEST_STRATEGY 2.1), 오류 형식, 요청 ID 전파, 413, 426, 429, 계약 테스트, 인증 경로 CPU 측정.
- **완료 조건**: `npm test --prefix workers/api` 통과, `wrangler dev`에서 health 200·`/v1/me` 무토큰 401·유효 토큰(로컬 테스트 키) 200, 번들 크기·CPU 보고, 구현 경로 `x-status: implemented`, `npm.cmd run agent:check` 통과.
- **의존 관계**: 3·4·5·6·7·8·9의 기반.

### Phase 2A — 데스크톱 클라우드 기반
- **목표**: 앱이 계정 로그인·세션 유지·API 호출을 안전하게 할 수 있는 Main 프로세스 기반과 최소 UI.
- **선행**: 계약 고정(현재 문서). Phase 1과 병렬 — 가짜 서버로 개발.
- **담당**: `electron/cloud/**`(신규), `electron/ipc-security.cjs`(`cloud:` 규칙), `electron/preload.cjs`(`cloud` API 노출), `electron/main.cjs`(등록 한 줄), `src/shared/cloud-*.mjs`(신규), `src/styles/`(기존 토큰만 사용), `tests/cloud-*.test.cjs`.
- **과제**: API 클라이언트(`net.fetch`, 타임아웃·재시도·요청 ID·`ClassTime-Client`), Auth REST(로그인·갱신·로그아웃), `safeStorage` 세션 저장, `cloud:*` IPC 5개([AUTH_ARCHITECTURE.md](../backend/AUTH_ARCHITECTURE.md) 8장), 계정 패널(로그인 폼·상태·웹 열기), 오프라인 표시, 설정의 API 주소(개발 빌드만 변경 가능).
- **금지**: 렌더러 네트워크 허용·CSP 완화, 토큰을 렌더러로, `core/` 변경, 기존 학생 파일 로그인 변경, 새 런타임 의존성.
- **테스트**: 가짜 HTTP 서버로 로그인·갱신 회전·동시 401·오프라인·`safeStorage` 불가, IPC 역할 경계(미리보기 창 거부), 토큰 문자열 비노출, 기존 `npm test` 전체.
- **완료**: 로그인 안 한 상태에서 기존 동작 불변(테스트), 스크린샷으로 계정 패널 확인, `npm test`·`npm run build:ui` 통과.

### Phase 2B — 웹 계정 페이지
- **목표**: 가입·메일 확인·비밀번호 재설정·계정 삭제 요청 페이지(정적).
- **선행**: 웹 도메인·호스팅 결정(§5). 결정 전에는 로컬 미리보기까지만.
- **담당**: `web/account/**`(신규), `.github/workflows/`(웹 빌드 검사만).
- **과제**: supabase-js(공개 키) 기반 `signUp`, `/auth/confirm`(`verifyOtp` token_hash), `/account/recover`, 앱으로 돌아가기 안내. 개인정보 동의 문구 자리(문구는 사용자 결정).
- **금지**: 서버 전용 표 접근, secret 키, Auth 대시보드 설정 변경(요청만), 배포.
- **완료**: 로컬 미리보기 스크린샷, 링크 매개변수가 URL에서 즉시 제거되는지 확인.

### Phase 3 — DB 접근 계층·계정/권한 API
- **목표**: 등급 S/R 접근 계층과 계정·권한·카탈로그 API.
- **선행**: Phase 1. dev 통합 확인에는 Worker secret `SUPABASE_SECRET_KEY` 등록 승인 필요(없으면 CI 일회용 스택으로만 검증).
- **담당**: `workers/api/src/db/**`, `workers/api/src/routes/{me,catalog,billing-trial}.ts`, `supabase/migrations/`(M-01·M-02·M-03·M-09·M-11 새 파일), `supabase/tests/`, `.github/workflows/`(통합 작업), `docs/backend/`(DATABASE_* 갱신).
- **과제**: privileged 클라이언트 단일 모듈, 저장소 함수 규칙(`ctx.actorId`), DB 예외 → 오류 코드 매핑, `verify_live_session` 연결, `/v1/me/profile`, `/v1/me/entitlements`, `/v1/me/sessions`, `:revoke-all`, `/v1/catalog/*`(캐시), `/v1/billing/trial:claim`, 교사 역할 신청(승인 방식 결정 전에는 비활성 플래그), client-compat의 유지보수 플래그.
- **금지**: 원격 마이그레이션 적용, 라우트에서 privileged 클라이언트 직접 사용, 클라이언트용 RLS 정책 임의 추가.
- **테스트**: 격리·권한 상승(§TEST_STRATEGY 2.2·2.3), CI 통합(일회용 스택), 마이그레이션 재구축.
- **완료**: 모든 테스트 통과, `node scripts/classtime-skills.cjs docs` 통과(스키마 문서 갱신), 원격 적용 요청서(적용할 마이그레이션 목록) 작성.

### Phase 4A — 저장소
- **담당**: `workers/api/src/storage/**`, `routes/storage.ts`, `electron/cloud/storage.cjs`, 마이그레이션 M-08, 테스트.
- **과제**: 키 생성기([STORAGE_ARCHITECTURE.md](../backend/STORAGE_ARCHITECTURE.md) 2장), 예약·업로드·완료·다운로드·삭제 요청·사용량 API, 매니페스트 형식 모듈(Worker·데스크톱 각각, 계약 테스트로 일치), 데스크톱 업로드 클라이언트(해시 계산·재시도·`alreadyStored`), 정리 작업 함수(플래그 꺼짐 상태로).
- **금지**: 원격 R2 쓰기·설정 변경, 공개 접근, 서명 URL(새 ADR 없이).
- **완료**: 로컬 R2 에뮬레이션으로 업로드→다운로드→해시 일치, 실패 시나리오 테스트(§2.4).

### Phase 4B — 교육기관
- **담당**: `workers/api/src/{routes,services,db}/organizations*`, 마이그레이션 M-07, 테스트, (UI는 웹 관리 화면 — Phase 2B 디렉터리 하위 `web/account/org/**`).
- **과제**: 기관 생성(원자적 RPC 필요 시 추가 마이그레이션), 구성원·역할·좌석, 초대 생성(토큰 원문 1회 생성 → 해시 저장 → `email_deliveries` 큐), 초대 수락, 학년도·학년·반, 기관 감사 로그.
- **금지**: 메일 실제 발송(큐 기록까지만), 다른 기관 데이터 노출.

### Phase 4C — 클라우드 워크스페이스 초안 동기화
- **담당**: `workers/api/src/{routes,services,db}/workspaces*`, `electron/cloud/sync/**`, `core/workspace-store.cjs`의 `user_version 5` 마이그레이션(새 `cloud_link` 표만), `src/teacher*`의 동기화 메뉴, 테스트.
- **과제**: 워크스페이스 연결·목록·초안 조회·변경 묶음 PATCH(RPC `api.apply_draft_changes` 마이그레이션), 휴지통·버전·공유, 로컬↔클라우드 변경 계산, 동기화 대기열, 충돌 UI([OFFLINE_SYNC.md](../backend/OFFLINE_SYNC.md) 6장).
- **금지**: 로컬 파일 자동 덮어쓰기, 기존 로컬 표 변경, 학생 프로그램 수정.
- **완료**: 409에서 로컬 불변 테스트, 로컬 SQLite 4→5 호환 테스트, 이전 버전 파일 열기 테스트.

### Phase 5 — 온라인 게시·참여 (5A · 5B · 5C · 5D)
- **상세 계획 및 병렬 파일 소유권**: [PHASE_5_DEVELOPMENT_PLAN.md](PHASE_5_DEVELOPMENT_PLAN.md)
- **고정 계약**: [PUBLICATION_ENROLLMENT_API_CONTRACT.md](../backend/PUBLICATION_ENROLLMENT_API_CONTRACT.md) · [CLOUD_PUBLICATION_ENROLLMENT_IPC.md](../backend/CLOUD_PUBLICATION_ENROLLMENT_IPC.md)
- **담당**:
  - **5A (백엔드)**: `workers/api/src/{routes,services,db}/{publications,enrollments}*`, `storage/keys.ts` (`published/` 정렬), 마이그레이션 M-04·M-05, `JOIN_CODE_HMAC_SECRET`(dev 등록 완료)
  - **5B (Editor)**: `electron/cloud/publish/*`, `src/shared/cloud-publish-*`, `src/teacher-workspace.mjs`
  - **5C (Student)**: `electron/cloud/enrollment/*`, `src/shared/cloud-enrollment-*`, `src/student-workspace.mjs`
  - **5D (통합·검증)**: PR 병합, dev 적용, 실제 교사·학생 E2E 검증
- **과제**: 스냅샷 생성·봉인(학생 매니페스트에서 비공개 자료 제외 검증), 게시 상태·예약, 입장 코드(HMAC secret `JOIN_CODE_HMAC_SECRET`), 참여·승인·차단, 학생별 공개·마감, 학생 수업 받기 → 로컬 `.classtime` 생성(기존 형식, 진도·코드 보존).
- **금지**: 기존 `workspace:publish`(파일 내보내기) 변경, 학생 응답에 비공개 자료.

### Phase 6 — 온라인 학습·제출·재채점 (6A · 6B · 6C · 6D · 6E)
- **상세 계획 및 병렬 파일 소유권**: [PHASE_6_DEVELOPMENT_PLAN.md](PHASE_6_DEVELOPMENT_PLAN.md)
- **고정 계약 및 설계**: [ONLINE_GRADING_ARCHITECTURE.md](../backend/ONLINE_GRADING_ARCHITECTURE.md) · [PHASE_6_DATABASE_STORAGE_PLAN.md](../backend/PHASE_6_DATABASE_STORAGE_PLAN.md) · [LEARNING_SUBMISSION_API_CONTRACT.md](../backend/LEARNING_SUBMISSION_API_CONTRACT.md) · [CLOUD_LEARNING_GRADING_IPC.md](../backend/CLOUD_LEARNING_GRADING_IPC.md)
- **담당**:
  - **6A (백엔드)**: `workers/api/src/{routes,services,db}/{progress,submissions,grading,announcements}*`, `routes/storage.ts`, `storage/keys.ts` (`grading` 키 정렬), 마이그레이션 M-06A/B/C
  - **6B (Student)**: `electron/cloud/learning/*`, `src/shared/cloud-learning-*`, `src/student-workspace.mjs`
  - **6C (Editor)**: `electron/cloud/grading/*`, `src/shared/cloud-grading-*`, `src/teacher-workspace.mjs`
  - **6D (무결성·보안)**: `tests/phase6-*.test.cjs`, `workers/api/test/security-phase6*.test.ts`, `supabase/tests/*_phase6_security*.sql`
  - **6E (통합·검증)**: PR 병합, dev 적용, 18개 원격 E2E 검증, `REMOTE_DEPLOYMENT_PHASE_6E.md`
- **결과(2026-12-09)**: Supabase dev 마이그레이션 50개(M-06A/B/C + 6E 수정 M-06E·M-06F), Worker `classtime-api-dev` 배포, 실제 원격 API E2E 18/18. 교사 제출 목록은 학생·문제·점수·제출 시각 정렬을 서버가 전체 목록 기준으로 하고 지각·피드백 표시를 API로 받는다. 남은 한계: Editor 공지 작성 화면 없음, Student 충돌 대화 상자는 첫 문제만, GUI 조작 E2E 미실행 ([기록](../backend/REMOTE_DEPLOYMENT_PHASE_6E.md)).
- **과제**: 학생 디바운스 자동 저장(변경 파일만 업로드)·다중 PC 이어가기·충돌 해결·오프라인 큐·문제별/일괄 제출(`.classresult` 동시 백업), 교사 제출 목록/코드 열람·`withOfficialGrading`+`core/gradebook.cjs` 개별/일괄(`:batch`) 로컬 공식 재채점·수동 성적·피드백·재제출 요청·성적표 통합·수업 공지.
- **금지**: 서버에서 학생 코드 실행, 공통 엔진(`core/`) 동작 변경(필요하면 두 경로 회귀와 함께 별도 PR), `hidden` 테스트 상세 노출.

### Phase 7 — 이메일
- **담당**: `workers/api/src/email/**`, `workers/api/src/jobs/**`, `routes/webhooks-resend.ts`, 마이그레이션 M-10(+ 알림 설정 표 제안).
- **과제**: 템플릿, outbox 임대·발송·재시도, 일일 예산 가드, 웹훅 서명 검증, Cron 핸들러 골격(작업 레지스트리 — Phase 4A·5가 작업 추가).
- **금지**: 실제 발송(로컬 Mock만), 도메인·DNS·API 키 작업.

### Phase 8 — 결제
- **선행**: 결제 대행사 결정(§5).
- **담당**: `workers/api/src/billing/**`, `routes/billing*.ts`, `routes/webhooks-payments.ts`, 웹 결제 화면.
- **과제**: 어댑터 인터페이스([EMAIL_ARCHITECTURE.md](../backend/EMAIL_ARCHITECTURE.md) 6장)와 가짜 어댑터, 청구서·결제·웹훅·반영·취소·환불, 플래그 `payment_checkout` 연동.
- **금지**: 결제사 가입·키 발급·실결제, 카드 정보 처리.

### Phase 9 — 관리자·운영
- **담당**: `workers/api/src/*/admin*`, `routes/service-status.ts`, `routes/support*.ts`, `web/admin/**`(신규).
- **과제**: 관리자 API([API_CONTRACT.md](../backend/API_CONTRACT.md) 2.9), 서비스 상태, 지원 티켓, 개인정보 요청 처리 흐름, 사용량 수집 Cron 작업.
- **금지**: 학생 코드·제출 본문 조회 기능, 감사 로그 없는 조치.

### Phase 10 — 운영 환경·릴리스
- **선행**: 사용자 결정(운영 Supabase 요금제·백업, 도메인, 결제사, 법률 문서).
- **과제**: prod 리소스 생성 요청서, `wrangler.jsonc` env 분리, 배포 워크플로(수동 승인), 원격 마이그레이션 적용 절차, 데스크톱 릴리스에 API 주소 포함, 복구 훈련.

## 5. 사용자 결정 사항 (Phase를 막는 순서)
| 결정 | 막는 Phase |
|---|---|
| Supabase JWT 서명 키 비대칭 여부·전환 | 1 |
| Worker secret `SUPABASE_SECRET_KEY` 생성·등록 승인 | 3(원격 dev 확인), 이후 전부 |
| 웹 계정 페이지 도메인·호스팅 | 2B(공개), 7 |
| 메일 발송 도메인, Supabase Auth SMTP 전환 | 7(실발송) |
| 입장 코드 HMAC secret 등록 | 5(원격 dev) |
| 교사 역할 승인 방식 | 3의 교사 신청 |
| 만 14세 미만·법정대리인 동의, 보존 기간, 개인정보 처리방침 | 학생 온라인 가입 공개, 9 |
| 결제 대행사 | 8 |
| 구독 만료 시 게시 수업 처리, 환불 정책, 기간 중 추가 상품 변경 | 8 |
| 운영 Supabase 요금제(일시 중지·백업) | 10 |
