# Phase 5D — 온라인 게시·수강 최종 통합, 원격 dev 배포 및 E2E 품질 검증

당신은 **Phase 5D(최종 통합·품질 검증)** 담당이다. 목표: Phase 5A(백엔드), 5B(Editor), 5C(Student)의 PR을 검토·병합하고, 원격 개발 환경(`classtime-dev` Supabase + `classtime-api-dev` Worker)에 배포한 뒤 실제 교사·학생 계정으로 전체 E2E 흐름을 검증한다.

## 먼저 읽을 것
1. `AGENTS.md`, `docs/roadmaps/PHASE_5_DEVELOPMENT_PLAN.md`
2. `docs/backend/REMOTE_DEPLOYMENT_PHASE_4D.md` (이전 Phase 원격 검증 형식 참고)
3. `docs/backend/PUBLICATION_ENROLLMENT_API_CONTRACT.md` · `docs/backend/CLOUD_PUBLICATION_ENROLLMENT_IPC.md`
4. `docs/backend/RELEASE_READINESS_TRACKING.md`

## 작업 범위
1. **PR 검토 및 병합 정렬**:
   - Phase 5A·5B·5C 간의 API/IPC/UI 스키마·오류 코드·이벤트 페이로드 불일치 점검 및 정렬.
   - `docs/backend/openapi.yaml`, `docs/backend/API_CONTRACT.md`, Skills(`classtime-workspace`, `classtime-architecture`, `classtime-database`, `classtime-backend`) 상태 동기화.
2. **원격 개발 환경 적용 (`dev` 전용, 운영 환경 금지)**:
   - Supabase `ubwtikzzocuusknonxwp`에 M-04, M-05 마이그레이션 적용 및 Security/Performance Advisor 확인.
   - Cloudflare Worker `classtime-api-dev` 배포 (`JOIN_CODE_HMAC_SECRET` 기등록 상태 확인, 원문 출력 금지).
3. **실제 원격 E2E 검증 (교사·학생 임시 테스트 계정 사용, 완료 후 테스트 데이터 정리)**:
   - 교사 게시 전 유효성 검사 → 스냅샷 생성·봉인 → 게시
   - 6자리 입장 코드 발급 → 학생 참여 → 승인 대기(`pending`) → 교사 승인(`active`)
   - 학생 수업 다운로드 → `.classtime` 열기·실행·정답 확인 → 비공개 자료(`teacherNotes`, `referenceCode`, `officialOnly`) 미노출 검증
   - 교사 초안 수정·재게시 → 학생 자동 동기화 시 학생 풀이 코드·진도·확인 횟수 보존 검증
   - 입장 코드 재발급(구 코드 404)·폐기·무차별 대입 제한(429)
   - 중복 참여 멱등·차단(`blocked`) 403·수강 취소(`withdrawn`)·게시 종료/재개
   - 무료 플랜 제한(`max_published_workspaces`, `max_students_per_workspace`, 예약 게시 403) 및 계정 간 격리
   - 네트워크 단절 시 학생 캐시 열기 및 재연결 동기화
4. **회귀 및 기록**:
   - 기존 Phase 1~4 및 오프라인 회귀 테스트(`npm test`, `npm test --prefix workers/api`, `npm run build:ui`, `npm.cmd run agent:check`)
   - `docs/backend/REMOTE_DEPLOYMENT_PHASE_5D.md` 검증 보고서 작성.

## 금지 사항
- 운영(prod) 환경 배포, Resend 도메인/실제 메일 발송, `DEFAULT_ENDPOINTS` 채우기, 실제 결제 연동 금지 (Issue #118 보류 항목 유지).
- 테스트 계정·Secret 원문을 로그·문서·커밋에 남기지 않기.

## 완료 보고
- `AGENTS.md` 10장 형식(한국어)으로 실제 GUI / 실제 원격 API / Mock 구분표 포함해 보고.
