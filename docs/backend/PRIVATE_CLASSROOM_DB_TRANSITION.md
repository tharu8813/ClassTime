# 비공개 운영 DB 권한 전환 및 검증 계획

2026-12-10 / #140, #143, #118. **설계 및 배포 차단 조건. 실행된 마이그레이션이 아니다.**

## 현재 확인된 경계

- Worker: #159에서 단일 승인 UUID 검사를 교사 전용 경로 및 admin에 추가. 후속 Worker 변경은 저장소의 교사용 쓰기/삭제/사용량/비공개 읽기와 게시 승인 파라미터를 보호한다.
- DB: `20261208130100_classtime_workspace_api_rpcs.sql` 및 `20261209100100_classtime_publication_enrollment_rpcs.sql`의 교사/워크스페이스 권한, `20261209120000_classtime_storage_phase6_scope_rpcs.sql`의 저장소 RPC는 기존 역할, 공유, 소유권, 수강 상태를 검사한다.
- `api.get_storage_object_for_actor`는 교사/공유 권한 경로와 학생 수강 경로를 합쳐 판단한다. 학생이 정상적으로 읽는 공개 manifest, workspace_file, library 및 자기 풀이/제출을 막지 않으면서 비지정 교사의 과거 권한 경로를 제거하려면 DB에서 분리해야 한다. 공용 공지 조회 또한 staff/student 분기 검토 필요.
- `public.publications.approval_required`는 과거 기본 false. `api.set_publication_state`는 NULL이면 기존 값을 유지한다. Worker가 true를 보내도 이미 존재하는 게시 및 코드로 신규 학생이 자동 승인되는 경로는 아직 닫히지 않았다.
- 위 사실은 저장소 SQL에서 확인한 내용이며 원격 적용 상태를 뜻하지 않는다.

## 다음 새 마이그레이션의 필수 조건

1. 로컬 disposable Supabase에서 CLI 도움말을 확인하고 `supabase migration new <name>`으로 생성한다. 적용된 migration과 manifest 원본은 수정하지 않는다. 새 migration을 검토하고 pending 목록/해시를 갱신한다. 기존 migration 전부 replay 및 회귀를 통과해야 한다.
2. DB의 신뢰된 단일 운영자 지정 방식을 확정한다. private schema에 단일 UUID 설정을 보관하는 방식 또는 기존 권한 모델의 동등한 안전한 대안을 검토. 실제 UUID 값은 별도 사용자 승인으로 등록하고 Worker binding과 일치 확인. 누락 시 privileged 접근 fail-closed; authenticated/anon은 설정을 읽거나 수정할 수 없어야 한다. service_role 이외의 staff RPC 직접 실행 권한 검사. 운영자 ID 일치만으로 기존 teacher/admin 권한, 소유권, 세션 검사 우회 금지.
3. 전역 teacher/admin role 및 기관/공유 권한 기반 helper/정책 전체를 조사하고, 비지정 계정은 해당 staff 경로를 얻지 못하게 한다. 학생 수강 권한과 본인 데이터 접근은 유지한다. 기존 RLS, 직접 RPC 권한, SECURITY DEFINER search_path 및 EXECUTE ACL을 유지/강화한다. 역할·공유·기관·워크스페이스 기록을 일괄 삭제하지 않는다. 별도 설정 초기화 및 로컬 fixture로 기존 역할/소유권 테스트도 보존한다.
4. publication 승인 필드의 새 기본값 true와 DB 수준 opt-out 차단을 구현한다. 기존 publication의 false는 true로 보정하되 trigger/설정 revision 및 기존 스냅샷·코드 보존 검증. 기존 active enrollment를 일괄 pending/삭제하지 않는다. 기존 active 학생은 실제 사용 전에 운영자가 승인 상태를 검토할 대상으로 분리한다. 신규/재가입/거절·차단 후 재시도/동시 join의 상태 전이를 SQL에서 확인하고 승인 없이 active가 되는 경우 차단한다. 기존 join code에도 동일하게 적용되어야 한다.
5. 동시 접근, stale client 및 API idempotency를 고려한다. 이미 발급된 코드의 권한은 DB가 판단하고, UI에서 승인 체크박스를 숨기는 것만으로 완료 처리하지 않는다. DB replay + Worker integration + 실제 dev test는 구분한다.

## 테스트 및 운영 차단 조건

