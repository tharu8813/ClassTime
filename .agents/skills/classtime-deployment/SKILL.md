---
name: classtime-deployment
description: ClassTime 배포·환경 관리 안내. 현재 원격 리소스는 개발용뿐(Worker classtime-api-dev, R2 classtime-dev, Supabase 프로젝트 하나 — 원격 마이그레이션 34개, 저장소 supabase/migrations에 원본 보관)이고 운영 환경·Worker 소스가 없다는 사실, 개발/운영 환경 분리 원칙, Workers 배포, Supabase 마이그레이션 적용, 환경 변수·시크릿 관리, 배포 전 점검, 롤백 절차, 데스크톱 앱(Windows 설치 파일·GitHub Releases) 릴리스를 다룬다. 배포, 릴리스, 환경 변수, 시크릿, 롤백 작업에 사용한다. Use for ClassTime deploy, release, environments, secrets, rollback.
metadata:
  owner: classtime
  surveyed: "2026-12-08"
  supabase-migration: "20261209140000"
  status: "desktop release implemented; dev backend deployed (Supabase 41 migrations, classtime-api-dev Worker, classtime-dev R2, classtime-account-dev Pages), no prod"
---

# ClassTime 배포와 환경

## 언제 사용하나

- Worker 배포, Supabase 마이그레이션 적용, 시크릿·환경 변수 설정을 요청받았을 때
- 개발/운영 환경을 나누거나 새 환경을 만들 때
- 데스크톱 앱 설치 파일을 만들고 릴리스할 때
- 문제가 생긴 배포를 되돌릴 때

## 현재 상태 (2026-12-08 조사)

상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**

- **설계 확정(STEP 10) 및 2026-12-09 무료 온라인 출시 기준:** dev/prod 분리, 무료 한도(2026-12-08 조사), 장애 대응·백업 계획: [docs/backend/COST_AND_OPERATIONS.md](../../../docs/backend/COST_AND_OPERATIONS.md). 2026-12-09 전략 개편으로 Phase 10(운영 환경 구축·실제 배포)에서 **결제 대행사(PG) 결정은 더 이상 선행 조건이 아니며**, `free_launch_mode = true` 및 무료 공개 한도·Resend/SMTP·`DEFAULT_ENDPOINTS`·법률 문서가 출시 차단 기준이다([docs/backend/RELEASE_READINESS_TRACKING.md](../../../docs/backend/RELEASE_READINESS_TRACKING.md)).
| 대상 | 개발 | 운영 |
|---|---|---|
| Worker | **[미구현]** `classtime-api-dev` (빈 템플릿, `workers.dev` 켜짐) | **없음** |
| R2 | **[미구현]** `classtime-dev` (비어 있음) | **없음** |
| Supabase | **[DB만]** 프로젝트 `ubwtikzzocuusknonxwp`: 마이그레이션 34개(마지막 `20261207163617`) 적용, 사용자 0행. dev/prod 구분 미정 | 미확인 |
| Resend | **[미구현]** 도메인 없음 | **없음** |
| 데스크톱 앱 | **[구현]** `npm.cmd run start:student` / `start:teacher` | GitHub Releases (v2.0.1), 자동 업데이트 |

- 저장소에 `supabase/config.toml`, `.env.example`이 **없다.** Worker 소스와 설정은 `workers/api/`(`wrangler.jsonc`, Phase 1)에 있지만 **배포 전**이다. 배포하면 원격에 Rate Limiting 바인딩 2개와 공개 vars가 추가된다([../classtime-backend/references/worker-state.md](../classtime-backend/references/worker-state.md)). CI `worker-api.yml`은 테스트·번들 크기만 보고하고 배포하지 않는다. Supabase 마이그레이션은 `supabase/migrations/`에 원격 34개 원본과 복원 baseline 1개가 있고, 새 DB 재구축은 CI `cloud-database-replay.yml`이 검증한다.
- 웹 계정 페이지 `web/account/`(Phase 2B, 정적)는 **배포 전**이다. 도메인·호스팅이 정해지지 않았고 CI `web-account.yml`은 검사·테스트만 한다. 배포 때 `assets/config.js`에 Supabase 주소·공개 키를 넣고(저장소 값은 비워 둠), 호스팅 보안 헤더와 Supabase Auth Site URL·Redirect URL·메일 템플릿 변경(승인 필요)을 함께 한다([web/account/README.md](../../../web/account/README.md) 3·5장). GitHub Pages(`site/`) 배포 대상이 아니다.
- **[구현]** 백엔드 CLI: `supabase@3.5.0`, `wrangler@4.171.1`, `resend-cli@2.31.0`(개발 의존성, 버전 고정). 로그인 전이며 Docker·WSL2가 없어 로컬 Supabase 스택은 아직 못 띄운다. 사용 기준: [references/backend-cli.md](references/backend-cli.md) `.gitignore`는 `.env*`, `.dev.vars*`, `.wrangler/`, `supabase/.temp/`를 이미 제외한다.
- CI(`.github/workflows/ci.yml`)는 테스트·UI 빌드만 하며 백엔드 배포 단계가 없다.
- **원격 적용 대기(Phase 3, 사용자 승인 필요):** 마이그레이션 4개(`20261208120000`~`20261208120300`), PostgREST 노출 스키마에 `api` 추가(대시보드), Worker secret `SUPABASE_SECRET_KEY` 등록. 적용 순서와 확인 방법은 `docs/backend/DATABASE_MIGRATIONS.md` 5장.

