# ClassTime 코드 지도

조사 시점 2026-12-08. 파일 이름은 바뀔 수 있으니 작업 전에 `git ls-files`로 다시 확인한다.

## 계층

```
src/ (렌더러, ES 모듈)          student.js / teacher.js 진입점, src/shared/* 공통 UI
   │  window API (electron/preload.cjs) — IPC만
electron/ (주 프로세스)          main.cjs, *-ipc.cjs, ipc-security.cjs, role.cjs
   │  require
core/ (도메인·런타임, CommonJS)  파일 형식, 저장소, 채점, 실행, AI
```

## 역할별 진입점

| 역할 | 렌더러 | 주요 IPC 묶음 |
|---|---|---|
| Student | `src/student.js`, `src/student-workspace.mjs`, `src/shared/student-auth.mjs` | `student:*` (`electron/learning-ipc.cjs`), `run:*`, `ai:tutor-*` |
| Editor (교사) | `src/teacher.js`, `src/teacher-workspace.mjs`, `src/teacher-gradebook.mjs`, `src/teacher-review.mjs` | `workspace:*` (`electron/workspace-ipc.cjs`), `teacher:*` (`electron/gradebook-ipc.cjs`), `preview:*`, `db:*`, `ai:author`, `ai:agent-*` |
| 공통 | `src/shared/*` | `settings:*`, `toolchain:*`, `app-update:*`, `run:*` |

교사 전용 채널은 `electron/ipc-security.cjs`의 `guardTeacherIpc`가 막는다. 새 채널은 같은 경계를 따른다.

## 공통 엔진 (docs/SHARED_ENGINE.md 요약 아님, 위치만)

| 책임 | 모듈 |
|---|---|
| 실행·확인 디스패치 | `core/runtime/problem-execution.cjs` |
| 확인 횟수·피드백 정책 | `core/learning.cjs` |
| 평가 모드·학생용 투영 | `core/assessment-policy.cjs` |
| 공식 재채점·성적 | `core/gradebook.cjs`, `core/official-security.cjs` |
| 원자적 쓰기 | `core/atomic-file.cjs`, `core/publish-new-file.cjs` |
| 워크스페이스 모델 | `core/workspace.cjs`, `core/course-v2.cjs`, `core/quiz.cjs` |
| 워크스페이스 DB | `core/workspace-database.cjs`, `core/workspace-store.cjs`, `core/workspace-integrity.cjs` |
| 학생 파일 | `core/classtime-file.cjs`, `core/student-files.cjs` |
| 배포·제출 패키지 | `core/package-engine.cjs`, `core/submission.cjs` |
| 샌드박스 실행 | `core/sandboxed-runner.cjs`, `core/windows-sandbox.cjs`, `native/ClassTimeSandbox.cs` |
| DB 문제 채점 (MySQL/MSSQL) | `core/db/*` |
| 외부 IDE 채점 | `core/external-ide/*` |
| Clio AI | `core/ai/*`, `core/ai-guard.cjs` |

## 백엔드 코드 위치 (아직 없음)

조사 시점에 다음 경로는 **존재하지 않는다**. 만들 때 이 이름을 쓰면 다른 Skills의 안내와 맞는다(권장일 뿐 확정 아님).

- `supabase/migrations/` — Supabase CLI 기본 경로
- `workers/api/` 또는 저장소 루트의 `wrangler.jsonc` — Worker 소스와 설정

경로를 정하면 `classtime-architecture/assets/survey.json`의 `repo` 항목과 각 Skill의 "참조 파일"을 고친다.
