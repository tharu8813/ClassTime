# ClassTime 전용 Agent Skills

ClassTime의 구조, 데이터, 백엔드, 외부 서비스 연동을 여러 코딩 에이전트가 같은 기준으로 이해하도록 만든 프로젝트 전용 Skills 13개입니다.

- 만든 날: 2026-12-08 (STEP 5), Supabase 실제 구조 반영: 2026-12-08 (STEP 5-2, 마이그레이션 `20261207162011`까지), STEP 7 재검증·백엔드 CLI 반영: 2026-12-08 (마이그레이션 `20261207163617`까지)
- 위치: `.agents/skills/classtime-*/` (Git에 커밋, `manifest.json`에서 출처 `local`)
- 검사 스크립트: [`scripts/classtime-skills.cjs`](../scripts/classtime-skills.cjs), 테스트 [`tests/classtime-skills.test.cjs`](../tests/classtime-skills.test.cjs)
- 공통 환경: [AGENT_ENVIRONMENT.md](AGENT_ENVIRONMENT.md)
- 혼동 주의: [CLIO_SKILLS.md](CLIO_SKILLS.md)와 `core/ai/skills/`는 앱 안의 Clio AI 기능입니다. 이 문서의 Skills는 코딩 에이전트(Claude Code 등)용입니다.

## 1. 조사 결과 요약 (2026-12-08)

모든 Skill은 "현재 상태"에서 세 단계를 구분합니다: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**. DB에 표가 있다고 기능이 구현된 것은 아닙니다.

| 영역 | 상태 |
|---|---|
| 데스크톱 앱(Student / Editor), 공통 엔진, 파일 형식, 로컬 채점·성적·백업 | **[구현]** |
| Supabase DB | **[DB만]** 마이그레이션 34개(마지막 `20261207163617`), `public` 표 78·뷰 17·함수 85·트리거 111·인덱스 301, 전 표 RLS, 사용자 행 0. 업무 쓰기는 `service_role` 전용 설계. 원격 34개 원본이 `supabase/migrations/`에 바이트 그대로 있고(MD5 일치), 복원 baseline 1개는 저장소에만 있음 |
| 백엔드 CLI | **[구현]** `supabase@3.5.0`·`wrangler@4.171.1`·`resend-cli@2.31.0` 개발 의존성, 세 CLI 모두 로그인 전. 로컬 Worker·R2 실행 가능, 로컬 Supabase는 Docker 없음으로 불가 |
| 계정(프로필·역할), 요금제·구독·결제, 기관·학급, 클라우드 초안·게시·수강, 온라인 제출·채점, 저장소 등록, 메일 큐, 지원·운영 | **[DB만]** 표·뷰·RPC 존재, 앱·API 연동 없음 |
| Supabase Auth 로그인·가입 흐름, Edge Functions, Storage 버킷 | **[미구현]** (Edge Functions 0, 버킷 0) |
| Cloudflare Worker | **[미구현]** 빈 Worker `classtime-api-dev`(Hello World 템플릿), 바인딩 4개, 서버 secret 키 없음 |
| Cloudflare R2 | **[미구현]** 버킷 `classtime-dev`만 존재, 객체 0개 |
| Resend | **[미구현]** 발송 도메인 미등록, 도메인·템플릿·웹훅 0개(STEP 7에 도메인·템플릿·사용량 재확인: 0, 무료 한도 일 100·월 3,000) |

상세: [`.agents/skills/classtime-architecture/references/survey.md`](../.agents/skills/classtime-architecture/references/survey.md), 기계 판독용 [`survey.json`](../.agents/skills/classtime-architecture/assets/survey.json), Supabase 구조 문서 [`docs/backend/`](backend/DATABASE_SCHEMA.md) (스키마·관계·보안·함수·마이그레이션 5개와 [`supabase-snapshot.json`](backend/supabase-snapshot.json)).

### STEP 5-2 반영 상태 (2026-12-08 STEP 6 확인)

