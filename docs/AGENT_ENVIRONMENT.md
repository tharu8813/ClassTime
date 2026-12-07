# ClassTime 에이전트 개발 환경

여러 코딩 에이전트(Claude Code, Grok, Codex 등)가 같은 Skills, MCP 설정, 규칙을 함께 쓰도록 만든 구성입니다.
대상 서비스는 Supabase, Cloudflare Workers, Cloudflare R2, Resend입니다.

- 마지막 정리: 2026-12-08 (STEP 6: 공통 개발 규칙·권한·동시 작업 문서, `guides`·`sync` 검사 추가)
- 공통 규칙: [AGENTS.md](../AGENTS.md) · 작업 흐름 [AGENT_WORKFLOW.md](AGENT_WORKFLOW.md) · 권한 [AGENT_PERMISSIONS.md](AGENT_PERMISSIONS.md) · 동시 작업 [AGENT_COLLABORATION.md](AGENT_COLLABORATION.md)
- 관리 스크립트: [`scripts/agent-env.cjs`](../scripts/agent-env.cjs), [`scripts/classtime-skills.cjs`](../scripts/classtime-skills.cjs)
- ClassTime 전용 Skills 안내: [CLASSTIME_SKILLS.md](CLASSTIME_SKILLS.md)
- 관리 기준 파일: [`.agents/manifest.json`](../.agents/manifest.json), [`skills-lock.json`](../skills-lock.json), [`.mcp.json`](../.mcp.json)

## 1. 전체 구조

```
ClassTime-main/
├─ AGENTS.md                  공통 규칙 단일 기준 (Codex·Cursor·Grok·Copilot 등이 직접 읽음)
├─ CLAUDE.md                  "@AGENTS.md" + Claude Code 전용 사용법만
├─ GEMINI.md                  "@./AGENTS.md" 불러오기만 (Gemini CLI)
├─ .github/copilot-instructions.md  AGENTS.md를 가리키기만 (GitHub Copilot)
├─ .github/pull_request_template.md 완료 보고 형식 = PR 본문
├─ .mcp.json                  MCP 서버 3개 (OAuth, 비밀값 없음)            ← 커밋
├─ skills-lock.json           Skill별 출처·커밋·해시 (버전 고정)          ← 커밋
├─ .agents/
│  ├─ manifest.json           유지/제거 Skills, 이유, MCP 기대값          ← 커밋
│  ├─ sync-rules.json         변경 경로 → 검토할 Skills·문서 (sync 검사)  ← 커밋
│  └─ skills/<name>/          공식 Skills 14개 + ClassTime 전용 13개(classtime-*) ← 커밋
├─ .claude/skills/<name>  ->  ../../.agents/skills/<name>   (생성물, git 제외)
├─ .grok/skills/<name>    ->  ../../.agents/skills/<name>   (생성물, git 제외)
├─ scripts/agent-env.cjs      점검·링크·설치·업데이트·복구
├─ scripts/classtime-skills.cjs  ClassTime 전용 Skills 규격·드리프트 검사
└─ docs/agent-env/            Codex 설정 예제, 토큰 방식 MCP 예제
```

핵심 원칙

1. **`.agents/skills`만 기준입니다.** 파일은 Git에 그대로 커밋하므로 클론만 해도 Skills가 들어옵니다. 오프라인이어도 되고, 리뷰도 할 수 있습니다.
2. **에이전트별 폴더는 PC마다 새로 만듭니다.** 예전에는 `.claude/skills`, `.grok/skills`가 `C:/Users/<사용자>/Desktop/...` 같은 절대경로 심볼릭 링크였습니다. 다른 PC나 다른 폴더에서는 링크가 깨지고, Windows의 `core.symlinks=false` 상태에서는 텍스트 파일로 체크아웃됩니다. 지금은 Git에서 제외하고 `link` 명령으로 다시 만듭니다.
3. **링크 방식 우선순위:** 상대경로 심볼릭 링크 → (Windows) 디렉터리 정션 → 복사. 상대 링크는 저장소 폴더를 옮겨도 유지됩니다. 정션은 관리자 권한이나 개발자 모드가 필요 없습니다. 복사는 링크를 따라가지 못하는 도구를 위한 최후 수단입니다.

