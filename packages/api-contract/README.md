# @classtime/api-contract

ClassTime Worker API의 공통 계약(오류 코드, 공통 응답·페이지 스키마)을 Zod로 정의한 TypeScript 소스입니다. 빌드 단계는 없습니다.

- 기준 문서는 [docs/backend/openapi.yaml](../../docs/backend/openapi.yaml)입니다. 이 패키지는 그 YAML과 같아야 하며, `workers/api/test/contract/`의 계약 테스트가 일치 여부를 검사합니다.
- `workers/api`가 상대 경로로 가져와 번들합니다. `zod`는 `workers/api/node_modules`에서 해석됩니다(별도 설치 없음, ADR-0002).
- 데스크톱(`electron/`)은 이 패키지를 가져오지 않습니다.

## 소유와 변경 규칙 (로드맵 2.1)

| 파일 | 소유 | 다른 Phase |
|---|---|---|
| `src/errors.ts` | Phase 1 | 오류 코드 **추가만**(삭제·의미 변경 금지). 추가할 때 `openapi.yaml`의 `ErrorCode`도 같은 PR에서 고칩니다. |
| `src/common.ts` | Phase 1 | 변경은 Phase 1 담당에게 요청 |
| `src/system.ts`, `src/account.ts` | Phase 1 | 자기 영역 스키마는 새 파일(`src/<영역>.ts`)로 추가 |
| `src/me.ts`, `src/catalog.ts`, `src/billing.ts` | Phase 3 | 계정·권한·카탈로그·체험. 결제(Phase 8)는 `billing.ts`에 스키마를 **추가만** |
