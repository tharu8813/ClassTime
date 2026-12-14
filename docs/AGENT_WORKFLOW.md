# 에이전트 작업 흐름

[AGENTS.md](../AGENTS.md)의 규칙을 실제 작업 순서로 풀어 쓴 문서입니다. 규칙 자체는 `AGENTS.md`에만 있고, 여기에는 절차·명령·점검표만 둡니다.
여러 세션이 동시에 일할 때의 규칙은 [AGENT_COLLABORATION.md](AGENT_COLLABORATION.md), 외부 서비스 권한은 [AGENT_PERMISSIONS.md](AGENT_PERMISSIONS.md)를 봅니다.

## 1. 작업 한 건의 순서

| 단계 | 할 일 | 명령·참고 |
|---|---|---|
| 1. 범위 확인 | 요청한 범위, 대상 환경(로컬/dev/운영), 필요한 권한 단계 | [AGENT_PERMISSIONS.md](AGENT_PERMISSIONS.md) |
| 2. 최신 상태 확인 | 최신 `main`, 기존 변경, 열린 PR·브랜치, 다른 세션 작업 | [AGENT_COLLABORATION.md](AGENT_COLLABORATION.md) 2장 |
| 3. 작업 공간 | 로컬: 기존 main / 원격: 별도 브랜치 / 승인된 격리 작업만 worktree | 3장 |
| 4. Skill 선택 | `AGENTS.md` 2장 표에서 필요한 Skill만 읽기 | `.agents/skills/<이름>/SKILL.md` |
| 5. 구현 | 기존 기능 재사용, 범위 밖 변경 금지 | `AGENTS.md` 4~6장 |
| 6. 검증 | 변경 범위 테스트 → 전체 테스트 → 에이전트 환경 검사 | 7장 |
| 7. 동기화 | 문서·Skills 갱신 대상 확인 | 6장 |
| 8. 보고 | 완료 보고, 사용자 검토 대기 | `AGENTS.md` 10장 |
| 9. 작업 저장·통합 | 로컬 검증된 변경은 main 로컬 커밋; 푸시·원격 PR·병합은 승인 범위에서만 | 4~5장 |

## 2. 작업 시작 전 점검

```powershell
git fetch origin
```

```powershell
git status --short --branch
git branch --show-current
git worktree list
```

```powershell
git log --oneline -5 origin/main
```

```powershell
gh pr list --state open
```

- `git status`에 내가 만들지 않은 변경이 있으면 다른 세션·사용자의 작업으로 보고 보존합니다. 사용자와 범위를 조율하고 중복 수정·자동 worktree 생성을 하지 않습니다. 원격과 차이가 있으면 먼저 비교합니다. 깨끗하고 fast-forward 가능한 경우에만 `git merge --ff-only origin/main`을 사용하며, 분기된 이력·미커밋 작업이 있으면 임의로 병합·초기화하지 않습니다.
- 같은 기능을 다루는 열린 PR·브랜치가 있으면 중복 개발하지 말고 사용자에게 알립니다.
- 원격 백엔드 작업이면 Skill의 조사 기록과 실제 상태를 비교합니다(`node scripts/classtime-skills.cjs drift`, Supabase는 `remote --input`).

## 3. 브랜치와 worktree

### 로컬 순차 개발 (기본)

- 기존 `ClassTime-main` 체크아웃의 `main`에서 한 에이전트씩 작업합니다. 사용자와 UI를 확인하면서 같은 폴더에서 수정·빌드·테스트를 반복합니다([DEV_ONLINE.md](DEV_ONLINE.md)).
- 일반 로컬 개발에 새 브랜치·worktree·PR은 필요 없습니다. 현재 작업 경로와 브랜치가 다르면 자동 전환하지 말고 기존 변경을 확인해 안전하게 인수합니다.
- 로컬 커밋은 원격 푸시와 별개입니다. 사용자가 지정한 범위의 검증된 변경만 커밋하고 사용자 수정과 미완료 작업을 섞지 않습니다.

### 원격 개발 및 승인된 격리 작업

ChatGPT/GitHub 원격 개발은 최신 main 기반의 별도 브랜치와 PR을 사용합니다. 기존 관련 PR을 먼저 확인하고 재사용합니다. 아래 접두사와 worktree 절차는 이 경우 및 사용자와 합의한 격리 작업에만 적용합니다.

| 접두사 | 용도 | 예 |
|---|---|---|
| `feat/` | 새 기능 | `feat/clio-relation-drawing` |
| `fix/` | 버그 수정 | `fix/student-project-permission-badges` |
| `ui/` | 화면·디자인 | `ui/teacher-rework-20261207` |
| `docs/` | 문서 | `docs/classtime-2-database-baseline` |
| `chore/` | 환경·정리·도구 | `chore/agent-environment` |
| `test/` | 테스트만 | `test/grading-regression` |
| `release/` | 릴리스 | 사용자만 |

