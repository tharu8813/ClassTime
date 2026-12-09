# ClassTime 시스템 조사 기록

- 조사 시점: **2026-12-08**, 커밋 `a43c233` (`chore/agent-environment`)
- 방법: 저장소 소스·문서 직접 읽기, Cloudflare MCP **GET 요청만**, Resend MCP **목록 조회만**, Supabase MCP **읽기 전용 카탈로그 SELECT만**(STEP 5-2, 같은 날 재조사). 아무것도 만들거나 바꾸지 않았다.
- 상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**
- 기계 판독용 사본: [`../assets/survey.json`](../assets/survey.json) — `node scripts/classtime-skills.cjs drift`가 이 값과 저장소 현재 상태를 비교한다.

## 1. 구현 상태 한눈에 보기

| 영역 | 상태 | 근거 |
|---|---|---|
| 데스크톱 앱 (Student / Editor) | **[구현]** | `electron/`, `core/`, `src/`, 테스트 156개 파일 |
| 로컬 파일 형식 `.classworkspace` `.classtime` `.classresult` | **[구현]** | `docs/FILE_FORMAT.md`, `core/workspace-store.cjs`, `core/classtime-file.cjs`, `core/submission.cjs` |
| 로컬 인증 (학생 파일 비밀번호, 교사 워크스페이스 비밀번호) | **[구현]** | `core/classtime-file.cjs`, `core/workspace-password.cjs` |
| 실행·채점·성적 (로컬) | **[구현]** | `core/runtime/`, `core/gradebook.cjs`, `core/learning.cjs` |
| 학생용 수업 배포 (`workspace:publish`) | **[구현] — 파일 내보내기** | 온라인 게시가 아니다. `.classtime` 파일을 저장한다 |
| 온라인 계정·역할 (Supabase Auth, `public.profiles`, `public.user_roles`) | **[DB만]** + 데스크톱 기반 [구현] | 가입 트리거가 프로필·student 역할 생성. 앱 로그인은 `electron/cloud/`(Phase 2A)에 있으나 설치본 엔드포인트 미설정으로 비활성 |
| 요금제·기능 카탈로그 | **[DB만] — 값 시드됨** | `public.plans` 3, `public.features` 101, `public.addons` 17 |
| 구독·라이선스·결제·프로모션 | **[DB만]** | 표·가드·RPC 있음. 결제 대행사·결제 API 없음, `payment_checkout` 플래그 꺼짐 |
| 교육기관·학급·구성원·초대 | **[DB만]** | `public.organizations` 등 8개 표. 초대 발송·수락 API 없음 |
| 클라우드 워크스페이스 초안 | **[DB만]** | `public.workspaces`·`public.lessons`·`public.problems` 등. 동기화 코드 없음 |
| 온라인 게시·입장 코드·수강 | **[DB만]** | `public.publications`, `public.join_codes`, `public.enrollments`. 코드 발급 API 없음 |
| 온라인 학습 기록·제출·채점·성적 | **[DB만]** | `public.submissions`, `public.grading_runs`, `public.grades`. 업로드·서버 채점 없음 |
| 저장소 등록·보존·휴지통 | **[DB만]** | `public.storage_objects` 등. R2 업로드 코드 없음 |
| 지원·운영·감사·개인정보 요청 | **[DB만]** | `public.support_tickets`, `public.audit_logs`, `public.privacy_requests` |
| Supabase 마이그레이션 파일(저장소) | **[구현]** | 원격 34개와 저장소 `supabase/migrations/` 일치 + 저장소 전용 Auth baseline 1개(STEP 10 재확인) |
| Cloudflare Worker API | **[미구현] (빈 Worker만 배포됨)** | `classtime-api-dev`는 대시보드 Hello World 템플릿. 저장소에 소스·wrangler 설정 없음 |
| Cloudflare R2 | **[미구현] (버킷만 존재)** | `classtime-dev` 버킷, 객체 0개 |
| Resend 이메일 | **[미구현] · 발송 도메인 미등록** | 도메인 0, 템플릿 0, 웹훅 0. 발송 큐 표 `public.email_deliveries`만 [DB만] |
| 결제 대행사 연동, 예약 작업(Cron) | **[미구현]** | `pg_cron` 없음, Worker Cron 없음 |

## 2. 원격 서비스 상태 (2026-12-08)