## 2. 지원 에이전트

| 에이전트 | 규칙 파일 | Skills 경로 | MCP 설정 | 상태 |
|---|---|---|---|---|
| Claude Code (CLI·데스크톱) | `CLAUDE.md` → `AGENTS.md` | `.claude/skills` (링크) | `.mcp.json` (프로젝트) | 사용 중, 검증함 |
| Grok Build | `AGENTS.md` | `.grok/skills` (링크) | Grok 자체 설정 | 링크만 구성 |
| Codex | `AGENTS.md` | `.agents/skills` (직접 읽음) | `~/.codex/config.toml` | 호환만 유지, **실행·검증하지 않음** |
| Cursor | `AGENTS.md` | `.agents/skills` (AGENTS.md 선택표의 경로를 직접 읽음) | Cursor MCP 설정 | 규칙 파일만 구성, 실행·검증하지 않음 |
| Gemini CLI | `GEMINI.md` → `AGENTS.md` (`@./AGENTS.md` 불러오기) | `.agents/skills` (직접 읽음) | `~/.gemini/settings.json` | 규칙 파일만 구성, 실행·검증하지 않음 |
| GitHub Copilot | `.github/copilot-instructions.md` → `AGENTS.md` | `.agents/skills` (직접 읽음) | 저장소·IDE 설정 | 규칙 파일만 구성, 실행·검증하지 않음 |
| 그 밖의 에이전트 | `AGENTS.md` | `.agents/skills` 또는 `manifest.json`에 경로 추가 | 각 도구 설정 | 필요할 때 추가 |

에이전트별 파일에는 규칙을 쓰지 않습니다. `node scripts/classtime-skills.cjs guides`가 진입 파일이 `AGENTS.md`를 불러오는지, `CLAUDE.md`가 공통 규칙을 중복하지 않는지 검사합니다.

새 에이전트를 추가하려면 `.agents/manifest.json`의 `agentSkillDirs`에 `"이름": "경로"`를 넣고, `.gitignore`에 그 경로를 추가한 뒤 `link`를 실행하면 됩니다.

## 3. 공식 Skills

### 3.1 유지한 Skills (14)

| Skill | 출처 | ClassTime에서 쓰는 곳 |
|---|---|---|
| supabase | supabase/agent-skills | DB, Auth, RLS, Storage, Edge Functions, CLI/MCP |
| supabase-postgres-best-practices | supabase/agent-skills | 스키마, 마이그레이션, RLS, 인덱스 |
| cloudflare | cloudflare/skills | 제품 선택, Cloudflare 오류 진단 |
| wrangler | cloudflare/skills | Workers 개발·시크릿·R2 버킷·배포 명령 |
| cf-cli | cloudflare/skills | wrangler 설정이 없을 때의 API·R2 명령 |
| workers-best-practices | cloudflare/skills | ClassTime API Worker 운영 규칙 |
| workers-development | cloudflare/skills | 로컬 실행, R2 바인딩 디버깅 |
| workers-profiling | cloudflare/skills | 배포된 Worker의 CPU·메모리 분석 |
| cloudflare-app-bootstrap | cloudflare/skills | 바인딩·시크릿·초기 데이터 연결 |
| durable-objects | cloudflare/skills | 수업 단위 상태·동시성 제어가 필요할 때 |
| resend | resend/resend-skills | 인증·알림 메일 API |
| resend-cli | resend/resend-skills | 스크립트·CI용 resend CLI |
| email-best-practices | resend/resend-skills | SPF/DKIM/DMARC, 전달률, 규정 준수 |
| react-email | resend/resend-skills | 메일 HTML 템플릿 |

