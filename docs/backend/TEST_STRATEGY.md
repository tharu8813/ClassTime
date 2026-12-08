# ClassTime 2.0 테스트·보안 검증 전략

> 상태: **설계 확정** (2026-12-08). 기존 테스트 규칙(`classtime-testing` Skill, `npm test`, CI)을 바꾸지 않고 확장한다.
> 제약: 개발 PC에 Docker·WSL2가 없다 → 로컬은 Mock·workerd, 실제 Postgres 동작은 **CI 일회용 Supabase 스택**에서 검증. **원격 dev DB를 테스트 대상으로 쓰지 않는다**(초기화·데이터 삽입 금지).

## 1. 테스트 계층

| 계층 | 도구 | 위치 | 실행 | 원격 접근 |
|---|---|---|---|---|
| Worker 단위 | Vitest + `@cloudflare/vitest-plugin`(구 `@cloudflare/vitest-pool-workers`, 2026-12-07 호환일 지원 때문에 새 이름 사용) | `workers/api/test/unit/` | `npm test --prefix workers/api` | 없음 |
| API 계약 | Vitest: 등록 라우트 ↔ `docs/backend/openapi.yaml`(경로·메서드·`x-status`), 응답을 스키마로 검증 | `workers/api/test/contract/` | 같음 | 없음 |
| OpenAPI 정적 검사 | Redocly CLI lint + 구조 검사(`$ref` 해석, operationId 유일, `x-status`·`x-phase` 존재, 경로 매개변수 선언) — Phase 1에서 `workers/api`의 개발 의존성으로 추가(루트 `package.json`은 건드리지 않음) | `workers/api/test/contract/` | `npm test --prefix workers/api` | 없음 |
| Supabase Mock | PostgREST 응답 Mock(`fetchMock`/주입한 저장소 인터페이스) | `workers/api/test/unit/` | 같음 | 없음 |
| DB 권한·RLS | SQL 회귀(`set local role authenticated; set local request.jwt.claims …`) | `supabase/tests/*.sql` | CI `Cloud database replay` | 일회용 스택 |
| DB 함수·트리거 | SQL 회귀(가드 예외 기대) | `supabase/tests/*.sql` | 같음 | 일회용 스택 |
| Worker ↔ 실제 DB 통합 | CI에서 `supabase start` 후 `wrangler dev --local`(또는 vitest pool)로 API 호출 | `workers/api/test/integration/` | CI 새 작업(Phase 3) | 일회용 스택 |
| R2 | workerd 로컬 R2 에뮬레이션(vitest pool 바인딩) | `workers/api/test/unit/storage*` | 로컬·CI | 없음 |
| Resend | 발송 어댑터 인터페이스 Mock + 웹훅 서명 테스트 벡터 | `workers/api/test/unit/email*` | 로컬·CI | 없음 |
| 데스크톱 클라이언트 | `node:test` + 가짜 HTTP 서버(127.0.0.1) | `tests/cloud-*.test.cjs` | `npm test` | 없음 |
| 동기화·충돌 | `node:test`, 대기열 SQLite 임시 폴더 | `tests/cloud-sync*.test.cjs` | `npm test` | 없음 |
| 오프라인 회귀 | 기존 `npm test` 전체 + "클라우드 모듈 로드 + 네트워크 차단" 테스트 | `tests/` | `npm test` | 없음 |
| Student·Editor 통합 | 기존 UI 테스트 관례 + 가짜 API 서버 | `tests/` | `npm test` | 없음 |
| 부하 | k6 또는 autocannon으로 **로컬 `wrangler dev`**만. 원격 dev에 부하 금지(무료 한도 소모) | `workers/api/test/load/` | 수동 | 없음 |

## 2. 계층별 필수 시나리오

### 2.1 인증·세션
- 서명 틀림·`iss`/`aud` 다름·만료·`sub` 없음·`session_id` 없음 → 401. 키 회전(JWKS에 새 `kid`) 후 통과.
- `verify_live_session` 거짓(로그아웃·차단) → 401 `session_revoked`.
- JWT `user_metadata.role=admin`이어도 관리자 API 403(역할은 `user_roles`에서만).
- 데스크톱: refresh 회전 저장, 동시 401에서 갱신 1회, `safeStorage` 불가 시 저장 안 함, 로그·IPC 응답에 토큰 문자열이 없음(스냅샷 검사).

### 2.2 권한·격리 (모든 영역 공통, 영역마다 의무)
- 다른 사용자의 리소스 ID → 404. 다른 기관 → 404. 권한 없는 같은 기관 구성원 → 403.
- 요청 본문에 다른 `userId`·`studentId`를 넣어도 DB에는 `actorId`만 기록.
- 학생 응답에 `problem_private_materials`·hidden 테스트 상세·입장 코드 다이제스트·초대 토큰 해시가 없음(응답 JSON 키 검사).

