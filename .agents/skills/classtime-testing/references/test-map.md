# 테스트 지도 (2026-12-08, `tests/*.test.cjs` 156개)

파일이 늘면 `ls tests` 결과가 기준이다. 아래는 영역별 대표 파일이다.

| 영역 | 대표 테스트 |
|---|---|
| 워크스페이스·SQLite | `workspace.test.cjs`, `workspace-store.test.cjs`, `workspace-database.test.cjs`, `workspace-recovery.test.cjs`, `workspace-password.test.cjs`, `workspace-edit-lock.test.cjs`, `restore-version.test.cjs` |
| 파일 형식·배포·제출 | `classtime-file.test.cjs`, `package-engine.test.cjs`, `publish-new-file.test.cjs`, `offline-workflow.test.cjs`, `formats.test.cjs`, `legacy-progress.test.cjs` |
| 백업 | `portable-workspace-backup.test.cjs`, `incremental-workspace-backup.test.cjs`, `atomic-file.test.cjs`, `temp-recovery.test.cjs`, `recovery-protection.test.cjs` |
| 학습·채점 | `learning.test.cjs`, `quiz.test.cjs`, `assessment-policy.test.cjs`, `anti-cheat.test.cjs`, `problem-execution.test.cjs`, `runtime-judge*.test.cjs`, `gradebook*.test.cjs` |
| 실행 격리 | `sandboxed-runner.test.cjs`, `windows-sandbox.test.cjs`, `official-security.test.cjs`, `process-environment-security.test.cjs` |
| DB 문제 채점 | `db-*.test.cjs`, `mysql-scoped-access.test.cjs`, `official-mysql.test.cjs`, `official-mssql.test.cjs` (실제 MySQL은 CI `phase5-db-integration.yml`) |
| 보안·역할 | `cli-ipc-security.test.cjs`, `package-role-security.test.cjs`, `packaged-guards.test.cjs`, `file-security.test.cjs`, `role.test.cjs` |
| UI (렌더러 모듈) | `*-ui.test.cjs`, `design-*.test.cjs`, `shared-ui-primitives.test.cjs` |
| AI | `ai-*.test.cjs` (네트워크는 가짜 fetch) |
| 에이전트 환경 | `classtime-skills.test.cjs` (ClassTime Skills 구조·드리프트) |

## 관례 (기존 테스트에서 확인)

- `node:test` + `node:assert/strict`, CommonJS. 테스트 이름은 한국어 문장.
- 임시 폴더: `fs.mkdtempSync(path.join(os.tmpdir(), 'classtime-…'))` + `t.after(() => fs.rmSync(...))`.
- SQLite: Node 내장 `node:sqlite`의 `DatabaseSync`.
- 외부 서비스는 주입한 가짜 `fetch`로 대체한다(`tests/ai-cloudflare.test.cjs` 참고). 실제 네트워크 호출 없음.
- 플랫폼 제한 테스트는 `skip` 조건으로 처리한다.
- 공용 도우미: `tests/helpers/`, 픽스처: `tests/fixtures/`.

## CI

| 워크플로 | 하는 일 |
|---|---|
| `ci.yml` | Ubuntu: `npm test` + `build:ui`. Windows: 3샤드(`CLASSTIME_TEST_SHARD`) + 빌드. 각 GitHub Actions runner 안에서는 테스트 파일 직렬 실행 |
| `phase5-db-integration.yml` | 일회용 MySQL로 `db-grading-session.test.cjs` |
| `runtime-contracts.yml` | `tsc -p tsconfig.runtime.json` 타입 계약 |
| `shared-design-smoke.yml` | Electron GUI 스모크 |
| `pages.yml` | 홈페이지 배포 |

## 백엔드 테스트 (계획, 아직 없음)

- Worker: 핸들러를 순수 함수로 분리해 `node:test`에서 가짜 `env`(R2·fetch)로 단위 테스트. 통합은 `wrangler dev` 로컬 바인딩. 원격 Worker·버킷 대상 테스트 금지.
- Supabase: 로컬 `supabase start` + `supabase test db`(pgTAP)로 RLS 정책 테스트 — 사용자 A/B 토큰으로 교차 조회 0행, 익명 접근 거부.
- 이메일: 가짜 Resend 클라이언트로 요청 형태·재시도·idempotency key 검사. 실제 발송 없음.
- 테스트 데이터: 가상의 학생 이름(예: "학생1")과 생성한 UUID만. 실제 학생 데이터·실제 이메일 주소 금지.
