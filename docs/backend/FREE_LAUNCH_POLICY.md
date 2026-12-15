# ClassTime 2.0 무료 온라인 서비스 출시 정책 및 운영 비용 설계

> **2026-12-10 정책 변경:** 공개 무료 온라인 서비스 출시는 보류되었다. 현재 기준은 [단일 교사·비공개 교육 운영 정책](PRIVATE_CLASSROOM_POLICY.md) 및 #95/#140이다. 아래 내용은 기존 Phase 8A 및 향후 상용화 재검토를 위한 역사적 설계이며, 무료 공개 가입·권한 활성화나 운영 한도 확정을 지시하지 않는다. 재사용 가능한 비용 가드와 기존 DB/카탈로그는 보존한다.

> 작성일: 2026-12-09 · 상태: **전략 확정(세부 수치는 사용자 최종 결정 대기)**  
> 관련 문서: [BILLING_DEFERMENT.md](BILLING_DEFERMENT.md) · [COST_AND_OPERATIONS.md](COST_AND_OPERATIONS.md) · [CLASSTIME_2_DEVELOPMENT.md](../roadmaps/CLASSTIME_2_DEVELOPMENT.md) · [RELEASE_READINESS_TRACKING.md](RELEASE_READINESS_TRACKING.md)

---

## 1. 목적 및 출시 전략 전환

ClassTime 2.0은 기존에 **구독제 및 결제 시스템(기존 Phase 8)**까지 모두 구현한 뒤 출시할 계획이었으나, 실제 사용자 피드백을 빠르게 수렴하고 초기 도입 장벽을 없애기 위해 **로그인 기반 무료 온라인 서비스 우선 출시**로 전략을 전환한다.

- **핵심 목표**: Phase 1~6E에서 검증된 온라인 워크스페이스·게시·참여·학습·제출·공식 채점·성적 관리 기능을 **결제 없이** 안정적으로 제공한다.
- **기존 구조 보존**: 이미 구축된 Supabase 요금제·구독·결제 테이블 및 `billing_entitlements` 뷰는 삭제하거나 덮어쓰지 않고 유지하며, 추후 버전에서 구독제 전환 시 그대로 재활용한다([BILLING_DEFERMENT.md](BILLING_DEFERMENT.md)).
- **보안·무결성 원칙 유지**: 무료 공개 서비스라도 기존 RLS, `storage_objects` 쿼터 트리거, `verify_live_session`, Rate Limiting, IPC 역할 경계, AppContainer 샌드박스는 제거하거나 완화하지 않는다.

---

## 2. 무료 공개 버전 제공 기능 범위

### 2.1 포함되는 핵심 기능

