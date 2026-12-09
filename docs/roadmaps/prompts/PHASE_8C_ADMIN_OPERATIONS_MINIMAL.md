# Phase 8C — 최소 관리자·운영 모니터링·고객 문의

당신은 **Phase 8C** 담당이다. 목표: 1인 개발자가 무료 온라인 서비스를 안전하게 운영·모니터링·장애 대응하고 고객 문의를 받을 수 있는 **출시 필수 최소 운영 기능**을 구현한다. (대규모 관리자 웹 대시보드 고도화는 출시 이후로 보류)

## 먼저 읽을 것
- `docs/backend/API_CONTRACT.md` 2.1, 2.9, `docs/backend/COST_AND_OPERATIONS.md` 4~6장
- `docs/backend/FREE_LAUNCH_POLICY.md` 5.2
- `docs/backend/DATABASE_SCHEMA.md` (지원·운영 표)
- Skills: `classtime-backend`, `classtime-security`

## 선행·병렬 관계
- 선행: Phase 3, Phase 6E 완료.
- 병렬: Phase 7A, 7B, 8A, 8B, 9B와 완전 병렬.

## 담당 범위 (파일 소유권)
- `workers/api/src/routes/{service-status,support,admin}.ts` (신규)
- `workers/api/src/services/{usage,support,admin}.ts` (신규)
- `workers/api/src/db/{service-status,support,admin}.ts` (신규)
- `workers/api/src/index.ts`, `docs/backend/openapi.yaml`, `docs/backend/API_CONTRACT.md` (항목 추가)
- `web/account/support/**` (신규: 고객 문의 접수·내 문의 확인·서비스 상태 페이지)
- `web/admin/**` (최소 운영 화면: 장애/공지 등록, 기능 플래그 토글, 탈퇴 요청·문의 처리)
- `workers/api/test/{service-status,support,admin}*.test.ts`

## 세부 과제
1. **서비스 상태 및 장애 공지 (`GET /v1/service-status`)**:
   - `service_components`, `service_incidents` (`public_visible`), `active_service_announcements` 조회.
   - 데스크톱/웹이 `maintenance_mode`나 장애 배너를 일관되게 표시할 수 있도록 제공.
2. **사용량 수집 및 무료 한도 경보**:
   - Cron 레지스트리(Phase 7A)와 연동할 일일 사용량 집계 작업(`service_usage_samples`: R2 사용량, DB 행/용량 추정, 일일 이메일 발송 수) 구현.
   - `service_usage_budgets` 임계치(80%/90%) 초과 시 운영자 경보 큐 적재(`email_deliveries`).
3. **고객 문의 / 오류 제보 (`POST /v1/support/tickets`, `GET /v1/support/tickets`)**:
   - 로그인 사용자 또는 웹 문의 폼에서 오류 제보·문의를 접수하고 본인의 접수 내역을 확인.
4. **최소 관리자 API (`admin` 역할 전용, 모든 조치 `audit_logs` 기록)**:
   - 장애·공지 등록/종료, `service_feature_flags` 전환(`free_launch_mode`, `maintenance_mode`, `email_dispatch`), 지원 티켓 상태 변경, `privacy_requests`(회원 탈퇴) 처리 상태 갱신.

## 테스트·완료 조건
- 비관리자(`student`/`teacher`)의 `admin` API 접근 403 차단 테스트.
- 모든 관리자 변경 작업이 `audit_logs`에 기록되는지 검증.
- 학생 코드·제출 본문 조회 경로가 전혀 없음을 확인.
- `npm test --prefix workers/api`, `npm.cmd run agent:check` 통과.

## 하지 말 것
- 학생 소스코드·제출 본문 열람 관리자 API 구현 금지.
- 감사 로그(`audit_logs`) 없는 관리자 조치 금지.
- 결제·환불 관련 관리자 화면(`billing_refund_review_queue` 등) 구현 금지(보류).

## 공통 규칙 (모든 Phase 공통)
- `AGENTS.md`가 최우선 기준이다. 최신 `origin/main`에서 새 worktree·브랜치를 만든다(`main` 직접 커밋 금지).
- 담당 디렉터리 밖을 고치지 않는다. 원격 변경 금지.
- 완료 보고는 `AGENTS.md` 10장 형식(한국어).
