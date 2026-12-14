# 여러 에이전트 동시 작업

ClassTime의 기본은 한 에이전트씩 기존 로컬 `ClassTime-main`의 `main`에서 순차 개발하는 방식입니다. 이 문서는 예외적으로 승인된 병렬·격리 작업 및 원격 PR 작업에서 서로의 변경을 덮어쓰거나 중복 개발하지 않기 위한 절차입니다.
공통 규칙은 [AGENTS.md](../AGENTS.md), 작업 순서는 [AGENT_WORKFLOW.md](AGENT_WORKFLOW.md)에 있습니다.

## 1. 담당 범위

- 세션 하나는 **작업 하나**를 맡습니다. 시작할 때 담당 범위(기능, 디렉터리, 원격 환경)를 한 줄로 정하고, 끝날 때 보고에 적습니다.
- 담당 범위 밖의 파일을 고쳐야 하면 멈추고 사용자에게 알립니다. 다른 세션 담당이면 그 세션에 맡깁니다.
- 영역별 기본 담당 단위(동시에 두 세션이 같은 행을 맡지 않음):

| 영역 | 주요 경로 | 동시 수정 위험 |
|---|---|---|
| 공통 엔진 | `core/runtime/`, `core/learning.cjs`, `core/gradebook.cjs`, `core/atomic-file.cjs` | 높음 — Student·Editor 모두 영향 |
| 학생 UI | `src/student*`, `src/shared/` 일부 | 중간 |
| 교사 UI | `src/teacher*` | 중간 |
| 디자인 시스템 | `src/styles/`, `src/workspace.css` | 높음 — import 순서 의존 |
| Electron·IPC | `electron/` | 높음 — 역할 경계 |
| Supabase 스키마 | `supabase/migrations/`, `docs/backend/`, `docs/cloud-database/` | 높음 — 버전 순서 |
| Worker·R2·메일 | (Worker 소스 생기면 그 폴더), `classtime-backend`/`storage`/`email` Skill | 중간 |
| 에이전트 환경 | `AGENTS.md`, `CLAUDE.md`, `.agents/`, `scripts/agent-env.cjs`, `scripts/classtime-skills.cjs`, `docs/AGENT_*.md` | 중간 |
| 패키징·CI | `scripts/package-windows.cjs`, `config/`, `.github/workflows/` | 높음 |

## 2. 작업 시작 전

1. `git fetch origin`, `git status --short --branch`, `git branch --show-current`, `git worktree list`로 현재 위치와 다른 세션·로컬 변경·원격 차이를 확인합니다. 일반 로컬 작업은 기존 main에서 이어가고, 원격 브랜치 작업은 최신 `origin/main`을 기준으로 합니다. 안전한 fast-forward만 반영하고 분기된 이력은 사용자와 조율합니다.
2. 내가 만들지 않은 변경은 **사용자 또는 다른 세션 작업**으로 보고 보존합니다. 자동으로 worktree를 만들거나 해당 변경을 커밋·삭제하지 않습니다.
3. 열린 PR·원격 브랜치(`gh pr list`, `git branch -r`)에서 같은 기능·같은 파일을 다루는 작업이 있는지 찾습니다. 있으면 중복 개발하지 말고 사용자에게 알립니다.
4. 이미 구현된 기능인지 코드에서 먼저 찾습니다(`classtime-architecture`의 구현/DB만/미구현 구분 포함).

## 3. 작업 공간 분리

- 한 체크아웃에는 한 수정 세션만. 일반 로컬 개발에서는 새 worktree를 만들지 않고 기존 main에서 순차 작업합니다. 다른 세션과 충돌하면 먼저 작업을 멈추고 사용자와 순서를 조율합니다. 실제 병렬 작업·격리 QA·실험에 필요한 경우에만 사용자와 합의하여 별도 Git worktree를 만듭니다.

```powershell
git worktree add .claude/worktrees/<이름> -b <브랜치> origin/main
```

- `.claude/worktrees/`는 각 PC의 `.git/info/exclude`에 넣습니다(커밋되는 `.gitignore`는 바꾸지 않아도 됨).
- 브랜치를 바꾸기(`git switch`) 전에 그 체크아웃을 다른 세션이 쓰고 있지 않은지 확인합니다. 다른 세션이 쓰는 체크아웃에서는 브랜치를 바꾸지 않습니다.
- **git stash 스택은 모든 worktree가 공유합니다.** 이름 없는 `git stash`/`git stash pop`을 쓰지 않습니다. 잠시 치워야 하면 임시 WIP 커밋을 쓰거나, `git stash push -u -m "<고유 태그>"` 후 SHA로 `git stash apply <sha>` 합니다.
- 금지: 다른 세션의 변경을 `git checkout -- <파일>`, `git restore`, `git reset --hard`, `git clean`으로 지우기, 다른 세션 브랜치에 강제 푸시, 사용자 변경을 임의로 되돌리기.

## 4. 공통 엔진 변경

공통 엔진([SHARED_ENGINE.md](SHARED_ENGINE.md))을 바꿀 때:

