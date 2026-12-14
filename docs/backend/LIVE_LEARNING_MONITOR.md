# 실시간 학습 현황과 추후 채점 실시간 채점

상태: 저장소 구현 완료 · 원격 미적용(마이그레이션 `20261214090000_classtime_live_learning_monitor.sql`은 사용자 승인 후 적용, Worker 미배포).

## 1. 목표와 범위

- 교사(Editor)는 온라인 채점 창의 **실시간 학습 현황** 탭에서 학생 접속 상태·현재 문제·진행률·채점 대기를 준실시간(10초)으로 본다.
- 학생이 별도 제출을 하지 않아도 `deferredGrading` 문제의 **동기화된 초안**을 열람하고 정답·오답·점수·사유·피드백을 기록한다.
- 학생 프로그램은 결과를 자동으로 받아 현재 문제면 결과 카드로, 다른 문제면 목록 강조로만 알린다(모달·포커스 이동·문제 이동·실행 중단 없음).

## 2. 기존 구조 재사용

| 필요 | 재사용한 것 |
|---|---|
| 접속 상태 | `public.student_presence` + `private.guard_presence`(활성 수강·공개 수업·보이는 문제만) |
| 코드 동기화 | 기존 자동 저장(`autosave.cjs`, 20초 입력 디바운스·문제별 60초 최소 간격), 지문(fingerprint) 동일 시 업로드 생략, 파일 객체 재사용(R2) |
| 교사 초안 열람 | `private.can_access_storage_scope`가 이미 채점 교사에게 `student_draft` 읽기를 허용. 제출 코드 뷰어 로더(`loadManifestFiles`)를 초안 manifest에도 사용 |
| 권한 판정 | `private.can_grade_workspace`(지정 교사 정책·향후 공동 교사 모델과 같은 함수) |
| 집계 | `public.student_problem_summary` 뷰 |

## 3. 데이터 모델(신규 마이그레이션)

- `student_presence`에 `session_id`, `connected_at` 추가. 온라인 판정은 저장하지 않고 조회 시 `last_seen_at > now() - 75초`로 계산한다(비정상 종료·네트워크 단절도 TTL로 오프라인).
- `live_review_snapshots`: 교사가 채점한 **초안 리비전**의 불변 포인터(객체 키·SHA-256·크기). 초안 manifest는 리비전마다 새 `ready` 객체라 복사하지 않고 참조만 고정하며 `storage_live_references`에 추가해 정리 대상에서 제외한다.
- `live_review_grades`: 추가 전용 결과 이력. 최신 행이 현재 결과, `supersedes_grade_id`(unique)로 이전 결과를 가리킨다.
- 두 표 모두 RLS 활성, 클라이언트 권한 없음, `service_role`도 select/insert만(수정·삭제 불가).
- **학생 `submissions`를 만들지 않는다.** 공식 제출 성적(`grades`)과 분리된 “실시간 채점 결과”이며, 교사가 학생 명의 제출을 위조하거나 기존 제출을 덮어쓰지 않는다.

## 4. 동시성과 무결성

`api.record_live_review_grade`는 `student_progress` 행을 `for update`로 잠가 학생 초안 저장과 직렬화한다.

| 상황 | 결과 |
|---|---|
| 화면에서 본 리비전 ≠ 현재 리비전 | `stale_revision` → HTTP 409 `revision_conflict` |
| 화면에서 본 최신 결과 ≠ 서버 최신 결과(다른 교사·다른 창) | `grade_conflict` → 409 |
| 같은 `Idempotency-Key` 재전송 | 같은 결과(`replayed`, 200). 다른 내용으로 재사용 시 `idempotency_conflict` |
| 추후 채점이 아닌 문제 / 동기화 초안 없음 | 400 / 409 |
| 점수 > 공개 만점 | 400 |

채점 이후 학생 코드가 바뀌면 결과는 이전 리비전에 남고, 현황의 “채점 대기”로 다시 집계되며 학생 화면에 리비전 차이를 표시한다.

## 5. API (Worker, 인증·live session 필수)