- 이름은 영문 소문자 kebab-case, 필요하면 날짜(`YYYYMMDD`)를 붙입니다. 위 예는 실제 병합된 브랜치 이름입니다.
- 실제 병렬 작업·격리 QA·실험이 필요하고 사용자가 분리를 승인한 경우에만 별도 worktree를 만듭니다. 같은 체크아웃에서 동시에 수정하지 않습니다.

```powershell
git worktree add .claude/worktrees/<이름> -b <브랜치> origin/main
```

  `.claude/worktrees/`는 `.git/info/exclude`에 넣어 원래 체크아웃의 `git status`에 나타나지 않게 합니다. 작업이 병합되면 `git worktree remove`로 정리합니다(사용자 확인 후).

## 4. 커밋

- 영어 명령형 한 줄 요약(72자 이내), 마침표 없음. 예: `Prevent overlapping checkout and free benefits before payment fulfillment; add regression test`
- 한 커밋은 한 가지 논리적 변경. 생성물·빌드 산출물(`dist/`, `release/`, `.ui-smoke/`)은 커밋하지 않습니다.
- 에이전트 공동 작성 표시는 각 에이전트의 기본 규칙(예: `Co-Authored-By`)을 따릅니다.
- 검증된 로컬 변경은 사용자 요청 범위에서 main에 로컬 커밋할 수 있습니다(커밋 보류 지시 우선). 원격 푸시는 별도 사용자 승인 필요; main 푸시는 GitHub Pages 등 자동 배포 영향도 확인합니다. `--no-verify`, 서명 우회, `main` 강제 푸시는 하지 않습니다.

## 5. PR

일반 로컬 순차 개발에서는 PR을 만들지 않습니다. 원격 개발이나 사용자가 요청한 특별 검토에서만 아래 절차를 따릅니다.

- 본문은 [`.github/pull_request_template.md`](../.github/pull_request_template.md) 형식(= `AGENTS.md` 10장 완료 보고)을 채웁니다.
- 다른 PR에 의존하면 본문 "의존 PR"에 적고, 의존 PR이 먼저 병합되도록 순서를 사용자에게 알립니다. 스택 PR은 기반 브랜치를 의존 PR 브랜치로 둡니다.
- PR 하나는 한 주제. 마이그레이션·공통 엔진·UI 변경을 한 PR에 섞지 않습니다.
- 병합·종료는 사용자가 직접 하거나 명시적으로 승인한 경우에만 진행합니다. 에이전트는 자동 병합을 켜지 않습니다.

### CI 오류 조사

| 워크플로 | 실행 조건 | 하는 일 |
|---|---|---|
| `ClassTime CI` (`ci.yml`) | PR, `main` 푸시 | `npm ci` → `npm test`(Windows 샤드 포함) → `npm run build:ui` |
| `Runtime contracts` | PR, `main` 푸시 | `tsc -p tsconfig.runtime.json` |
| `Cloud database replay` | `supabase/**` 변경 PR, 수동 | 마이그레이션 아카이브 검증, 격리 Supabase에서 replay·회귀 SQL |
| `Phase 5 DB integration` | 해당 경로 변경 PR, 수동 | MySQL·LocalDB 실제 DB 채점 |
| `Shared design smoke` | UI 경로 변경 PR, 수동 | Electron 디자인 시스템 GUI 검사 |
| `ClassTime Pages` | `site/` 변경 `main` 푸시 | GitHub Pages 배포(사용자 영역) |

1. PR이 있으면 `gh pr checks <번호>`, main 푸시 후에는 `gh run list --branch main`으로 실패한 작업을 찾고 `gh run view <run-id> --log-failed`로 로그를 읽습니다.
2. 로컬에서 같은 테스트를 재현합니다(`node --test tests/<파일>.test.cjs`, Windows 샤드는 `$env:CLASSTIME_TEST_SHARD='1/3'; npm.cmd test`).
3. 원인을 고칩니다. 테스트를 지우거나 시간 제한을 늘려서 숨기지 않습니다. 불안정(flaky) 테스트로 보이면 근거(재실행 결과)를 PR에 적습니다.
4. 워크플로 파일은 고장 원인이 워크플로 자체일 때만 고치고 이유를 적습니다.

### 코드 리뷰 대응

- 리뷰 코멘트마다 고쳤는지·왜 그대로 두는지 답합니다. 범위 밖 제안은 후속 이슈로 남깁니다.
- 리뷰 반영은 새 커밋으로 추가합니다(이미 리뷰된 커밋을 강제 푸시로 바꾸지 않음, 사용자가 원하면 예외).

### 병합 충돌

- `git fetch origin` 후 `git merge origin/main`(또는 사용자가 원하면 rebase)으로 해결합니다.
- 충돌한 다른 쪽 변경은 의도를 확인하고 **둘 다 살리는** 방향으로 합칩니다. 상대 변경을 통째로 버리는 `--ours`/`--theirs`는 쓰지 않습니다.
- 마이그레이션 버전 충돌은 [AGENT_COLLABORATION.md](AGENT_COLLABORATION.md) 5장을 따릅니다.
- 해결 후 전체 테스트를 다시 실행합니다.