버전은 `skills-lock.json`에 Skill별 커밋 SHA와 해시로 고정되어 있습니다. 현재 고정값은 `cloudflare/skills@47dfc2c`, `resend/resend-skills@7135798`, `supabase/agent-skills@c9be0e9`이고, 설치 도구는 `skills@1.10.1`로 고정했습니다(`manifest.json`의 `skillsCli`).

### 3.2 제거한 Skills (17)

| Skill | 제거 이유 |
|---|---|
| turnstile-spin | 보호할 공개 웹 폼이 없습니다(데스크톱 앱). 보안 경고가 있습니다(4장). 필요하면 Cloudflare MCP의 `cloudflare:turnstile-spin`으로 바로 쓸 수 있습니다 |
| agent-email-inbox | 에이전트가 수신 메일을 처리하는 기능이 없습니다. 그런 기능을 만들기 전에 다시 설치하세요 |
| cloudflare-email-service | 메일 역할이 Resend와 겹칩니다 |
| web-perf | 웹사이트용 Lighthouse 분석입니다. UI는 오프라인 Electron 앱입니다 |
| agents-sdk | Cloudflare Agents SDK를 쓰지 않습니다. 클리오 AI는 앱에서 각 사업자 API를 직접 부릅니다 |
| artifacts, basin, flagship, k2 | Git 저장소, 분석 파이프라인, 기능 플래그, 로그 스트림을 쓰지 않습니다 |
| cloudflare-one, cloudflare-one-migrations, gateway-workers | Zero Trust/SASE는 범위 밖입니다 |
| frameworks-on-cloudflare, nextjs-on-cloudflare | Workers에 올리는 웹 프레임워크가 없습니다 |
| sandbox-stable, sandbox-next, sandbox-migrate-to-next | 학생 코드는 로컬 AppContainer 샌드박스에서 실행합니다 |

모든 이유는 `.agents/manifest.json`의 `removed`에도 적혀 있습니다. 다시 필요하면 다음 순서로 추가합니다.

```powershell
npx.cmd --yes skills@1.10.1 add cloudflare/skills --skill web-perf -y
```

그다음 `manifest.json`에서 해당 항목을 `removed`에서 `skills`로 옮기고 `npm.cmd run agent:link`를 실행합니다.

### 3.3 중복 현황

- 사용자 전역 Skills 폴더(`~/.claude/skills`, `~/.agents/skills`)에는 위 14개와 이름이 같은 Skill이 없습니다. `check` 명령이 매번 확인하며, 전역 환경은 읽기만 하고 바꾸지 않습니다.
- Claude Code에서는 Cloudflare·Resend MCP 서버가 같은 Skills를 `cloudflare:*`, `resend:*` 이름으로 따로 제공합니다. 프로젝트 사본은 MCP 연결이 없는 에이전트와 오프라인 환경을 위한 공통 기준이라 그대로 둡니다. 두 쪽 내용이 같은 출처라서 충돌하지 않습니다.

### 3.4 ClassTime 전용 Skills (13, STEP 5)

`classtime-architecture`, `classtime-database`, `classtime-backend`, `classtime-auth`, `classtime-license`, `classtime-education`, `classtime-workspace`, `classtime-grading`, `classtime-storage`, `classtime-email`, `classtime-security`, `classtime-deployment`, `classtime-testing`.

- 같은 `.agents/skills`에 있고 같은 `link` 명령으로 에이전트 폴더에 연결됩니다.
- `manifest.json`에서 출처가 `local`이며 `skills-lock.json`에는 넣지 않습니다. `update`(공식 CLI)는 lock에 있는 Skill만 갱신하므로 이 Skills를 건드리지 않습니다.
- 공식 Skills와 달리 직접 수정합니다. 수정 후 `npm.cmd run agent:skills`로 검사합니다.
- 역할, 사용 조건, 조사 결과, 유지보수 방법: [CLASSTIME_SKILLS.md](CLASSTIME_SKILLS.md)

