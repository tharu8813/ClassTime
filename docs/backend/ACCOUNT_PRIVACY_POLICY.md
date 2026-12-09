# ClassTime 2.0 계정·개인정보 처리 및 회원 탈퇴 정책 설계 (Phase 7B)

> 작성일: 2026-12-09 · 관련 이슈: #139 (Phase 7B)  
> 기준 문서: [AUTH_ARCHITECTURE.md](AUTH_ARCHITECTURE.md) · [DATABASE_ACCESS.md](DATABASE_ACCESS.md) · [FREE_LAUNCH_POLICY.md](FREE_LAUNCH_POLICY.md) · [SECURITY_PRIVACY.md](../cloud-database/SECURITY_PRIVACY.md)

이 문서는 Phase 7B 구현 범위의 **관계별 데이터 처리 정책**, **탈퇴 워크플로 일관성**, **미성년자 개인정보 최소 수집 원칙**, 그리고 **개인정보 처리방침 작성을 위한 실제 데이터 목록**을 정리한다. **법률적 판단 및 운영자 결정이 필요한 항목(보존 기간, 만 14세 미만 동의 절차 등)은 임의로 확정하지 않고 5장에 별도로 분리해 보고한다.**

---

## 1. 회원 탈퇴 시 관계별 데이터 처리 정책 (교사 vs 학생)

ClassTime의 모든 관계형 외래 키는 `on delete restrict`로 보호되어 있어, 한 사용자의 탈퇴가 연쇄 삭제(`CASCADE`)로 이어져 **다른 학생의 성적이나 교사의 수업 데이터를 의도치 않게 지우지 않는다.**

| 데이터 영역 | 학생 계정 탈퇴 시 처리 원칙 | 교사 계정 탈퇴 시 처리 원칙 | 보호 대상(의도치 않은 삭제 방지) |
|---|---|---|---|
| **로컬 PC 파일** (`.classtime`, `.classworkspace`, `.classresult`) | **영향 없음** (PC에 그대로 유지) | **영향 없음** (PC에 그대로 유지) | 오프라인 학습·수업 자산 |
| **인증·프로필** (`auth.users`, `public.profiles`, `public.user_roles`) | 탈퇴 확정 후 식별 정보(이메일, 표시 이름, 아바타 URL) 비식별화/삭제 | 동일 | 타인 데이터와 무관 |
| **교사 워크스페이스 초안** (`workspaces`, `lessons`, `problems`, `problem_tests`) | 해당 없음(소유한 개인 초안이 있는 경우 비공개 정리) | 개인 소유 미게시 초안은 삭제 대기(`workspace_trash`) 후 정리. **기관 소유(`organization_id IS NOT NULL`)는 기관에 귀속 유지** | 기관·공동 작업자의 수업 자산 |
| **게시 스냅샷** (`publications`, `publication_snapshots`) | 영향 없음 | **이미 학생이 수강·제출한 스냅샷은 즉시 물리 삭제하지 않고 신규 참여만 차단(게시 종료)** | **기존 수강 학생의 제출·성적 무결성** |
| **수강 정보** (`enrollments`) | 활성 수강은 철회(`withdrawn`) 또는 비식별 연결 처리 | 교사 탈퇴로 인해 **학생의 본인 학습 이력이 연쇄 삭제되지 않음** | 교사/학생 상호 기록 분리 |
| **학습 진행·시도** (`student_progress`, `problem_attempts`, `student_code_versions`) | 탈퇴 완료 시 개인 식별 연결 제거 및 코드 이력 정리 대상 | **교사 탈퇴 시에도 학생의 진행·제출 본문은 유지** | **다른 학생·학급 통계** |
| **제출·공식 성적·피드백** (`submissions`, `grading_runs`, `grades`, `submission_feedback`) | 보존 기간 정책(5장 결정 대기)에 따라 보존 또는 비식별화 | **교사가 채점·기록한 타 학생의 공식 성적·피드백은 삭제하지 않음** (`grader_id`만 비식별 처리 대상) | **학생의 공식 성적 기록** |
| **R2 저장 객체** (`storage_objects`) | 본인 개인 범위(`student_draft`, `student_version`)만 `delete_pending` → R2 정리 | 게시 스냅샷(`publication_student`)에 참조 중인 객체는 참조 해제 전 삭제 금지(`object_referenced`) | 게시물·제출물 참조 무결성 |
| **이메일 큐** (`email_deliveries`) | 발송 대기(`queued`) 취소, 이력(`template_code`, `status`)만 보관(본문·이메일 원문 미저장) | 동일 | 발송 감사 추적 |
| **감사 로그** (`audit_logs`) | 추가 전용(immutable), 개인정보 미포함 구조 코드만 저장 | 동일 | 보안 감사 추적 |
| **구독·결제 테이블** (`billing_accounts`, `subscriptions`, `invoices`, `payments`) | **스키마·기록 보존** (법정 보존 및 추후 구독제 연계 유지) | 동일 | 회계·법정 보존 의무 |