| 메서드·경로 | 사용자 | RPC |
|---|---|---|
| `PUT /v1/enrollments/{enrollmentId}/presence` | 학생 본인 | `api.touch_student_presence` |
| `GET /v1/enrollments/{enrollmentId}/live-grades` | 학생 본인 | `api.list_my_live_review_grades` |
| `GET /v1/workspaces/{wsId}/live-learning` | 채점 교사 | `api.get_live_learning_overview` |
| `GET /v1/workspaces/{wsId}/live-learning/{enrollmentId}` | 채점 교사 | `api.get_live_student_detail` |
| `GET .../live-learning/{enrollmentId}/problems/{problemId}/grades` | 채점 교사 | `api.list_live_review_grades` |
| `POST .../live-learning/{enrollmentId}/problems/{problemId}/grades` | 채점 교사 | `api.record_live_review_grade` |

계약: `packages/api-contract/src/live-learning.ts`, `docs/backend/openapi.yaml`(x-phase `LIVE`).

## 6. 동기화 방식과 비용

Supabase Realtime 대신 **기존 인증 Worker API 폴링**을 택했다(외부 인프라·클라이언트 DB 권한 추가 없음, RLS 모델 유지).

- 학생: heartbeat 25초(문제 이동은 즉시, 3초 이내 반복은 합침). 응답의 `latestLiveGradeId`가 바뀔 때만 결과 목록을 받는다 → 학생 1명당 약 2.4요청/분.
- 교사: 탭이 열려 있을 때만 현황 10초 + 상세 10초 → 약 12요청/분. 사용자별 제한(120/분) 안.
- 코드: 키 입력마다 보내지 않는다. 자동 저장에 `maxWaitMs`(90초)를 추가해 계속 입력해도 최대 90초(최소 간격 60초 유지) 안에 최신 코드가 저장된다. 내용이 같으면 업로드를 생략한다.
- 실시간 표시와 영구 저장 구분: 초안은 기존처럼 최신 1개 포인터만 유지(`student_code_versions` 이력은 기존 `recordVersion` 경로만). 채점한 리비전만 `live_review_snapshots`로 보존한다.
- 예: 학생 30명 수업 1시간 ≈ heartbeat 4,320 + 교사 720 요청. Workers 무료 일일 한도(100k) 안.

## 7. 데스크톱

- 학생: `electron/cloud/learning/presence.cjs`(세션 ID는 앱 실행 단위), IPC `cloud:learning-presence`, `cloud:learning-live-grades`, `cloud:learning-ack-live-grade`. 읽음 상태는 문제별 학습 상태 저장소(`liveGradeSeenId`)에 남겨 재실행·재연결 후에도 유지된다. UI `src/shared/live-grade-ui.mjs`.
- 교사: IPC `cloud:grading-live-*` 5개, UI `src/shared/live-learning-ui.mjs`(온라인 채점 창 탭).
- 코드 뷰어: `src/shared/code-viewer.mjs`가 제출 코드와 실시간 학습 현황(현재 초안·채점 시점 코드)을 함께 표시한다. Monaco 읽기 전용(`readOnly`·`domReadOnly`)으로 언어별 구문 강조, 줄 번호, 파일 탭, 코드 검색(Ctrl+F·[코드 검색])을 제공하고, 학생 코드는 모델 값(텍스트)으로만 넣는다. Monaco가 없으면 같은 모듈이 텍스트 표로 표시한다. 같은 경로 파일은 새 리비전이 와도 스크롤·커서를 유지한다. 제출 코드의 피드백 줄 선택은 편집기 선택(텍스트 표에서는 줄 번호 버튼)으로 한다.
- 자동 갱신: [자동 갱신 일시 중지]/[다시 시작]. 교사가 코드 뷰어에 포커스를 두는 동안에는 화면을 다시 그리지 않고 뷰어 내용만 제자리에서 바꾼다.
- 과거 채점 코드: 채점 이력 행의 [채점 시점 코드]가 `reviewObjectId`·`reviewSha256`(채점한 리비전의 불변 초안 manifest)을 기존 초안 다운로드 경로로 열고 SHA-256을 검증한다. 학생이 이후 코드를 바꿔도 그 시점 코드·답안을 다시 볼 수 있다. 객체 접근 권한은 기존 저장소 범위 검사를 그대로 쓴다.
- 역할 경계는 기존 접두사 규칙(`cloud:learning-*` 학생 전용, `cloud:grading-*` 교사 전용, `electron/ipc-security.cjs`)을 그대로 따른다.

## 8. 개인정보

학생에게 “현재 문제, 작성 중인 코드·답안, 정답 확인 기록이 선생님 화면에 동기화되며 다른 프로그램·화면·키 입력은 수집하지 않는다”는 안내를 온라인 수업을 열 때 표시한다. presence 요청은 수강 ID·세션 ID·문제 ID만 보낸다. 학생 결과 API는 교사 신원·채점 이력·비공개 테스트를 돌려주지 않는다.