## 4. 보안 검토

skills.sh 감사(2026-10~11 기준)와 Skill 파일을 직접 읽은 결과입니다.

### turnstile-spin (설치 시 Critical 표시) → 제거

| 감사 | 결과 | 지적 내용 |
|---|---|---|
| Gen Agent Trust Hub | Pass | 명령 실행, 외부 다운로드, 간접 프롬프트 주입 표면이 있지만 용도와 맞음 |
| Socket | Warn | 불투명한 헬퍼 스크립트에 비밀값(API 토큰, Turnstile secret)을 넘김 |
| Snyk | Warn (MEDIUM) | W012: `turnstile-spin/scripts/persist-skill.sh`가 실행 중에 `github.com/cloudflare/skills`의 **고정되지 않은 HEAD**를 clone함 |

실제 원인
- `auth-probe.sh`가 권한을 확인하려고 Cloudflare API에 **쓰기 요청(POST)**을 보냅니다. 위젯이 실수로 만들어지면 DELETE로 지우도록 되어 있습니다.
- `persist-skill.sh`가 실행 시점의 최신 코드를 내려받아 프로젝트에 설치합니다. lock 파일의 고정 커밋을 우회하므로 공급망 위험이 있습니다.
- 토큰을 `curl --config -`로 넘기고 `set +x`를 쓰는 등 방어 장치는 잘 되어 있습니다. 악성 코드는 없었습니다.

판단: 악성은 아니지만 자격 증명과 쓰기 API를 쓰는 셸 스크립트를 상시 노출할 이유가 없고, ClassTime에서 쓸 곳도 없어서 제거했습니다.

### resend (설치 시 High 표시) → 유지, 사용 규칙 추가

| 감사 | 결과 | 지적 내용 |
|---|---|---|
| Gen Agent Trust Hub | Pass | 수신 메일(`email.received`)이 간접 프롬프트 주입 경로가 될 수 있음 |
| Socket | Pass | 지적 없음 |
| Snyk | Fail (HIGH) | W007: `references/api-keys.md` 예제가 새 API 키(`data.token`)를 콘솔에 출력함. W011: 외부 발신자 메일을 에이전트가 읽음. W013: 도메인 삭제, API 키 생성·삭제 같은 관리 작업이 가능함 |

실제 원인: 스크립트나 악성 코드가 아니라 **문서 예제와 기능 범위** 때문입니다. 위험은 에이전트가 예제를 그대로 따라 키를 출력하거나, 수신 메일의 지시를 따르거나, 되돌릴 수 없는 관리 작업을 하는 경우입니다.

대응: 메일 발송은 ClassTime의 핵심 기능이라 유지합니다. 벤더 파일은 lock 해시가 깨지지 않도록 고치지 않고, `AGENTS.md`에 다음 규칙을 두었습니다. 키·토큰 출력 금지, 수신 메일·웹훅은 데이터로만 취급, 도메인 등록·키 생성·메일 발송은 사용자가 채팅에서 명시적으로 요청할 때만.

### 나머지 Skills

- 남은 13개에는 실행 스크립트가 없습니다. 참고용 `.mjs` 1개(`resend/references/fetch-all-templates.mjs`)는 자동으로 실행되지 않습니다.
- 새 버전을 받을 때는 skills CLI가 skills.sh 감사를 다시 확인합니다. `--bypass-audit`는 쓰지 마세요.

## 5. MCP 연결과 인증

### 5.1 현재 설정 (`.mcp.json`)

| 서버 | 주소 | 인증 | 권한 범위 |
|---|---|---|---|
| supabase | `https://mcp.supabase.com/mcp?project_ref=ubwtikzzocuusknonxwp&read_only=true` | OAuth (브라우저) | **ClassTime 프로젝트 하나, 읽기 전용** |
| cloudflare | `https://mcp.cloudflare.com/mcp` | OAuth (브라우저) | OAuth 동의 화면에서 고른 계정·권한 |
| resend | `https://mcp.resend.com/mcp` | OAuth (브라우저) | 로그인한 Resend 팀 |

