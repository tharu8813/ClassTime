# ClassTime 2.0 비용·운영 설계

> 상태: **설계 확정** (2026-12-08). 유료 플랜 전환을 전제로 하지 않는다.  
> **2026-12-09 무료 공개 출시 전략**: 1인 개발자 무료 티어 기준 사용량 제한 권장안·대안, 한도 초과 대응 정책, 초기 운영 비용 시나리오는 [FREE_LAUNCH_POLICY.md](FREE_LAUNCH_POLICY.md) 5~6장을 함께 따른다.  
> **무료 한도 조사일: 2026-12-08**, 출처는 아래 공식 페이지. 한도는 자주 바뀌므로 Phase 시작 때와 운영 전환 전에 다시 확인하고 이 표의 날짜를 고친다.

## 1. 서비스별 무료 한도 (2026-12-08 공식 문서)

| 서비스 | 무료 한도 | 출처 |
|---|---|---|
| Workers | 요청 하루 100,000(UTC 자정 초기화, 초과 시 오류 1027), CPU 요청당 10 ms, 하위 요청 50/호출, 메모리 128 MB, Worker 크기 64 MiB, Cron Trigger 계정당 5, 요청 본문 100 MB | developers.cloudflare.com/workers/platform/limits/ |
| Workers 유료 | 계정당 월 최소 5 USD | developers.cloudflare.com/workers/platform/pricing/ |
| Durable Objects | 무료 플랜 사용 가능(SQLite 저장만): 요청 하루 100,000, 저장 5 GB | 같은 페이지 |
| Queues | 무료 플랜 하루 10,000 작업(64 KB당 1작업, 메시지 1개 ≈ 3작업), 보존 24시간 | developers.cloudflare.com/queues/platform/pricing/ |
| Rate Limiting 바인딩 | 기간 10초 또는 60초, 위치별 근사치. 요금제 제한은 페이지에 명시 없음 → **사용 전 확인** | developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ |
| R2 | 저장 10 GB-월, Class A(쓰기·목록) 월 100만, Class B(읽기) 월 1,000만, 송신 무료 | developers.cloudflare.com/r2/pricing/ |
| Supabase Free | DB 500 MB/프로젝트, MAU 50,000, 송신 5 GB, Storage 1 GB, 활성 프로젝트 2개, **1주 비활성 시 일시 중지**, **자동 백업 없음**, 로그 보관 1일 | supabase.com/pricing |
| Resend Free | 월 3,000통, **하루 100통**, 도메인 3, 웹훅 1, 로그 30일 | resend.com/pricing |

## 2. 사용량 추정 (학급 1개 = 학생 30명, 하루 수업 1회 기준)

| 동작 | Worker 요청 | R2 | DB |
|---|---|---|---|
| 학생 앱 시작(로그인 상태) | `GET /v1/me` + `GET /v1/enrollments` = 2 | – | 2~3 쿼리 |
| 수업 받기 | lesson 1 + 매니페스트·파일 다운로드(인라인 묶음 시 2~5) | Class B 2~5 | 2 |
| 진행 보고(저장 버튼·10분마다 최대) | 2~3(예약·업로드·보고) | Class A 1~2 | 3 |
| 제출 | 3~4 | Class A 1~2 | 3 |
| 학생 1명 하루 합계 | 약 15~30 | A 5~10, B 5 | – |
| 학급 30명 | 약 450~900 | A 300, B 150 | – |

→ Workers 무료 하루 100,000 요청이면 **학급 100개 이상**을 감당한다. 실제 병목은 ① 요청당 CPU 10 ms(JWT 검증·Zod·supabase-js 초기화), ② Resend 하루 100통, ③ Supabase DB 500 MB·1주 비활성 일시 중지, ④ R2 10 GB다.

## 3. 비용 절감 설계
1. **불필요한 DB 조회 방지**: 요청당 DB 왕복 목표 ≤ 3(인증 세션 확인 1 + 업무 1~2). 역할·권한 요약은 요청 범위 메모리 캐시. 카탈로그는 Cache API 5분.
2. **세션 확인 범위**: `verify_live_session`은 쓰기·민감 조회에서만(읽기 다수 경로에서 생략).
3. **JWKS 캐시**: 인스턴스 메모리 + Cache API 10분.
4. **동기화 최적화**: 변경 묶음(PATCH 하나에 최대 500 변경), 같은 해시 업로드 생략(`alreadyStored`), 작은 파일 인라인(측정 후), 폴링 없음(사용자 동작·앱 시작 때만).
5. **CPU 측정**: Phase 1 완료 조건에 `wrangler dev` + 프로파일(`workers-profiling`)로 인증 경로 p95 CPU < 5 ms 확인. 넘으면 supabase-js 대신 얇은 `fetch` 클라이언트(ADR-0001).
6. **로그**: 요청 로그는 경로 템플릿·상태·지연·`requestId`만. 본문·쿼리 문자열 로그 금지. Observability `redact_query_string`을 켜는 것을 Phase 1 배포 전 점검표에 넣는다(설정 변경 — 사용자 승인).
7. **R2**: 불변 객체 + 해시 중복 제거, 버전 보존 기한(요금제 `workspace_history_days`, `student_history_days`)이 지나면 정리. 무료 10 GB 대비 계정별 예산을 `service_usage_budgets`에 둔다.
8. **Resend**: §[EMAIL_ARCHITECTURE.md](EMAIL_ARCHITECTURE.md) 4장의 일일 예산 가드.