## 6. 문서·Skills 동기화

변경 파일에 따라 검토할 Skills·문서는 [`.agents/sync-rules.json`](../.agents/sync-rules.json)이 기준입니다.

```powershell
node scripts/classtime-skills.cjs sync
```

- 기준 브랜치(`origin/main`)와 비교해 바뀐 파일(커밋·작업 트리·새 파일)을 규칙에 맞추고, 규칙이 걸렸는데 검토 대상이 하나도 바뀌지 않았으면 경고합니다. `--base <ref>`, `--files a,b`로 바꿀 수 있습니다.
- 경고는 "검토하라"는 뜻입니다. 문서를 바꿀 필요가 없다고 판단했으면 로컬 완료 보고 또는 PR의 "문서·Skills 동기화"에 이유를 적습니다. 로컬 main 커밋 뒤에는 작업 시작 기준 SHA를 `--base`에 지정하거나 변경 파일을 `--files`로 지정해 누락되지 않게 확인합니다.

| 규칙 id | 변경 | 검토 대상 |
|---|---|---|
| `database-schema` | 스키마·마이그레이션, 로컬 SQLite | `classtime-database`, `docs/backend/`, `docs/cloud-database/`, `survey.json` |
| `api` | Worker API | `classtime-backend`, `BACKEND_API_GUIDE.md` |
| `external-service` | 새 외부 서비스, MCP·Skills 구성 | `AGENT_ENVIRONMENT.md`, `AGENT_PERMISSIONS.md`, `classtime-architecture` |
| `env-bindings` | 환경 변수·Binding | `classtime-backend`, `classtime-deployment` |
| `permissions` | 사용자 권한·역할 | `classtime-security`, `classtime-auth`, `ACCESS_MATRIX.md` |
| `billing` | 구독·요금제 | `classtime-license`, `BILLING_POLICY.md` |
| `file-format` | 파일 형식 | `FILE_FORMAT.md`, `classtime-workspace` |
| `grading-engine` | 채점 엔진 | `classtime-grading`, `SHARED_ENGINE.md`, `RUNTIME_DESIGN.md` |
| `security-policy` | 보안 정책 | `classtime-security`, `AGENT_PERMISSIONS.md` |
| `deployment` | 배포 방식 | `classtime-deployment`, `WINDOWS_BUILD.md`, `classtime-testing` |

원격 Supabase 구조가 바뀐 경우(다른 세션의 마이그레이션 적용 등)는 파일 변경으로 잡히지 않으므로 [CLASSTIME_SKILLS.md](CLASSTIME_SKILLS.md) 6장의 재검증 절차를 따릅니다.

## 7. 검증 단계

| 변경 | 최소 검증 |
|---|---|
| 모든 변경 | 변경 범위 테스트 + `npm.cmd test` |
| 렌더러·CSS | `npm.cmd run build:ui`, UI 테스트·스크린샷 |
| 공통 엔진 | Student·Editor 양쪽 호출 경로 테스트([AGENT_COLLABORATION.md](AGENT_COLLABORATION.md) 4장) |
| Supabase 마이그레이션 | `node supabase/verify-migration-archive.cjs`, 로컬 replay(가능하면), CI `Cloud database replay` |
| Skills·에이전트 문서·MCP | `npm.cmd run agent:check` (`guides`·`sync` 포함) |
| 패키징 | `npm.cmd run dist:<role>` 후 `scripts/verify-package-security.cjs` (사용자 요청 시) |

로컬 main 커밋 전: 변경 범위·필요한 테스트·동기화 검증 및 완료 보고. 원격 푸시 전: 변경 범위와 자동 배포 영향 확인 및 사용자 승인. 원격 PR 병합 전: 필수 CI 통과, 충돌 없음, 동기화 경고 처리, 완료 보고 작성, 사용자 리뷰 및 승인. PR 없이 로컬에서 수행한 검증을 CI 통과로 보고하지 않습니다.

## 8. 불필요한 파일 정리

- 임시 파일은 저장소 밖(운영체제 임시 폴더, 에이전트 scratchpad)에 만듭니다. 저장소 안에 만들었다면 커밋 전에 지웁니다.
- `.gitignore`에 있는 생성물(`.runtime-test/`, `.ui-smoke/`, `dist/`, `release/`, `*.log`)을 커밋하지 않습니다.
- 디버그 출력, 주석 처리한 코드, 쓰지 않는 헬퍼를 남기지 않습니다.
- 끝난 작업 기록 문서는 지우지 않고 `docs/archive/<날짜>/`로 옮깁니다([docs/README.md](README.md)). 다른 세션이 쓰는 파일은 정리 대상에서 뺍니다.
