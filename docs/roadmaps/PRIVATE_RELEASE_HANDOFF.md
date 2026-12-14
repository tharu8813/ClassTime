# 비공개 배포 인수인계 · 2026-12-14

**판정: dev 전환 완료, 최종 배포 보류.** 현재 설치본의 온라인 학습 흐름에서 충돌 창 반복과 응답 지연이 보고됐다. 다음 담당자는 학생·교사 UI/UX와 버그 수정을 맡는다. [제한 승인 기록](../backend/PRIVATE_CLASSROOM_LIMITED_CUTOVER_APPROVAL.md)은 전환 당시 계획과 승인 범위다. 실행 순서를 다시 수행하지 않는다.

## 이어받을 코드

- 배포 기준 `4a5be5ac`(#390 병합), 작업 브랜치 `chore/online-launch-readiness-check`의 HEAD `5db188b8`. 이 브랜치 전체를 릴리스 기준으로 교체하지 않는다. 새 작업 트리에서는 최신 main에 배포 기준이 포함됐는지 확인하고 아래 변경만 검토해 가져온다.
- `src/student-workspace.mjs`: 자동 동기화 때 모달을 열지 않고 미해결 상태 유지. 해당 문제의 반복 업로드 방지, 직접 충돌 해결 또는 제출 시 선택.
- `src/shared/cloud-learning-ui.mjs`: 비교·동기화·제출 준비 표시, 중복 클릭 방지, 단일 문제 일괄 버튼 제거. `src/styles/student-rework.css`: 온라인 도구 모음 줄바꿈, 숨김 버튼 및 대화상자 스타일. `tests/cloud-learning-ui.test.cjs`: 지연 처리 중 중복 클릭·보류 회귀 검증.
- `node --test tests/cloud-learning-ui.test.cjs tests/cloud-learning-autosave.test.cjs` 6/6 통과. UI 빌드에서 Student·Teacher 진입점 확인. 수정본 설치 후 화면과 실제 응답 시간은 미확인. 기존 설치본과 수정본 모두 2.0.1이라 버전 문자열만으로 구분할 수 없다.

## 완료 증거 — 반복 실행 불필요

- 학생용 private QA 설치본 빌드 및 ASAR 역할·Electron 보안 설정 검증 완료. SHA-256 `488d13ec4da64eff2a6346509e60de0808ce1054267fa80ec32b89e4659fc52d`. 미서명, 설치 후 검증 전이며 최종 배포본이 아니다.

- 원격 DB 마이그레이션 4개 적용 후 ledger 54행. 지정 기존 교사 계정 전환, owner 1행 및 Worker 일치 확인. `classtime-api-dev` 최종 버전 `911c9cc2-0688-470f-a65f-922f8b4ceec1`, `WRITE_FREEZE=false`. 배포 직후 health·version과 익명 접근 401 확인.
- dev API: 교사·학생 로그인, 수업 생성·초안·스냅샷·게시·코드 발급, 학생 참여 신청 → 교사 승인 → 열기, 진도·일반 답안 저장, 제출 및 양쪽 목록 조회 통과. 합성 API 데이터로 확인한 결과이며 앱의 답안 복원·채점 검증과 다르다.
- 기존 private 설치본: 양쪽 프로필 확인, 사용자 확인으로 교사 로그인·수업 목록, 학생 로그인·문제 표시까지 확인. 화면에서 충돌 창 발생. 학생이 앱에서 직접 새로 참여·저장·제출한 결과는 미확인.

## 다음 담당자가 먼저 확인할 문제

1. **답안 복원과 충돌**: 동일 제목의 시험 수업이 여러 개 있다. API 시험 초안은 임의 `content` 필드를 썼다. `electron/cloud/learning/service.cjs`의 실제 파일 매니페스트와 호환되는지 먼저 확인한다. 기존 시험 초안을 정상 앱 데이터로 가정하거나 일괄 덮어쓰지 않는다. 합성 자료로 최초 열기, 원격만 최신, 양쪽 수정, 보류 후 재접속, 비교 실패·재시도, 로컬 유지 및 백업 후 클라우드 적용을 각각 확인한다. 원격만 최신인 경우에도 `remoteNewer`가 미해결로 분류되는 문제는 남아 있다.
2. **버튼 지연**: 클릭 직후부터 로컬 flush, 문서 닫기·재열기, IPC, 서버 응답까지 구간별 시간만 측정한다. 처리 표시만으로 지연 해결 판정 금지. 느린 연결에서 중복 제출·편집 유실·다른 문제로 전환 후 늦은 결과 반영 여부를 확인한다. 학생·교사 화면에서 창 폭과 배율을 바꿔 도구 모음, 모달, 키보드 탐색을 검증한다.
3. **버전 이력 저장 500 해결 완료**: PostgreSQL 17 격리 환경에서 `api.upsert_student_progress`의 `enrollment_id` 모호성(42702) 재현. `supabase/review/student_progress_history_conflict_fix.sql`로 일반 저장·버전 저장·오래된 리비전 거부·보존 기간 검증. 2026-12-14 사용자가 dev SQL Editor에서 함수 수정 적용 후 `history_fix_applied=true` 확인. 실제 dev API에서 합성 답안 `recordVersion:true` HTTP 200 및 이력 재조회 리비전·객체·SHA-256 일치. 이력 1건 추가로 해당 시험 답안의 리비전이 증가했다. 별도 ledger 등록 없이 반영했으므로 후속 마이그레이션에서 이미 적용된 함수에 이 수정 SQL을 재실행하지 않는다.
4. **최종 확인**: 수정본에서 앱 저장 → 다시 열어 내용 일치 → 제출 → 교사 확인·채점 → 학생 성적·피드백을 검증한다. 다른 PC 이어 학습, 공지, 계정 격리와 가입·인증은 승인 기록 10장에 따라 미확인 항목만 진행한다. 실제 학생 자료 대신 합성 자료를 쓴다. 최종 private 설치본별 SHA-256·역할·프로필·검증 결과를 기록한다.

## 운영 경계

`WriteFreezeVerified=false`, `ControlledFreezeVerified=false`, `FullDeploymentAuthorized=false` 유지. 격리 복원 성공과 쓰기 동결 검증 실패는 별도다. R2 결손 34개는 수용된 복구 한계다. 최소 스냅샷은 대조용이다. 신규 전체 백업·전체 테스트 반복·데이터 삭제·초기화 금지. v19 Worker 단독 복귀는 DB 권한 모델을 복구하지 못한다. #388·#389 통합과 최종 배포는 별도 승인 후 진행한다. 계정 식별자·인증 정보·참여 코드·학생 자료를 기록하지 않는다.
