---
name: classtime-testing
description: ClassTime 테스트 작업 안내. 기존 node:test 기반 테스트 156개 파일과 실행 방법(npm test, Windows 직렬·CI 샤드), 단위·통합·UI·DB 채점 테스트 관례, 회귀 검증, 테스트 데이터 관리, Skills·DB 문서 검사(classtime-skills.cjs validate·drift·docs·remote), 그리고 아직 없는 Worker API·Supabase RLS·트리거·이메일 테스트를 만들 때의 규칙을 다룬다. 테스트를 추가·수정·실행하거나 변경을 검증할 때 사용한다. Use for ClassTime tests, regression checks, API tests, database/RLS tests, test data.
metadata:
  owner: classtime
  surveyed: "2026-12-08"
  supabase-migration: "20261209140000"
  status: "desktop tests, DB replay/integration & doc checks implemented; Phase 3.5 remote dev E2E verified; email tests not implemented"
---

# ClassTime 테스트

## 언제 사용하나

- 코드를 바꾼 뒤 무엇을 실행해야 할지 정할 때
- 새 테스트를 추가하거나 실패를 조사할 때
- 백엔드(Worker, Supabase, 이메일) 테스트를 처음 만들 때

## 현재 상태 (2026-12-08 조사)

상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**

- **설계 확정(STEP 10):** Worker는 Vitest(workers pool)·계약 테스트, DB는 CI 일회용 Supabase 스택의 SQL 회귀, 데스크톱 클라우드 모듈은 `node:test` + 가짜 HTTP 서버. 원격 dev DB는 테스트에 쓰지 않는다: [docs/backend/TEST_STRATEGY.md](../../../docs/backend/TEST_STRATEGY.md).
- **[구현]:** `tests/*.test.cjs`, `scripts/run-tests.cjs`(Windows 및 GitHub Actions 직렬, 그 외 로컬 동시 2), CI 5개 워크플로. 지도: [references/test-map.md](references/test-map.md)
- **[구현] Skills·DB 문서 검사:** `tests/classtime-skills.test.cjs`가 Skills 구조, 저장소 drift, `docs/backend` 문서·스냅샷 일관성, 원격 지문 비교 로직을 오프라인으로 검사한다.
- **[구현] DB 재구축 회귀:** `supabase/tests/`의 SQL 4개(`schema_contract.sql`, 결제·기관·학습 권한 회귀)를 CI `cloud-database-replay.yml`이 새 로컬 스택(`supabase@2.79.0`, Docker)에 마이그레이션을 다시 적용한 뒤 실행한다. pgTAP는 쓰지 않는다. 지정 교사 전환(`20261210042218`)과 그보다 뒤인 마이그레이션은 이전 단계 회귀 동안 함께 빼 두었다가 `migration up`으로 함께 적용하고, 이후 단계 회귀(`workspace_storage`, `learning_phase6_security`, `live_learning_monitor`)를 다시 실행한다. 회귀 fixture는 지정 교사 표가 있는 단계에서만 지정 교사를 설정한다 — 보안 조건을 약하게 만들지 않는다.
- **[구현] 백엔드 도구 검사:** `tests/backend-env.test.cjs`가 CLI 버전 고정, 마이그레이션 원본 MD5, 출력 비밀값 가림, 점검 스크립트에 원격 변경 명령이 없음을 오프라인으로 검사한다. 로컬 점검은 `npm.cmd run backend:check`.
- **[구현]** Worker API 테스트(Phase 1): `npm.cmd test --prefix workers/api` = Redocly lint + Vitest `workers`(workerd, `@cloudflare/vitest-plugin`) + `contract`(라우트·`x-status`·Zod ↔ `openapi.yaml`). CI `worker-api.yml`. 데스크톱 `npm test`와 분리.
- **[구현]** 웹 계정 페이지 테스트(Phase 2B): `npm.cmd run check --prefix web/account`(정적 검사: CSP·SRI·접근성 기본·비밀값·console·브라우저 저장소) + `npm.cmd test --prefix web/account`(node:test, Mock Auth로 가입·링크 처리·재설정·삭제 요청, 링크 매개변수 제거, 미리보기 서버). CI `web-account.yml`. 의존성 없음, 데스크톱 `npm test`와 분리.
- **[미구현]:** Supabase RLS·트리거 테스트(Worker 연동), 이메일 테스트.
- **[구현] Worker DB 통합(Phase 3):** `npm run test:integration --prefix workers/api`(Vitest `integration`, `CLASSTIME_INTEGRATION=1`일 때만). CI `worker-db-integration.yml`이 일회용 Supabase CLI 스택에서 실행한다(로컬 Docker 없으면 건너뜀). 단위 테스트는 `test/helpers/fake-db.ts`로 Supabase를 흉내 낸다. SQL 회귀 `supabase/tests/account_access_regression.sql`.

