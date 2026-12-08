# ADR-0001 Worker 기술 스택

- 상태: 채택 (2026-12-08)

## 맥락
- 원격에는 빈 Worker `classtime-api-dev`만 있다. 무료 플랜(요청당 CPU 10 ms, 하루 10만 요청, 하위 요청 50개)을 우선 쓴다.
- 데스크톱 저장소는 JavaScript(CommonJS/ESM)이며 TypeScript 빌드가 없다. 테스트는 `node:test`.

## 결정
| 영역 | 선택 | 이유 |
|---|---|---|
| 언어 | TypeScript (strict) | API 계약 타입을 Worker 전반에 강제. wrangler가 esbuild로 번들하므로 별도 빌드 도구 불필요 |
| 라우터 | Hono 4.x | Workers 1급 지원, 작은 번들(콜드 스타트·CPU에 유리), 미들웨어(요청 ID·오류) 구조 |
| 검증 | Zod 4.x | 요청·응답 스키마 하나로 검증과 타입. `packages/api-contract`에서 공유 |
| 테스트 | Vitest + `@cloudflare/vitest-plugin`(구 `@cloudflare/vitest-pool-workers`. 구 패키지 0.23.0은 workerd 최대 호환일이 2026-08-22라 Phase 1에서 새 이름으로 교체) | workerd 안에서 실행(R2 로컬 에뮬레이션 포함). 데스크톱 `node:test`와 분리 |
| Supabase 호출 | `@supabase/supabase-js`(PostgREST·RPC) | 공식 SDK. 세션 저장을 끈 서버 모드(`persistSession: false`)로 요청마다 생성 |
| JWT 검증 | `jose`(JWKS, WebCrypto) | 비대칭 서명 키 검증, 키 캐시 |

의존성 버전은 Phase 1에서 고정(정확한 버전)하고 `workers/api/package-lock.json`에 잠근다. 새 런타임 의존성은 PR에 이유를 적는다(AGENTS.md 4장).

## 검토한 대안
- **순수 `fetch` 핸들러**: 의존성 0이지만 라우팅·미들웨어·검증을 직접 만들어야 하고 실수가 늘어난다.
- **itty-router**: 더 작지만 생태계·타입 지원이 약하다.
- **`@hono/zod-openapi`로 코드에서 OpenAPI 생성**: 편하지만 계약이 구현에 끌려간다. ADR-0003에 따라 YAML이 기준이고, 계약 테스트로 일치만 검사한다. Phase 1에서 도입 여부를 다시 판단해도 된다(계약 테스트가 있으면 둘 다 가능).
- **Supabase Edge Functions**: Deno 런타임, R2 바인딩 없음, 이미 Cloudflare에 리소스가 있다.
- **Hyperdrive + Postgres 직접 연결**: 트랜잭션은 편하지만 무료 플랜 CPU 10 ms에서 드라이버 비용·연결 관리가 부담이고, 접속 문자열(비밀)이 늘어난다. 원자성은 DB RPC로 해결한다(ADR-0005).

## 결과
- 장점: 작은 번들, 타입 안전, 로컬에서 Docker 없이 테스트.
- 단점: 저장소에 두 번째 언어·테스트 러너가 생긴다. supabase-js 번들 크기(수백 KB)가 콜드 스타트에 영향을 줄 수 있다 → Phase 1에서 번들 크기와 CPU를 측정하고, 문제면 PostgREST를 `fetch`로 직접 부르는 얇은 클라이언트로 바꾼다(계약은 그대로).

## 다시 볼 조건
요청당 CPU가 무료 한도(10 ms)를 자주 넘거나, 유료 플랜 전환이 결정되면.
