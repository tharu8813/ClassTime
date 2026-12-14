# Phase별 에이전트 전달 프롬프트

> **2026-12-10:** 이 목록의 Phase별 프롬프트는 과거 설계/구현 기록이다. [비공개 운영 정책](../../backend/PRIVATE_CLASSROOM_POLICY.md), [현재 로드맵](../CLASSTIME_2_DEVELOPMENT.md), [인수인계](../DEVELOPMENT_HANDOFF.md)를 우선한다. 이전 공개 출시/병렬 개발 프롬프트를 그대로 재실행하지 않는다. #101/#106/#108은 장기 보류.

각 파일은 과거 에이전트에게 전달했던 **독립 프롬프트의 기록**이다. 모든 프롬프트 끝에 당시의 "공통 규칙"이 붙어 있다. 현재 작업에는 그대로 재사용하지 않는다.  
**2026-12-14 개발 방식 변경:** [AGENTS.md 8장](../../../AGENTS.md#8-git과-pr)의 로컬 main 순차 개발 / 원격 PR 분리가 각 파일의 옛 브랜치·worktree·PR 규칙보다 우선한다. 일반 로컬 UI/UX 개발에서는 별도 작업 공간 및 PR을 자동으로 만들지 않는다.  
2026-12-09 전략 개편(구독제·결제 보류, 무료 온라인 우선 출시)에 따른 순서·의존 관계는 [../CLASSTIME_2_DEVELOPMENT.md](../CLASSTIME_2_DEVELOPMENT.md)를 따른다.

## 1. 완료된 Phase (1 ~ 6E)

| 파일 | Phase | 상태 |
|---|---|---|
| [PHASE_1_WORKER_FOUNDATION.md](PHASE_1_WORKER_FOUNDATION.md) | 1 Worker 기반·인증 계약 | 완료 |
| [PHASE_2A_DESKTOP_CLOUD_FOUNDATION.md](PHASE_2A_DESKTOP_CLOUD_FOUNDATION.md) | 2A 데스크톱 클라우드 기반 | 완료 |
| [PHASE_2B_WEB_ACCOUNT.md](PHASE_2B_WEB_ACCOUNT.md) | 2B 웹 계정 페이지 | 완료 |
| [PHASE_3_DB_ACCESS_ACCOUNT_API.md](PHASE_3_DB_ACCESS_ACCOUNT_API.md) | 3 DB 접근·계정 API | 완료 |
| [PHASE_4A_STORAGE.md](PHASE_4A_STORAGE.md) | 4A 저장소 | 완료 |
| [PHASE_4B_ORGANIZATIONS.md](PHASE_4B_ORGANIZATIONS.md) | 4B 교육기관 | 동기화 엔진 완료 · 기관 UI 출시 이후(`#101`) |
| [PHASE_4C_WORKSPACE_SYNC.md](PHASE_4C_WORKSPACE_SYNC.md) | 4C 초안 동기화 | 완료 |
| [PHASE_5_PUBLICATION_ENROLLMENT.md](PHASE_5_PUBLICATION_ENROLLMENT.md) | 5 게시·참여 (5A~5D) | 완료 |
| [PHASE_6_LEARNING_SUBMISSION.md](PHASE_6_LEARNING_SUBMISSION.md) | 6 학습·제출·재채점 (6A~6E) | 완료 (dev E2E 18/18) |

## 2. 무료 온라인 출시 로드맵 (Phase 7A ~ 10)

| 파일 | Phase | 병렬 가능 | 상태 |
|---|---|---|---|
| [PHASE_7A_ESSENTIAL_EMAIL.md](PHASE_7A_ESSENTIAL_EMAIL.md) | 7A 필수 이메일 발송 (구독 메일 제외) | 7B·8A·8B·8C·9B와 | 대기 |
| [PHASE_7B_ACCOUNT_PRIVACY.md](PHASE_7B_ACCOUNT_PRIVACY.md) | 7B 계정 관리·개인정보·탈퇴 요청 | 7A·8A·8B·8C·9B와 | 대기 |
| [PHASE_8A_FREE_LAUNCH_POLICY.md](PHASE_8A_FREE_LAUNCH_POLICY.md) | 8A 무료 공개 정책·사용량 제한·구독 UI 숨김 | 7A·7B·8B·8C·9B와 | 대기 |
| [PHASE_8B_PHASE6_FOLLOWUP_STABILIZATION.md](PHASE_8B_PHASE6_FOLLOWUP_STABILIZATION.md) | 8B Phase 6 후속·충돌 해결·공지 UI·안정화 | 7A·7B·8A·8C·9B와 | 대기 |
| [PHASE_8C_ADMIN_OPERATIONS_MINIMAL.md](PHASE_8C_ADMIN_OPERATIONS_MINIMAL.md) | 8C 최소 관리자·운영 모니터링·고객 문의 | 7A·7B·8A·8B·9B와 | 대기 |
| [PHASE_9A_QA_GUI_E2E_REGRESSION.md](PHASE_9A_QA_GUI_E2E_REGRESSION.md) | 9A Windows GUI E2E·오프라인 회귀·네트워크 검증 | 9B와 | 대기 |
| [PHASE_9B_SITE_DOCS_LEGAL_SUPPORT.md](PHASE_9B_SITE_DOCS_LEGAL_SUPPORT.md) | 9B 홈페이지·사용자 가이드·FAQ·법률 문서 | 7A~9A와 | 대기 |
| [PHASE_9C_RELEASE_PACKAGING_ENDPOINTS.md](PHASE_9C_RELEASE_PACKAGING_ENDPOINTS.md) | 9C Windows 설치본·기본 엔드포인트·업데이트 준비 | – | 대기 |
| [PHASE_10_PRODUCTION_RELEASE.md](PHASE_10_PRODUCTION_RELEASE.md) | 10 운영 환경 구축 및 무료 온라인 실제 배포 | – | 결정·설정 대기 |

## 3. 상위 개요 및 보류 문서

| 파일 | 역할 | 비고 |
|---|---|---|
| [PHASE_7_EMAIL.md](PHASE_7_EMAIL.md) | Phase 7 상위 개요 | 실행은 7A·7B 프롬프트 사용 |
| [PHASE_9_ADMIN_OPERATIONS.md](PHASE_9_ADMIN_OPERATIONS.md) | 관리자 풀 스펙 개요 | 출시 전 8C만 구현, 나머지는 출시 이후 |
| [PHASE_8_BILLING.md](PHASE_8_BILLING.md) | **구독제 및 결제 시스템 [보류]** | 추후 버전 재개 (`#106`, [BILLING_DEFERMENT.md](../../backend/BILLING_DEFERMENT.md)) |

위 표의 Phase별 worktree 사용은 과거 병렬 개발 방식이다. 현재는 사용자와 합의한 병렬·격리 작업에만 별도 worktree를 사용한다([../../AGENT_COLLABORATION.md](../../AGENT_COLLABORATION.md)).
