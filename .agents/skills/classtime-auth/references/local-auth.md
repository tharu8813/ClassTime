# 현재 구현된 로컬 인증

ClassTime에는 **온라인 계정이 없다.** 인증은 파일 단위다. 세부 암호 설계는 `docs/FILE_FORMAT.md`가 기준이며 여기에는 코드 위치와 계정 설계 시 지켜야 할 점만 둔다.

| 기능 | 동작 | 코드 |
|---|---|---|
| 학생 첫 설정 | 이름·학년·반·번호·비밀번호(숫자 6자리 PIN 또는 12~128자) | `src/shared/student-auth.mjs`, `core/classtime-file.cjs` `lockFresh` |
| 학생 로그인 | 이름(NFC, trim) + 비밀번호로 scrypt 키 유도 → DEK 복호화. 어느 쪽이 틀렸는지 알려 주지 않음 | `core/classtime-file.cjs` |
| 로그인 잠금 | 같은 파일 5회 연속 실패 시 30초. 앱 데이터 `login-failures.json` | `core/student-files.cjs` |
| 이 PC에 로그인 저장 | DEK를 Electron `safeStorage`(DPAPI)로 감싸 `login-keys.json` | `core/student-files.cjs` |
| 비밀번호 변경 | DEK 재생성(rekey) | `core/classtime-file.cjs` |
| 교사 복구(비밀번호 재설정) | 워크스페이스 X25519 복구 키로 DEK 재래핑. 개인 키는 `safeStorage`로 보호 | `core/workspace-store.cjs` (`secrets` 표), `electron/gradebook-ipc.cjs` |
| 제출 서명 | 학생별 Ed25519, 교사가 TOFU로 등록 | `core/submission.cjs`, `core/gradebook.cjs` |
| 교사 워크스페이스 비밀번호 | 12~128자, 검증자만 SQLite에 저장. 데이터 암호화 아님 | `core/workspace-password.cjs`, `electron/workspace-password-*.cjs` |
| 역할 | 빌드 표식으로 고정. 계정 역할 아님 | `electron/role.cjs` |
| AI 공급자 로그인 | 사용자 본인의 외부 AI 계정(ChatGPT, OpenRouter, API 키). ClassTime 계정 아님 | `core/ai/chatgpt-auth.cjs`, `core/ai/openrouter-auth.cjs`, `electron/ai-ipc.cjs` |

## 온라인 계정을 만들 때 지킬 점

- 온라인 강의 파일은 로그인한 계정으로 바로 열린다. 파일 비밀번호는 무작위이고 이 PC의 `safeStorage`에만 있다(`electron/cloud/enrollment/service.cjs` `setUpForAccount`, 계약은 `docs/backend/CLOUD_PUBLICATION_ENROLLMENT_IPC.md` "계정으로 바로 열기"). 계정 비밀번호를 파일에 쓰지 않는다.
- 파일 비밀번호와 온라인 계정 비밀번호를 **연결하지 않는다.** 학생 파일은 계정 없이 계속 열려야 한다.
- 6자리 PIN 정책은 오프라인 파일용이다. 온라인 계정 비밀번호 정책은 Supabase Auth 설정으로 따로 정한다.
- `safeStorage` 패턴(OS 보호 저장소)을 세션 토큰 보관에 재사용한다. 평문 JSON에 refresh token을 두지 않는다.
- "교사 복구"는 교사가 학생 파일 비밀번호를 바꾸는 기능이다. 온라인 "비밀번호 재설정 메일"과 다른 기능으로 구분해 이름 짓는다.