| 시나리오 | 기대 결과 |
| --- | --- |
| 지정 계정 + 기존 role/권한 | 관리 허용 |
| 지정 계정이나 role 없음 / 세션 해지 | 거부 |
| 비지정 teacher/admin/기관 관리자/공유 사용자 | teacher-only API 및 DB/RPC 직접 접근 거부 |
| 미설정 / 불일치 DB·Worker UUID | staff 거부, 운영 중단 및 구성 오류 해결 |
| 학생 A의 파일·진도·수강 | 기존 권한 내 정상 동작 |
| 학생 A가 B의 파일/제출 또는 교사용 비공개 자료에 접근 | 거부 |
| 미승인 학생의 공개 manifest/라이브 자료/공지/진도 접근 | 거부 |
| 기존 승인된 학생, 재게시, 학습 이어하기 | ID/코드/제출/진도 보존 |
| approvalRequired=false 또는 생략, 구버전 코드 | 신규 가입 pending |
| 차단·거절 후 재가입, 동시 join, 재시도 | 승인 우회/중복 방지 |
| 기존 migration archive, schema contract, 권한/RLS regression | 통과 |

원격 DB 변경/실제 운영자 지정/Worker·Pages 배포는 별도 승인 전 금지. 로컬 CLI가 없는 원격 GitHub 세션에서 SQL 적용 또는 새 migration 이력을 추정하지 않는다. 테스트에는 가짜 UUID/계정만 사용한다. 실제 학생 데이터 조회 없이 집계 및 스키마 수준에서 전환 영향도를 검토한다.

## 승인 강제 SQL 검토본 (2026-12-10)

`supabase/review/private_classroom_approval.sql`은 CLI 생성 전 검토용이며 migration ledger에 포함되지 않는다. 최신 8A/5D 함수의 기존 권한, 한도 및 상태 가드를 유지하면서 승인-only 전환, 기본값/제약, 신규 및 재참여 pending을 제안한다. `cloud-database-replay.yml`은 기존 replay와 회귀를 실행한 뒤 별도 트랜잭션에서 legacy fixture → 검토본 → 회귀 → ROLLBACK 순서로 실행한다. CI 성공만으로 실제 배포하지 않는다. 단일 DB 운영자 지정, 혼합 storage/공지 권한은 별도 미완료. CLI에서 정식 migration 생성 및 테스트, 승인된 점검 시간에 실제 적용이 필요하다.

## 단일 운영자 SQL 검토본

`supabase/review/private_classroom_owner.sql`은 운영자 미설정 시 닫히는 private 단일 행 설정, 기존 staff helper 7개(워크스페이스 읽기·편집·채점·소유·수강 조회·관리자·저장소 staff scope) 및 생성/목록 RPC에 기존 권한 AND 운영자 조건을 제안한다. 설정은 DB 관리자만 변경하고 service_role은 읽기만 가능하게 한다. 기존 역할·공유·워크스페이스를 삭제하지 않으며 학생 storage fallback은 그대로 유지한다. 승인 후보와 함께 별도 일회용 DB transaction에서 기존 공유/교사/관리자 차단, 미설정/단일 행, 학생 manifest 접근 및 pending 차단을 검증한다. 전체 DB 권한 전환 완료는 아니다: 공지 조회/다른 staff RPC 및 Worker의 직접 service_role 접근, 기관·관리 기능 전체 조사, 설정 일치 확인과 실제 배포 절차가 추가로 필요하다. 실제 owner UUID를 커밋하지 않으며 CLI 생성 정식 migration은 후속 작업이다.

### 운영 플래그 및 공지 경계 후속 검증

기존 `api.list_announcements`는 staff edit/grade helper와 별도의 active/completed 수강 경로를 사용한다. owner 후보와 함께 승인 학생 조회, 미승인·기존 교사 거부, 철회 공지 비노출 및 기존 교사 기록 유지, anon/authenticated 직접 RPC 거부를 검증한다. 관리자 generic flag PATCH는 결제/무료 정책 전환 및 자동 이메일/정리 활성화를 막고 이메일/정리 긴급 중지는 허용한다. 기존 플래그 실제 값은 바꾸지 않는다. Worker의 직접 privileged DB 호출은 아직 DB owner 설정 일치 검증 및 원격 검증 대상이다.

## CLI 마이그레이션 승격 리허설 (2026-12-10)

Cloud database replay CI의 일회용 checkout에서 기존 전체 migration replay 및 종전 정책 회귀를 먼저 실행하고, 고정된 Supabase CLI 2.79.0의 `migration new classtime_private_classroom_rehearsal`로 새 파일을 생성한다. CLI 생성 버전이 기존 SQL보다 최신인지 확인하고 승인/owner 검토본을 순서대로 결합한다. 동일 생성 파일을 legacy fixture 전환 트랜잭션에서 검증한 뒤 rollback하고, `migration up --local`로 실제 일회용 DB 이력에 적용한다. 이력 등록 및 새 운영자/학생 권한, 미설정 시 fail-closed, 새 참여 승인 강제, private 자료 접근 차단, blocked 재참여 차단, fixture rollback을 별도 확인한다. 성공한 파일은 CI artifact로만 7일 보관한다.

