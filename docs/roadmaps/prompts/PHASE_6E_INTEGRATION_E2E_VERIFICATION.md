# Phase 6E — 온라인 학습·제출·재채점 최종 통합, 원격 dev 배포 및 E2E 품질 검증

당신은 **Phase 6E(최종 통합·품질 검증)** 담당이다. 목표: Phase 6A(백엔드), 6B(Student), 6C(Editor), 6D(무결성·보안 검증)의 PR을 순차 병합해 계약을 정렬하고, 원격 개발 환경(`classtime-dev` Supabase + `classtime-api-dev` Worker)에 배포한 뒤 실제 교사·학생 계정으로 전체 E2E 시나리오를 검증한다.

## 먼저 읽을 것
1. `AGENTS.md`, `docs/roadmaps/PHASE_6_DEVELOPMENT_PLAN.md`
2. `docs/backend/REMOTE_DEPLOYMENT_PHASE_5D.md` (이전 Phase 원격 검증 보고서 형식 참고)
3. `docs/backend/LEARNING_SUBMISSION_API_CONTRACT.md` · `docs/backend/CLOUD_LEARNING_GRADING_IPC.md` · `docs/backend/PHASE_6_DATABASE_STORAGE_PLAN.md`
4. `docs/backend/RELEASE_READINESS_TRACKING.md`

## 작업 범위
1. **PR 검토 및 순차 병합 정렬 (`6A → 6B → 6C → 6D`)**:
   - `electron/main.cjs`, `electron/preload.cjs`, `electron/ipc-security.cjs`, `electron/cloud/status.cjs` 공유 파일 병합 충돌 정리.
   - 6A·6B·6C·6D 간 API/IPC/매니페스트 JSON/오류 코드/타임스탬프 불일치 점검 및 정렬.
   - `docs/backend/openapi.yaml`, `docs/backend/API_CONTRACT.md`, Skills(`classtime-grading`, `classtime-workspace`, `classtime-architecture`, `classtime-database`, `classtime-backend`, `classtime-storage`) 및 `docs/backend/DATABASE_*.md` 상태 동기화.
2. **원격 개발 환경 적용 (`dev` 전용, 운영 환경 금지)**:
   - Supabase `ubwtikzzocuusknonxwp`에 M-06A/B/C 마이그레이션 적용, `supabase/migration-manifest.json` 갱신, Security/Performance Advisor 확인.
   - Cloudflare Worker `classtime-api-dev` 배포 및 `/v1/health` 정상 확인.
3. **실제 원격 E2E 검증 (`PHASE_6_DEVELOPMENT_PLAN.md` §3.5의 18개 시나리오 전체, 임시 테스트 계정 사용 후 정리)**:
   - 자동 저장(변경 파일만 업로드)·다중 PC 이어가기·409 충돌 해결(로컬 유지/클라우드 적용 스냅샷 백업)
   - 오프라인 풀이·정답 확인·제출 큐 적재 → 재연결 자동 재전송(멱등키 중복 방지)
   - 수업 재게시 후 학생 코드 보존, 다중 파일 제출 및 교사 복원·열람
   - 문제별/수업 전체 제출 + `.classresult` 로컬 백업, 제출 후 코드 수정 분리
   - 마감 경과 403 → 교사 재제출 요청 → 재제출 성공 및 요청 자동 종료
   - 정답 확인 횟수 소진 422 및 `practice` 모드 전환
   - 교사 제출 목록 필터/검색, `withOfficialGrading` + `verifySubmission` 개별/일괄(`:batch`) 공식 재채점, 수동 성적 수정, 줄 단위 피드백, 공지사항
   - `hidden` 테스트 학생 응답 제외, 교차 학생/교사 격리, 무료/Pro 플랜 한도(`student_history_days`, 저장 용량)
4. **전체 회귀 및 검증 보고서 작성**:
   - `npm test`, `npm test --prefix workers/api`, `npm run build:ui`, `npm.cmd run agent:check`, `node scripts/classtime-skills.cjs docs`
   - `docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md` 작성 및 `docs/roadmaps/CLASSTIME_2_DEVELOPMENT.md` 상태 갱신.

## 금지 사항
- 운영(prod) 환경 배포, 유료 서버 실행 인프라 생성·결제, Resend 도메인/실제 메일 발송, `DEFAULT_ENDPOINTS` 채우기, 실제 결제 연동 금지 (Issue #118 보류 항목 유지)
- 테스트 계정·Secret 원문을 로그·문서·커밋에 남기지 않기

## 완료 보고
- `AGENTS.md` 10장 형식(한국어)으로 실제 GUI / 실제 원격 API / Mock 구분표 포함해 보고.
