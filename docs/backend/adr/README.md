# 아키텍처 결정 기록 (ADR)

ClassTime 2.0 백엔드의 되돌리기 어려운 결정을 기록한다. 결정을 바꿀 때는 기존 ADR을 고치지 않고 새 ADR을 쓰고 이전 ADR의 상태를 "대체됨(ADR-000N)"으로 바꾼다.

형식: 상태 · 맥락 · 결정 · 검토한 대안 · 결과(장단점) · 다시 볼 조건

| 번호 | 제목 | 상태 |
|---|---|---|
| [0001](0001-worker-stack.md) | Worker 기술 스택: TypeScript + Hono + Zod + Vitest | 채택 (2026-12-08) |
| [0002](0002-repository-layout.md) | 저장소 구조: `workers/api`, `packages/api-contract`, `electron/cloud` | 채택 (2026-12-08) |
| [0003](0003-api-contract-first.md) | REST + OpenAPI 설계 우선 계약 | 채택 (2026-12-08) |
| [0004](0004-desktop-auth.md) | 데스크톱 인증과 토큰 보관 | 채택 (2026-12-08) |
| [0005](0005-database-access.md) | DB 접근: RLS / secret 키 저장소 계층 / `api` RPC | 채택 (2026-12-08) |
| [0006](0006-storage-upload.md) | R2 업로드: Worker 경유 + `sha256` 검증 | 채택 (2026-12-08) |
| [0007](0007-offline-first-sync.md) | 오프라인 우선, 명시적 동기화, 자동 덮어쓰기 금지 | 채택 (2026-12-08) |
| [0008](0008-background-jobs.md) | 비동기 작업: Cron + DB 임대(outbox) | 채택 (2026-12-08) |