## 관련 시스템

- 데스크톱: `scripts/package-windows.cjs`, `config/electron-builder.cjs`, `config/installer.iss`, `electron/app-update.cjs`, `WINDOWS_BUILD.md`
- 백엔드: Wrangler(Worker·R2), Supabase CLI(마이그레이션), Resend CLI, Cloudflare/Supabase 대시보드 secret
- 점검: `scripts/backend-env.cjs`(`npm.cmd run backend:check`·`backend:status`)

## 작업 절차

1. 사용자가 이 배포를 **명시적으로 요청했는지** 확인한다. 아니면 준비(파일·점검)까지만 하고 멈춘다. 먼저 `npm.cmd run backend:status`로 CLI 버전·로그인·이력 일치를 본다.
2. [references/rollback.md](references/rollback.md)의 공통 점검표를 채운다.
3. 대상별 절차(Supabase / Worker / R2 / 데스크톱)를 따른다.
4. 배포 후 확인: Worker `GET /v1/health`, Supabase는 지문 SQL로 `remote --input` 비교, 앱은 설치·업데이트 확인.
5. `docs/backend/supabase-snapshot.json`, `classtime-architecture/assets/survey.json`과 관련 Skill의 "현재 상태"를 갱신한다.

## 개발 규칙

- 환경 분리: 운영을 만들 때 Worker·버킷·Supabase 프로젝트를 이름으로 구분한다(예: `-dev` / 접미사 없음). wrangler는 `env` 블록으로 나눈다. 개발 데이터와 학생 실데이터를 섞지 않는다.
- 비밀값: Cloudflare secret, Supabase 대시보드, 로컬 `.dev.vars`/`.env`(git 제외). 키 이름만 문서화하고 `.env.example`에는 빈 값만.
- 공개 값(`SUPABASE_URL`, publishable key)만 `vars`/앱 설정에 둔다.
- 배포는 저장소 상태에서만. 대시보드 직접 편집으로 원격과 저장소를 어긋나게 하지 않는다.
- 데스크톱 앱과 API의 버전 호환 기간을 정한다.

## 금지 사항

- 사용자 요청 없는 `wrangler deploy`, `wrangler secret put`, `supabase db push`, R2 변경, Resend 도메인 등록
- Supabase CLI v3 확인 질문을 `--yes`로 건너뛰기, 원격 대상(`--remote`) `db reset`·`migration repair`
- MCP로 원격 DB 마이그레이션 적용(읽기 전용 설정 우회)
- 시크릿 값을 명령 인수·로그·커밋에 남기기(`wrangler secret put`은 표준 입력으로)
- 운영 환경이 없는데 "운영 배포 완료"로 보고
- 실패한 배포를 롤백 계획 없이 반복 재시도

## 검증 절차

- 배포 전: `npm.cmd test`, `node scripts/agent-env.cjs check`, `node scripts/classtime-skills.cjs validate`
- 데스크톱: `WINDOWS_BUILD.md` 6장, `node scripts/verify-package-security.cjs`
- 백엔드: 배포 전 `npm.cmd run backend:status`, 배포 후 health 확인, `wrangler deployments list`, Supabase 지문 비교(`node scripts/classtime-skills.cjs remote --input <파일>`)

## 관련 Skills와 문서

- 공식: `wrangler`, `cf-cli`, `workers-best-practices`, `supabase`
- ClassTime: `classtime-backend`, `classtime-database`, `classtime-storage`, `classtime-security`, `classtime-testing`
- 문서: `WINDOWS_BUILD.md`, `docs/AI_UPDATE_ROADMAP.md`(업데이트), `docs/AGENT_ENVIRONMENT.md`

## 참조 파일