## 4. Rate limiting·사용량 제한
- API 범주별 한도는 [API_CONTRACT.md](API_CONTRACT.md) 1.10. 요금제 한도(게시 수·학생 수·저장 용량)는 DB 트리거와 `billing_entitlements`가 강제한다.
- 전체 서비스 보호: Workers 요청이 하루 80,000을 넘으면(Analytics 확인) 운영 경보. 무료 한도 초과 시 Cloudflare가 1027 오류를 내며, 데스크톱은 이를 `upstream_unavailable`로 처리하고 로컬 기능을 유지한다.

## 5. 로그·모니터링
| 항목 | 도구 | 보관 |
|---|---|---|
| Worker 요청·오류 | Workers Observability(로그 켜짐, traces 꺼짐) | Cloudflare 기본 |
| DB 진단 | Supabase advisors(security/performance), 로그 1일 | 무료 1일 → 중요한 이벤트는 `audit_logs`·`automation_runs`에 |
| 사용량 | Cron이 하루 1회 `service_usage_samples`에 Worker 요청 수·R2 용량·메일 수(제공자 API 또는 추정) 기록 | DB |
| 상태 페이지 | `service_components`·`service_incidents` → `GET /v1/service-status` | DB |
| 외부 생존 감시 | `GET /v1/health`를 외부 무료 모니터(사용자 선택)로 5분마다 | – |

## 6. 장애 대응
1. 감지(모니터·사용자 신고) → `service_incidents` 등록(관리자 API, Phase 9 전에는 SQL 대신 대시보드 공지).
2. 영향 범위 판단: 로컬 기능은 영향 없음을 먼저 안내.
3. 필요 시 `maintenance_mode` 플래그 → API가 503 `maintenance`, 앱은 온라인 메뉴만 안내.
4. Worker 롤백: `wrangler rollback`(이전 버전) — 사용자 승인([classtime-deployment](../../.agents/skills/classtime-deployment/SKILL.md) 롤백 절차).
5. DB 문제: 마이그레이션 롤백은 새 보정 마이그레이션으로만(기존 파일 수정 금지).
6. 사후 기록: `service_incident_updates`, 재발 방지 테스트 추가.

## 7. 환경 분리
| 항목 | dev | prod(계획) |
|---|---|---|
| Worker | `classtime-api-dev` | `classtime-api` |
| R2 | `classtime-dev` | `classtime-prod` |
| Supabase | 현재 프로젝트(무료, 비활성 시 일시 중지 허용) | 별도 프로젝트. **무료 플랜이면 1주 비활성 일시 중지·자동 백업 없음** → 운영 전환 전에 Pro 전환 또는 자체 백업 + 활동 유지 방안을 **사용자 결정** |
| Resend | 테스트 발신(계정 본인 수신만) | 검증된 하위 도메인 |
| secret | dev 전용 값 | prod 전용 값(공유 금지) |
| 데스크톱 기본 주소 | 개발 빌드만 | 설치본 |

`wrangler.jsonc`의 `env.dev`/`env.production`으로 나누고, 이름·바인딩이 원격과 같아야 한다(다르면 배포가 원격 바인딩을 덮어씀 — `classtime-backend` worker-state 참고).

## 8. 백업·복구
| 대상 | 방법 |
|---|---|
| DB 스키마 | `supabase/migrations/` + CI 재구축(이미 있음) |
| DB 데이터(무료 플랜) | 자동 백업 없음 → 운영 시작 전 결정: (a) Supabase Pro(일일 백업) (b) Cron이 `pg_dump` 불가하므로 GitHub Actions에서 `supabase db dump`를 암호화해 비공개 저장소/R2 별도 버킷에 주 1회(비밀값 필요 — 승인). 학생 개인정보가 포함되므로 암호화·접근 통제 필수 |
| R2 | 불변 객체 + DB 메타데이터. 버킷 삭제 보호는 계정 권한으로. 별도 사본은 비용 때문에 운영 규모가 생긴 뒤 결정 |
| 사용자 PC | 기존 로컬 백업(그대로) |
| 복구 훈련 | 운영 전환 전 1회: 빈 스택에 덤프 복원 + `supabase/tests` 실행 |