---

## 2. 탈퇴 신청 워크플로 및 오류·재시도 일관성 보장

1. **즉시 물리 삭제 금지**: `POST /v1/me/deletion-request`는 `auth.users`를 즉시 하드 딜리트하지 않고 `public.privacy_requests(kind = 'deletion', status = 'received')` 워크플로 행만 생성한다.
2. **동시성 및 중복 방지**:
   - DB 함수 `api.create_deletion_request`는 사용자 단위 트랜잭션 잠금(`pg_advisory_xact_lock`)으로 동시 요청을 직렬화한다.
   - 이미 진행 중(`received`, `verified`, `processing`)인 탈퇴 요청이 있으면 `409 conflict`를 반환해 중복 생성을 막는다.
3. **네트워크 오류 시 멱등 재시도**:
   - 클라이언트는 요청 1회당 UUID `Idempotency-Key`를 생성하며, 일시적 오류 시 같은 키로 재시도하면 DB의 `unique(subject_user_id, request_id)`가 기존 행을 그대로 반환(`200 OK`, `X-Idempotency-Replayed: true`)한다.
4. **재인증 및 세션 처리**:
   - 웹 프로필·탈퇴 화면은 비밀번호 재확인(`signInWithPassword`)을 요구하며, 비밀번호 변경·전체 로그아웃·탈퇴 신청 완료 직후 웹 세션을 즉시 종료(`signOut({ scope: 'local' })`)한다.
   - Worker API의 모든 개인정보·계정 변경 경로는 `requireAuth({ liveSession: true })`로 `public.verify_live_session`을 매 요청 검증한다.

---

## 3. 만 14세 미만(미성년 학생) 개인정보 최소 수집 원칙 검토

- **현재 수집하지 않는 정보 (비수집 원칙)**:
  - 실명 강제 없음(`display_name`은 닉네임·별칭 허용, 교사 수업 관리상 필요한 최소 표시 이름만 사용)
  - 생년월일, 성별, 전화번호, 주소, 주민등록번호/CI/DI, 기기 고유 식별자(IMEI/MAC) 미수집
  - 기기 세션 목록(`GET /v1/me/sessions`)에서 **IP 주소 미반환** (`id`, `created_at`, 512자 이하 `user_agent`만 반환)
  - 감사 로그(`audit_logs`) 및 이메일 큐(`email_deliveries`)에 이메일 원문·제출 코드·자연어 개인정보 저장 금지
- **오프라인 우선 대안**: 온라인 계정에 가입하지 않아도 학생은 로컬 `.classtime` / `.classresult` 파일로 모든 코딩 학습과 제출을 수행할 수 있다.

---

## 4. 개인정보 처리방침 작성을 위한 실제 데이터 수집·이용·보존 목록