### Supabase (STEP 5-2 재조사)
- 프로젝트 ref `ubwtikzzocuusknonxwp`, `.mcp.json`에서 `read_only=true`. 조사 시각 DB 기준 2026-12-07 16:19 UTC.
- 마이그레이션 **33개**, 마지막 `20261207162011_classtime_bounded_attempt_and_storage_quota_queries`. 저장소에는 파일이 없다.
- `public` 표 78(모두 RLS), 뷰 17(`security_invoker`), 정책 9(카탈로그 읽기 6 + 자기 프로필·역할 3), 함수 85, 트리거 111, 확장 `pgcrypto`·`uuid-ossp`·`pg_stat_statements`·`supabase_vault`. Edge Functions·Storage 버킷 0.
- 사용자 데이터 0행, 카탈로그만 시드. 진단: 보안 INFO `rls_enabled_no_policy` 70(서버 전용 설계), 성능 INFO FK 인덱스 18·미사용 인덱스 75.
- 상세: `docs/backend/DATABASE_SCHEMA.md` 외 4개 문서, 지문 `docs/backend/supabase-snapshot.json`. 재검증: [`../../classtime-database/references/supabase-verification.md`](../../classtime-database/references/supabase-verification.md)
- **다른 세션이 스키마를 만드는 중**이라 이 기록은 빨리 낡을 수 있다.

### Cloudflare
| 리소스 | 값 |
|---|---|
| Worker | `classtime-api-dev` (생성 2026-12-07, compatibility_date 2026-12-07, `fetch` 핸들러만) |
| 코드 | 대시보드 기본 템플릿. 모든 요청에 `Hello World!` 응답 |
| `workers.dev` | 켜짐 (공개 주소로 접근 가능) |
| 바인딩 | `CLASSTIME_STORAGE` (R2 → `classtime-dev`), `RESEND_API_KEY` (secret_text), `SUPABASE_URL` (plain_text), `SUPABASE_PUBLISHABLE_KEY` (plain_text) |
| Observability | 로그 켜짐·보관, `redact_query_string: false` |
| R2 | `classtime-dev` 하나, 객체 0개 |
| KV / D1 | 없음 |

### Resend
- 도메인 0개 → **발송 도메인 미등록.** 자체 도메인 없이 보낼 수 있는 주소는 Resend 테스트 발신 주소뿐이며 본인 계정 주소로만 전달된다(공식 `resend` Skill 참고).
- 템플릿 0개, 웹훅 0개.

## 3. 로컬 앱에서 확인한 사실

- 역할: 빌드 시 `electron/build-role.json`으로 고정(`electron/role.cjs`). 설치본은 표식이 없으면 학생으로 동작(fail closed).
- 렌더러는 오프라인: `electron/main.cjs` `configureOffline()`가 모든 http/https/ws 요청을 취소하고 CSP는 `connect-src 'self'`. 네트워크는 주 프로세스(업데이트, 도구 다운로드, AI)만 쓴다.
- Clio AI의 "Cloudflare Workers AI"는 **사용자 개인 Cloudflare 계정**(`core/ai/cloudflare.cjs`)이다. ClassTime 백엔드 Worker와 관계없다.
- 로컬 DB 버전: 워크스페이스 SQLite `user_version = 4`, `application_id = 0x43545753`.

## 4. 이 기록이 낡았는지 확인

```powershell
node scripts/classtime-skills.cjs drift
```

저장소 쪽 변화(마이그레이션 폴더 생김, wrangler 설정 생김, 로컬 SQLite 버전 변경)는 자동으로 잡는다. Supabase 문서 일관성은 `node scripts/classtime-skills.cjs docs`, 원격과의 차이는 MCP로 받은 지문을 `remote --input`으로 비교한다. Cloudflare·Resend 원격 상태는 MCP로 읽기 전용 조회한 뒤 `survey.json`과 이 문서를 함께 고친다.

## 후속 기록 안내

이 조사 시점 이후 dev 맞춤 도메인과 계정·메일 구성이 변경되었다. 최신 사용자 보고 및 검증 범위는 [개발 통합 기록](../../../../docs/backend/DEV_EXTERNAL_INTEGRATION_RUNBOOK.md), 로컬 백업 대조는 [복구 감사](../../../../docs/backend/LOCAL_RESCUE_AUDIT_2026-12-10.md)를 참조한다. 기계 판독용 survey.json은 이번 저장소 비교를 원격 재조사로 오인하지 않도록 그대로 둔다.