| 영역 | 무료 공개 제공 기능 |
|---|---|
| 계정·인증 | 로그인, 회원가입(이메일 인증), 비밀번호 재설정, 다중 기기 세션 조회 및 전체 로그아웃, 계정 삭제(탈퇴) 요청 |
| 수업·문제 제작 | 워크스페이스/레슨/문제 생성·편집, 모든 지원 언어(Java·Python·C#·C·C++) 및 문제 유형(객관식·주관식·코드 빈칸·코드 작성·다중 파일·GUI·DB·외부 IDE) |
| 온라인 게시·참여 | 클라우드 워크스페이스 자동 동기화, 온라인 게시(예약 포함), 6자리 입장 코드 발급·재발급, 학생 참여 승인·차단, 공지 작성 및 열람 |
| 온라인 학습·제출 | 디바운스 자동 저장(변경 파일만 R2 업로드), 다중 PC 이어가기 및 충돌 해결, 오프라인 큐·재연결 재전송, 문제별·일괄 제출(`.classresult` 백업 동시 생성) |
| 채점·성적 관리 | 공개 및 **비공개(`hidden`) 테스트케이스**, 교사 PC 샌드박스 기반 개별·일괄 공식 재채점, 수동 성적·줄 단위 피드백·재제출 요청, 성적표 및 CSV 내보내기 |
| AI 및 오프라인 | Clio AI(기존 사용자 개인 API/Cloudflare Workers AI 연동 구조 유지), 기존 오프라인 `.classtime`/`.classworkspace`/`.classresult` 전체 기능 |

### 2.2 제외/숨김 처리되는 UI 및 기능

- 유료 구독 가입 화면, 결제/체크아웃 화면, 결제수단 등록·관리 화면, 구독 업그레이드/다운그레이드·해지 화면, Pro 1회성 체험 신청(`POST /v1/billing/trial:claim` 비활성화).
- 교육기관(학교/학원) 전용 관리 화면(Phase 4B UI) 및 기관 단위 통합 통계·결제 관리는 출시 이후로 보류한다.

---

## 3. 기존 `free` 플랜 제한과의 충돌 분석

현재 Supabase `20261207144639_classtime_plan_feature_catalog.sql` 시드 기준 `free` 플랜은 다음 두 가지 측면에서 무료 온라인 우선 출시 정책과 직접 충돌한다.

1. **기능 제한 충돌 (`public.plan_features`)**:
   - 현재 `free` 플랜에서는 `grading.hidden_tests`, `authoring.database`, `authoring.external_ide`, `authoring.required_gui_controls`, `grading.database_tests`, `grading.custom_rules`, `grading.resource_limit_settings`, `cloud.schedule_publish`, `cloud.schedule_unpublish`, `history.workspace_history`, `history.restore_version`, `history.student_history`, `history.restore_student_code`, `ai.lesson_generation`, `ai.workspace_generation`, `ai.code_relationship` 등이 `false`로 설정되어 있다.
   - 특히 `grading.hidden_tests`와 `cloud.schedule_publish`는 **DB 트리거가 `billing_entitlements` + `plan_features`를 조회해 직접 차단**하므로, 서버 정책 조정 없이는 교사가 비공개 테스트케이스를 포함한 수업을 온라인으로 게시할 수 없다.
2. **저장 용량 과다 설정 충돌 (`public.plans`)**:
   - 현재 `public.plans`의 `free` 행은 `storage_bytes = 3,000,000,000` (3 GB)로 시드되어 있다.
   - Cloudflare R2 무료 한도가 전체 **10 GB/월**이므로, 3 GB/인을 허용하면 교사 4명만으로도 전체 서비스 무료 한도를 초과한다.

---

## 4. 서버 일관 관리 설계 (`free_launch_mode`)

기존 `plans`·`plan_features`·`subscriptions` 데이터를 덮어쓰거나 모든 사용자에게 영구적인 Pro/Education 구독 행을 생성하는 방식은 **사용하지 않는다.** 대신 서버 한 곳에서 일관되게 무료 공개 정책을 적용한다.

### 4.1 정책 오버라이드 계층 구조

1. **기능 플래그(`public.service_feature_flags`)**:
   - `free_launch_mode` 플래그 추가(무료 공개 기간 중 `true`).
   - `payment_checkout` 플래그는 계속 `false` 유지.
2. **무료 공개 정책 테이블/함수(`service_launch_policies` 또는 DB 정책 뷰/함수)**:
   - `free_launch_mode = true`일 때, `billing_entitlements`의 기존 카탈로그 계산 결과 위에 **무료 공개 오버라이드**를 적용한다.
   - 허용 기능: 무료 공개 버전에 포함된 핵심 기능 키(`grading.hidden_tests`, `cloud.schedule_publish` 등)를 유효 권한으로 활성화.
   - 쿼터 상한: 무료 공개 운영 한도(예: 사용자당 200 MB, 동시 게시 5개, 수업당 학생 40명 등)를 `storage_objects` 및 게시·수강 RPC/트리거가 일관되게 참조.
3. **API 계약 유지 및 확장 (`GET /v1/me/entitlements`)**:
   - 기존 스키마 호환성을 유지하면서 `serviceMode: 'free_open_launch'` 및 `launchNotice` 필드를 추가해 데스크톱 앱과 웹이 이를 단일 기준으로 해석한다.
   - `POST /v1/billing/trial:claim`은 `free_launch_mode = true`인 동안 `403 trial_disabled_during_free_launch`(또는 `state_conflict`)를 반환해 1회성 체험권이 낭비되지 않도록 보호한다.
4. **추후 구독제 전환 경로**:
   - 전환 전 충분한 사전 공지 및 유예 기간 부여 → `free_launch_mode = false` 전환 시 기존 `plans`·`plan_features`·`subscriptions`·`billing_entitlements` 기반 과금 체계로 즉시 복귀 가능하다.
   - 무료 공개 기간 중 생성된 기존 수업·제출 데이터는 구독 전환 후에도 삭제하지 않고 보존(읽기/내보내기 및 로컬 파일 호환 보장)한다.

### 4.2 사용자 안내 문구 초안

> **[무료 공개 안내]**  
> 현재 ClassTime 2.0은 정식 출시 기념 **무료 공개 기간**으로 운영 중이며, 모든 주요 수업·채점·동기화 기능을 결제 없이 이용하실 수 있습니다.  
> 서비스 안정화를 위해 계정별 저장 용량 및 동시 운영 수업 수에는 기본 한도가 적용됩니다. 추후 유료 요금제 또는 정책 변경이 도입될 경우 최소 30일 전에 공지하며, 로컬 수업 파일(`.classtime`/`.classworkspace`) 및 기존 학습 기록은 안전하게 보존됩니다.

---

## 5. 운영 비용 및 사용량 제한 권장안 (1인 개발자 무료 티어 기준)

> 아래 수치는 **최종 확정값이 아닌 권장안과 대안**이며, Phase 8A 착수 전 사용자가 최종 수치를 결정한다.

### 5.1 사용량 제한 권장안 및 대안 비교

인프라 기준(2026-12-08 조사, [COST_AND_OPERATIONS.md](COST_AND_OPERATIONS.md)):
- **Supabase Free**: DB 500 MB, MAU 50,000, 송신 5 GB, Storage 1 GB, **1주 비활성 시 일시 중지**, 자동 백업 없음
- **Cloudflare Workers Free**: 100,000 요청/일(UTC 자정 초기화), CPU 10 ms/요청
- **Cloudflare R2 Free**: 저장 10 GB-월, Class A(쓰기) 100만/월, Class B(읽기) 1,000만/월
- **Resend Free**: 100통/일, 3,000통/월

| 항목 | 보수적 대안 (초기 안전 우선) | **권장안 (1인 개발자 무료 오픈)** | 여유 대안 (유료 전환 감안) | 비고 |
|---|---|---|---|---|
| **사용자별 저장 용량** | 100 MB | **200 MB** | 500 MB | R2 10 GB 무료 기준 200 MB면 실사용 교사 50명(풀 사용 기준)~수백 명 수용 |
| **워크스페이스당 저장 용량** | 30 MB | **50 MB** | 100 MB | 소스코드·문제 자산 기준 충분(대용량 바이너리 방지) |
| **동시 게시 가능한 수업 수** | 3개 | **5개** | 10개 | 학기당 1교사 평균 반 수 기준 |
| **수업당 최대 학생 인원** | 30명 | **40명** | 60명 | 국내 초·중·고 1학급 정원(25~35명) + 여유 |
| **개별 파일 업로드 최대 크기** | 5 MB | **10 MB** | 20 MB | Worker 413 및 저장소 예약 API에서 강제 |
| **코드 변경 이력 보존** | 7일 | **14일** | 30일 | 초과 이력은 정리 Cron이 R2·DB에서 제거 |
| **제출물 보존 기간** | 90일 | **180일 (1학기)** | 365일 | 학기 종료 후 교사 CSV/로컬 백업 안내 |
| **휴지통 보존 기간** | 7일 | **14일** | 30일 | R2 `automatic_storage_cleanup` 연동 |
| **API 요청 제한 (Rate Limit)** | 기존 유지 | **기존 계약 유지** (인증 20/분, 일반 120/분, 파일 전송 200/10초, 제출 10/분) | 상향(유료 시) | [API_CONTRACT.md](API_CONTRACT.md) 1.10 준수 |
| **이메일 발송 한도** | 계정당 2/시간, 전체 70/일 | **계정당 3/시간·5/일, 전체 85/일** | 유료 전환 시 500+/일 | Resend 무료 100/일 중 Auth SMTP 여유분 15통 확보 |

### 5.2 한도 초과 및 비정상 사용 대응 정책

1. **개별 사용자 한도 초과**:
   - 저장 용량/게시 수/학생 수 초과 시 서버가 `HTTP 422` (`quota_exceeded` / `limit_exceeded`)와 명확한 한국어 안내 메시지를 반환한다.
   - **로컬 오프라인 기능(`.classtime`, `.classworkspace`, `.classresult`)은 한도와 무관하게 항상 정상 동작한다.**
2. **서비스 전체 인프라 한도 접근 시 (경보 및 보호)**:
   - R2 사용량 80%(8 GB) 또는 Supabase DB 80%(400 MB) 도달 시 관리자 경보(`service_usage_samples`) + 대용량/신규 업로드 단계적 제한.
   - Workers 일일 요청 80,000건 도달 시 경보, 100,000건 초과(Cloudflare 1027) 시 데스크톱은 `upstream_unavailable`로 처리하고 로컬 모드로 자동 전환.
   - Resend 일일 예산 90% 도달 시 일반 알림 메일을 다음 날로 연기하고 **인증/비밀번호 재설정 메일만 우선 발송**.

---

## 6. 예상 운영 비용 및 위험 요소

### 6.1 단계별 예상 월 비용

| 시나리오 | 예상 월 비용 | 구성 | 적합 단계 |
|---|---|---|---|
| **완전 무료 오픈 (Phase 10 초기)** | **$0 / 월** | Supabase Free + Workers Free + R2 Free + Resend Free + Pages Free | 베타·초기 공개(소규모 학급 수십 개) |
| **최소 안정 운영 권장 (실사용자 유입 시)** | **$25 ~ $30 / 월** | **Supabase Pro($25)** + Workers Free/Paid($0~$5) + R2 Free + Resend Free | **실제 수업 운영 시 강력 권장** |
| **성장기 (학급 100개 이상 / 메일 100통 초과)** | **$50+ / 월** | Supabase Pro($25) + Workers Paid($5) + Resend Pro($20) + R2 종량제 | 다수 학교 동시 수업·이메일 알림 활성화 |

### 6.2 주요 운영 위험 요소

1. **Supabase Free의 1주 비활성 일시 중지 및 자동 백업 부재**: 방학 기간 등 7일간 요청이 없으면 DB가 멈추며 자동 백업이 없다. 운영 초기라도 GitHub Actions 기반 주간 암호화 덤프 백업 또는 Supabase Pro($25/월) 전환을 권장한다.
2. **Resend Free 일일 100통 제한**: 학기 초 30명 학급 3~4개가 동시에 회원가입 이메일 인증을 진행하면 하루 100통에 쉽게 도달한다. 발송 도메인 분리, 1인당 재전송 쿨다운, 일일 예산 가드가 필수다.
3. **Workers Free CPU 10 ms 제한**: 동시 요청 급증 시 JWT 검증/DB 왕복 최적화를 유지해야 하며, 유료 전환($5/월) 시 CPU 제한이 완화된다.
4. **학생 개인정보·미성년자 법적 위험**: 국내 개인정보보호법상 만 14세 미만 아동 처리 시 법정대리인 동의 절차 또는 교사 관리형 계정 정책이 확정되어야 학생 온라인 가입을 안전하게 공개할 수 있다.