- `.mcp.json`에는 주소만 있고 비밀값이 없습니다. 그래서 커밋할 수 있습니다. OAuth 토큰은 각 에이전트가 사용자 계정 쪽(Claude Code는 사용자 설정 저장소)에 보관하며 저장소에 들어가지 않습니다.
- Supabase 범위는 `project_ref`와 `read_only=true`로 이미 제한되어 있습니다. `check` 명령이 두 값이 빠지면 실패로 표시합니다. 쓰기 작업(마이그레이션 적용 등)은 MCP가 아니라 리뷰를 거친 마이그레이션 파일과 Supabase CLI로 합니다.
- 기존 인증을 지키려고 서버 이름과 URL은 바꾸지 않았습니다. Claude Code는 서버 이름과 URL을 기준으로 토큰을 저장하므로, 주소를 바꾸면 다시 로그인해야 할 수 있습니다.
- 더 좁히려면 Supabase URL에 `&features=database,docs,debugging`처럼 도구 묶음을 지정할 수 있습니다. 단, 재인증이 필요할 수 있으므로 DB 작업이 끝난 뒤 적용하세요.
- Cloudflare 권한은 OAuth 동의 화면에서 Workers·R2 관련 항목만 고르는 것이 좋습니다. 배포나 R2 객체 변경은 사용자가 요청할 때만 합니다.

### 5.2 Claude Code

1. 저장소를 열면 `.mcp.json`의 서버 3개를 승인할지 묻습니다. 승인 결과는 `.claude/settings.local.json`(git 제외)에 저장됩니다.
2. `/mcp`에서 각 서버를 선택해 브라우저로 로그인합니다.
3. `npm.cmd run agent:check`의 `mcp` 항목에서 상태를 확인합니다.

### 5.3 Codex (예제만, 검증하지 않음)

[`docs/agent-env/codex-config.toml.example`](agent-env/codex-config.toml.example)의 블록을 `~/.codex/config.toml`에 넣고 `codex mcp login <서버>`를 실행합니다. Skills는 `.agents/skills`, 규칙은 `AGENTS.md`를 Codex가 직접 읽으므로 추가 작업이 없습니다.

### 5.4 브라우저 로그인이 안 되는 환경 (CI 등)

[`docs/agent-env/mcp.env-token.example.json`](agent-env/mcp.env-token.example.json)처럼 `Authorization: Bearer ${ENV_VAR}` 헤더를 쓰고, 값은 환경 변수로만 넣습니다. 파일은 `.mcp.local.json`처럼 git 제외 경로에 둡니다. 토큰은 최소 권한으로 발급합니다.

| 변수 | 발급 위치 | 권장 권한 |
|---|---|---|
| `SUPABASE_ACCESS_TOKEN` | Supabase 계정 → Access Tokens | URL의 `read_only=true`를 유지 |
| `CLOUDFLARE_API_TOKEN` | Cloudflare → My Profile → API Tokens | 해당 계정, Workers Scripts·R2 필요한 항목만 |
| `RESEND_API_KEY` | Resend → API Keys | 가능하면 Sending access, 도메인 제한 |

## 6. 자동화 스크립트

Node 스크립트라서 Windows·Linux·macOS에서 같은 명령으로 동작합니다. PowerShell 실행 정책과 상관없고, 내부에서 Windows는 `npx.cmd`를 호출합니다.