- **완료된 범위**: 원격 마이그레이션 33개(`20261207162011`까지)의 실제 스키마 조사와 Skills·`docs/backend/` 보완.
- **아직 반영되지 않은 것** (Skills와 `survey.json`, `supabase-snapshot.json`은 그대로 `20261207162011` 기준):
  - 읽기 전용 MCP `list_migrations`로 확인한 원격 마이그레이션은 34개이며 마지막은 `20261207163617_classtime_unresolved_payment_checkout_serialization`입니다. 이 1개의 구조 변화는 지문 SQL로 재조사하지 않았습니다.
  - 저장소에 `supabase/`(마이그레이션 35개 = 원격 34 + 복원 인증 baseline `20261207144638`, 회귀 SQL, `docs/cloud-database/`)가 PR #91로 들어왔습니다. 위 표의 "저장소에 `supabase/` 없음"과 Skills의 같은 서술은 낡았습니다(`drift`·`docs`가 경고로 알림).
- 위 차이를 Skills에 반영하기 전까지 `20261207163617`이 바꾼 구조는 마이그레이션 파일을 직접 읽어 확인하고, 추측해서 쓰지 않습니다. 반영 절차는 6장 "스키마·백엔드가 바뀔 때"입니다.

Skills와 문서에 쓴 `public.표`·`private.함수()` 이름은 `docs` 검사가 스냅샷과 대조합니다. 다른 세션이 스키마를 계속 만드는 중이므로 코드를 쓰기 전에는 `classtime-database/references/supabase-verification.md`로 재검증합니다.

## 2. Skills 목록

| Skill | 역할 | 사용 조건 | 상태 | 주요 관련 시스템 |
|---|---|---|---|---|
| `classtime-architecture` | 전체 구조, 구현/계획 구분, 조사 기록 | 작업 시작, 계층 결정, 어떤 Skill을 쓸지 고를 때 | 기준 문서 | `electron/`, `core/`, `src/`, 원격 서비스 전체 |
| `classtime-database` | 로컬 SQLite 스키마, Supabase 조사·마이그레이션·RLS 절차 | 스키마·마이그레이션·무결성 작업 | SQLite 구현 / Supabase DB만 | `core/workspace-store.cjs`, Supabase |
| `classtime-backend` | Worker 상태·바인딩, API 규칙 | Worker·wrangler·서버 API 작업 | 미구현(빈 Worker) | `classtime-api-dev` |
| `classtime-auth` | 로컬 파일 인증, 온라인 계정 구조·규칙 | 로그인·계정·토큰·역할·비밀번호 | 로컬 구현 / 프로필·역할 DB만 / 로그인 미구현 | `core/classtime-file.cjs`, Supabase Auth |
| `classtime-license` | 요금제 카탈로그·구독·결제 표, 권한 규칙 | 요금제·구독·라이선스 | DB만(카탈로그 시드) / 앱·결제 미구현 | `public.plans`, `public.billing_entitlements` |
| `classtime-education` | 학생 명단(로컬), 기관·학급 설계 규칙 | 명단·기관·학급·구성원 | 명단 구현 / 기관·학급 DB만 | `core/gradebook.cjs` |
| `classtime-workspace` | 수업·문제 모델, 파일 흐름, 온라인 게시·동기화 규칙 | 수업·배포·파일 형식·동기화 | 파일 흐름 구현 / 클라우드 초안·게시 DB만 | `core/workspace*.cjs`, `core/package-engine.cjs` |
| `classtime-grading` | 학습 확인과 공식 재채점, 엔진, 성적 | 채점·확인 횟수·성적·통계 | 로컬 구현 / 온라인 제출·채점 DB만 | `core/runtime/`, `core/learning.cjs`, `core/gradebook.cjs` |
| `classtime-storage` | 로컬 저장·백업, R2 설계 규칙 | 저장·백업·복구·R2 | 로컬 구현 / 객체 등록 DB만 / R2 미구현 | `core/atomic-file.cjs`, R2 `classtime-dev` |
| `classtime-email` | Resend 상태, 메일 구현 규칙 | 메일·템플릿·도메인 | 미구현, 도메인 미등록 / 발송 큐 DB만 | Resend, `RESEND_API_KEY` |
| `classtime-security` | 데이터 분류, RLS·비밀값·미성년자, 에이전트 권한 | 권한·개인정보·비밀값·원격 쓰기 전 | 데스크톱 구현 / RLS·권한 DB만 / Worker 검사 미구현 | `electron/ipc-security.cjs`, `docs/backend/DATABASE_SECURITY.md` |
| `classtime-deployment` | 환경, 배포 점검표, 롤백, 앱 릴리스 | 배포·릴리스·시크릿·롤백 | 앱 릴리스 구현 / 백엔드 dev만, 마이그레이션 원격에만 | `scripts/package-windows.cjs`, Wrangler, Supabase CLI |
| `classtime-testing` | 테스트 지도, 관례, 백엔드 테스트 규칙 | 테스트 추가·실행·검증 | 데스크톱·문서 검사 구현 / 백엔드·RLS 미구현 | `tests/`, `.github/workflows/` |

