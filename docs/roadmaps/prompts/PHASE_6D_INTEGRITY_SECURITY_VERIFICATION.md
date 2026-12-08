# Phase 6D — 제출 데이터 무결성·채점 신뢰성·보안 검증

당신은 **Phase 6D(무결성·보안·회귀 검증)** 담당이다. 목표: Phase 6A(백엔드), 6B(Student), 6C(Editor)가 구현한 온라인 학습·제출·재채점 흐름에서 학생의 점수/시계/파일 변조, 비공개 테스트·자료 유출, 교사 PC 비격리 실행, 공통 엔진 회귀가 발생하지 않음을 검증하는 자동화 테스트 스위트를 구축·실행한다.

## 먼저 읽을 것
1. `AGENTS.md`, `docs/roadmaps/PHASE_6_DEVELOPMENT_PLAN.md`
2. `docs/backend/ONLINE_GRADING_ARCHITECTURE.md`, `docs/backend/PHASE_6_DATABASE_STORAGE_PLAN.md`
3. `docs/backend/LEARNING_SUBMISSION_API_CONTRACT.md`, `docs/backend/CLOUD_LEARNING_GRADING_IPC.md`
4. Skills: `classtime-security`, `classtime-grading`, `classtime-testing`, `classtime-database`

## 담당 범위 (이 밖의 파일 수정 금지)
- `tests/phase6-*.test.cjs` (신규: 무결성·보안·공통 엔진 Student/Editor 양방향 회귀 테스트)
- `workers/api/test/security-phase6*.test.ts` (신규: 권한·hidden 테스트 필터·중복 생략 격리·멱등/마감 검증)
- `supabase/tests/*_phase6_security*.sql` (신규: RLS·트리거·교차 학생/교사 격리·불변성 SQL 회귀)
- *(주의: 검증 중 취약점이나 결함을 발견하면 직접 타 트랙 코드를 대폭 수정하지 말고, 해당 트랙과 합의된 최소 패치만 적용하거나 차단 리포트로 보고한다)*

## 핵심 검증 항목
1. **채점 신뢰성 및 변조 방지**:
   - 학생 `POST .../attempts`의 `reportedScore` 조작이 `grades` / `current_official_grades`에 절대 반영되지 않음을 검증.
   - 학생 클라이언트 시계 조작과 무관하게 서버 `now()` 기준으로 마감 경과(`403 deadline_passed`)가 판정됨을 검증.
   - `submissions`, `grades`, `grading_runs`의 불변성(UPDATE/DELETE 거부) 및 제출 후 학생 코드 수정이 기존 제출본 `manifest_sha256`에 영향을 주지 않음을 검증.
   - 교사 재채점이 반드시 `withOfficialGrading` + `ClassTimeSandbox.exe` 경계를 거치며 비격리 폴백이 차단됨을 검증.
2. **비공개 테스트 및 교차 계정 격리**:
   - `GET /v1/enrollments/{id}/submissions` 및 `GET .../submissions/{subId}` 응답에 `visibility = 'hidden'` 테스트 결과가 포함되지 않음을 검증.
   - 학생 토큰으로 타 학생의 `student_draft`·`submission`·R2 객체(`objectId`) 및 `private_material`/`test`/`publication_private`/`grading` 조회가 모두 차단됨을 검증.
   - SHA-256 중복 생략(`already_stored`)이 다른 학생(`enrollment_id`)의 `student_draft` 객체를 반환하지 않음을 검증.
3. **다중 파일·충돌·공통 엔진 회귀**:
   - 다중 파일 + 학생 추가 파일/폴더 포함 제출본이 교사 `verifySubmission`에서 동일하게 복원·채점됨을 검증.
   - `core/learning.cjs`와 `core/gradebook.cjs`의 Student·Editor 양방향 회귀 테스트(`npm test`) 및 기존 오프라인 `.classtime`/`.classresult` 호환성 검증.

## 금지 사항
- `core/` 동작 변경, IPC 역할 경계 완화, RLS/트리거 약화 금지
- 실패한 테스트를 건너뛰기(skip)나 단언 완화로 통과 처리 금지
- 원격 dev DB를 테스트 대상으로 직접 변경·오염 금지

## 검증 및 보고
- `node --test tests/phase6-*.test.cjs`, `npm test`, `npm test --prefix workers/api`
- `npm.cmd run agent:check`, `node scripts/classtime-skills.cjs sync`
- 완료 보고는 `AGENTS.md` 10장 형식(한국어)으로 작성.