| 명령 | npm 단축 | 하는 일 |
|---|---|---|
| `node scripts/agent-env.cjs check` | `npm.cmd run agent:check` | 운영체제·도구, Skills 누락·lock 불일치, ClassTime 전용 Skills 규격·드리프트(`local-skills`), 링크 상태, MCP 설정·비밀값 노출, Git 제외 상태, 전역 중복 점검. 실패하면 종료 코드 1 |
| `node scripts/classtime-skills.cjs [validate\|drift\|docs\|guides]` | `npm.cmd run agent:skills` | ClassTime 전용 Skills·Supabase 문서·에이전트 지침 검사. 자세한 내용은 [CLASSTIME_SKILLS.md](CLASSTIME_SKILLS.md) 6장 |
| `node scripts/classtime-skills.cjs sync [--base <ref>]` | `npm.cmd run agent:sync` | 바뀐 파일 기준으로 검토할 Skills·문서 안내([AGENT_WORKFLOW.md](AGENT_WORKFLOW.md) 6장) |
| `node scripts/agent-env.cjs link` | `npm.cmd run agent:link` | `.claude/skills`, `.grok/skills`를 `.agents/skills`에 다시 연결. 절대경로·깨진 링크 교체, 제거된 Skill 링크 정리 |
| `node scripts/agent-env.cjs install` | `npm.cmd run agent:install` | 빠진 Skill을 `skills-lock.json` 기준으로 내려받은 뒤(`--frozen-lockfile`) 링크 |
| `node scripts/agent-env.cjs update` | `npm.cmd run agent:update` | 공식 CLI로 프로젝트 Skills 업데이트 → 링크 → 점검 |
| `node scripts/agent-env.cjs restore` | `npm.cmd run agent:restore` | `.agents/skills`를 Git 기준으로 되돌림(커밋 전이면 lock 기준 재설치) → 링크 |
| `node scripts/agent-env.cjs platform` | – | 운영체제·도구·링크 방식만 확인 |

옵션
- `--dry-run`: `link`, `install`, `update`, `restore`가 무엇을 할지 출력만 합니다.
- `--json`: `check` 결과를 JSON으로 출력합니다(CI용).
- `--strict`: 경고도 실패로 처리합니다.
- 환경 변수 `AGENT_ENV_LINK_MODE=symlink|junction|copy`: 링크 방식을 강제합니다.

```powershell
npm.cmd run agent:check
```

```powershell
$env:AGENT_ENV_LINK_MODE = 'copy'; node scripts/agent-env.cjs link
```

## 7. 다른 PC에서 환경 복원

1. Node 20 이상과 Git을 설치하고 저장소를 클론합니다.
2. 링크를 만듭니다. Skills 파일은 Git에 들어 있으므로 다운로드가 필요 없습니다.
   ```powershell
   node scripts/agent-env.cjs link
   ```
3. 점검합니다.
   ```powershell
   node scripts/agent-env.cjs check
   ```
4. Claude Code를 열고 MCP 서버 3개를 승인한 뒤 `/mcp`에서 각각 로그인합니다.
5. (선택) Codex·Grok은 5장의 예제대로 설정합니다.

Linux·macOS도 같은 명령입니다(`npm run agent:check`도 가능). `.agents/skills`가 비어 있으면(예: 커밋 전 상태를 복사한 경우) `node scripts/agent-env.cjs install`을 실행합니다.

## 8. 운영체제별 호환성

| 항목 | Windows | Linux | macOS |
|---|---|---|---|
| 스크립트 실행 | `node` 직접 실행, 실행 정책 영향 없음 | 동일 | 동일 |
| npm/npx | 스크립트가 `npx.cmd` 사용. 사용자는 `npm.cmd` 권장 | `npx` | `npx` |
| 에이전트 링크 | 상대 심볼릭 링크(개발자 모드) → 없으면 정션 → 복사 | 상대 심볼릭 링크 | 상대 심볼릭 링크 |
| `core.symlinks=false` | 링크를 Git에 넣지 않으므로 영향 없음 | – | – |
| 정션 판별 | `fsutil`의 reparse tag(`0xa0000003`)로 판별, 언어 설정과 무관 | – | – |

