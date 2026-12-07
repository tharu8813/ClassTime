# ADR-0003 REST + OpenAPI 설계 우선 계약

- 상태: 채택 (2026-12-08)

## 결정
- 스타일: REST, JSON, 경로 버전 `/v1`. 리소스 동작이 CRUD로 표현되지 않으면 `:action` 접미사(`POST /v1/enrollments:join`).
- 기준 문서: `docs/backend/openapi.yaml`(OpenAPI 3.1). 각 경로에 `x-status: planned | implemented | deprecated`, `x-phase`를 둔다. **구현이 끝난 경로만 `implemented`로 바꾼다.**
- `packages/api-contract`의 Zod 스키마는 YAML과 같아야 한다. Worker 테스트에서 등록된 라우트·스키마가 YAML과 일치하는지 검사한다(계약 테스트, [TEST_STRATEGY.md](../TEST_STRATEGY.md)).
- 깨지는 변경은 새 경로 또는 `/v2`. 설치본은 바로 업데이트되지 않으므로 이전 버전을 최소 2개 데스크톱 릴리스 동안 유지한다([API_CONTRACT.md](../API_CONTRACT.md) 1.14).

## 대안
- GraphQL: 캐싱·속도 제한·권한 판정이 복잡해지고 CPU를 더 쓴다.
- tRPC: TS 클라이언트 전제, 데스크톱 CJS와 맞지 않는다.
- 코드 우선(OpenAPI 생성): ADR-0001 참고.

## 결과
여러 세션이 같은 계약을 보고 병렬로 개발할 수 있다. YAML을 손으로 유지해야 하는 비용은 계약 테스트로 통제한다.