- `references/rollback.md`, `references/backend-cli.md`
- `scripts/package-windows.cjs`, `electron/app-update.cjs`, `.github/workflows/ci.yml`, `.gitignore`
- `docs/backend/DATABASE_MIGRATIONS.md`

## Dev external integration checkpoint (2026-12-10 KST)

User-reported custom domains, SMTP, eight Auth templates and Resend webhook configuration are recorded in [DEV_EXTERNAL_INTEGRATION_RUNBOOK.md](../../../docs/backend/DEV_EXTERNAL_INTEGRATION_RUNBOOK.md). This checkpoint supersedes older domain-not-configured statements; deployment identity, remote DB migration status, signed webhook/outbox and desktop login E2E remain unverified. No remote deployment, mail dispatch or secret changes authorized by this checkpoint.

## 개발 도메인 및 계정 헤더 보존 (복구 작업)

- `workers/api/wrangler.jsonc`에는 `api-dev.class-time.app` custom domain route 및 `workers_dev: true`를 함께 둔다. 기존 dev 연결을 보존하기 위한 선언이며 실제 배포·DNS 변경은 승인 필요.
- Pages 정적 배포 출력에는 `web/account/_headers`를 포함하고 `npm run check --prefix web/account`와 `npm test --prefix web/account`로 미리보기 보안 헤더 및 HTML CSP 일치를 확인한다. 실제 응답은 승인된 배포 후 확인한다. 최신 상태와 순서는 [DEV_EXTERNAL_INTEGRATION_RUNBOOK.md](../../../docs/backend/DEV_EXTERNAL_INTEGRATION_RUNBOOK.md)를 우선한다.

### 비공개 교육용 설치본 후보 (#145)
- #95의 단일 교사 비공개 교육 정책 우선. 일반 패키징은 빈 `DEFAULT_ENDPOINTS`의 오프라인 프로필을 유지한다. 승인된 비공개 후보에만 저장소 밖 JSON을 명시하는 `--private-config <absolute path>`를 사용한다. 정확히 네 공개 설정만 허용하며 secret/service_role/운영자 ID를 넣지 않는다. ASAR에 고정된 프로필을 검증하고 런타임 환경변수 무시, 비공개 후보는 별도 출력과 이름, 공개 업데이트 비활성화. 기존 AppId 및 데이터 경로 유지하므로 테스트 환경에서 업그레이드 검증. 자세한 명령과 승인/검증 조건은 [WINDOWS_BUILD.md](../../../WINDOWS_BUILD.md) 9절. 실제 빌드/서명/배포는 별도 검증·승인 전 완료 처리 금지.

### 통합 후 비공개 교육 전환 게이트 (2026-12-10)
- #188/#189/#190/#191 병합, 최신 main CI 성공. #192 사용자 리뷰 대기. #185 자동 Pages 배포 경계로 보류. 최신 [원격 전환 게이트](../../../docs/backend/PRIVATE_CLASSROOM_REMOTE_READINESS.md) 및 [Windows QA](../../../docs/roadmaps/PRIVATE_CLASSROOM_WINDOWS_QA.md)를 우선한다. Manifest 55개(이전 원격 50, baseline 1, pending 4), 실제 원격 재조회 전 적용 개수 확정 금지. DB/운영자 설정과 Worker 배포는 별도 승인. DEVFLOW_STOP 유지.


### 최종 통합 후 백업/복구 차단 조건 (2026-12-10)
- #192~195 main 병합 및 CI 3종 성공. #185 자동 Pages 배포는 보류. [백업·복구 계획](../../../docs/backend/PRIVATE_CLASSROOM_BACKUP_RECOVERY.md)과 [원격 전환 게이트](../../../docs/backend/PRIVATE_CLASSROOM_REMOTE_READINESS.md)를 우선한다. 무료 플랜 대안은 별도 승인된 암호화 logical export + R2 사본 + 격리 복구 리허설이며, GitHub Actions/artifact/repository에 실제 학생 백업을 올리지 않는다. 원격 DB·R2 내용 추출, 신규 토큰/리소스, 복원, 유지보수, 원격 적용은 각각 승인 필요. 실제 백업 및 복구 증거가 없으면 원격 마이그레이션 중단. DEVFLOW_STOP.

### 다중 교사 F3d Windows 배포 후보

[Windows 후보 보고서](../../../docs/roadmaps/MULTI_TEACHER_F3D_WINDOWS_QA.md)에서 소스 커밋, 역할별 설치 파일의 SHA-256 및 설치 검증 범위를 확인한다. 기존 AppId의 파일 연결과 제거 등록을 보존하려면 실제 설치 테스트에 별도 Windows 계정이나 VM을 사용한다. 패키지 보안 검사와 설치 후 실제 실행을 각각 기록한다. DEVFLOW_STOP 유지.


