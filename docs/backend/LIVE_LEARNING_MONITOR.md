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
- 교사: IPC `cloud:grading-live-*` 5개, UI `src/shared/live-learning-ui.mjs`(온라인 채점 창 탭). 학생 코드는 읽기 전용 텍스트로만 표시한다.
- 역할 경계는 기존 접두사 규칙(`cloud:learning-*` 학생 전용, `cloud:grading-*` 교사 전용, `electron/ipc-security.cjs`)을 그대로 따른다.

## 8. 개인정보

학생에게 “현재 문제, 작성 중인 코드·답안, 정답 확인 기록이 선생님 화면에 동기화되며 다른 프로그램·화면·키 입력은 수집하지 않는다”는 안내를 온라인 수업을 열 때 표시한다. presence 요청은 수강 ID·세션 ID·문제 ID만 보낸다. 학생 결과 API는 교사 신원·채점 이력·비공개 테스트를 돌려주지 않는다.

## 9. 검증

- `supabase/tests/live_learning_monitor_regression.sql`(일회용 로컬 Postgres, 전부 롤백): 접속·문제 이동·숨김 문제·다중 PC·종료 정리·차단 수강, TTL 오프라인, 권한 없는 교사·학생 차단, 정답·오답·점수 상한·재전송·요청 재사용·동시 채점·오래된 리비전, 불변성·제출 위조 없음·정리 제외, 학생 본인 결과만, 지정 교사 변경 시 즉시 차단.
- `workers/api/test/unit/live-learning.test.ts`, `tests/cloud-live-learning.test.cjs`.

## 10. 남은 일

- 원격 마이그레이션 적용·Worker 배포(사용자 승인 필요), 설치본에서 학생·교사 2대 실사용 검증.
- 교사 화면 코드 뷰어는 기존 제출 코드 뷰어와 같은 읽기 전용 텍스트 표다(Monaco 읽기 전용 뷰어로의 교체는 두 화면 공통 후속 작업).
- 채점 이력의 과거 리비전 코드 열람(현재는 최신 초안만 열람).