1. 호출하는 곳을 모두 찾습니다(`grep -rn "require('.*problem-execution" core electron src` 등). Student·교사 작성·학생 미리보기·공식 재채점 경로를 확인합니다.
2. 영향 범위를 로컬 완료 보고 또는 원격 PR 본문 "영향 범위"에 적습니다.
3. 두 역할의 회귀 테스트를 모두 실행합니다(`classtime-testing`의 테스트 지도).
4. 역할 경계(IPC, 교사 전용 데이터)를 넓히지 않았는지 `classtime-security` 기준으로 확인합니다.
5. 같은 시간에 다른 세션이 공통 엔진을 고치고 있으면 한쪽이 병합된 뒤 시작합니다.

## 5. 데이터베이스 마이그레이션 충돌 방지

- Supabase 마이그레이션은 **한 번에 한 세션만** 작성합니다. 작업 시작 보고에 표시하고, 원격 PR이면 제목에 `[migration]`을 붙입니다.
- 버전은 `supabase migration new <이름>`(UTC 타임스탬프)으로 만듭니다. 손으로 번호를 고르지 않습니다.
- 시작 전과 로컬 커밋·원격 PR 검토 직전에 저장소(`supabase/migrations/`)와 원격(`list_migrations`, 읽기 전용 MCP)의 마지막 버전을 확인합니다. 내 버전이 `main`이나 원격의 마지막 버전보다 앞서면 새 타임스탬프로 파일 이름을 바꿉니다(아직 적용 전인 내 파일만).
- 이미 적용된 마이그레이션 파일은 고치지 않습니다. 수정은 새 보정 마이그레이션으로 합니다. 원격 마이그레이션 이력을 임의로 고치지 않습니다([supabase/README.md](../supabase/README.md)).
- 마이그레이션을 추가·변경하면 `docs/backend/`, `docs/cloud-database/`, `classtime-database` Skill, `survey.json`을 같은 변경에서 갱신하거나, 원격 적용 전이라 갱신을 미루는 이유를 적습니다(`node scripts/classtime-skills.cjs sync`).
- 로컬 SQLite(`.classworkspace`)의 `user_version`도 같은 원칙입니다. 두 세션이 같은 다음 버전을 쓰지 않도록 시작할 때 알립니다.

## 6. 계약(API·DB·파일 형식) 변경

- Worker API 경로·요청·응답·오류 형식, DB 표·열·RPC, 파일 형식은 **다른 세션이 기대는 계약**입니다.
- 바꾸면 같은 변경에서 관련 문서(`BACKEND_API_GUIDE.md`, `docs/backend/`, `FILE_FORMAT.md`)와 Skill을 갱신하고, 호환되지 않는 변경은 완료 보고에 명시합니다. 원격 PR이면 제목에 `[breaking]`을 붙입니다.
- 다른 PR이 그 계약을 쓰고 있으면 "의존 PR"에 서로 적습니다.

## 7. PR 간 의존성

- 일반 로컬 작업에는 PR 스택을 만들지 않습니다. 이미 진행 중인 원격 PR 의존성이 있을 때만 사용자와 범위·통합 순서를 확인한 뒤 해당 브랜치 기반의 스택 PR을 사용하고, 본문 "의존 PR"에 링크합니다.
- 병합 순서를 PR 본문과 완료 보고에 적습니다. 기반 PR이 바뀌면 의존 PR을 다시 맞춥니다.
- 의존 PR이 병합되기 전에는 `main` 대상 PR을 병합 가능 상태라고 보고하지 않습니다.

## 8. 인수인계 템플릿

작업을 끝내지 못하고 다른 세션(다른 에이전트 포함)에 넘길 때 로컬은 채팅 완료 보고에, 원격 PR이 이미 있다면 PR 본문이나 코멘트에 남깁니다. 인수인계만을 위해 새 브랜치·worktree·PR·기록 파일을 만들지 않습니다. 새 로컬 세션은 아래 실제 경로·브랜치·미커밋 상태를 확인하고 같은 main에서 이어갑니다. 로컬에만 있는 변경을 원격에서 접근할 수 있다고 주장하지 않습니다.

```markdown
## 인수인계
- 작업: <한 줄 목표>
- 작업 방식: <로컬 순차 개발 / 원격 PR / 승인된 격리 작업>
- 실제 작업 경로 / 브랜치: <경로와 브랜치; 로컬 기본 ClassTime-main / main>
- 시작 기준 / 현재 HEAD / origin/main: <각 커밋 및 ahead/behind>
- 미커밋·미푸시 상태: <변경 파일과 보존 위치, 원격 PR이 있으면 번호>
- 담당 범위: <디렉터리·기능·원격 환경>
- 완료: <끝낸 것>
- 남은 일: <순서대로>
- 검증 상태: <실행한 명령과 결과 / 아직 실행하지 않은 것>
- 원격 상태: <조회·변경한 서비스와 환경. 없으면 "없음">
- 주의: <건드리면 안 되는 파일, 다른 세션 작업, 결정이 필요한 사항>
- 읽을 Skill: <classtime-… 등>
```

## 9. 변경 기록

- 변경 기록은 **커밋 메시지와 완료 보고**가 기준입니다. 원격 PR이 있는 경우 본문도 같은 기록으로 사용합니다(`.github/pull_request_template.md`).
- 큰 작업의 진행 기록이 필요하면 `docs/` 아래 문서로 만들고, 병합 후 `docs/archive/<날짜>/`로 옮깁니다([docs/README.md](README.md)).