## 관련 시스템

- `scripts/run-tests.cjs`, `package.json` `test`, `.github/workflows/*.yml`, `tsconfig.runtime.json`
- 도우미 `tests/helpers/`, 픽스처 `tests/fixtures/`, 샘플 `samples/`

## 작업 절차

1. 바꾼 모듈의 테스트를 [test-map.md](references/test-map.md)에서 찾아 먼저 실행한다.
   ```powershell
   node --test tests/workspace-store.test.cjs
   ```
2. 버그 수정은 실패하는 테스트를 먼저 추가한다. 공통 엔진 변경은 학생·교사·미리보기 호출 경로 모두.
3. 범위 테스트 통과 후 전체 실행(오래 걸림, 2분 초과 가능):
   ```powershell
   npm.cmd test
   ```
4. UI 모듈 변경은 `npm.cmd run build:ui`도 실행한다.
5. 백엔드 테스트는 test-map의 "백엔드 테스트" 규칙으로 만들고 이 Skill과 test-map을 갱신한다.

## 개발 규칙

- 테스트는 네트워크 없이 돌아야 한다. 외부 API는 주입한 가짜 `fetch`/클라이언트로.
- 원격 Supabase·Worker·R2·Resend를 대상으로 테스트하지 않는다. 로컬 에뮬레이션(`npx.cmd supabase start` — Docker 필요, `npx.cmd wrangler dev` — Docker 불필요)만. 이 PC에는 Docker가 없어 SQL 회귀는 CI에서만 돈다.
- 임시 파일은 OS 임시 폴더에 만들고 `t.after`로 지운다. 저장소 안에 산출물을 남기지 않는다.
- 테스트 데이터는 가상 이름과 생성 UUID. 실제 학생 정보·이메일·키 금지. 키 형태가 필요하면 `'test-token-'.repeat(4)`처럼 명백한 가짜 값.
- 시간·플랫폼 의존 테스트는 조건부 `skip`으로, 실패를 숨기지 않는다.
- 실행·채점 마감 시간을 테스트 편의로 바꾸지 않는다(`scripts/run-tests.cjs` 주석). GitHub Actions에서 테스트 파일을 직렬 실행하여 도구 프로세스 간 자원 경쟁을 줄인다(Windows 샤드는 유지).
- 비동기 동기화 테스트는 고정 sleep 뒤 완료를 가정하지 말고 실제 완료/대기열 이벤트를 구독한 후 제한된 시간 동안 기다린다. 대기 한도는 테스트 자체의 실패 감지용이며 제품 실행 제한과 무관하다. 기존 결과·데이터 보존 검증을 유지한다.
- **Windows 격리 데스크톱(`WinSta0\exebox-*`) 환경 한계**: `AppContainer` 또는 `Low Integrity`로 자식 프로세스를 실행하는 테스트(`tests/offline-workflow.test.cjs`, `tests/windows-sandbox.test.cjs`)는 `desktop: false`일 때 호출자의 Windows 데스크톱을 상속한다. 에이전트 셸이 기본 데스크톱(`WinSta0\Default`)이 아닌 격리 데스크톱(`WinSta0\exebox-*`)에서 실행되면 데스크톱 DACL이 `AppContainer`/`Low Integrity` 토큰의 접근을 차단해 `java.exe`/`javac.exe`(`user32.dll`)가 `3221225794`(`0xC0000142`, `STATUS_DLL_INIT_FAILED`), `.NET Framework` 콘솔 테스트가 `2147943514`(`0x8007045A`)로 즉시 종료되고 `stdout`/`stderr`가 비어 `offline-workflow.test.cjs:58`(`run:diagnose`) 등에서 `items: []`로 실패할 수 있다.
  - 재현·확인: `GetProcessWindowStation()` 및 `GetThreadDesktop(GetCurrentThreadId())`로 현재 데스크톱이 `WinSta0\Default`인지 확인한다.
  - 금지: 이 환경 차이를 피하려고 샌드박스 보안을 약화하거나 테스트를 `skip`·우회하지 않는다. 일반 Windows 데스크톱(`WinSta0\Default`) 또는 GitHub Actions `windows-latest` CI에서 검증한다.

