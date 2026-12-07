# Phase별 에이전트 전달 프롬프트

각 파일은 그대로 복사해 Claude Code나 다른 에이전트에게 줄 수 있는 **독립 프롬프트**다. 모든 프롬프트 끝에 같은 "공통 규칙"이 붙어 있다. 순서·의존 관계는 [../CLASSTIME_2_DEVELOPMENT.md](../CLASSTIME_2_DEVELOPMENT.md)를 따른다.

| 파일 | Phase | 병렬 |
|---|---|---|
| [PHASE_1_WORKER_FOUNDATION.md](PHASE_1_WORKER_FOUNDATION.md) | 1 Worker 기반·인증 계약 | 2A·2B와 |
| [PHASE_2A_DESKTOP_CLOUD_FOUNDATION.md](PHASE_2A_DESKTOP_CLOUD_FOUNDATION.md) | 2A 데스크톱 클라우드 기반 | 1·2B와 |
| [PHASE_2B_WEB_ACCOUNT.md](PHASE_2B_WEB_ACCOUNT.md) | 2B 웹 계정 페이지 | 1·2A와 |
| [PHASE_3_DB_ACCESS_ACCOUNT_API.md](PHASE_3_DB_ACCESS_ACCOUNT_API.md) | 3 DB 접근·계정 API | – |
| [PHASE_4A_STORAGE.md](PHASE_4A_STORAGE.md) | 4A 저장소 | 4B·4C·7·9와 |
| [PHASE_4B_ORGANIZATIONS.md](PHASE_4B_ORGANIZATIONS.md) | 4B 교육기관 | 4A·4C·7·9와 |
| [PHASE_4C_WORKSPACE_SYNC.md](PHASE_4C_WORKSPACE_SYNC.md) | 4C 초안 동기화 | 4A·4B·7과 |
| [PHASE_5_PUBLICATION_ENROLLMENT.md](PHASE_5_PUBLICATION_ENROLLMENT.md) | 5 게시·참여 | 7·8·9와 |
| [PHASE_6_LEARNING_SUBMISSION.md](PHASE_6_LEARNING_SUBMISSION.md) | 6 학습·제출·재채점 | 7·8·9와 |
| [PHASE_7_EMAIL.md](PHASE_7_EMAIL.md) | 7 이메일 | 4~6과 |
| [PHASE_8_BILLING.md](PHASE_8_BILLING.md) | 8 결제 | 결제사 결정 후 |
| [PHASE_9_ADMIN_OPERATIONS.md](PHASE_9_ADMIN_OPERATIONS.md) | 9 관리자·운영 | 4~8과 |
| [PHASE_10_PRODUCTION_RELEASE.md](PHASE_10_PRODUCTION_RELEASE.md) | 10 운영·릴리스 | 결정 후 |

병렬 세션이 같은 체크아웃을 쓰지 않도록 Phase마다 별도 worktree를 쓴다([../../AGENT_COLLABORATION.md](../../AGENT_COLLABORATION.md)).
