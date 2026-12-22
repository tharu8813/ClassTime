---
name: classtime-education
description: ClassTime 교육기관·교사·학생·학급 관리 안내. 현재는 교사 워크스페이스 안의 학생 명단(students 표, 이름·학년·반·번호·서명 키)만 로컬로 구현되어 있고, Supabase에는 기관(학교·대학·학원)·구성원 역할(owner·admin·teacher·student)·초대·학년도·학년·반·반 구성원·기관 감사 로그·교사 좌석 표가 구축되었지만 앱·API 연동은 없다는 사실과 구현 규칙을 준다. 학교·기관·학급·반·학생 명단·구성원·초대·기관 관리자 관련 작업에 사용한다. Use for ClassTime institutions, classes, rosters, memberships.
metadata:
  owner: classtime
  surveyed: "2026-12-08"
  supabase-migration: "20261209140000"
  status: "local roster implemented; institution tables built in Supabase, not integrated"
---

# ClassTime 교육기관과 학급

## 언제 사용하나

- 교사 앱의 학생 명단·서명 키 재등록·학생 삭제를 고칠 때
- 교육기관, 학급(반), 구성원, 기관별 권한을 설계·구현할 때

## 현재 상태 (2026-12-08 조사)

상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**

- **설계 확정(STEP 10):** 기관·구성원·좌석·초대 API 목록과 격리 규칙은 [docs/backend/API_CONTRACT.md](../../../docs/backend/API_CONTRACT.md) 2.4와 [DATABASE_ACCESS.md](../../../docs/backend/DATABASE_ACCESS.md) 3장, 개발은 로드맵 Phase 4B.
- **[구현] 로컬 학생 명단(워크스페이스 단위):** `.classworkspace`의 `students` 표(`id`, `document`, `status`)에 학생이 `.classtime` 첫 설정에서 입력한 이름·학년·반(`className`)·번호와 서명 키가 있고, 교사가 제출을 가져올 때 등록된다(TOFU).
  - 명단 화면·편집: `src/teacher-gradebook.mjs`, `electron/gradebook-ipc.cjs` (`teacher:student-save`, `teacher:student-delete`, `teacher:student-key-reset`)
  - 저장: `core/gradebook.cjs` (`editStudent`, `resetStudentKey`, `confirmStudentIdentity`, `deleteStudent`)
  - 로컬 "반"은 학생이 입력한 문자열이다.
  - 교사가 [학생 직접 등록]으로 만든 항목은 학생 앱의 프로필 ID를 모른다. 제출·서명 키가 없는 그런 항목 중 이름·반·번호(둘 다 있으면 학년도)가 같은 것이 **하나뿐**이면 첫 제출이 그 항목을 이어받는다(`Gradebook.placeholderFor`, 가져오기 결과 `linkedStudent`). 같은 정보의 항목이 둘 이상이거나 이미 제출·키가 있으면 합치지 않는다.
- **[DB만] Supabase 기관 구조:** `public.organizations`(기관 결제 계정과 1:1, 유형 school·university·academy·other), `public.organization_members`(역할 owner·admin·teacher·student, 한 사람 여러 역할), `public.organization_invitations`(토큰은 SHA-256만, 수락 후 이메일 삭제), `public.organization_academic_years` → `public.organization_grades` → `public.organization_classes` → `public.organization_class_members`(teacher·student), `public.organization_audit_logs`, 교사 좌석 `public.licenses`, 요약 뷰 `public.organization_license_summary`. 온라인 수업 참여는 `public.enrollments`(`classtime-workspace`).
- 규칙(DB 주석·트리거): owner·admin만으로는 좌석을 쓰지 않고, 가르치려면 활성 teacher 구성원 + 라이선스가 필요하다. 활성 구성원·라이선스는 삭제 대신 회수(`revoked_at`). 교사 회수 시 기관 워크스페이스 공유도 회수된다.
- **[미구현]:** 기관 생성·초대 발송·수락 API, 좌석 배정 화면, 기관 관리자 화면, 로컬 명단과 온라인 구성원 연결. 소유자 이전·최소 1명 소유자 유지도 백엔드 몫(표 주석).