### 2.3 DB(RLS·권한) 회귀 — `supabase/tests/`에 추가
- `anon`/`authenticated`가 서버 전용 표 SELECT → 0행 또는 권한 오류(표 70개 반복 검사 쿼리).
- `profiles` 열 UPDATE: 본인 3개 열만, 다른 사용자 0행, `id` 수정 불가(M-02 결정에 맞춰).
- `api.*` 함수: `authenticated` EXECUTE 불가, `service_role`만. 함수 안 권한 판정(다른 교사·다른 학생 → 예외).
- 뷰 권한 정리(M-01) 후 `service_role`의 뷰 TRUNCATE 없음.
- 테스트는 트랜잭션 안에서 만들고 끝에 롤백(기존 CI가 "fixtures persisted" 검사).

### 2.4 저장소
- 해시 불일치 → 400, 예약 만료 → 410, 크기 초과 → 413, 용량 초과 → 422, 다른 학생 범위 키 → DB 트리거 예외 → 403.
- 같은 해시 재예약 → `alreadyStored`. R2 성공·DB 실패 후 재시도 → 완료만 수행.

### 2.5 이메일
- 같은 `request_id` 두 번 → 발송 1회. 임대 만료 후 재처리 → 같은 Idempotency-Key. 일일 예산 90% → 보류. 웹훅 서명 틀림 → 400, 무기록.

### 2.6 동기화·충돌·오프라인
- 409에서 로컬 파일 바이트가 그대로(해시 비교), 백업 생성.
- 앱 재시작 후 대기열 재전송, 같은 키. 4xx에서 정지. 계정 전환 시 이전 계정 항목 미전송.
- 네트워크 차단(`configureOffline` + 가짜 서버 없음)에서 기존 기능 테스트 전부 통과.

### 2.7 공통 엔진 회귀
클라우드 연동이 `core/`를 호출하는 변경은 Student·Editor 두 경로 회귀를 함께 실행([AGENT_COLLABORATION.md](../AGENT_COLLABORATION.md) 4장).

## 3. CI 구성 (계획)
| 워크플로 | 트리거 | 내용 | Phase |
|---|---|---|---|
| 기존 `ci.yml` | 전부 | `npm test`(데스크톱), 문서·Skills 검사 | 유지 |
| 기존 `cloud-database-replay.yml` | `supabase/**` | 마이그레이션 재구축 + SQL 회귀 | 유지, 새 SQL 파일을 목록에 추가 |
| 새 `worker-api.yml` | `workers/**`, `packages/**`, `docs/backend/openapi.yaml` | `npm ci --prefix workers/api`, 타입 검사, Vitest, 계약 테스트, 번들 크기 보고 | 1 |
| `worker-db-integration.yml` (Phase 3 구현) | `workers/**`, `supabase/**`, `packages/**` | 일회용 Supabase CLI 스택(`api` 스키마 노출) + `npm run test:integration`(Vitest `integration` 프로젝트, `CLASSTIME_INTEGRATION=1`일 때만 실행) | 3 |
| 비밀 검사 | 전부 | 기존 `classtime-skills.cjs` 비밀 패턴 + `.dev.vars`·`*.pem` 커밋 차단 | 1 |

CI에는 원격 Supabase·Cloudflare·Resend 자격 증명을 넣지 않는다(배포 워크플로는 별도, 사용자 승인 후).

## 4. 보안 요구사항 (학생·미성년자 보호 포함)
1. 학생 개인정보 최소 수집: 온라인 계정은 이메일·표시 이름만. 학년·반·번호는 기관 명단(`organization_class_members`)에만, 학생 본인 입력값은 파일에만.
2. 성적·제출·코드는 학생 본인, 그 수업의 채점 권한 교사, (보존·법적 요청 처리 시) 관리자 외에 접근 불가. 관리자 API에도 코드 본문 조회 기능을 두지 않는다.
3. 로그·오류 보고·감사 로그에 이름·이메일·코드·토큰 금지(테스트로 검사: 로그 캡처에서 패턴 검색).
4. 입장 코드는 HMAC 다이제스트만, 6자리 대입 방지(속도 제한 + 만료 + 폐기).
5. 업로드된 학생 파일은 서버에서 실행하지 않는다(서버 채점 없음).
6. 의존성: `npm audit --omit=dev`(Worker) CI 경고, 버전 고정.
7. 보안 리뷰 점검표: [DATABASE_ACCESS.md](DATABASE_ACCESS.md) 7장 + OWASP API Top 10(객체 수준 권한, 대량 할당, 속도 제한, SSRF — 사용자 URL을 서버가 가져오지 않음).

### 4.1 법률·정책 미확정 항목 (임의로 정하지 않음 — 사용자 결정)
- 만 14세 미만 회원가입과 법정대리인 동의 방식
- 개인정보 처리방침·이용약관 문구, 개인정보 보호책임자
- 학생 데이터 보존 기간(제출·성적·감사 로그·탈퇴 후)
- 학교·기관과의 위탁 관계(기관이 처리자인지 등)
- 국외 이전 고지(Supabase·Cloudflare·Resend 리전)
- 학생에게 메일 알림을 보내는지 여부