이 단계는 정식 migration 커밋/manifest 갱신이나 원격 적용이 아니다. 기존 3개 pending migration 포함 전체 replay가 선행된다. 기존 schema_contract 및 과거 정책 회귀를 삭제/완화하지 않으며 전환 전 검증과 전환 후 비공개 정책 검증을 구분한다. 결과 및 생성 SQL 검토 후 CLI 생성 버전의 정식 파일을 별도 PR로 승격하고 manifest pending에 등록할 필요가 있다. Worker의 직접 privileged 호출과 DB/Worker owner 일치, 기존 승인 학생 검토, 로컬/원격 실제 GUI 검증은 남아 있다. 운영자 ID 등록, remote migration up/db push/repair 및 원격 배포는 별도 승인 전 금지.

### CLI 트랜잭션 및 운영자 설정 일치 검증

첫 #188 리허설에서 CLI 생성과 legacy rollback은 성공했지만 실제 `migration up --local`은 SQLSTATE 25P01 (LOCK TABLE requires transaction block)으로 실패했다. 생성 파일을 명시적 BEGIN/COMMIT으로 감싸 잠금과 권한 전환을 동일 트랜잭션으로 실행하도록 수정했다. legacy fixture 검증은 검증된 파일의 첫 BEGIN과 마지막 COMMIT만 제외하고 동일 본문을 외부 rollback 트랜잭션으로 실행한다. 원격 적용은 하지 않았다. CLI 재검증 성공 전 정식 마이그레이션으로 승격하지 않는다.

owner SQL 검토본에 `api.classroom_owner_matches(p_actor_id uuid) returns boolean`을 추가했다. SECURITY INVOKER, 빈 search_path, service_role EXECUTE만 허용. UUID 원문은 반환하지 않는다. 빈 설정/NULL/비지정 교사/학생은 false, 지정 계정 일치는 true. 기존 역할·소유권·세션 검사를 대체하지 않는다. Worker의 staff-only 요청과 혼합 경로에서 이미 검증된 JWT subject 및 Worker binding 확인 이후 이 RPC를 호출하고 오류/불일치 시 fail-closed하도록 연결하는 작업은 아직 남아 있다. 권한 검토본과 실제 CLI 적용 후 SQL 회귀에 모두 검사 추가.

## 정식 pending SQL 및 Worker 일치 검사 (2026-12-10)

#188의 성공한 Cloud database replay (run 48471169312, artifact 16366581818)에서 CLI가 생성한 `supabase/migrations/20261210042218_classtime_private_classroom_rehearsal.sql`을 생성 당시의 정확한 bytes로 복원했다. SHA-256 `39cab6bbbb57d0501306a8cc150dbf9d6d2e134e5dff338ab2b15b5eceb92439` 일치 확인 후 manifest pending에 추가한다. 이름의 rehearsal 및 파일 내 review-only 주석은 검증한 바이트를 보존하기 위해 유지한다. **원격 적용 미승인**. 원격 50개, pending 4개, 로컬 baseline 1개로 총 55개. 기존 적용 SQL/remote ledger는 변경하지 않는다.

DB replay는 이 파일을 잠시 runner 임시 경로에 옮겨 과거 54개 SQL과 기존 회귀를 검증하고, 복구한 동일 bytes를 legacy fixture 전환 rollback 및 실제 local migration up에 사용한다. Worker integration도 과거 계정/결제 보류 관련 회귀를 먼저 실행하고, migration 적용 후 synthetic owner를 DB 관리자 경로로 등록한 실제 PostgREST workspace/storage 통합을 실행한다. 실제 학생/운영자 없음. 변경 후 CI 통과를 별도 확인해야 한다.

Worker staff-only 경로는 JWT 및 live session 검증, binding 일치 후 server-only `api.classroom_owner_matches`의 정확한 boolean true가 필요하다. 기존 DB 역할/소유권 검사 유지, admin 불일치 감사 처리 유지. 혼합 storage read 및 announcement read에서는 DB owner인데 Worker binding이 불일치할 때 기존 staff fallback 사용을 막고, 비운영자는 기존 enrollment 범위 검사를 거친다. RPC 미배포/오류/비정상 응답 시 접근을 허용하지 않는다. 요청 간 결과 캐시 없음. 별도 DB 호출의 순간적인 구성 변경까지 원자적으로 보장하는 것은 아니므로 owner 변경은 서비스 중단 및 검증 후에만 수행한다. 이미 발송된 요청과 모든 legacy service-role 경로에 대한 포괄적 보안 감사는 별도다. 원격 DB 적용, owner 등록 및 Worker 배포 승인 전 학생 사용 금지.