## 관련 시스템

- 로컬: 위 모듈, `core/submission.cjs`(학생 ID·서명), `core/assessment-policy.cjs`(`requireIdentityConfirmation`)
- [DB만]: 위 Supabase 표 (`docs/backend/DATABASE_SCHEMA.md` 3.4, 관계는 `docs/backend/DATABASE_RELATIONSHIPS.md` 3장)
- 연결: `classtime-auth`(사용자·전역 역할), `classtime-license`(기관 Education 구독·좌석), `classtime-workspace`(기관 워크스페이스·수강)

## 작업 절차

### 로컬 명단을 고칠 때
1. `docs/FILE_FORMAT.md`의 "성적에 반영되는 제출", "보안 경계로 보지 말 것"을 읽는다(서명 키 TOFU의 한계).
2. 학생 삭제·키 재등록은 제출 기록 보존 규칙을 지킨다(`studentDeletionInfo`로 영향 확인).
3. `tests/gradebook-management.test.cjs`, `tests/gradebook.test.cjs`로 검증한다.

### 기관·학급을 처음 설계할 때
1. 사용자와 범위를 정한다: 기관 유형(학교·학원), 교사 한 명이 여러 기관에 속하는지, 학생 계정을 만들지(미성년자 정책).
2. `classtime-database` 재검증으로 기관 표가 문서와 같은지 확인한다. 새 표를 만들지 말고 기존 구조(학년도→학년→반, 역할 일치 복합 FK)를 쓴다.
3. 권한: 지금은 클라이언트 정책이 없고 Worker가 서버 키로 쓴다. 클라이언트 직접 조회를 열려면 구성원 역할 기반 정책을 설계한다(조회 함수는 `search_path` 고정, `classtime-security`).
4. 로컬 명단과 온라인 학급의 연결 방식(학생 ID 매핑, 서명 키 신뢰)을 정한다. 로컬 학생 ID는 파일에서 만든 UUID이며 신원 확인이 아니다.

## 개발 규칙

- 기관 데이터는 기관 경계를 넘지 않는다. 모든 기관 소속 표는 기관 ID를 갖고 RLS로 분리한다.
- 학생 개인정보는 최소한으로: 이름, 학년·반·번호 수준. 생년월일·연락처·주민번호 등은 수집하지 않는다(`classtime-security`).
- 구성원 탈퇴·학생 삭제 시 제출·성적 기록 보존 기간과 삭제 방법을 정책으로 정한다.
- 교사 확인이 유일한 신뢰 지점이라는 현재 원칙(서명 키 재등록 등)을 온라인에서도 유지한다.

## 금지 사항

- 기관·학급·구성원 표를 재검증 없이 사용하거나, DB 구조가 있다고 기관 기능을 [구현]으로 기록
- 활성 구성원·라이선스를 행 삭제로 제거(트리거가 막음, 회수로 처리)
- 학생 이름·반·번호로 신원을 확정하는 로직(현재 정보는 학생이 입력한 값)
- 기관 간 데이터를 앱 코드 필터만으로 분리(RLS 필수)
- 실제 학생 명단을 테스트 데이터나 로그에 사용

## 검증 절차

- 로컬: `node --test tests/gradebook-management.test.cjs tests/gradebook.test.cjs tests/gradebook-electron.test.cjs`
- 온라인(구현 후): 다른 기관 교사로 조회 시 0행, 학급 구성원이 아닌 학생의 수업 접근 거부, 기관 관리자 권한 경계 테스트

## 관련 Skills와 문서

- ClassTime: `classtime-auth`, `classtime-license`, `classtime-workspace`, `classtime-grading`, `classtime-security`, `classtime-database`
- 공식: `supabase`, `supabase-postgres-best-practices`
- 문서: `docs/FILE_FORMAT.md`

## 참조 파일

- `core/gradebook.cjs`, `electron/gradebook-ipc.cjs`, `src/teacher-gradebook.mjs`, `core/submission.cjs`
- `../classtime-database/references/local-sqlite.md`
- `docs/backend/DATABASE_SCHEMA.md`(3.4), `docs/backend/DATABASE_RELATIONSHIPS.md`
