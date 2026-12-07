# 백엔드 CLI 사용 기준 (Supabase CLI · Wrangler · Resend CLI)

- 조사·설치: 2026-12-08 (STEP 7). 전체 설명은 `docs/AGENT_ENVIRONMENT.md` 11장.
- 세 CLI 모두 저장소 개발 의존성으로 **정확한 버전**에 고정했다. 전역 설치를 쓰지 않는다.

| CLI | npm 패키지 | 고정 버전 | 실행 |
|---|---|---|---|
| Supabase CLI | `supabase` | 3.5.0 | `npx.cmd supabase ...` |
| Wrangler | `wrangler` | 4.171.1 (Node 22.12 이상) | `npx.cmd wrangler ...` |
| Resend CLI | `resend-cli` (명령 이름 `resend`) | 2.31.0 (Node 22 이상) | `npx.cmd resend ...` |

PowerShell에서 `npx.ps1`이 막히면 `npx.cmd`를 쓴다. 점검 스크립트는 `node <bin>`으로 직접 실행하므로 실행 정책과 무관하다.

## 1. 점검 명령 (모두 읽기 전용)

| 명령 | 내용 | 네트워크 |
|---|---|---|
| `npm.cmd run backend:check` | 설치·버전 고정, Docker·WSL2·포트, workerd, 마이그레이션 원본 MD5 | 없음 |
| `npm.cmd run backend:auth` | 각 CLI 로그인 상태, `classtime-api-dev`·`classtime-dev`·Resend 도메인 조회 | 있음 |
| `npm.cmd run backend:migrations` | 저장소 ↔ 원격 이력(`supabase migration list --remote`) | 있음 |
| `npm.cmd run backend:status` | 위 전부 | 있음 |
| `npm.cmd run agent:check` | 에이전트 환경 + 백엔드 오프라인 항목(`backend` 영역) | 없음 |

## 2. 인증 (사용자가 직접)

에이전트는 로그인·로그아웃·키 발급을 하지 않는다. 사용자가 터미널에서 실행한다.

```powershell
npx.cmd supabase login
npx.cmd supabase link --project-ref ubwtikzzocuusknonxwp
npx.cmd wrangler login
npx.cmd resend login --web
```

- 토큰은 각 CLI의 사용자 저장소(Supabase·Wrangler 사용자 설정 폴더, Resend는 Windows 자격 증명 관리자)에 있고 저장소에 들어가지 않는다. `supabase link`는 `supabase/.temp/`(git 제외)에 프로젝트 참조만 쓴다.
- CI는 환경 변수(`SUPABASE_ACCESS_TOKEN`, `CLOUDFLARE_API_TOKEN`, `RESEND_API_KEY`)를 플랫폼 secret으로 넣는다. 최소 권한으로 발급한다.
- MCP OAuth(`/mcp`)와 CLI 로그인은 서로 독립이다. CLI 로그인을 해도 MCP 인증은 바뀌지 않는다.

## 3. Supabase CLI v3 주의점 (v2 대비)

- `db push`·`db pull`·`migration list/repair`·`gen types`·`inspect` 등은 **대상 없이 실행하면 로컬 스택**을 본다. 원격은 `--remote`(연결된 프로젝트) 또는 `--remote=<ref>`.
- `--linked`, `--project-ref`, `--db-url`은 경고와 함께만 동작한다. `--local`은 무시된다. CI(`cloud-database-replay.yml`)는 아직 `supabase@2.79.0`이며 `db reset --local`을 쓴다. CI를 v3로 옮길 때는 `--local`을 빼고 PR로 따로 검증한다.
- 원격을 바꾸는 명령은 확인을 묻고 기본값이 "아니오"다. 무인 실행은 `--yes`가 있어야 하므로, 에이전트는 `--yes`를 붙이지 않는다.
- `config.toml`이 없으면 컨테이너 이름이 폴더 이름을 따른다. 여러 worktree에서 로컬 스택을 동시에 켜면 포트(54321~54327)가 겹치므로 하나만 켜거나 `config.toml`의 포트를 바꾼다.

## 4. 허용 / 금지

허용(읽기·로컬): `--version`, `--help`, `projects list`, `migration list --remote`, `gen types --remote`, `wrangler whoami`, `deployments list`, `r2 bucket info/list`, `wrangler dev`(로컬 R2), `resend whoami/doctor/domains list/templates list/usage`, 로컬 스택 `supabase start/stop/db reset`(로컬).

사용자가 채팅에서 그 작업을 명시적으로 요청할 때만: `supabase db push`, `migration repair`, `db reset --remote`, `secrets set`, `wrangler deploy`, `wrangler secret put`, `wrangler r2 object put/delete`, `--remote` R2 명령, `resend emails send`, `resend domains create`, `resend api-keys create`, 유료 리소스 생성.

## 5. 로컬 개발

- Worker: `npx.cmd wrangler dev`. 바인딩은 기본으로 로컬(`.wrangler/state`, git 제외). R2 `CLASSTIME_STORAGE`도 로컬 에뮬레이션된다. 원격 바인딩(`remote: true`)은 쓰지 않는다.
- 로컬 비밀값: `.dev.vars`(git 제외). 값 이름만 문서화한다. Supabase 로컬 스택 주소는 `http://127.0.0.1:54321`.
- Supabase 로컬 스택: Docker Desktop(WSL2 백엔드) 필요. 이 PC(2026-12-08)에는 Docker·WSL2가 없다.
- 메일: 로컬 Supabase Auth 메일은 Mailpit(`http://127.0.0.1:54324`)에 쌓인다. Resend 실제 발송은 개발 중에 하지 않는다.
