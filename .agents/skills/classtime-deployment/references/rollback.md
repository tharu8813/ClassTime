# 배포 점검표와 롤백

모든 원격 작업은 **사용자가 채팅에서 그 작업을 명시적으로 요청했을 때만** 한다. 이 문서는 요청을 받은 뒤의 절차다.

## 공통 배포 전 점검

- [ ] `npm.cmd test` 통과(또는 변경 범위 테스트 + CI 녹색)
- [ ] `node scripts/agent-env.cjs check`, `node scripts/classtime-skills.cjs validate` 실패 0
- [ ] `git diff`에 키·토큰·`.env` 없음
- [ ] 대상 환경 확인: 지금 존재하는 원격 리소스는 **dev뿐**(`classtime-api-dev`, `classtime-dev`)
- [ ] 되돌리는 방법을 PR/메모에 적음

## Supabase 마이그레이션

적용(사용자 요청 시): 리뷰된 `supabase/migrations/*.sql`만, Supabase CLI(`supabase db push`)로. MCP는 읽기 전용이라 적용에 쓰지 않는다.

적용 전: 로컬 `supabase db reset` 통과, `supabase db diff`로 의도한 변경만 있는지 확인, 파괴적 변경이면 백업/PITR 가능 여부 확인.

롤백: Postgres 마이그레이션은 자동 되돌림이 없다. **되돌리는 새 마이그레이션**을 작성해 같은 절차로 적용한다. 데이터 손실이 있는 변경(drop)은 되돌릴 수 없으므로 적용 전에 사용자 확인을 받는다.

## Worker

적용(사용자 요청 시): 저장소 소스와 `wrangler.jsonc`로 `npx.cmd wrangler deploy`. 대시보드 편집 금지(저장소와 어긋남).

적용 전: `wrangler.jsonc` 바인딩이 원격과 같은지(`classtime-backend/references/worker-state.md`), `npx.cmd wrangler deploy --dry-run`, 로컬 `wrangler dev` 확인.

롤백: `npx.cmd wrangler deployments list` → `npx.cmd wrangler rollback [<version-id>]`. secret·바인딩 변경은 롤백에 포함되지 않을 수 있으니 별도로 기록한다(공식 `wrangler` Skill 확인).

## R2

버킷 설정·객체 변경은 롤백 수단이 없다. 불변 객체 키 규칙(`classtime-storage`)으로 덮어쓰기를 피하는 것이 예방책이다.

## 데스크톱 앱 릴리스 (구현됨)

- 빌드: `npm.cmd run dist:windows` (`scripts/package-windows.cjs`, Inno Setup). 절차: `WINDOWS_BUILD.md`
- 패키지 보안 검사: `scripts/verify-package-security.cjs`, `scripts/package-role-security.cjs`
- 배포: GitHub Releases + `SHA256SUMS.txt`. 앱은 `electron/app-update.cjs`가 GitHub Releases API로 확인(안정·베타 채널)
- 롤백: 문제 릴리스를 사전 릴리스로 내리거나 삭제하고 이전 버전을 다시 최신으로 두는 방식. 이미 설치된 앱은 자동으로 내려가지 않으므로 수정 릴리스(패치 버전)를 내는 것이 기본이다.
- 백엔드 API를 쓰는 앱 버전은 이전 API 버전과의 호환 기간을 정한다(설치본은 즉시 갱신되지 않음).