| 구분 | 저장 위치 | 실제 수집 항목 | 이용 목적 | 현재 구현상 보존/삭제 구조 |
|---|---|---|---|---|
| **인증 계정** | Supabase Auth (`auth.users`, `auth.sessions`) | 이메일 주소, 비밀번호 해시(bcrypt), 사용자 UUID, 세션 생성 시각·User-Agent(IP는 Supabase Auth 기본 로그 외 API 미노출) | 로그인, 이메일 인증, 비밀번호 재설정, 다중 기기 세션 관리 | 전체 로그아웃 시 세션 해지, 탈퇴 확정 시 Auth Admin 처리(5장 결정 대기) |
| **프로필·역할** | `public.profiles`, `public.user_roles` | `id`, `display_name`, `avatar_url`(HTTPS URL), `locale`, `role`(`student`/`teacher`/`admin`), `created_at` | 화면 표시 이름, 언어 설정, 교사/학생 권한 판별 | 본인이 `/profile/`에서 수정 가능, 탈퇴 완료 시 삭제/비식별 대상 |
| **수업·학습 데이터** | `workspaces`, `lessons`, `problems`, `enrollments`, `student_progress`, `problem_attempts`, `submissions`, `grades`, `submission_feedback` | 수업 제목·문제 정의, 수강 상태, 문제별 진도·시도 횟수·활성 시간, 제출 매니페스트 해시·크기, 공식 점수·합격 여부·줄 단위 피드백 | 온라인 수업 게시·수강·과제 제출·교사 공식 채점·성적표 | 관계별 분리 보존(1장 표 참조), 최종 보존 기간은 5장 결정 대기 |
| **파일 저장소** | Cloudflare R2 (`classtime-dev`) + `public.storage_objects` | 객체 키(UUID 경로, 평문 이름 미포함), SHA-256 해시, 바이트 크기, 용도(`purpose`) | 워크스페이스·학생 코드·제출 파일 저장 | `delete_pending` → 참조 확인 후 R2 정리(`automatic_storage_cleanup` 플래그) |
| **개인정보·메일·감사** | `privacy_requests`, `email_deliveries`, `audit_logs` | 요청 종류·상태·시각, 템플릿 코드·발송 상태, 구조화된 행동 코드(`action`, `target_type`, `reason_code`) | 탈퇴·열람 요청 추적, 필수 메일 발송 상태, 보안 감사 | `audit_logs` 추가 전용, `privacy_requests` 이력 보관 |
| **데스크톱 로컬** | 사용자 PC (`safeStorage`, `.classtime`, `.classworkspace`, `.classresult`) | 암호화된 refresh token(`cloud-session.json`), 로컬 수업/제출 파일 | 데스크톱 자동 로그인 유지, 오프라인 학습·제출 | 로그아웃 시 refresh token 즉시 삭제, 로컬 파일은 서버와 무관하게 사용자 제어 |

---

## 5. 법률적 판단 및 운영자 결정 필요 항목 (미확정 — 별도 보고)

아래 항목은 법률 검토 또는 운영자 정책 결정이 필요하므로 **코드·문서에서 임의로 확정하지 않았다**:

1. **만 14세 미만(미성년 학생) 온라인 가입 절차**:
   - 법정대리인(보호자) 동의 수단(이메일/휴대전화/기타) 또는 교사/학교 관리형 계정 위임 모델 채택 여부.
   - 확정 전까지 `web/account/assets/config.js`의 `policyReady: false`가 실제 모드 회원가입을 차단한다.
2. **개인정보 및 학습 데이터 보존 기간 확정**:
   - 탈퇴 요청 접수 후 실제 비식별·삭제 완료까지의 유예/처리 SLA(예: 7일/30일 철회 유예 기간 여부).
   - 학생 제출물·공식 성적(`submissions`, `grades`), 감사 로그(`audit_logs`), 개인정보 요청 이력(`privacy_requests`)의 법정·교육적 보존 기간.
3. **교사 탈퇴 시 진행 중인 수업 처리 정책**:
   - 수강 중인 학생이 있는 상태에서 교사가 탈퇴를 요청할 때, 즉시 게시 종료할지 또는 학기 종료 유예/기관 이관 절차를 둘지 여부.
4. **개인정보 처리방침 및 이용약관 최종 법률 문구**:
   - 개인정보 보호책임자(CPO) 연락처, 처리 위탁 현황(Supabase, Cloudflare, Resend), 국외 이전 고지 문구 확정(Phase 9B와 연계).
5. **실제 탈퇴 실행 자동화(Auth Admin 삭제/익명화 배치)**:
   - 본 Phase 7B는 `privacy_requests` 접수·조회·내보내기까지만 구현하며, 관리자 검증 후 실제 `auth.users` 삭제·익명화를 수행하는 운영 배치는 위 1~3번 결정 후 Phase 8C/9 운영 도구와 함께 확정한다.
