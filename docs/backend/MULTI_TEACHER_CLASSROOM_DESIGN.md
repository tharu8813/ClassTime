# ClassTime 2.0 관리자 승인형 다중 교사 전환

2026-12-10 사용자 요청. 추적: [#201](https://github.com/tharu8813/ClassTime/issues/201). 기존 단일 교사 정책의 **목표를 변경**한다. 이 문서는 설계 및 구현 수락 조건이다. 현재 런타임과 원격 상태는 변경하지 않는다. 새 정책이 원격에서 강제된다고 주장하지 않는다. 기존 무료 비공개 교육, 학생 참여 승인, 결제·공개 상용 출시·기관 운영 보류, DEVFLOW_STOP 유지.

## 기존 구현과 재사용

- public.profiles, public.user_roles (student/teacher/admin), Auth 신규 사용자 기본 student 부여, live session, desktop safeStorage 및 계정별 cache.
- public.workspace_shares(workspace_id,grantee_user_id,granted_by,permission,created_at,revoked_at), permission=clone/edit/grade. 기존 설명은 edit/grade에 Education 기관 라이선스가 필요하므로 무료 개인 강의 공동 관리에 그대로 적용 불가. 실제 guard/entitlement/trigger/RPC를 전수 조사하고 최소 새 migration으로 수정. 기존 share 데이터 자동 활성화 금지.
- web/admin 기존 개요, 모니터링, 플래그, 장애, 공지, 문의, 최소 계정 정보 및 제한, 개인정보 요청, 오류·감사 로그. 현재 브라우저 개발용 수동 access token 입력; 사용자용 로그인으로 교체해야 함.
- workers/api/src/services/admin.ts assertServiceAdmin은 owner agreement + admin role, routes/admin.ts는 live session/rate limit. DB private.is_service_admin도 singleton owner로 제한됨.
- 20261210042218_classtime_private_classroom_rehearsal.sql 및 Worker classroom-owner middleware는 단일 UUID 강제. 기존 migration bytes/ledger 변경 금지. 새 DB+Worker+UI 권한 모델을 검증하기 전 제거하지 않는다.

## 제품 동작 및 기본값

1. 회원가입: 신규/기존 본인 계정이 Auth 이메일 확인 후 교사 신청(이름, 이메일, 최소 신청 사유 선택). 가입 Auth identity와 활성 teacher 권한은 별개. 기존 student 역할은 그대로 유지할 수 있으나 Editor 온라인 권한 없음. pending/approved/rejected/withdrawn; 승인 후 teacher 상태 active/suspended/revoked. 비밀번호는 Supabase Auth만 처리한다. 신청자 직접 역할 설정, metadata 역할 신뢰, 관리자 자기 등록 금지.
2. 관리자 승인: 기존 단일 관리자 UUID + DB 관리자 등록/역할 + live session + 별도 관리자 이메일 확인 증명. 승인/거절/정지/해제/철회에 감사 이벤트를 같은 DB 트랜잭션으로 작성; 이메일 재확인 및 현재 계정 상태를 검사. 동시 중복 승인과 재전송 멱등성, 정지·철회 후 즉시 온라인 권한 거부. 기존 legacy teacher 역할만으로 활성 교사가 되지 않도록 승인 ledger가 필요하다. 실제 기존 계정 승격 및 최초 관리자 등록은 별도 승인.
3. 공동 관리: 개별 강의는 기존 workspace에 매핑. 소유 교사가 승인된 교사를 이메일 정확 일치 또는 승인 교사 식별자로 지정하고 초대; 받은 교사가 로그인 후 수락/거절. 수락 전 권한 없음. 만료/취소/재전송/중복/철회 상태, 수락자 verified UUID 및 현역 교사 검증, 초대 공개 검색·학생 코드 교사 승격 금지. 기존 workspace_shares는 수락된 edit/grade grant에 재사용 검토. 초대는 별도 상태 모델, 재초대에 이전 토큰/권한 부활 금지. 무료 개인 강의 한정, 기존 기관/유료 기능을 활성화하지 않는다.
4. 기본 공동 관리자는 해당 강의에서 내용 편집, 게시, 학생 승인·차단, 제출/공식 채점, 공지(편집 및 채점 권한 조합) 가능. 소유자만 교사 추가/제거, 강의 영구 삭제, 소유권 변경(초기 버전 미지원), 비용/저장소 계정 설정. 공동 관리자가 자신/타인 권한을 확장할 수 없음. 보기/채점만 등 세부 역할은 별도 옵션으로 설계; 우선 공동 관리 권한을 명시적으로 부여한다.
5. Editor는 내 강의/공동 관리 강의, 초대 받은 강의, 참여 교사 탭과 승인 대기 UI. 두 교사가 같은 강의 수정 시 기존 draft_revision/If-Match 경합과 재동기화 활용. 충돌 덮어쓰기 금지. 제거된 교사는 다음 온라인 요청부터 차단, 저장된 로컬 복사본 원격 회수 보장 없음. 계정별 캐시 격리, 비공개 자료/정답의 학생 노출 금지.
6. 서비스 관리자 웹: 기존 web/admin을 확장. 별도 관리자 경로 또는 후보 admin-dev.class-time.app(도메인 생성/DNS/Pages 배포 미승인). 이메일+비밀번호 로그인, 계정 이메일 확인 필수, 새 관리자 세션에서 별도 이메일 확인 코드(제안: 단일 사용, 5분 만료, 5회 시도 제한, 재전송 쿨다운 및 일일 한도, 세션/사용자/목적 바인딩, 서버 비밀 HMAC, 발급/소비 원자적, 이메일 변경/세션 해지 시 무효). 구체적 인증 provider 구현은 최신 Supabase/Resend 문서 및 설정 검증 후 확정. OTP는 이메일 인증이지 피싱 방지 MFA 보장이 아님; TOTP 추가 선택 검토. 코드 평문 DB/log/URL 금지, 재사용·다른 session 탈취 거부. 일반 관리자 API는 검증된 live JWT + UUID allowlist + admin DB role + 유효한 추가 인증 증명 강제. 비밀번호 재설정/로그아웃/세션 종료, 브라우저 자동 로그아웃; 기존 메모리 토큰 원칙 유지 또는 검토된 HttpOnly Secure SameSite 세션 설계 + CSRF 보호. 수동 토큰 로그인 제거; 서비스 키/비밀번호를 브라우저나 repo에 넣지 않는다. 로그인 시 별도 이메일 확인을 기본으로 해석했다.
7. 관리자 메뉴: 대시보드, 교사 신청 승인/거절, 승인 교사 상태 관리, 학생 최소 계정 관리, 강의 메타데이터 및 운영 상태, 용량/사용량, 서비스 공지·점검·장애, 문의, 개인정보 요청, 감사/오류 로그, 안전한 기능 플래그, 백업 상태. 관리자 역할만으로 학생 소스/성적/숨은 테스트에 무제한 접근시키지 않는다. 임의 SQL/비밀값 표시/결제 활성화/자동 삭제/원격 배포 버튼을 제공하지 않는다. 위험 작업은 확인/감사/별도 승인. 관리자가 교사로 활동할 때도 명시적 teacher 승인 및 강의 scope 필요.

## 권한 수락 표

| 작업 | 미승인 교사 | 승인 교사(무관) | 초대 수락 공동 관리 | 강의 소유자 | 서비스 관리자만 |
|---|---|---|---|---|---|
| 교사용 온라인 기능 | 거부 | 허용(자기 강의) | 허용(공유 범위) | 허용 | 거부(teacher 별도) |
| 타인 강의 조회/수정/게시 | 거부 | 거부 | 부여 범위만 | 자기 강의 | 거부 |
| 학생 참여/채점/비공개 파일 | 거부 | 자기 강의만 | 부여 범위만 | 자기 강의 | 거부 |
| 교사 초대/철회 | 거부 | 자기 강의만 | 거부 | 허용 | 운영상 제한/계정 조치만 |
| 강의 삭제/소유권 | 거부 | 자기 강의만 | 거부 | 삭제 확인/이전 미지원 | 별도 운영 절차 |
| 교사 계정 승인/정지/철회 | 거부 | 거부 | 거부 | 거부 | 추가 인증 완료 후 허용 |
| 서비스 운영 API | 거부 | 거부 | 거부 | 거부 | 추가 인증 완료 후 허용 |

학생 접근은 기존 enrollment scope, 게시된 자료, 본인 진도/제출만 유지한다.

## 구현 순서와 cutover

A. 이 문서 및 정책 전환 기록. #200 백업 PR은 독립 유지. #185 Pages 자동 배포 HOLD. 아래 단계는 미구현.
B. DB schema/권한: 실제 기존 role/approval/share/guard/entitlement 조사. 신규 승인/초대 상태와 감사/제약/RLS, service-role만 호출하는 RPC, race/idempotency. 새 migration은 기존 55개 replay 및 기존 pending 4개를 건너뛰지 않고 후속으로 검증. singleton 관리자는 유지하고 교사 scope 분리; 기존 데이터/승인된 학생 enrollment 및 legacy share 보존. 기본 비활성 전환 장치 및 기존 정책 회귀, 새 정책 로컬 matrix. 원격 DDL 금지.
C. Worker 인증/승인 API: 기존 admin API guard 및 live session, 이메일 확인 증명/발송 제한, 승인/철회/초대/수락/거절/목록, tenant scope RPC. /v1/me 역할 상태/entitlements 및 legacy routes/storage/mixed read/idempotency/cron/direct service-role paths 일관성. Worker/DB 전환 불일치 시 fail closed. 새 teacher 권한 활성화 이전 관리자 인증 및 DB 검증 필수. OpenAPI, contracts, fake + local DB integration.
D. 계정 웹/관리자 웹: 가입/인증/승인 대기/거절 상태, 관리자 로그인 및 코드 검증, 승인 큐, 관리 메뉴, 세션 삭제, CSP/no-store/로그 보호. Mock email 및 로컬 테스트; 실제 SMTP/메일/페이지 배포 금지.
E. Editor UX: 초대, 참여 교사, 내/공유 강의, 권한 상태, offline/sync/revision, 기존 Student/Editor IPC 및 보안 회귀. 실제 2교사+2학생 테스트; 두 PC GUI 검증.
F. 통합: DB+R2 합성 복구와 감사 기록, 기존 학생 승인/학습/채점 유지, Windows 패키지, 문서/Skills/가이드. 전환 순서/복구 및 backup, 실제 관리자 ID/계정/메일/도메인/배포/데이터 적용은 각각 승인 전 금지. 단일 교사 제한을 먼저 풀어 실제 권한 공백을 만들지 않는다.

## 필수 부정 테스트

미인증/미승인/거절/정지 교사, 다른 강의 UUID 추측, 이전 share/만료 초대, 다른 수락자, 중복/동시 요청, 초대 철회 및 승인 취소 후 기존 JWT/cache/다운로드, student vs teacher 혼합 읽기, 직접 RPC 호출, 관리자 비밀번호만 통과/이메일 코드 만료/재사용/다른 session/메일 변경, 마지막 관리자 보호, 역할 자기 승격, 이전 idempotency replay, 공동 편집 충돌, 학생 기존 등록/자료/성적 보존. 실제 계정이나 민감 데이터를 fixture로 사용하지 않는다.

DEVFLOW_STOP: 원격 DB/Worker/R2/Pages/DNS/Secret/실제 사용자 이메일·데이터/비용 변경은 별도 승인. 개발용 새 PR과 격리 CI만 진행한다.


## Phase B1 검토용 DB 기반

supabase/review/multi_teacher_foundation.sql과 multi_teacher_foundation_regression.sql: teacher_applications, approved_teachers, classroom_teacher_invitations 상태 모델/외래 키/제약/인덱스/서버 전용 조회 ACL 및 has_reviewed_teacher_approval 후보 조건. 55개 기존 마이그레이션 적용 후 하나의 rollback 트랜잭션에서 fixture로 검증하고 복구 테스트 전에 원상태 확인. 기존 user_roles, singleton, workspace_shares 및 기관 라이선스 guard 변경 없음. 신규 migration 또는 운영 RPC 아님. 이 단계의 제약은 행 단위 상태 일관성만 보호하며 관리자 확인/이메일 인증/상태 전이/감사/멱등성/동시성/초대 수락 권한은 후속 RPC에서 강제해야 한다. 실제 role 부여/초대 활성화 없음. 계정 삭제 시 FK restrict 영향 및 보존/삭제 정책은 승격 전에 검토. CI 미검증, DEVFLOW_STOP.


## Phase B2 검토용 승인 상태 전이

`multi_teacher_approval_lifecycle.sql` 및 회귀 SQL: 이메일 확인·live session, singleton 관리자 역할 + 세션/현재 이메일/만료에 바인딩된 추가 인증 증명, 중복 신청·승인 재시도, 승인/거절, 정지/복귀/철회 및 감사 로그를 하나의 트랜잭션으로 검토한다. 상태 변경 시 pending/accepted 초대를 취소/철회하며 revoked에서 자동 재활성화하지 않는다. 철회는 기존 teacher 역할 삭제 트리거를 활용해 기존 의존 권한을 철회하고 student 역할을 유지한다. 철회 후 재가입은 명시적 정책 검토 대상. 합성 proof의 유효 기간은 코드 자체 만료와 별개인 최대 30분(검토값). 증명은 fixture에서만 삽입하며 실제 이메일 OTP 발급/검증/시도 제한/재인증 또는 JWT 검증 기능이 아니다. 모든 새 변경 함수와 proof table은 DB 소유자 전용, service_role 포함 외부 호출/쓰기 금지. 운영 서비스에 노출할 RPC가 아니며 실제 발급·JWT 검증·권한 최소화·경합/감사/세션/권한 전환을 후속 구현 및 검증해야 한다. B1/B2는 각각 rollback, 기존 55 migration backup test 유지. CI 미검증. DEVFLOW_STOP.


### B2 감사 코드 호환 수정

CI 48568386362에서 기존 `private.guard_audit_metadata()`가 decision 키를 차단했다. 감사 허용 목록은 수정하지 않는다. 검증된 enum을 action 코드(`teacher.application.approved/rejected`, `teacher.status.active.suspended` 등)로 표현하고 details는 빈 JSON object로 유지한다. 승인 재시도 중복 감사 및 거절/정지/복귀/철회 감사, 금지된 메타데이터 실패 시 주변 상태 변경 rollback을 검사한다. 실제 발급 구현에서는 이메일 변경 후 이전 주소로 복원해도 과거 proof가 부활하지 않도록 변경 이벤트/세션 재인증으로 무효화해야 한다(현재 fixture 비교는 현재 이메일 hash 일치만 검토). CI 재검증 필요. DEVFLOW_STOP.


### B2 승인 직후 상태 검증 수정

CI 48571203860은 기존 감사 allowlist 오류를 지나 첫 승인 후 `Teacher approval failed`에서 중단됐다. 쓰기 함수와 STABLE 권한 조건이 동일 IF SQL expression에 존재하여 호출 쿼리 시작 snapshot을 읽을 가능성이 있다([PostgreSQL 17 function volatility](https://www.postgresql.org/docs/17/xfunc-volatility.html)). 쓰기 결과를 먼저 변수에 대입한 뒤 별도 SQL command에서 반환값, 실제 신청/승인 상태, 역할 및 초대 기록을 검사하도록 모든 관련 테스트를 분리한다. 권한 함수의 volatility, 쓰기 로직, 감사 allowlist는 그대로 유지한다. 실패 시 상태 enum 및 role 존재 여부만 출력한다. 원인 확정은 다음 CI에서 판단한다. DEVFLOW_STOP.


## Phase B3 강의별 공동 관리 검토

#204 head e81d77f Cloud replay 48573900955 job 149249070911 B1/B2/55-migration 복구 PASS, 전체 CI 성공. B3 `multi_teacher_course_collaboration.sql`과 회귀 SQL은 무료 개인 workspace에 한정한 후보 권한 검사, 초대/수락/거절/취소/철회, 7일 만료(제안값), 세션 및 현역 승인 확인, 감사 코드, 동일 응답 중복 방지 및 재초대 ID 분리를 검토한다. 관리자 전용 역할만으로 교육 접근 불가. 수락 기록을 후보 멤버십으로 사용하며 기존 workspace_shares에는 edit/grade를 쓰지 않는다(기관 Education guard 보존). 기존 clone share로 후보 권한 부여하지 않음. 소유자/수락 교사/무관 교사/미승인 및 다른 세션/철회/정지/만료/강의 삭제를 검사한다. B2 초대 종료 시간을 clock_timestamp()로 맞춰 동일 트랜잭션의 새 초대 제약 위반을 예방한다. 모든 새 함수 DB 소유자 전용, rollback. 승인된 다른 교사의 실제 강의 생성 API, 개인강의 공유 데이터 모델 최종 결정, Worker/R2/DB 전체 권한 가드 연결, 이메일 초대 전달, 동시 트랜잭션 경쟁, 세션/계정 변경 타이밍, 실제 권한 부여 및 새 migration은 미검증/미구현. 소유자 잠금과 초대 만료/취소 정책은 후속 운영 검토. DEVFLOW_STOP.


### B3 회귀 SQL 변수 충돌 수정

CI 48577538484 job 149262009610은 B1/B2와 초대 수락/권한 검사를 지나 중복 수락 감사 검사에서 PL/pgSQL `action` 변수와 audit_logs.action 열 이름의 모호성으로 실패했다. 반복 변수를 permission_name으로 변경하고 감사 열을 별칭으로 한정한다. 기존 권한 검사/감사 조건/테스트 강도 유지. 이후 철회·만료·정지·세션 종료 검증 및 복구 테스트는 수정 CI에서 확인한다. DEVFLOW_STOP.


## Phase C1a 관리자 이메일 인증 암호학 기반

`workers/api/src/auth/admin-email-challenge.ts`와 단위 테스트: unbiased CSPRNG 6자리(선행 0 유지), 전용 32바이트 hex secret HMAC-SHA256, 관리자 UUID/session UUID/challenge UUID/서버 email identity revision/만료 시각/목적 바인딩, Web Crypto verify, 잘못된 입력·키·만료 거절. 코드 5분, 시도 5회, 재발급 60초, 계정당 일일 10회, 검증 증명 30분은 검토 정책 상수이다. 암호학 helper 자체는 시도 횟수/한 번 사용/재전송/계정별 한도/메일 전달 상태를 강제하지 않으며 실제 인증 endpoint가 아니다. C1b에서 DB transaction의 compare-and-consume 및 durable throttling, 동일 계정/세션 proof, 이메일 변경 후 이전 주소 복귀도 막는 영구 revision 변경, 현재 verified password session 검증 및 발급/전송 상태를 구현해야 한다. 전용 secret 생성/등록 및 실제 Resend 전송은 미실행. Worker route/binding/배포 설정 미변경. #205 수정 CI 및 이 PR CI 대기. DEVFLOW_STOP.


## Phase C1b 관리자 이메일 인증 DB 상태 검토

#205 Cloud replay 48580198168 / job 149271523352 공동 관리 및 기존 55 migration 복원 PASS. #206 Worker API 48580477821 / job 149272515610 crypto 단위 테스트 6/6 성공, 전체 CI 성공. `admin_email_challenge_lifecycle.sql` 및 회귀 SQL: 계정별 DB 행 lock, 60초 cooldown, rolling 24h 최대 10회 발급, 5분 만료, 최대 5회, 전달 성공 전 인증 불가, 저장 digest와 신뢰된 Worker crypto 결과의 원자 소비, 성공/실패/만료/재발급 시 digest 삭제, 30분 session-bound proof, 이메일/확인시각/비밀번호 변경 시 revision 회전 및 증명 삭제, logout 후에도 발급 quota 보존. 이메일 변경 A→B→A 회귀 포함. 기존 B2/B3 별도 rollback 테스트 유지. 새 SQL은 DB 소유자 전용 검토 함수와 합성 digest/verification 결과만 사용. 실제 인증 방식(password AMR/JWT), Resend 전달, Worker↔DB RPC, 다중 트랜잭션 경합/계정 삭제 보존, 관리형 auth.users trigger 실행 권한과 Auth API의 실제 동작, production privilege review 및 migration은 미구현/미검증. 특히 실제 auth 관리자 역할에 대한 trigger 권한을 확인하기 전 원격 적용 금지. challenge history 보존 기간 및 정리 정책 필요. CI 대기. DEVFLOW_STOP.


## Phase C2a Worker 관리자 인증 서비스 연결 기반

#207 head 7416936 전체 CI 4/4, Cloud replay 48583707629 job 149284142744 durable challenge lifecycle PASS 및 55 migration 복원 성공. Supabase JWT 공식 AMR 문서(https://supabase.com/docs/guides/auth/jwt-fields) 기준 서명 검증 후 password timestamp를 선택적으로 AuthContext에 전달(일반 JWT 접근 정책은 변경하지 않음). anonymous 또는 OAuth client claim은 관리자 password 증명에서 제외. 관리자 인증 서비스에 15분 이내 password AMR 및 만료되지 않은 JWT, 명시적 enabled/전용 secret, live admin 재검사 포트를 강제한다. issue/reserve/digest/send/finish와 verify/read/HMAC/consume 경로, 코드·이메일·digest 비노출, 실패 시 fail closed. 테스트는 fake port로만 실행. 기존 관리자 라우트와 singleton 정책 변경 없음. 현재 store/send는 인터페이스이고 실제 PostgREST RPC/Resend adapter, Auth 변경 trigger 권한 및 AMR 실제 세션 검증, DB 권한 엔진 cutover는 아직 필요. 실제 route 등록과 새 secret/메일 발송은 검증/별도 승인 전 금지. 15분 password fresh는 제안값이며 proof 30분과 구분; 운영 재인증 UX와 proof expiry 검토 필요. CI 대기. DEVFLOW_STOP.


### C2a CI fixture correction

Worker API 48586583833 job 149294635851: typecheck succeeded; seven challenge-service tests passed, 420 passed/1 failed/8 skipped overall. The signed AMR route requires live session but the default fake Supabase responds 404 to verify_live_session, producing DbError[404] and HTTP 500. Supply a specific fake HTTP RPC response, assert verified actor/session arguments on every request, and test revocation with an actual false RPC response. Keep production middleware and all AMR assertions unchanged. Bundle and audit were skipped; rerun required. DEVFLOW_STOP.


## C2b 관리자 인증 서버 전용 RPC/발송 연결 후보

#208 head 8364f00 Worker API 48589520485: 421 pass/8 skip, typecheck/bundle/audit 성공, 0 vulnerabilities. 일반 Ubuntu C# compile timeout(48589520275 job 149305199839)은 별도 재실행. 신규 rollback SQL은 private SECURITY DEFINER bridge(고정 search_path/관리자 및 live identity 확인/정해진 작업만)와 api SECURITY INVOKER wrapper를 service_role에만 허용한다. 기존 private 테이블 직접 접근 금지와 외부 client EXECUTE 금지 유지. Worker repository는 verified DbContext 및 configured owner로 고정하고 결과 DTO/상태 검사, quota mapping, retry 없는 쓰기. Resend adapter는 명시적 enable, 기존 email_dispatch, 명시적 발신자/키, 고정 형식과 challenge ID idempotency를 적용한다. CI에서는 실제 service_role SQL 및 fake HTTP만 사용. **미등록 route, 검토용 SQL**, 원격 migration/배포 없음. Bridge는 Worker crypto 결과를 신뢰하므로 서버 키 유출 방지와 최소 권한 검토가 필수. Auth trigger 실제 실행 권한, password AMR 실계정 검증, shared global email quota/suppression의 원자적 통합, send 후 계정 변경 및 provider 수락/실제 전달 차이, 동시 트랜잭션, PostgREST 실통합 및 promotion은 남아 있다. 실제 발송을 활성화하지 않는다. Supabase API grants/functions 문서 확인, changelog.md 조회 불가. DEVFLOW_STOP.


## C2c 교사 신청 및 공동 관리 서버 전용 연결 후보

#208 전체 CI 재실행 성공. #209 5/5 성공, Cloud replay 48593090557 job 149318137030 bridge 및 55 migration restore PASS, Worker API 48593091035 adapter 5/5 성공. 신규 review_teacher_bridge: verified actor/session, admin proof 및 auth user lock, 신청/본인 상태/승인 대기 100건/승인·거절/정지·복귀·철회/UUID 대상 강의 초대·응답·취소/본인 inbox 100건. 기존 B2/B3 규칙 재사용, private definer 및 api invoker service_role only, 좁은 Worker DTO, 예외 mapping. SQL rollback 회귀는 실제 service_role에서 신청, 다른 사용자/세션 격리, proof 없는 승인 차단, synthetic proof 후 승인, 범위 밖 초대 및 정지 검사. Worker fake HTTP 4 tests. 아직 route 등록, 페이지네이션, 이메일 기반 교사 검색, 관리자 전체 교사 목록, 신청 취소, 실제 공동 관리 create/publish/grade/storage ACL 전환, production Auth/PostgREST/동시성 검증 및 마이그레이션 없음. 서버 전용 검토 SQL을 실제 운영에 적용하지 않는다. DEVFLOW_STOP.


## C3a HTTP API 검토용 라우트

#210 head b9cec43 전체 CI 5/5 성공. `createMultiTeacherReviewRoutes`는 11개 신규 HTTP operation을 구현한다. 기본 운영 createApp에는 등록하지 않으며, disposable test factory에서만 명시적으로 mount. `enabled`는 서버 코드 옵션이며 클라이언트 입력으로 변경 불가. 모든 경로는 no-store, 기존 signed JWT/live session/user rate limit, 엄격한 body 및 UUID 검증, DbContext를 사용한다. 관리자 심사/계정 변경은 DB 추가 인증 증명으로 제한한다. OTP issue/verify는 실제 crypto + fake HTTP DB + fake sender 테스트만 사용. 기존 /v1/admin/* 및 /v1/me/roles:request-teacher의 동작은 변경하지 않았다.

| Method | Candidate path below /v1/multi-teacher | Purpose |
|---|---|---|
| POST | /admin/email/issue | reserve, generate, send, finish |
| POST | /admin/email/verify | verify/consume |
| POST | /application | request |
| GET | /application | own status |
| GET | /admin/applications | pending review list |
| POST | /admin/applications/:applicationId/decision | approve/reject |
| PATCH | /admin/teachers/:teacherId/status | status change |
| POST | /courses/:courseId/invitations | invite UUID |
| GET | /invitations | own inbox |
| POST | /invitations/:invitationId/response | accept/decline |
| DELETE | /invitations/:invitationId | cancel/revoke |

운영 등록 전 OpenAPI/shared DTO/별도 관리자 origin CORS, proof를 기존 전체 관리자 endpoint에 적용, DB migration promotion, 실제 Supabase Auth/PostgREST 및 shared mail quota/suppression, 권한 cutover (workspace/publish/grade/storage), concurrency, pagination/email lookup 검증 필요. 이번 PR은 운영 라우터 변경 없음, 실제 발송/배포 없음. CI 대기. DEVFLOW_STOP.


## C3b-1 기존 workspace DB RPC 전환 리허설

#211 b4dbfef 전체 CI 4/4 성공(기존 C# timeout 재현 안 됨). 신규 rollback SQL은 기존 can_read/edit/grade_workspace, can_view_workspace_enrollments, is_workspace_owner, workspace_permissions 및 create/list_workspace 정의를 교체한다. 승인된 활성·confirmed 교사, 개인 강의 소유 관계 또는 accepted 초대만 인정. 기존 clone share나 singleton/admin role만으로 교사 접근을 열지 않으며 기관 생성은 차단. 기존 API revision 및 billing guards 보존. 권한 helper는 private definer, 제한된 service_role EXECUTE만 부여, 실제 서비스 role로 create/list/get/update/trash denial/초대 전후/철회/정지 테스트. 삭제된 강의 소유권은 restore 검사용으로 유지하고 공동 관리자의 clone 표시를 제거한다. 기존 2인자 DB guard는 session ID가 없으므로 Worker live-session gate가 필수이고 session/동시성 재검사와 기존 RPC 전체 audit가 미완료. 특히 저장소/R2, 게시/성적/학생 혼합 경로, clone/export 실제 RPC, 기존 owner bootstrap/교사 겸직 정책, Worker singleton gates, production migration/rollback/route registration은 후속 작업. 실제 schema 교체는 disposable CI transaction에서만 수행하고 종료 후 기존 singleton 정의 확인. DEVFLOW_STOP.


## C3b-2 게시·학생 승인·채점 조회·저장소 DB 전환 리허설

#212 head a91e58c 전체 CI 4/4, Cloud replay 48604354457 job 149358995698 existing workspace cutover 및 55-migration restore PASS. 기존 private.can_access_storage_scope를 후보 개인 강의 권한에 연결, billing account/workspace 일치, organization/unknown purpose 차단, edit/grade 구분, 학생 draft/version/submission은 grader 읽기만 허용. 기존 학생 object-key/enrollment fallback 유지. 실제 service_role DB RPC로 공동 관리자 reserve/complete/draft/snapshot/publish/join-code/학생 승인/gradebook/공지, 미수락·타 강의·미승인·관리자 단독 접근, mandatory approval, stale publication revision, 학생 private manifest 및 write 차단, 철회 후 기존 예약 완료/게시/gradebook 차단, 정상 학생 접근 유지 검증을 작성했다. 실제 R2 파일 I/O, 학생 제출·성적 기록 전체, delete/grading artifact 삭제·quota/회계 정책, 혼합 접근의 학생 겸직, 동시 요청 및 Worker 전체 경계 전환은 별도 검증 필요. 합성 metadata만 사용하는 rollback 리허설이고 production migrations/Worker/R2 변경 없음. CI 대기. DEVFLOW_STOP.


### C3b-2 CI fixture correction

Cloud replay 48607437311 job 149370177947 passed every earlier review through workspace cutover, then failed snapshot creation with Problem missing. The test borrowed a historical draft request format (upsert_lesson/upsert_problem) rather than current api.apply_draft_changes op/entity/fields contract (20261208130200); actual routine ignores unrecognized entities and returned no problem ID. Correct to upsert+entity, lessonLegacyId/problemLegacyId, console problem type, objectRequestId, namespaced id_map keys. Assert lesson/problem/node IDs and actual matching persisted project file before snapshot; obtain actual grading_version. Existing draft, snapshot, storage and permission routines unchanged. Later publish/student/gradebook/revocation and backup tests still need successful replay. DEVFLOW_STOP.


## C3c-1 Worker staff permission preflight (unmounted)

#213 head 4f9fa32 all 4 CI passed, Cloud replay 48610252823 job 149380341595 publication/enrollment/gradebook/storage and 55 migration restore PASS. Add service_role-only boolean RPC checking verified actor/live session + approved teacher/course read/edit/grade/enrollments/owner; no client grants. Worker preflight accepts fixed action and path workspace ID only, strict boolean, no-store, rechecks each request before handler/cache. Fake HTTP tests and isolated SQL role regression. No production routes use this yet. Existing route inventory: workspaces (11 routes incl clone/restore), publications (13), grading, staff submission routes, announcements, storage reserve/complete/delete/usage/download, and admin separate. For next wiring: scope per operation (staff list/create, owner trash/clone/restore, read drafts, edit writes/publication, grade grading, enrollment read); require current source/destination permissions on cached create/clone/restore receipts; review mixed announcement/storage reads separately, never blanket deny students. Admin singleton agreement and additional proof remain separate. Existing business RPC and R2 commit authorization remain necessary; preflight alone cannot eliminate concurrent revocation race. No live registration/migration/cloud mutation. DEVFLOW_STOP.


## C3c-2a 기존 workspace Worker 라우트 전환 리허설

#214 head ca849dd 전체 CI 5/5 성공. Cloud replay 48613483745 job 149391884972 live-session gate 및 55-migration restore PASS. 기존 workspace 라우터를 factory로 공유하고 기본 export/createApp는 singleton 그대로. 테스트에서만 명시적으로 review router를 주입한다. 기존 경로/DTO/If-Match/DB RPC 유지, staff list/create/trash list, read detail/draft/version list, edit metadata/draft/version create, owner trash/clone/restore 구분. 조직 요청 차단. review cache namespace 분리, draft/version replay 전에 current scope, create/clone/restore replay 대상 owner 재검사 및 현재 DTO 재조회; clone 원본 owner도 재검사. 기존 cache replay는 best effort이며 실제 concurrent mutation 권한 및 DB clone/restore/versions RPC의 전체 전환 검증은 남아 있다. Fake HTTP regression 5 tests incl cached replay revocation, default singleton. Production Worker entrypoint unchanged, no deploy or migration. Next publication/grading/submission/announcement routes, mixed storage and admin proof. DEVFLOW_STOP.


## C3c-2b existing publication, grading, submissions and announcement write routes

#215 head 0c23c75 Worker API 48616393531 job 149402347353: 448 pass/8 skip, 5/5 workspace review tests, 0 vulnerabilities. Windows ClassTime 48616393435 failed existing Korean C# stdin 45s and Swing dialog 15s timeout, failed jobs rerun; no test weakening. Share router factories, explicit disposable app injection only; production singleton default. Publication 12 routes use read/edit/enrollments; all 7 grading and 3 staff submission routes grade; 2 announcement write routes edit. Student submission routes unchanged. Mixed announcement read and owner-filtered sealed lesson read deliberately retain old gate pending scoped DB manifest/mixed access work. Review cache namespace isolated for staff mutations; preflight before replay; join-code replay rechecks current active code ID, can_join and expiry (conservatively denies older simultaneous codes). Existing raw join-code cache remains an open retention/security review; no raw code logging added. Fake HTTP 6 tests. Existing DB business checks retained; actual R2, grade writes, mixed staff/student and concurrent revocation, admin proof, migration promotion pending. No remote mutation or deploy. DEVFLOW_STOP.


## C3c-2c storage and mixed read review

#215 Windows rerun passed; #216 all 4 checks passed. Add session-bound service_role-only mixed storage/announcement lookup and current sealed student manifest RPC. Use existing combined DB student/staff authorization, never require approved teacher for separately authorized student. Worker review storage factory (default singleton unchanged) uses lookup and staff scope, rejects organization, rechecks after body read before ready receipt/R2 put, denies deletion until DB owner-only transaction. Selected lesson restore uses current sealed student manifest rather than creator filter with existing prefix/hash/format verification. Mixed announcement read uses existing withdrawn filtering. Synthetic DB regression extends publication/storage fixture; fake HTTP/local R2 tests. Supabase API grants docs reviewed, changelog endpoint unavailable. Remaining: R2 concurrent overwrite/DB commit race, immutable reservation expected digest, orphan recovery, atomic delete owner scope, real grading/submission mutations, admin proof, migration activation. No remote storage change or deploy. DEVFLOW_STOP.


### C3c-2c repository signature correction

Worker API 48622650895 job 149424837427: 457 passed, 8 skipped, one static db-boundary contract failure caused by missing space in `ctx:DbContext`. Correct all three new repository signatures (announcements, storage, publications), preserving existing context-first test and authorization logic. Verify all exported async signatures in changed modules against the existing contract regex before commit. Fresh CI required; prior Cloud replay and Windows checks were still running. No deployment, remote data or email changes. DEVFLOW_STOP.


### C3c-2c SQL ACL regression correction

Head 4674bc9 Worker API passed. Cloud replay 48623233305 job 149426871056 passed earlier rollback reviews and the new mixed-access business regression DO block, then failed at the trailing ACL DO block: SQL text contained single-dollar delimiters (`do $ begin ... end $;`). The generated replacement had collapsed double-dollar delimiters. Use paired named `$acl$` delimiters and verify both anon/authenticated lack EXECUTE on all four new routines and service_role retains EXECUTE; verify rollback removes all four routines. Preserve all business assertions and actual authorization definitions. Fresh CI required; no production SQL, remote data, deploy or email change. DEVFLOW_STOP.


## C3c-2d existing administrator API proof gate

#217 head 6fb1ea7 all 5 CI passed; Cloud replay 48624587605 job 149431716511 mixed access and 55-migration backup/restore PASS. Shared admin router factory retains existing default singleton behavior; isolated review router checks all 24 existing /v1/admin operations after live session, rate limit, owner agreement, and service admin role. Current session-bound proof RPC returns only exact status, no positive cache; no-store; unavailable/denied => generic forbidden + admin_email_verification_required, malformed => 502. Email issue/verify remains separate candidate route namespace, not gated by an already existing proof. All routes denial enumeration plus read/write, revocation, malformed responses, legacy/default and restricted operational flags tests. Harden bridge null handling and extend SQL regression cross-session/other admin/null/expiry/password change/logout proof invalidation. No actual mail or live route registration. Legacy admin operations still perform separate DB calls after preflight, so transactional proof binding and concurrent revocation, managed Auth trigger grants, proof invalidation on admin role/ban restoration, shared dispatch budget/suppression, migration promotion, real Auth and UI remain required before activation. DEVFLOW_STOP.


## C3d-1 administrator credential invalidation before migration

#218 head 8374d8c all five checks passed. Review lifecycle now permanently invalidates account-wide proofs/open code digests on email/password/confirmed/deleted/ban changes, admin role insert/delete and singleton owner change. Use existing auth.users row lock, rotate revision, preserve issuance history. Trigger functions are narrowly scoped private SECURITY DEFINER (fixed empty search_path, no direct EXECUTE for client/server/Auth roles), shared helper invoker; do not grant managed Auth any private credential table access. Supabase troubleshooting docs confirm Auth trigger cross-schema permission boundary (https://supabase.com/kb/troubleshooting/dashboard-errors-when-managing-users-N1ls4A); changelog.md unavailable. Real local supabase_auth_admin role UPDATE tests, ban/unban, normal account and password update, role revoke/regrant, owner switch/restore, no-op/unrelated updates, ACL and rollback tests. Mutating challenge guards reject NULL as well as false. Only review SQL; no migrations promoted. Cross-transaction lock ordering/deadlock and actual managed Auth/GoTrue behavior, session-bound admin operation transaction, shared mail budget, retention/privacy cleanup, existing account adoption plan still open. CI pending. DEVFLOW_STOP.


### C3d-1 local reserved-role test harness correction

Cloud replay 48629611557 job 149449631019 passed durable challenge lifecycle and earlier bridge/ACL fixture checks, then failed SET ROLE supabase_auth_admin because postgres is not allowed to assume that reserved role. Supabase documents this restriction (https://supabase.com/kb/troubleshooting/permission-errors-when-granting-custom-roles-access-to-the-auth-schema-9e32e7). Only the isolated bridge CI transaction now connects to the built-in local Docker supabase_admin role for role switching; assert session is superuser, SET LOCAL ROLE postgres before creating any review routines/tables, restore postgres explicitly after service/Auth test scopes, check trigger function ownership is postgres. Auth UPDATE tests assert current_user and affected row count. No GRANT role membership, password change, remote role modification, or bypass of existing ACL checks. Actual CI connectivity and reserved-role checks remain to be verified. No lifecycle authorization logic changed. DEVFLOW_STOP.


### C3d-1 local connection authentication correction

Cloud replay 48631607088 job 149456739736 passed preceding durable lifecycle review, then failed before executing the reserved-role harness SQL (local socket SCRAM authentication: no password supplied). Supabase Docker uses POSTGRES_PASSWORD and the Postgres migration initializer sets the supabase_admin password (upstream references: https://github.com/supabase/supabase/blob/master/docker/docker-compose.yml and https://github.com/supabase/postgres/blob/develop/migrations/db/migrate.sh). Reuse the existing disposable container's POSTGRES_PASSWORD (or existing PGPASSWORD) inside docker exec, disable tracing, fail closed when absent, explicitly use local Unix socket and port, unset inherited remote connection/service overrides. No credential values emitted, passed on command line, copied out or changed. Preserve the superuser session assertion, SET LOCAL ROLE postgres, restricted Auth-role execution, all ACL and rollback checks. Exact pinned image login remains subject to fresh CI; if this fails, stop iterating on assumptions and separately inspect the local stack bootstrap or design a local Auth API integration test. No live database or production authorization change. DEVFLOW_STOP.


## C3d-2a shared Worker email permit review

#219 head 8d258da 4/4 CI passed, Cloud replay 48633469951 job 149463344383 managed Auth role invalidation and 55-migration backup/restore PASS. Add review-only shared attempt ledger and atomic advisory-locked permit, capped at 85 UTC-day attempts (lower configured cap accepted) and 2500 UTC-month attempts; 90% warning blocks noncritical; count legacy successful deliveries conservatively, no refund even ambiguous failures. Both OTP and optional outbox review sender check flag/suppression/current recipient hash, correct live admin reservation or active outbox lease, duplicate attempt denial before provider call. No raw addresses/OTP/body in ledger; no provider IO in SQL. Existing cron stays default unchanged. OTP sender remains unmounted. DB rollback fixture and fake OTP sender tests. Must complete provider budget integration including separately sent Supabase SMTP (headroom is not a guarantee), actual concurrency proof, midnight/provider accounting drift, dispatch deferral without consuming lease attempts, admin bounce webhook mapping and retention, real Auth and migration before activation. No actual sends or costs. DEVFLOW_STOP.


### C3d-2a dispatch flag fixture correction

Head 94053c9: Worker API, Runtime contracts, Worker DB integration and ClassTime CI passed; Cloud replay 48635204685 job 149469563244 failed in the new shared-budget fixture on UPDATE service_feature_flags (Administrator required). Earlier reviews including managed Auth invalidation passed. The existing guard_admin_content('updated_by') requires the actual designated administrator ID in the changed row. Seed updated_by with the existing synthetic singleton admin for both flag changes, assert non-admin updates still fail and flag exists. Extend both private/public function ACL assertions and actual service_role invalid-scope call. No permit policy, archived migration, trigger or real feature flag changed. Fresh CI required; outbox deferral and concurrency tests remain pending. DEVFLOW_STOP.


## C3d-2b1 review outbox deferral and lease binding

#220 head a968fa5 all five checks passed; Cloud replay 48637201098 job 149476673855 shared permit and backup/restore PASS. Review-only outbox permit, deferral and completion bind exact attempt and lease timestamp, serialize using existing permit advisory lock then delivery row. Reject stale/duplicate workers, do not refund granted permits. Deferral before provider call restores the lease increment, schedules next UTC day or 5 minutes when dispatch disabled, and records a distinct deferred counter (not provider retry). Old exposed permit now admin-only; review trigger adds narrow sending->failed decrement guard only without permit, preserves existing transition rules. Existing cron remains legacy by default; no archived migration changed. SQL rollback coverage and fake Worker tests for last attempt, stale/duplicate and actual provider retry. Still needed: expired lease recovery without attempt consumption, permanent failure terminal semantics, provider idempotency beyond provider retention, OTP bounce correlation and suppression race, monthly/Auth SMTP accounting, real concurrent connections, managed deployment. No real emails or data changes. DEVFLOW_STOP.