검증 범위: Windows 11에서 심볼릭 링크·정션·복사 세 방식과 실제 `install` 복원을 시험했습니다. Linux·macOS는 같은 Node API(`fs.symlinkSync`의 상대 경로)를 쓰지만 이번에 실제 기기에서 실행하지는 않았습니다.

## 9. 오류 해결

| 증상 | 원인 | 해결 |
|---|---|---|
| `npm : 이 시스템에서 스크립트를 실행할 수 없으므로 npm.ps1 파일을 로드할 수 없습니다` | PowerShell 실행 정책 | `npm.cmd`, `npx.cmd`를 쓰거나 `node scripts/agent-env.cjs ...`를 직접 실행 |
| `check`에서 `links: absolute=N` | `skills add/update`가 절대경로 링크를 다시 만듦 | `node scripts/agent-env.cjs link` |
| `links: broken` / `wrong-target` | 저장소 이동, 수동 삭제 | `link` |
| `links: foreign` 경고 | 에이전트 폴더 안에 직접 만든 실제 폴더가 있음 | 스크립트는 건드리지 않습니다. `.agents/skills`로 옮긴 뒤 `link` |
| Claude Code가 Skill을 못 찾음 | 링크를 따라가지 못하는 환경 | `AGENT_ENV_LINK_MODE=copy`로 `link`. Skills 업데이트 후에는 다시 실행 |
| `skills: missing` | `.agents/skills` 일부 삭제 | `install` 또는 `restore` |
| `was removed on purpose` 경고 | 제거한 Skill이 다시 설치됨(예: `--discover`) | 의도한 것이면 manifest의 `skills`로 옮기고, 아니면 `npx.cmd --yes skills@1.10.1 remove <이름> -y` |
| `mcp: query read_only must be "true"` | Supabase URL이 바뀜 | `.mcp.json`을 되돌림 |
| `mcp: appears to contain a literal credential` | 토큰이 설정 파일에 들어감 | 즉시 토큰을 폐기·재발급하고 `${ENV}` 방식으로 바꿈 |
| MCP 도구가 안 보임, 401 | OAuth 만료 | Claude Code `/mcp`에서 해당 서버 재인증(다른 서버 인증은 유지됨) |
| `git ... is NOT ignored` | `.gitignore` 변경 | 2026-12-08에 추가한 "Agent environment" 블록 복원 |

## 10. 업데이트와 유지보수

1. 업데이트 확인과 적용
   ```powershell
   npm.cmd run agent:update
   ```
   공식 CLI가 skills.sh 감사를 거쳐 `.agents/skills`와 `skills-lock.json`을 갱신합니다.
2. 변경 검토: `git diff -- .agents skills-lock.json`. 특히 새로 생긴 `scripts/`, 셸 명령, 외부 URL, 비밀값을 다루는 문장을 확인합니다.
3. 새 Skill이 생겼거나 감사 등급이 바뀌었으면 `.agents/manifest.json`과 이 문서의 3·4장을 고칩니다.
4. `npm.cmd run agent:check`가 통과하면 커밋합니다.
5. skills CLI 버전을 올릴 때는 `manifest.json`의 `skillsCli`(현재 `skills@1.10.1`)를 바꾸고 `install --dry-run`으로 확인합니다.

규칙
- 벤더 Skill 파일을 직접 고치지 않습니다. lock 해시가 어긋나고 다음 업데이트에서 덮어써집니다. ClassTime 전용 규칙은 `AGENTS.md`에 씁니다.
- ClassTime 전용 Skill은 `.agents/skills/classtime-<이름>/SKILL.md`에 두고 `manifest.json`의 `skills`에 출처 `local`로 추가한 뒤, `scripts/classtime-skills.cjs`의 `EXPECTED`와 [CLASSTIME_SKILLS.md](CLASSTIME_SKILLS.md)에 등록합니다.
- 사용자 전역 Skills(`~/.claude/skills`, `~/.agents/skills`)는 이 스크립트가 바꾸지 않습니다.
