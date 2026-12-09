# Phase 9C — Windows 설치본·기본 엔드포인트·업데이트 준비

당신은 **Phase 9C** 담당이다. 목표: 운영 배포(Phase 10) 직전 단계로서 Windows 설치 프로그램 제작 파이프라인, `DEFAULT_ENDPOINTS` 주입·검증 절차, 자동 업데이트 채널 안전성을 검증하고 준비한다.

## 먼저 읽을 것
- `docs/backend/RELEASE_READINESS_TRACKING.md` (REL-03, REL-14)
- `WINDOWS_BUILD.md`, `docs/AI_UPDATE_ROADMAP.md`
- `electron/cloud/config.cjs`, `electron/app-update.cjs`, `scripts/package-windows.cjs`, `scripts/verify-package-security.cjs`
- Skills: `classtime-deployment`, `classtime-security`

## 선행·병렬 관계
- 선행: Phase 8A, Phase 8B 완료(또는 병합 후).
- 후행: Phase 10(운영 URL 확정 후 실제 릴리스 빌드).

## 담당 범위 (파일 소유권)
- `electron/cloud/config.cjs` (엔드포인트 주입 구조 검증 — Phase 10 전까지 prod URL 하드코딩 금지)
- `scripts/package-windows.cjs`, `scripts/verify-package-security.cjs`, `config/electron-builder.cjs`, `config/installer.iss`
- `electron/app-update.cjs`, `WINDOWS_BUILD.md`

## 세부 과제
1. **`DEFAULT_ENDPOINTS` 주입 및 보안 검증**:
   - 설치본(`packaged: true`)에 공개 키(`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `CLOUD_API_URL`, `CLOUD_WEB_URL`)만 안전하게 포함되고 `service_role`·시크릿 키가 절대 포함되지 않음을 `verify-package-security.cjs`로 자동 검증.
   - 개발 빌드와 설치본의 엔드포인트 분리(설치본에서는 임의 API 주소 변경 차단) 확인.
2. **Windows 설치 프로그램(`NSIS` / `electron-builder`) 패키징 검증**:
   - `npm run build:ui` → `package-windows.cjs` 드라이런/로컬 패키징으로 Student / Editor 두 설치본 생성 및 실행 확인.
3. **프로그램 업데이트 시스템 점검**:
   - `electron/app-update.cjs`의 GitHub Releases 업데이트 피드 확인, 2.0.1 → 2.x.x 업그레이드 시 기존 로컬 `.classtime`/`.classworkspace` 및 `safeStorage` 세션 보존 확인.

## 테스트·완료 조건
- `node scripts/verify-package-security.cjs` 통과.
- `npm test`, `npm run build:ui`, `npm.cmd run agent:check` 통과.

## 하지 말 것
- 운영 URL이 확정되기 전에 `DEFAULT_ENDPOINTS`에 dev URL이나 임의 URL을 넣어 커밋하지 않는다.
- 비밀값(API 키, 서명 인증서 비밀번호) 커밋 금지.

## 공통 규칙 (모든 Phase 공통)
- `AGENTS.md`가 최우선 기준이다. 최신 `origin/main`에서 새 worktree·브랜치를 만든다(`main` 직접 커밋 금지).
- 담당 디렉터리 밖을 고치지 않는다. 원격 변경 금지.
- 완료 보고는 `AGENTS.md` 10장 형식(한국어).
