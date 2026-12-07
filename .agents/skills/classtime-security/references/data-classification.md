# 데이터 분류와 보호 기준

## 분류

| 등급 | 예 | 저장 위치(현재) | 원칙 |
|---|---|---|---|
| 비밀 | API 키, `service_role`/secret 키, OAuth 토큰, 세션 토큰, 학생 DEK, 복구 개인 키 | OS 보호 저장소(`safeStorage`), Cloudflare secret, `.env`/`.dev.vars`(git 제외) | 출력·로그·커밋 금지. 앱 번들 금지(공개 키 제외) |
| 학생 개인정보 (미성년자 가능) | 이름, 학년·반·번호, 학생 ID, 제출 코드, 점수, 작업 기록 | 학생 `.classtime`(암호화), 교사 `.classworkspace`(평문 SQLite) | 최소 수집, 목적 외 사용 금지, 테스트·로그·AI 요청에 실데이터 금지 |
| 교사 원본 | 참조 답안, 비공개 테스트, 퀴즈 원본 정답, 교사 메모 | `.classworkspace` | 학생 파일·학생 대상 응답·업로드에서 제외(`core/assessment-policy.cjs`) |
| 공개 | 앱 코드, 공개 키(publishable/anon), 배포된 수업 본문 | 저장소, 배포 파일 | – |

## 현재 구현된 보호 (근거 코드)

- 학생 파일 암호화·서명: `core/classtime-file.cjs`, `core/submission.cjs`
- 역할 경계: `electron/role.cjs`, `electron/ipc-security.cjs`, `scripts/package-role-security.cjs`
- 설치본 변조 방지: `electron/packaged-guards.cjs`, `scripts/verify-package-security.cjs`
- 렌더러 오프라인·권한 차단: `electron/main.cjs` `configureOffline`, CSP
- 파일 경로 검사: `core/file-security.cjs`, `electron/file-drop-security.cjs`
- 실행 격리: `core/windows-sandbox.cjs`, `core/sandboxed-runner.cjs`, `core/process-environment.cjs`
- AI 요청 비밀값 제거: `core/ai/request-privacy.cjs`; 학생 AI 제한: `core/ai/tutor-guard.cjs`; 파일 안 AI 안내·제출 인젝션 검사: `core/ai-guard.cjs`

## 알려진 한계 (문서화됨, 고치지 않은 것)

`docs/FILE_FORMAT.md` "보안 경계로 보지 말 것"이 기준이다. 요약: 6자리 PIN 오프라인 대입 가능, 봉인된 퀴즈 정답 복원 가능, 서명은 TOFU, 학생 기기 기록은 조작 가능, 교사 DB는 평문. 새 기능이 이 한계를 "보안 기능"처럼 설명하거나 의존하지 않게 한다.

## 백엔드 도입 시 추가 기준 (계획)

- Supabase: 모든 `public` 표 RLS, 정책은 `auth.uid()`와 구성원 표로 판정, `security definer` 함수는 `search_path` 고정, 보안 advisor 경고 0.
- Worker: 토큰 검증 후 사용자 권한으로 Supabase 호출, 쿼리 문자열에 민감 값 금지(현재 로그 `redact_query_string: false`), `workers.dev` 공개 주소에 인증 없는 데이터 엔드포인트 금지.
- 미성년자: 가입 연령 확인·보호자 동의 정책, 수집 항목, 보존·삭제 기간을 구현 전에 문서로 확정(한국 개인정보 보호법상 만 14세 미만 아동 정보 처리에는 법정대리인 동의가 필요하다 — 법률 검토는 사용자 몫).
- 로그 보존: 개인정보가 없는 형태로만, 보존 기간 명시.
