# ClassTime 2.0 클라우드 데이터베이스 구조

## 시스템 경계

```mermaid
flowchart TD
  E[ClassTime Editor] --> W[Cloudflare Workers API]
  S[ClassTime Student] --> W
  E --> L[Local editing and runtime]
  S --> L
  W --> A[Supabase Auth]
  W --> D[Supabase PostgreSQL]
  W --> R[Private Cloudflare R2]
  W --> M[Resend]
  W --> P[Payment provider - not selected]
  W --> G[Trusted grading - not implemented]
```

학생/교사 프로그램은 로컬에서 코드를 편집·실행한다. DB는 계정, 권한, 게시, 학습 메타데이터 및 결제 원장을 관리하고 실제 파일은 R2에 저장한다. Workers API, 결제대행사, 공식 채점 실행기는 아직 구현되지 않았다.

## 주요 ERD (전체 FK는 [FOREIGN_KEYS.md](FOREIGN_KEYS.md))

```mermaid
erDiagram
  AUTH_USERS ||--|| PROFILES : creates
  AUTH_USERS ||--o{ USER_ROLES : has
  PROFILES ||--o| BILLING_ACCOUNTS : individual_owner
  BILLING_ACCOUNTS ||--o{ SUBSCRIPTIONS : subscribes
  PLANS ||--o{ PLAN_FEATURES : grants
  FEATURES ||--o{ PLAN_FEATURES : defines
  SUBSCRIPTIONS ||--o{ SUBSCRIPTION_ADDONS : includes
  BILLING_ACCOUNTS ||--o| ORGANIZATIONS : funds
  ORGANIZATIONS ||--o{ ORGANIZATION_MEMBERS : contains
  ORGANIZATIONS ||--o{ ORGANIZATION_ACADEMIC_YEARS : contains
  ORGANIZATION_ACADEMIC_YEARS ||--o{ ORGANIZATION_GRADES : contains
  ORGANIZATIONS ||--o{ ORGANIZATION_CLASSES : contains
  ORGANIZATION_CLASSES ||--o{ ORGANIZATION_CLASS_MEMBERS : assigns
  BILLING_ACCOUNTS ||--o{ LICENSES : assigns
  BILLING_ACCOUNTS ||--o{ WORKSPACES : owns
  WORKSPACES ||--o{ LESSONS : contains
  LESSONS ||--o{ PROBLEMS : contains
  WORKSPACES ||--o{ WORKSPACE_SHARES : grants
```

```mermaid
erDiagram
  WORKSPACES ||--o{ PUBLICATION_SNAPSHOTS : captures
  WORKSPACES ||--o| PUBLICATIONS : publishes
  PUBLICATION_SNAPSHOTS ||--o{ PUBLICATION_SNAPSHOT_PROBLEMS : contains
  PUBLICATIONS ||--o{ JOIN_CODES : issues
  PUBLICATIONS ||--o{ ENROLLMENTS : enrolls
  ENROLLMENTS ||--o{ STUDENT_PROGRESS : tracks
  STUDENT_PROGRESS ||--o{ PROBLEM_ATTEMPTS : records
  STUDENT_PROGRESS ||--o{ SUBMISSIONS : submits
  SUBMISSIONS ||--o{ GRADING_RUNS : grades
  SUBMISSIONS ||--o{ GRADES : records
  WORKSPACES ||--o{ STORAGE_OBJECTS : owns
  STORAGE_OBJECTS ||--o{ STORAGE_OBJECT_DEPENDENCIES : references
  WORKSPACES ||--o{ WORKSPACE_VERSIONS : versions
  WORKSPACES ||--o{ WORKSPACE_BACKUPS : backs_up
  STUDENT_PROGRESS ||--o{ STUDENT_CODE_VERSIONS : versions
```

```mermaid
erDiagram
  BILLING_ACCOUNTS ||--o{ BILLING_INVOICES : receives
  BILLING_INVOICES ||--o{ BILLING_INVOICE_ITEMS : contains
  BILLING_INVOICES ||--o{ PAYMENTS : attempts
  PAYMENTS ||--o{ PAYMENT_REFUNDS : refunds
  BILLING_INVOICES ||--o| BILLING_INVOICE_FULFILLMENTS : fulfills
  BILLING_INVOICE_ITEMS ||--o| SUBSCRIPTION_ADDONS : applies
  PROMOTIONS ||--o{ PROMOTION_REDEMPTIONS : redeems
  PROFILES ||--o{ SUPPORT_TICKETS : requests
  SUPPORT_TICKETS ||--o{ SUPPORT_MESSAGES : contains
  SUPPORT_TICKETS ||--o{ SUPPORT_TICKET_EVENTS : tracks
  PROFILES ||--o{ PRIVACY_REQUESTS : requests
```

이 그림은 핵심 도메인 관계의 요약이며, 복합 FK, 삭제 제한, nullable 관계 등 정확한 제약은 전체 FK 목록 및 마이그레이션을 기준으로 한다.

## 핵심 데이터 흐름
1. Auth 가입 → profiles + student 역할 → 교사 역할 승인 → 개인 billing account 또는 기관 소속.
2. 교사 draft 작성 → draft_revision 증가 → R2 학생용/비공개 manifest 예약/검증 → 동일 편집 버전의 snapshot 생성·seal → publication 활성화 → 참여 코드 발급.
3. 학생 참여 승인 → 현재 게시 버전의 visible problem → progress 및 R2 코드 저장 → attempt → submission → grading run → official grade. 게시 버전 갱신 시 기존 코드/점수/횟수 보존.
4. 저장 공간은 계정 단위 공유. 예약/ready/delete_pending을 과금 용량에 포함하고, 실제 삭제 완료 및 참조 검증 후 회수한다.
5. 청구서 → 결제 제공자 검증 → DB payments 성공 기록 → 구독/부가상품/fulfillment 원자 처리. 환불은 별도 검토.
6. 운영 문의/공지/장애/이메일/자동화/감사/개인정보 요청을 별도 관리한다.

## 성능 기준
STEP 8-6: 78개 테이블, 17개 View, 300개 인덱스. 대략 20.78MB 전체 DB 측정값. 임시 데이터 125,000행의 단순화한 쿼리 실행 계획 비교 및 실제 스키마 30명·5문제·302시도 회귀 테스트를 수행했다. 동시성/네트워크 부하는 측정하지 않았다. 클라우드 동기화 30초 권장(미구현), 로컬 우선 저장, 해시가 동일하면 업로드 생략, 페이지네이션, 제한된 Realtime 구독. 잔여 FK 인덱스 알림 6건, 미사용 인덱스 알림 89건은 운영 데이터 확인 후 재평가한다.