## 9. 검증

- `supabase/tests/live_learning_monitor_regression.sql`(일회용 로컬 Postgres, 전부 롤백): 접속·문제 이동·숨김 문제·다중 PC·종료 정리·차단 수강, TTL 오프라인, 권한 없는 교사·학생 차단, 정답·오답·점수 상한·재전송·요청 재사용·동시 채점·오래된 리비전, 불변성·제출 위조 없음·정리 제외, 채점 이력의 시점 객체 포인터(D5), 학생 현재 초안에서 빠진 채점 시점 객체를 정리 실행기가 고르지 않고 참조 보존 트리거가 삭제 표시를 거부함(D6·D7, 참조 없는 대조 객체는 정리 대상이 됨), 학생 본인 결과만, 지정 교사 변경 시 즉시 차단.
- `workers/api/test/unit/live-learning.test.ts`, `tests/cloud-live-learning.test.cjs`.

## 10. 남은 일

- 원격 마이그레이션 적용·Worker 배포(사용자 승인 필요), 설치본에서 학생·교사 2대 실사용 검증.
- 공동 교사 검토 SQL(`supabase/review/multi_teacher_*`) 위에서 이 회귀 SQL을 실행하려면 그 모델의 교사 승인 fixture가 필요하다. 현재는 지정 교사 fixture만 있다.

## 11. 통합 적용 순서와 호환성 (원격 미적용)

저장소 manifest의 pending은 백업 담당 작업이 다루는 4개와 이 기능의 1개, 모두 5개다. 원격 적용은 최종 백업 완료와 사용자 승인 뒤 아래 순서로만 한다.

| 순서 | 마이그레이션 | 이 기능과의 관계 |
|---|---|---|
| 1 | `20261209150000_classtime_phase7a_email_outbox_rpcs` | 객체 이름 겹침 없음 |
| 2 | `20261209150100_classtime_phase7b_privacy_rpcs` | 객체 이름 겹침 없음 |
| 3 | `20261209150200_classtime_free_launch_policy` | `run_storage_retention_cleanup`·`mark_storage_objects_deleted`가 `storage_live_references`를 읽는다. 이 기능은 그 뷰에 출처 1개를 더할 뿐 정의를 바꾸지 않는다. |
| 4 | `20261210042218_classtime_private_classroom_rehearsal` | 지정 교사 판정(`private.can_grade_workspace`, `api.classroom_owner_matches`)을 제공한다. 이 기능의 교사 API(`requireClassroomOwner`)가 의존한다. |
| 5 | `20261214090000_classtime_live_learning_monitor` | 1~4 뒤에 적용. 새 표 2개, `student_presence` 열 2개, `storage_live_references` 재정의(기존 14개 출처 그대로 + `live_review_snapshots`), api 함수 6개. |

- 확인 방법(일회용 로컬 Postgres 17): 1~3 + 기존 원격 마이그레이션 위에서 이전 단계 회귀(스키마 계약 표 83개 포함)를 실행한 뒤 4·5를 파일별 트랜잭션으로 적용하고 이후 단계 회귀(`workspace_storage`, `learning_phase6_security`, `live_learning_monitor`, `private_classroom_promoted`)를 실행했다. 이어서 CI 순서의 검토 SQL 34개를 같은 DB에 적용했고 오류가 없었다(이 기능의 RPC 권한은 재정의된 `can_grade_workspace`를 그대로 따른다).
- CI: `cloud-database-replay`·`worker-db-integration`은 이전 단계를 재현할 때 4보다 뒤인 마이그레이션도 함께 빼 두었다가 4와 함께 되돌린다(`supabase migration up`은 시간순 적용). 이전 단계 스키마 계약 수치는 바뀌지 않는다.
- 백업: 최종 백업은 `pg_dump` 전체 덤프라 표 목록 등록이 필요 없다. 백업 시점 스키마로 복원한 뒤에는 1~5를 순서대로 적용한 다음 최신 Worker를 연결한다. 백업 이전에 5를 먼저 적용하지 않는다.
- Worker 배포는 5 적용 뒤에 한다. 5 없이 새 Worker를 배포하면 live-learning 경로가 RPC 없음 오류를 낸다. 기존 경로에는 영향이 없다.
