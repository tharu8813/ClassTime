# 수업 파일 흐름 (구현됨)

형식의 바이트 구조와 암호 설계는 `docs/FILE_FORMAT.md`가 기준이다. 여기에는 흐름과 코드 위치만 둔다.

```
교사 Editor                                  학생 Student
.classworkspace (SQLite)
  │ workspace:save → revisions/current
  │ workspace:publish-check  (publicationIssues, 참조 답안 사전 검사)
  │ workspace:publish        (createDistribution → .classtime fresh 저장)
  │                     ──── USB·파일 공유 ────▶  .classtime (fresh)
  │                                              │ 첫 설정 → locked (AES-GCM)
  │                                              │ student:run / student:check / student:save
  │                                              │ student:submit → .classresult (Ed25519 서명)
  │                     ◀─── USB·파일 공유 ────  .classresult
  │ teacher:import-results (서명 검사, TOFU, promptGuard)
  │ teacher:regrade(-batch) (교사 원본 테스트로 재채점)
  ▼ teacher:export-csv
```

| 단계 | IPC | 핵심 코드 |
|---|---|---|
| 워크스페이스 저장·이력 | `workspace:save`, `workspace:history`, `workspace:restore` | `core/workspace-store.cjs`, `electron/workspace-ipc.cjs` |
| 배포 전 검사 | `workspace:publish-check` | `electron/workspace-ipc.cjs` `publicationIssues`, `core/reference-preflight.cjs`, `core/assessment-policy.cjs` |
| 배포 | `workspace:publish` | `core/package-engine.cjs` `createDistribution`, `core/classtime-file.cjs` `encodeFresh`, `core/publish-new-file.cjs` |
| 학생 열기·저장 | `student:file`, `student:save`, `student:current` | `core/classtime-file.cjs`, `core/student-files.cjs`, `electron/learning-ipc.cjs` |
| 수업 업데이트 반영 | `student:import`, `student:resolve-conflict` | `electron/learning-ipc.cjs`, `core/learning.cjs` |
| 제출 | `student:submit` | `core/submission.cjs` `createSubmission` |
| 가져오기 | `teacher:import-results` | `core/gradebook.cjs` `add`, `core/ai-guard.cjs` `scanSubmission` |
| 복제·백업·복구 | `workspace:clone`, `workspace:backup*`, `workspace:recovery-*` | `core/workspace-clone.cjs`, `core/portable-workspace-backup.cjs`, `core/incremental-workspace-backup.cjs`, `core/workspace-recovery.cjs` |

## 워크스페이스 모델

- 문서: `core/workspace.cjs` (`KIND = 'classtime.workspace'`, `SCHEMA_VERSION = 3`), 수업·문제 정규화 `core/course-v2.cjs`, 퀴즈 `core/quiz.cjs`.
- 문제 형식: 코드(`console`·`method`·`class`)와 퀴즈(`choice`·`blank`·`short`·`theory`).
- 평가 모드: `learning`(기본)·`assignment`·`assessment`, `deferredGrading` (`core/assessment-policy.cjs`).
- 학생용 투영: `projectPublicProblem` — 교사 메모·참조 답안 제거, 비공개 테스트 제거, 퀴즈 정답 봉인.

## 클라우드 연동 시 고려할 점 (계획)

- 업로드 대상은 이미 만들어진 **배포 파일(fresh `.classtime`)** 이 자연스럽다. 교사 원본 `.classworkspace`(참조 답안·전교생 제출 포함)를 그대로 올리지 않는다.
- 배포 ID·`contentHash`는 이미 `deployments` 표에 있다. 온라인 게시 기록은 이 값을 참조해 같은 배포를 식별한다.
- 학생 진행 데이터(잠긴 `.classtime` 본문)는 학생 비밀번호로 암호화되어 있다. 서버에서 내용을 읽어야 하는 기능(진도 통계 등)은 별도 동의와 설계가 필요하다.