## 3. Skill 구조 규격

각 Skill은 [Agent Skills 규격](https://agentskills.io/specification)을 따릅니다.

```
.agents/skills/classtime-<영역>/
├─ SKILL.md          YAML frontmatter(name, description, metadata) + 본문(500줄 이하)
├─ references/       필요할 때만 읽는 상세 자료
├─ assets/           기계 판독 자료 (classtime-architecture/assets/survey.json)
└─ scripts/          (현재 없음 — 공통 검사는 scripts/classtime-skills.cjs)
```

- frontmatter: `name`(폴더 이름과 같음), `description`(1024자 이하, 무엇을·언제 쓰는지, 한국어+영어 키워드), `metadata.owner/surveyed/status`.
- 본문 필수 절(검사 스크립트가 확인): 언제 사용하나 · 현재 상태 · 관련 시스템 · 작업 절차 · 개발 규칙 · 금지 사항 · 검증 절차 · 관련 Skills와 문서 · 참조 파일.
- 점진적 읽기: 에이전트는 description만 보고 고르고, SKILL.md에서 절차를 읽고, 필요할 때 references를 엽니다.

## 4. 중복을 줄이는 원칙 (주제별 담당 Skill)

같은 내용을 여러 Skill에 쓰지 않고 담당 Skill에만 쓴 뒤 다른 Skill은 이름으로 가리킵니다. 검사 스크립트는 70자 이상의 같은 줄이 여러 Skill에 있으면 경고합니다.

| 주제 | 담당 | 다른 Skill은 |
|---|---|---|
| 구현/계획 상태, 원격 조사 기록 | architecture (`survey.md`, `survey.json`) | "현재 상태"에 요약 한두 줄만 |
| 로컬 SQLite 표 | database (`local-sqlite.md`) | 표 이름만 언급 |
| Supabase 조사 방법 | database (`supabase-verification.md`) | 링크 |
| Supabase 표·관계·정책·함수 상세 | `docs/backend/*.md` | 담당 영역 표 이름과 상태만 |
| Worker 바인딩 | backend (`worker-state.md`) | 링크 |
| 파일 형식 바이트·암호 설계 | `docs/FILE_FORMAT.md` (기존 문서) | Skills는 흐름·코드 위치만 |
| RLS·비밀값·미성년자·에이전트 권한 | security | "classtime-security를 따른다" |
| 배포·롤백 | deployment (`rollback.md`) | 링크 |
| 테스트 목록·관례 | testing (`test-map.md`) | 변경 범위 테스트 명령만 |
| Supabase/Workers/Resend 일반 사용법 | **공식 Skills** | 복제하지 않고 이름만 |

상충 지침 검토 결과(2026-12-08, STEP 6 갱신): 원격 쓰기 권한은 `AGENTS.md` 3장(3단계 요약) → [AGENT_PERMISSIONS.md](AGENT_PERMISSIONS.md)(서비스별 표) 한곳에서만 정의합니다. `classtime-security/references/agent-permissions.md`는 그 문서를 가리키기만 하고, 각 Skill "금지 사항"은 해당 영역의 예시입니다. 충돌하면 `AGENTS.md`가 우선입니다.

작업 종류별로 어떤 공식·ClassTime Skill을 함께 읽는지는 `AGENTS.md` 2장 "작업별 Skill 선택표"가 기준입니다. 이 문서 2장 표는 Skill 하나하나의 역할 설명입니다.

## 5. 공식 Skills와 자체 Skills의 관리 구분

| | 공식(벤더) Skills 14개 | ClassTime 전용 Skills 13개 |
|---|---|---|
| 출처 | supabase / cloudflare / resend 저장소 | 이 저장소 |
| manifest `source` | `supabase/agent-skills` 등 | `local` |
| `skills-lock.json` | 커밋 SHA·해시로 고정 | 등록하지 않음 |
| 수정 | **금지** — `agent-env.cjs update`로만 | 직접 수정, PR 리뷰 |
| 검사 | `agent-env.cjs check` (lock·출처) | `classtime-skills.cjs validate` + `drift` + `docs`, `npm test` |
| 이름 | 벤더 이름 | 항상 `classtime-` 접두사 |

두 종류 모두 `.agents/skills`에 있고 `node scripts/agent-env.cjs link`가 `.claude/skills`, `.grok/skills`로 똑같이 연결합니다. Codex 등은 `.agents/skills`를 직접 읽습니다.

## 6. 유지보수

### 검사

```powershell
npm.cmd run agent:skills
```

| 명령 | 내용 |
|---|---|
| `node scripts/classtime-skills.cjs validate` | 13개 존재, manifest 등록, frontmatter 규격, 필수 절, 500줄 이하, 링크·저장소 경로 존재, 비밀값 패턴, 중복 줄 |
| `node scripts/classtime-skills.cjs drift` | 조사 기록과 현재 저장소 비교: 조사 경과일(45일), Supabase 확인 여부·마지막 마이그레이션, `supabase/migrations` 파일, wrangler 설정, SQLite `user_version`·표, `core/workspace.cjs` `SCHEMA_VERSION`, 앱 안의 백엔드 클라이언트 코드 |
| `node scripts/classtime-skills.cjs docs` | **오프라인** Supabase 문서 검사: `docs/backend` 문서 5개·스냅샷·지문 SQL 존재(SQL은 SELECT만), 문서 머리말의 조사일·마지막 마이그레이션, `survey.json`↔스냅샷 일치, Skills·문서의 `public.x`/`private.x()`가 스냅샷에 있는지, 모든 표·뷰가 `DATABASE_SCHEMA.md`에 있는지, Skill "현재 상태"의 상태 표기, Skill `metadata.supabase-migration`이 스냅샷과 같은지, `supabase/migrations` 파일과 원격 버전 비교 |
| `node scripts/classtime-skills.cjs remote --input <파일>` | **원격** 비교: 에이전트가 읽기 전용 MCP로 `docs/backend/sql/schema-fingerprint.sql`을 실행해 저장한 JSON을 스냅샷과 비교(새 마이그레이션, 표·뷰·정책·함수·트리거·클라이언트 권한 추가/삭제, 열·제약·인덱스 정의 해시). 스크립트는 네트워크에 접속하지 않음 |
| `node scripts/classtime-skills.cjs guides` | 에이전트 지침 검사: 공통·전용 지침 파일 존재, `CLAUDE.md`·`GEMINI.md`·Copilot 파일이 `AGENTS.md`를 불러오는지, `CLAUDE.md`와 `AGENTS.md`의 제목·문장 중복(규칙 이중 관리), `AGENTS.md` Skill 선택표의 이름이 설치된 Skill인지와 설치된 Skill이 모두 표에 있는지, 지침 문서의 상대 링크·저장소 경로, 개인 PC 절대경로, 비밀값 패턴, `.agents/sync-rules.json` 규칙 10종과 검토 대상 경로 |
| `node scripts/classtime-skills.cjs sync [--base <ref>] [--files a,b]` | 기준 브랜치 대비 바뀐 파일을 `.agents/sync-rules.json`에 맞춰 검토할 Skills·문서를 알려 줌. 규칙이 걸렸는데 검토 대상이 안 바뀌었으면 경고 |
| `node scripts/classtime-skills.cjs` | `validate` + `drift` + `docs` + `guides` (오프라인 전체) |
| `node scripts/agent-env.cjs check` | `validate`·`drift`·`docs`·`guides`를 `local-skills` 항목으로 함께 실행 |
| `node --test tests/classtime-skills.test.cjs` | `npm test`에 포함. 실패 항목이 있으면 테스트 실패 |

`--json`, `--strict` 옵션을 지원합니다.

### 스키마·백엔드가 바뀔 때

1. `drift` 경고를 확인합니다. 저장소 변화(마이그레이션 추가, wrangler 설정 추가, SQLite 버전 변경)는 자동으로 잡힙니다.
2. 원격 상태는 스크립트가 자격 증명 없이 볼 수 없습니다. 에이전트가 읽기 전용 MCP로 다시 조회합니다.
   - Supabase: `classtime-database/references/supabase-verification.md` — 지문 SQL → `remote --input`으로 차이 확인 → 바뀐 영역만 재조사
   - Cloudflare: `classtime-backend/references/worker-state.md`의 GET 예시
   - Resend: `list-domains`, `list-templates`, `list-webhooks`
3. `survey.json`(날짜 포함)과 `survey.md`를 고치고, 영향받는 Skill의 "현재 상태"와 참조 파일을 고칩니다. Supabase가 바뀌었으면 `docs/backend/*.md` 머리말·본문, `supabase-snapshot.json`의 `fingerprint`, 각 Skill의 `metadata.supabase-migration`을 같은 변경에서 고칩니다(`docs` 검사가 어긋남을 잡습니다).
4. `npm.cmd run agent:skills`와 `node --test tests/classtime-skills.test.cjs`를 통과시킨 뒤 리뷰를 받습니다.

### 새 Skill 추가

1. `.agents/skills/classtime-<이름>/SKILL.md`를 위 규격으로 만듭니다.
2. `.agents/manifest.json` `skills`에 `"source": "local"`로 추가합니다.
3. `scripts/classtime-skills.cjs`의 `EXPECTED`와 이 문서 2장 표에 추가합니다(테스트의 개수 13도 함께).
4. `node scripts/agent-env.cjs link` → `check`.

## 7. 알려진 한계와 보완 필요 사항

- ~~Supabase 마이그레이션이 원격에만 있음~~ → 해결: `supabase/migrations/`에 원격 34개 원본 보관(STEP 7에 MD5 34/34 일치 확인). 복원 baseline `20261207144638`은 원격 이력에 없으며 기존 프로젝트에 적용하지 않습니다. `migration repair` 여부는 운영자가 판단합니다(`supabase/README.md`).
- **Supabase 스키마는 계속 바뀔 수 있습니다.** 문서·스냅샷은 `20261207163617` 기준이며, 작업 전 `remote --input` 또는 CLI 로그인 후 `npm.cmd run backend:migrations`로 재확인합니다.
- 로컬 Supabase 스택(Docker)이 이 PC에 없습니다. SQL 회귀는 CI(`cloud-database-replay.yml`, CLI v2.79.0)에서만 돕니다. 로컬 개발용 CLI는 v3.5.0이라 두 버전을 함께 관리합니다.
- 서버 전용 쓰기 설계인데 Worker에 Supabase secret 키 바인딩이 없습니다(`classtime-backend`).
- 관찰 사항(확인 필요): `profiles_update_own` 정책은 있으나 `authenticated`에 UPDATE 권한이 없음, 뷰 `billing_refund_review_queue`에 `service_role` TRUNCATE 권한, 성능 진단 `unindexed_foreign_keys` 18건. Supabase Auth 설정은 MCP로 읽을 수 없어 미확인.
- 이전 조사에서 Worker 로그 `redact_query_string: false`, `workers.dev` 공개 켜짐이 관찰되었습니다. 맞춤 API 도메인도 같은 Worker를 가리키므로 두 주소의 인증·로그 정책을 검토해야 합니다(`classtime-security`). 현재 상태는 [개발 통합 기록](backend/DEV_EXTERNAL_INTEGRATION_RUNBOOK.md)을 우선하고 별도 원격 검증을 거칩니다.
- 운영 환경이 없습니다. dev/prod 분리 방식은 첫 운영 배포 전에 정해야 합니다(`classtime-deployment`).
- 미성년자 개인정보 정책(가입 연령, 보호자 동의, 보존 기간)이 문서화되지 않았습니다.
- 결제 대행사, Supabase Auth 메일 발송 경로(Supabase 기본 / Resend)가 정해지지 않았습니다.
- `drift`·`docs`는 저장소 쪽만 봅니다. 원격 Supabase 변화는 에이전트가 MCP로 지문을 받아 `remote`로 비교해야 잡힙니다(자동 실행 없음). Cloudflare·Resend 원격 변화는 아직 조사 경과일 경고로만 알립니다.
