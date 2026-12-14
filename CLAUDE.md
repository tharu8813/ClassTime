@AGENTS.md

# Claude Code 전용 보충

공통 규칙은 위에서 불러온 `AGENTS.md`가 전부이며, 이 파일은 Claude Code에서만 의미가 있는 사용법만 다룹니다. 규칙을 여기에 다시 쓰지 않습니다.

- **Skills 이름**: 프로젝트 Skills는 `.claude/skills`(→ `.agents/skills` 링크)로 접두사 없이 보입니다(`supabase`, `classtime-database` 등). Cloudflare·Resend MCP 서버가 같은 Skill을 `cloudflare:*`, `resend:*`로 또 제공하는데, 내용이 같은 출처이므로 접두사 없는 프로젝트 Skill을 우선 씁니다. 프로젝트에서 제거한 Skill(예: `cloudflare:turnstile-spin`, `resend:agent-email-inbox`)은 승인 없이 쓰지 않습니다.
- **Skills가 안 보이면**: `node scripts/agent-env.cjs link` 후 세션을 다시 엽니다.
- **MCP**: `.mcp.json`의 3개 서버는 첫 실행 때 승인하고 `/mcp`에서 OAuth 로그인합니다. 인증 오류가 나면 사용자에게 `/mcp` 재인증을 요청만 합니다(인증 초기화·로그아웃 금지).
- **권한 모드**: 원격 쓰기 도구(Supabase `apply_migration`·`execute_sql` 쓰기, Resend `send-email`·`create-api-key`·`create-domain`, Cloudflare 쓰기 API)는 승인 프롬프트를 거치게 둡니다. `.claude/settings.local.json`에 이런 도구를 자동 허용으로 넣지 않습니다.
- **작업 공간**: `AGENTS.md` 8장을 따릅니다. 일반 로컬 개발은 기존 `ClassTime-main`의 `main`에서 이어가며 `EnterWorktree`를 자동 호출하지 않습니다. 다른 세션과 충돌하면 작업을 멈추고 조율합니다. 승인된 병렬 작업에만 `EnterWorktree` 또는 `git worktree add`를 사용하고 `.claude/worktrees/`는 `.git/info/exclude`에 넣습니다. 기존 worktree는 임의로 제거하지 않습니다.
- **git stash**: 스택이 모든 worktree에 공유되므로 이름 없는 `git stash`/`pop`을 쓰지 않습니다([AGENT_COLLABORATION.md](docs/AGENT_COLLABORATION.md) 3장).
- **작업 목록**: 여러 단계 작업은 Claude Code의 작업 목록 기능으로 진행 상황을 보이고, 끝나면 `AGENTS.md` 10장 형식으로 보고합니다.
