# 채점 파이프라인 (구현됨)

## 두 종류의 채점

| | 학생 "정답 확인" | 교사 "공식 성적" |
|---|---|---|
| 어디서 | 학생 PC | 교사 PC |
| 기준 | 배포 파일의 테스트(평가 모드면 비공개 테스트 제외), 봉인된 퀴즈 해시 | 교사 원본 `.classworkspace`의 테스트·원본 정답 |
| 결과의 신뢰 | 학습 보조. 성적 근거 아님 | **유일한 공식 점수** |
| 진입 | `student:check` (`electron/learning-ipc.cjs`) | `teacher:regrade`, `teacher:regrade-batch` (`electron/gradebook-ipc.cjs`) |
| 정책 | `core/learning.cjs` (`checkMode`, `beginAttempt`, `finishAttempt`, `feedback`) | `core/gradebook.cjs` (`verifySubmission`, `recordVerification`, `summarize`), `core/official-security.cjs` |

## 실행 경로

```
core/runtime/problem-execution.cjs  executeProblem / executeLearningProblem
  ├─ 퀴즈: core/quiz.cjs (실행 없이 채점)
  ├─ 코드: core/runtime/judge.cjs → language adapters (core/runtime/adapters/*)
  │        └─ core/sandboxed-runner.cjs → core/windows-sandbox.cjs (AppContainer)
  ├─ DB 문제: core/db/* (grading-session, official-mysql, official-mssql)
  └─ 외부 IDE 문제: core/external-ide/judge.cjs
```

- 채점 규칙(출력 비교 `strict`/`trim-lines`/`whitespace`, `partialCredit`, `passPercent`): `core/runtime/grading-rules.cjs`, 기본값 `core/workspace.cjs` `DEFAULT_SETTINGS`.
- 확인 횟수(`attemptLimit`), 소진 후 동작(`exhaustionAction`), 진행 방식(`progression`): `core/workspace.cjs` 설정, `core/learning.cjs` 적용.
- 시스템 오류(채점 환경 문제)는 확인 기회를 쓰지 않는다.

## 학습 데이터

| 데이터 | 저장 위치 | 성적 근거? |
|---|---|---|
| 코드, 진도, 확인 이력 | 학생 `.classtime` 본문(암호화) `session` | 아니오 |
| 작업 기록(timeline) | `.classtime` 본문 `timeline` | 아니오 |
| 이 PC 확인 횟수 원장 | 앱 데이터 `check-ledger.json`(해시만) | 아니오 |
| 제출 | `.classworkspace` `submissions` | 재채점 대상 |
| 재채점 결과 | `.classworkspace` `verifications` | **예** |

## 성적·통계

- 최신 반영 제출 규칙: 등록된 서명 키로 서명된 최신 제출(`docs/FILE_FORMAT.md` "성적에 반영되는 제출").
- 성적표 CSV: `teacher:export-csv` → `core/gradebook.cjs` `exportRows`, `core/csv.cjs`. 접수일은 이 PC의 현지 시각이고, `학년`은 기존 열 순서를 지키려고 마지막 열에 둔다(최신 제출은 학년·반·번호 순).
- 채점 진행: `verifySubmission`의 `onProblem({ index, total })` → `electron/gradebook-ipc.cjs` `notifyVerification`이 교사 화면에 완료 건수·학생·문제 번호를 보낸다. 점수나 답은 싣지 않는다.
- 추후 채점 문제가 남은 제출은 공식 점수가 없고, 화면에는 채점이 끝난 문제의 점수만 "+ 추후 채점"으로 나눠 보인다(`src/shared/gradebook-ux.mjs` `awaitsDeferred`). 교사가 문제에 테스트를 넣고 현재 문제 기준으로 재채점하면 확정된다.
- 대시보드·비교: `src/teacher-gradebook.mjs`, `src/shared/gradebook-ux.mjs`, `teacher:compare`.

## 온라인 성적 (계획)

서버에 점수를 올릴 때도 공식 점수는 교사 PC 재채점 결과(`verifications`)에서만 만든다. 학생 앱이 보낸 점수·확인 결과를 서버 성적으로 쓰지 않는다.