## 금지 사항

- 실패 테스트 삭제·`skip` 처리로 통과시키기
- 테스트에서 실제 메일 발송, 원격 DB 쓰기, R2 객체 생성
- 실제 학생 제출·`.classworkspace`를 픽스처로 커밋
- 테스트 출력에 토큰·키 출력

## 검증 절차

- 변경 범위 테스트 → `npm.cmd test` → (UI) `npm.cmd run build:ui` → (런타임 계약) `npm.cmd exec --yes --package=typescript@5.8.3 -- tsc -p tsconfig.runtime.json`
- Skills·DB 문서 변경: `node --test tests/classtime-skills.test.cjs`, `node scripts/classtime-skills.cjs`
- CI 결과 확인은 PR에서.

## 관련 Skills와 문서

- 공식: `workers-development`(로컬 Worker), `supabase`(로컬 개발·pgTAP)
- ClassTime: `classtime-grading`, `classtime-database`, `classtime-backend`, `classtime-security`
- 문서: `docs/VSCODE_DEBUGGING.md`, `WINDOWS_BUILD.md` 6장

## 참조 파일

- `references/test-map.md`
- `scripts/run-tests.cjs`, `.github/workflows/ci.yml`, `tests/helpers/`

- 레거시 `core/multi-runner.cjs` C# 임시 MSBuild 프로젝트는 persistent build servers, Roslyn shared compilation, MSBuild node reuse를 비활성화한다. Windows 30초 timeout 회귀를 줄이되 실제 제한/테스트를 완화하지 않는다. 호출 계약 테스트와 기존 실제 실행·채점 테스트 모두 유지한다.
- F3d Windows 검증에서 실제 Electron 개발 UI와 루프백 합성 API를 함께 쓸 수 있다. [Windows 후보 보고서](../../../docs/roadmaps/MULTI_TEACHER_F3D_WINDOWS_QA.md)의 일회용 Auth·DB·Worker 연결 근거 및 설치 검증과 환경별로 기록한다. 로컬 런타임으로 건너뜀을 재확인할 때 세션 범위의 PATH 및 전용 테스트 환경변수를 사용한다.

- F3f-2a-2b-3i-2: `backup-learning-relations.test.ts` exercises archive round trips and
  rejects damaged envelopes, malformed metadata and unsupported manifests.
  `multi-teacher.integration.test.ts` verifies the archive-to-preflight path with
  disposable DB evidence and a test R2 bucket. Keep archive bytes out of CI artifacts.


- #362~365의 경로별 CI는 각각 5/5, 2/2, 6/6, 5/5 통과했다. 최종 통합 후보의 Windows 설치 검토 및 전체 CI는 새 HEAD 기준으로 재확인한다. 과거 CI를 현재 HEAD의 통과로 간주하지 않는다.
