# ADR-0002 저장소 구조

- 상태: 채택 (2026-12-08)

## 맥락
루트 `package.json`은 Electron 앱 패키징(electron-builder)의 기준이다. 여기에 Worker 의존성을 섞으면 설치본 크기·보안 검사(`scripts/verify-package-security.cjs`)에 영향을 준다. 공통 엔진은 `core/`에 있고 옮기지 않는다.

## 결정
```
workers/
  api/                  Worker API (독립 npm 프로젝트: package.json, package-lock.json, wrangler.jsonc, tsconfig.json)
    src/
      index.ts          Hono 앱, 라우트 등록
      middleware/       request-id, auth, rate-limit, errors, client-version
      routes/<영역>.ts   API 영역별 라우트(얇게)
      services/<영역>.ts 업무 규칙
      db/               Supabase 클라이언트 2종(user, privileged)과 영역별 저장소 함수
      storage/          R2 키·업로드·다운로드
      jobs/             Cron 작업(메일 발송, 예약 정리)
    test/               Vitest(workers pool)
packages/
  api-contract/         Zod 스키마·오류 코드·공통 타입 (TS 소스만, 빌드 없음, 런타임 의존성 zod뿐)
electron/cloud/         데스크톱 API 클라이언트·세션·동기화 대기열 (CommonJS, Main 전용)
src/shared/cloud-*.mjs  계정·동기화 화면 (렌더러, 네트워크 없음)
supabase/migrations/    새 마이그레이션(기존 규칙 그대로)
supabase/tests/         SQL 회귀(기존 CI가 실행)
docs/backend/           설계 문서와 openapi.yaml
```
- `workers/api`는 루트 npm workspace에 넣지 않는다(설치본에 섞이지 않게). CI는 `npm ci --prefix workers/api`.
- `packages/api-contract`는 Worker가 상대 경로로 가져와 번들한다. 데스크톱은 TS를 쓰지 않으므로 이 패키지를 가져오지 않고, `openapi.yaml`과 계약 테스트로 일치를 맞춘다.
- 데스크톱 클라이언트는 새 런타임 의존성 없이 Electron `net.fetch`로 만든다.

## 검토한 대안
- **루트 npm workspaces**: 의존성 공유는 쉽지만 electron-builder 패키징·잠금 파일이 복잡해진다.
- **`packages/api-client`(TS) 공유 클라이언트**: 데스크톱이 CJS라 빌드 단계가 추가된다. 웹 계정 페이지가 커지면 그때 만든다.
- **Worker를 저장소 루트(`wrangler.jsonc`)에 두기**: 루트 의존성이 섞인다.
- **별도 저장소**: 계약·문서·DB 마이그레이션과 함께 리뷰하기 어렵다.

## 결과
- 장점: 데스크톱 설치본 영향 없음, 역할별 담당 디렉터리가 분명해 병렬 개발이 쉽다.
- 단점: Worker와 데스크톱이 계약 타입을 코드로 공유하지 못한다 → `openapi.yaml` 기반 계약 테스트(양쪽)로 보완.
