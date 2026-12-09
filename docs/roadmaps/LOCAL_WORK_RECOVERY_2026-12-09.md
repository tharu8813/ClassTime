# ClassTime 로컬 작업 환경 전수 조사 및 복구 기록 (2026-12-09)

> 조사일: 2026-12-09 · 기준 원격: `origin/main` (`2d3286a`, PR #146)  
> 목적: Claude Code 사용량 제한·세션 중단으로 분산되어 있던 로컬 Git 브랜치, worktree, 미커밋 파일, Claude 대화 기록을 전수 조사하고 GitHub 기준 보존 여부를 검증한 기록이다.

---

## 1. 전체 로컬 Git 환경 조사 요약

| 항목 | 조사 결과 |
|---|---|
| **루트 작업 디렉터리** | 브랜치 `main`, HEAD `7767a54` (`origin/main` 대비 **37커밋 뒤처짐**), 미커밋 변경 29개(수정 15 + 미추적 파일·폴더 14, git status 항목 22건) |
| **로컬 Git 브랜치 (22개)** | `fix/java-home-javapath-shim` (`133fce4`, `origin/main` 대비 +1 커밋)을 제외한 **나머지 21개 브랜치는 모두 `origin/main`의 조상(0커밋 앞섬)**으로 이미 병합 완료 |
| **원격 Git 브랜치 (2개)** | `origin/main` (`2d3286a`), `origin/fix/java-home-javapath-shim` (`133fce4`) |
| **Git worktree (21개)** | 루트 `main` + `.claude/worktrees/` 하위 20개 worktree 등록됨. 그중 미커밋 변경이 있는 곳은 `root-main`, `phase6a`, `phase6b`, `phase6c`, `phase6d` 5곳뿐 |
| **잔여 비-worktree 폴더 (2개)** | `.claude/worktrees/agent-workflow`(빈 폴더), `.claude/worktrees/phase1`(빈 `workers/api/` 폴더만 존재 — 코드·설정 없음) |
| **Git stash** | 없음 (`0`건) |
| **Detached HEAD** | `.claude/worktrees/phase3` (`1639154`, clean, `origin/main`에 이미 병합된 조상 커밋) |
| **중단된 merge / rebase / cherry-pick** | 없음 (`MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD` 등 전무) |
| **reflog 미보존 커밋** | 루트 `reflog` 최근 항목(`a5a5fb1`, `11171a8`, `2556e6f`, `a6e6de9`, `9eff9f8` 등) 모두 후속 PR로 `origin/main`에 반영 완료 |

---

## 2. 미커밋/미병합 worktree별 원격 비교 및 분류

모든 dirty worktree의 변경 파일을 `origin/main` (`2d3286a`) 및 관련 병합 커밋과 **바이트 단위 및 CRLF 정규화 후 줄 단위 diff**로 비교한 결과는 다음과 같다.

| worktree | 브랜치 / HEAD | 전체 항목 | 완전 동일 | CRLF 줄바꿈 차이만 | 내용 차이 | 분류 및 판단 |
|---|---|---|---|---|---|---|
| **루트 `main`** | `main` (`7767a54`) | 29 | 8 | 9 | 12 | **다른 구현으로 대체됨 / 이미 반영됨**: Phase 4B(PR #117, `eb118d9`) 작업 당시 파일이 루트에 남은 것. 27/29개 파일이 `eb118d9`와 완전 동일하며, 나머지 2개(`.agents/skills/classtime-architecture/assets/survey.json`, `classtime-storage/SKILL.md`)도 Phase 4D~6E에서 갱신된 과거 스냅샷이다. 미보존 유효 변경 **0건**. |
| **`phase6a`** | `feat/phase-6a-learning-backend` (`0e0b051`) | 35 | 17 | 10 | 8 | **다른 구현으로 대체됨**: Phase 6E(PR #137) 통합 전 6A 단독 초안. 8개 차이 파일(`API_CONTRACT.md`, `openapi.yaml`, `errors.ts`, `learning.ts`, `submissions.ts` 등)은 모두 Phase 6E에서 계약 정렬 및 버그 수정(정렬·커서·오류 매핑)으로 보완되어 `origin/main`에 반영됨. 미보존 유효 변경 **0건**. |
| **`phase6b`** | `feat/phase-6b-student-learning-ui` (`0e0b051`) | 17 | 8 | 2 | 7 | **다른 구현으로 대체됨**: Phase 6E(PR #137) 통합 전 6B 단독 초안. 7개 차이 파일(`electron/cloud/learning/*`, `ipc-security.cjs`, `main.cjs`, `preload.cjs`, fake server)은 모두 Phase 6E에서 UUID 매핑·저장소 목적·계약 정렬이 반영되어 `origin/main`에 병합됨. 미보존 유효 변경 **0건**. |
| **`phase6c`** | `feat/phase-6c-editor-grading-ui` (`0e0b051`) | 14 | 6 | 1 | 7 | **다른 구현으로 대체됨**: Phase 6E(PR #137) 통합 전 6C 단독 초안. 7개 차이 파일(`electron/cloud/grading/*`, `ipc-security.cjs`, `main.cjs`, `preload.cjs`, test/fake server)은 모두 Phase 6E에서 정렬·지각·피드백 배지·계약 정렬이 반영되어 `origin/main`에 병합됨. 미보존 유효 변경 **0건**. |
| **`phase6d`** | `test/phase-6d-integrity-security` (`0e0b051`) | 4 (staged) | 4 | 0 | 0 | **이미 동일하게 원격에 반영됨**: 4개 테스트 파일 모두 `origin/main`과 100% 바이트 동일. |
| **`java-shim`** | `fix/java-home-javapath-shim` (`133fce4`) | clean (1 commit ahead) | – | – | – | **아직 원격 `main`에 반영되지 않은 유효한 변경(미완성)**: 이미 `origin/fix/java-home-javapath-shim`에 푸시되어 있으며, Draft PR [#147](https://github.com/tharu8813/ClassTime/pull/147)로 연결했다. |

### 백업 브랜치 생성 판단

- 위 비교 결과 **원격에 없는 미보존 유효 변경은 `0`건**이고, 유일한 미병합 작업인 `fix/java-home-javapath-shim`은 이미 원격 브랜치가 존재한다.
- 따라서 불필요한 `backup/*` 브랜치를 생성하지 않고(실제 미보존 변경이 있는 경우에만 생성 원칙 준수), 본 문서에 파일 단위 검증 결과를 영구 기록한다.

---

## 3. Claude Code 대화 로그 진행 및 중단 지점 분석

로컬 Claude Code 프로젝트 로그를 직접 확인한 결과(2026-12-08 ~ 2026-12-09), 주요 세션의 진행 상태와 중단 지점은 다음과 같다.

| 세션 ID (축약) | 대상 브랜치 / 폴더 | 마지막 활동 시각 (UTC) | 진행 내용 및 정확한 중단 지점 |
|---|---|---|---|
| `da9bed55` | `test/phase-6d-integrity-security` | 2026-12-08 21:37Z | Phase 6D 무결성·보안 회귀 테스트 4개 작성 완료 후 보고(커밋 전 종료) → Phase 6E(`641a47a4`)가 흡수·병합함. |
| `ba352852` | `feat/phase-6c-editor-grading-ui` | 2026-12-08 21:39Z | Phase 6C 구현 및 grading 테스트 18개 통과 보고(커밋 전 종료) → Phase 6E(`641a47a4`)가 흡수·병합함. |
| `641a47a4` | `feat/phase-6e-integration-e2e` | 2026-12-09 05:48Z | Phase 6A~6D 미커밋 작업을 모두 통합하고 8개 오류 수정, 원격 `dev` 배포 및 E2E 18/18 통과 후 PR #137 병합(`5f9b06d`), 이슈 `#104`·`#131`~`#135` 종료 완료. 이후 `java-shim` 하위 세션 상태만 보고하고 종료됨. |
| `dbfd93fc` | `fix/java-home-javapath-shim` | 2026-12-09 05:48Z | `core/runtime/java-home.cjs` 및 테스트 구현 후 번들 JDK 없이 `npm test` 통과(1171/0/17)까지 확인했으나 **커밋·푸시·PR 생성 단계에서 권한 승인 대기로 중단**. 이후 `133fce4` 커밋·푸시는 되었으나 PR은 생성되지 않은 상태였으며, 이번 작업에서 Draft PR [#147](https://github.com/tharu8813/ClassTime/pull/147)을 생성함. |
| `4e0dce49` | 별도 폴더(`ClassTime-2-0-1`) | 2026-12-09 06:30Z | ClassTime v2.0.1 오프라인 Java Swing 워크스페이스 생성 및 문제 검증(`L09-C2`~`L10-C2` 모니터 이벤트 수신 중) 도중 **Claude Code 주간 사용량 제한 도달**(`You've hit your weekly limit · resets Dec 14, 1am (Asia/Seoul)`)로 중단됨. (ClassTime 2.0 저장소 코드 작업이 아닌 별도 오프라인 수업 워크스페이스 제작 세션) |

---

## 4. 원격 백업에서 의도적으로 제외한 파일 및 복구 방법

다음 항목은 보안·용량·저장소 정책상 GitHub에 업로드하지 않았으며 로컬에 그대로 보존되어 있다.

| 제외 항목 | 사유 | 로컬 복구 / 재현 방법 |
|---|---|---|
| `.runtime-test/` (임시 테스트용 JDK 복사본) | 런타임 테스트 캐시 및 대용량 바이너리(`.gitignore` 대상) | `npm.cmd test` 실행 시 자동 생성 또는 `scripts/ensure-sandbox.cjs`로 재생성 |
| `node_modules/`, `vendor/` 런타임 바이너리 | 패키지 의존성 및 대용량 바이너리 | `npm ci` 및 패키징 문서(`WINDOWS_BUILD.md`) 절차로 재구성 |
| `.env`, `.dev.vars`, 임시 E2E 테스트 계정 파일(저장소 외부) | Supabase Secret Key, API Token, 테스트 계정 비밀번호 등 민감 정보 포함 | 플랫폼 대시보드(Supabase/Cloudflare/Resend)에서 재발급·로컬 `.dev.vars` 재생성 |
| 로컬 Claude Code 대화 로그 (`~/.claude/projects/*.jsonl`) | 개인 PC 경로, 세션 컨텍스트, 잠재적 민감 정보 포함 | 로컬 PC에 그대로 유지됨(필요 시 본 문서 3장 요약 참조) |

---

## 5. 향후 로컬 환경 정리 체크리스트 (별도 작업 시 진행)

이번 인수인계 작업에서는 안전 원칙에 따라 기존 worktree·브랜치·파일을 **일체 수정·삭제하지 않았다**. 원격 보존 확인이 끝났으므로, 추후 사용자가 원할 때 아래 순서로 로컬을 정리할 수 있다.

1. 루트 `main`의 Phase 4B 잔여 미커밋 변경 정리 여부 확인 후 `origin/main` 최신화(`git pull --ff-only origin main`).
2. 이미 `main`에 병합 완료된 worktree(`phase2a`~`phase6e`, `perf-blob-upload`, `phase5-prep`, `phase6-prep`) 및 잔여 빈 폴더(`agent-workflow`, `phase1`) 정리.
3. `java-shim` worktree(`.claude/worktrees/java-shim`)는 Draft PR [#147](https://github.com/tharu8813/ClassTime/pull/147)이 해결·병합될 때까지 유지.
4. `docs-handoff-20261209` worktree는 문서 PR 병합 후 정리.