- F3e `Windows installer review`는 GitHub 호스팅 Windows에서 오프라인 설치본의 빌드·검사·업그레이드·제거를 리허설한다. CI 산출물과 Release 발행을 구분하며 창 핸들과 실제 화면 상호작용의 근거를 구분한다.


- STEP 16 오프라인 증거 점검 후보: scripts/check-step16-evidence.cjs는 정확한 커밋·환경과 필수 증거 항목의 구조·기한을 검토한다. 모든 증거가 완전해도 배포 권한과 canRestore는 false다. 실제 증거 진위·승인·외부 권한 검증을 대체하거나 배포 경로에 연결하지 않는다. #362 CI 5/5 통과, 신규 CI 미확인.


- STEP 16 최종 통합 검토는 #365 이후 기존 이력을 보존하며 정확한 chore/step16-final-integration 브랜치에서 설치 검토를 실행한다. 운영 승인은 분리, DEVFLOW_STOP 유지. 새 통합 CI 미확인.

### 온라인 다중 교사 설치 후보 (2026-12-13)

- 설치본 프로필 `private-multi-teacher-v1`(개발 엔드포인트 또는 CI `.invalid` 고정값만 허용)은 `release/private-windows`에 생성된다. CI `windows-installer-review.yml`이 고정값으로 두 역할을 빌드하고 검사한다. Worker 온라인 진입점 배포 전에는 설치본이 인증 요청을 보내지 않는다. 활성화 순서: `docs/backend/ONLINE_RELEASE_RUNBOOK.md`.


- 온라인 합성 설치 후보는 일회용 Windows에서 실제 설치·ASAR 해시 대조·재시작·기존 합성 프로필 보존·제거를 각각 확인한다. `-OnlineFixture`는 고정 `.invalid` 프로필만 허용한다. 온라인 Worker 설정의 번들 검증은 `--dry-run`만 사용한다. 실제 운영 주소, 계정, 키 및 배포는 별도 승인 대상이다.

- 전체 스택 전환 검토는 기존 33개 SQL과 quota/collector/promotion gate를 일회용 DB의 ROLLBACK 패스에만 조합한다. 기존 COMMIT/E2E 경로는 바꾸지 않는다. 비활성 상태와 ACL, 카탈로그 복귀를 검사한다. 새 정식 migration 파일과 Worker의 승격 gate 연결 및 실제 적용은 별도 검토·승인 대상이다.

- 온라인 후보의 승격 RPC는 매 요청 fail-closed, 기본 BUILD_COMMIT=dev 및 빈 승인 ID는 차단한다. 실제 산출물과 빌드 커밋의 대조, 승인 행, 전용 제한기 등록·부하 검증과 배포는 별도 승인 대상이다. DEVFLOW_STOP 유지.

- populated fixture 전환 리허설은 생성된 review SQL artifact를 사용한다. BEGIN/ROLLBACK 고정, pending 재실행 없음, 기존 원래 열 보존과 미승인 소유자 차단 및 롤백 후 접근 복귀를 검증한다. 실제 마이그레이션 등록 또는 배포 승인으로 간주하지 않는다.

- #371 populated fixture 보존 및 rollback 통과 후, disposable CLI-generated migration ledger 검증을 별도로 수행한다. 합성 파일은 운영 migration이 아니며 repo migrations에 남기지 않는다. 로컬 버전 기록, 기본 비활성, 재실행 방지와 reset 후 기존 연결 검증을 요구한다. 원격 변경·승인 없음.

- online candidate의 일반 source dry-run은 unbound로 유지한다. Worker API CI는 exact checkout HEAD를 일시 삽입한 dry-run 검토 번들과 SHA256SUMS를 남기고 원본을 복원한다. PR merge ref SHA와 head SHA를 혼동하지 않는다. 환경 변수 변경만으로 다른 번들을 활성화할 수 없다. 실제 승인된 배포 절차, 해시 검증 및 권한 통제는 별도 승인 대상. 신규 CI 미확인.

- 오프라인 검토 artifact 검증은 정확한 checkout commit과 독립적으로 확인한 payload SHA-256을 요구한다. SQL은 pinned source의 전체 bytes와 비교한다. bundle stamp와 자체 checksum만으로 승인하지 않는다. 동일 CI 출처/checkout 대조 및 실제 배포 승인 별도. verifier는 파일 실행·네트워크·배포를 수행하지 않는다. 신규 CI 미확인.
