# ClassTime AI 통합 · 업데이트 개선 로드맵

작성일: 2026-12-05
대상: 교사용 ClassTime Editor(`--teacher`), 학생용 ClassTime Student(`--student`)

## UI·UX 리워크 및 요구사항 재점검

점검일은 2026-12-05입니다. 아래 1~6단계의 최초 구현 기록은 커밋 `781ad7a`의 이력입니다. 현재 동작과 남은 검증 범위는 아래 표를 기준으로 봅니다.

| 단계 | 이번 변경과 확인한 범위 | 남은 배포 검증 |
| --- | --- | --- |
| 1. AI 통합 | 교사·학생 공통 설정에서 탭, 연결 상태, 즉시 적용되는 기본 AI, 접는 API 키 입력과 키 발급 버튼을 정리했습니다. 학생 안내는 AI 설정 맨 위에 두었습니다. OpenRouter의 무료 모델 정책은 유지했고, Google AI Studio의 직접 API 연결은 약관에 따라 학생용 앱에서 제외했습니다. 공식 ChatGPT OAuth 등록 흐름과 GitHub·Google CLI 문서를 대조했습니다. | 브라우저 로그인 왕복, CLI 설치본과 서비스별 실제 계정의 연결·응답 확인. Gemini CLI 개인 계정 로그인은 종료됐습니다. [OpenAI 등록 문서](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) · [Google 지원 종료](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals) · [Gemini API 약관](https://ai.google.dev/gemini-api/terms) · [OpenRouter 약관](https://openrouter.ai/terms) |
| 2. Ollama | 역할별 포트(학생 11535, 교사 11536), 포트 사용 확인, 공식 런타임의 SHA-256 확인, 임시 폴더에서 압축 해제 후 배치, 진행률·취소·오류 표시를 개선했습니다. 학교 서버 연결 시 모델 관리는 서버에서 합니다. 실제 Ollama 릴리스 메타데이터에서 Windows zip과 SHA-256을 확인했습니다. | 실제 런타임 설치와 첫 모델 다운로드, 재부팅과 실행 중 종료 복구, 설치된 런타임의 버전 전환 및 이전 버전 정리 UI, 공유 서버 종단 간 검증. |
| 3. 모델·도구 호출 | PC 사양 탐지를 비동기화했습니다. 가용 디스크·RAM·VRAM으로 후보를 고르고 부적합한 경우 이유를 표시합니다. OpenAI 호환 응답에서 미지원 JSON 형식만 같은 모델로 재시도하고, 텍스트가 없는 도구 응답과 객체 형태 인수를 처리합니다. CLI에는 질문을 표준 입력으로 전달합니다. 학생 튜터의 문제별 승인 및 비공개 데이터 제외 테스트를 통과했습니다. | 한국어, Python·Java·C#, JSON과 실제 Tool Calling의 모델별 실측 결과가 없습니다. Qwen3.6 27B·35B를 비교 후보로 확인했고 기존 Qwen3.5 5종은 유지했습니다. Anthropic·ChatGPT 계정·CLI·학교 Worker 전체에 동일한 네이티브 도구 호출을 제공하거나 검증하는 단계는 남았습니다. CLI의 작업 폴더와 옵션은 OS 사용자별 격리를 대체하지 않습니다. [Qwen3.5 모델 목록](https://ollama.com/library/qwen3.5) · [Qwen3.6 모델 목록](https://ollama.com/library/qwen3.6) |
| 4. 업데이트 설정 | 상단 진행률을 짧은 두 줄로 배치했습니다. 별도 설정 화면에는 현재·최신 버전, 설정 스위치, 변경 사항과 캐시를 제공합니다. 전송 이벤트가 입력의 초점과 변경 사항 패널을 다시 만들지 않으며, 캐시 정리는 설치 파일과 부분 다운로드만 지웁니다. | 릴리스 설치 파일 전체를 실제 다운로드해 채널 전환·취소·재시도까지 확인하는 테스트. |
| 5. 설치·복구 | 저장에 실패한 상태에서 자동 설치가 진행되지 않도록 수정했습니다. 설치할 때 현재 설치 위치, Inno 무인 모드, 설치 후 열기 설정을 전달합니다. 실패 시 설치본을 더 손상시킬 수 있는 선삭제 규칙을 제거했습니다. 앱이 다시 시작되면 버전과 복구 기록을 대조합니다. | 별도의 이전 앱 번들 백업·자동 롤백과 성공 후 남은 파일 정리는 미구현입니다. 이전 버전이 실행 가능한 경우에만 그 앱의 복구 안내를 볼 수 있습니다. 별도 Windows 환경에서 업데이트 중단·설치 실패·보존 데이터·재실행을 검증해야 합니다. |
| 6. 통합·배포 | Windows에서 로컬 전체 테스트, Electron 화면 조작 및 캡처, 교사·학생 Windows 패키징과 Inno Setup 컴파일을 수행했습니다. 이전 원격 Actions 실행은 두 OS에서 실패했습니다. | 동일한 변경의 원격 Actions, 실제 무인 설치 성공·실패, 운영 서명, 공급자 과금·한도 만료 실측. |

### 이번 검증 기록

- Windows 전체 테스트는 Node.js 26과 CI와 같은 메이저 버전인 Node.js 22.23.5에서 각각 475개 중 466개 통과, 9개 건너뜀, 실패 0개였습니다.
- 이 PC에서 실제 사양 탐지로 CPU 스레드, RAM, NVIDIA VRAM과 디스크 여유 공간을 읽고 표준 모델(Qwen3.5 9B)이 제시되는 것을 확인했습니다. 모델 실행과 속도 측정은 별도 검증입니다.
- 실제 Electron 교사·학생 진입점은 격리된 사용자 데이터로 기동했고 각각 첫 화면을 캡처했습니다.
- 실제 ClassTime 릴리스 메타데이터를 설치 버전 1.0.1로 대입해 교사·학생 1.0.2 파일과 SHA-256이 각 역할에 맞게 선택되는 것을 확인했습니다. 다운로드 UI와 상태 전환은 고정 응답으로 검증했습니다.
- `npm.cmd run dist:windows`와 Inno Setup 7 컴파일이 완료됐습니다. 두 패키지의 `app.asar`에서 역할 표식과 AI·업데이트의 메인 코드가 현재 소스와 일치하는 것을 확인했습니다.
- 로컬 검증용 `ClassTime-Student-1.0.2-x64-Setup.exe` SHA-256은 `7d36b9c33b6b3793352c3f361026d865f98f6638b5ddc887c22a3e605960e366`입니다.
- 로컬 검증용 `ClassTime-Teacher-1.0.2-x64-Setup.exe` SHA-256은 `8ca0b5b8e60d7d2b0657824a8208761cf146a8d186ec8bdfde4cb65e0a5d679b`입니다.
- 코드 서명 인증서가 제공되지 않아 로컬 설치 파일의 코드 서명은 생략됐습니다.
- 교사와 학생의 서비스 목록은 동일하게 제공하며, Google AI Studio와 OpenRouter는 학생 프로필에서 만 18세 이상 및 이용 조건 확인 후 연결합니다. Gemini API는 미성년자가 접근할 가능성이 있는 배포 환경에서는 사용하지 않습니다. 그 밖의 학생용 연결은 배포 학교와 공급자별로 계정 자격, 보호자 동의, 콘텐츠 검토와 개인정보 처리 조건을 확인해야 합니다. Anthropic API는 미성년자 대상 제품에 별도의 보호 조치를 요구하고, Groq는 서비스에 직접 접속하는 고객의 연령 조건을 명시합니다. 기존 학생 프로필과 문제별 AI 설정으로 이 요구사항 전체가 검증된 것은 아닙니다. [Anthropic 미성년자 대상 API 지침](https://support.claude.com/en/articles/9307344-responsible-use-of-anthropic-s-models-guidelines-for-organizations-serving-minors) · [Groq 서비스 약관](https://console.groq.com/docs/legal/services-agreement) · [OpenAI 미성년자 대상 API 지침](https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance)

### 화면 검증

- Electron 고정 응답에서 교사 AI·업데이트, 학생 AI·로컬·업데이트를 640~1180px와 밝은·어두운 테마로 확인했습니다.
- 키보드 탭 이동, 학생 안내의 적용 범위, 키가 비어 있을 때의 연결 버튼, 다운로드 중 서버 주소와 입력 초점 유지, 추천 모델 선택, 업데이트 설정 변경과 취소, 설치 준비 상태, 가로 넘침을 확인했습니다.
- 기존 원격 CI는 Windows에서 Python 실행 경로 출력과 런타임 가져오기, Ubuntu에서 GCC 카탈로그와 Windows 전용 격리 테스트가 실패했습니다. [기존 CI 실행](https://github.com/tharu8813/ClassTime/actions/runs/47510945437)

## 1. 최초 구현의 구조 분석

| 영역 | 현재 구현 | 파일 |
| --- | --- | --- |
| AI 제공자 | CLI 4종(Claude Code, Codex, Gemini, GitHub Copilot), 계정 2종(ChatGPT 요금제, OpenRouter 무료), API 키 8종, 로컬 Ollama | `core/ai/providers.cjs`, `core/ai/cli.cjs`, `core/ai/chatgpt-auth.cjs`, `core/ai/ollama.cjs` |
| AI 계정/설정 | 메인 프로세스에서만 자격 증명 보관, `safeStorage` 암호화, 사용자(교사/학생 프로필)별 분리, 연결 방식 탭과 로컬 AI 관리 | `electron/ai-ipc.cjs`, `src/shared/ai-settings.mjs` |
| AI 요청 | OpenAI 호환 Chat Completions, JSON Schema 구조화 응답, CLI 비대화형 실행, Anthropic Messages API 어댑터 | `core/ai/providers.cjs`, `core/ai/request.cjs` |
| 학생 AI 보호 | 질문 검사, 답변 검사, 테스트·정답·교사 메모 제외, 교사 문제별 허용 | `core/ai/tutor-guard.cjs`, `core/ai/tutor.cjs` |
| 업데이트 | GitHub Releases 확인, SHA-256 검증, 진행률·속도·취소·채널·설정, 상단 진행 표시, 자동 설치·복구 | `electron/app-update.cjs`, `electron/main.cjs`, `src/shared/app-update.mjs`, `src/shared/update-settings.mjs` |
| 설치 | Inno Setup, 사용자별 설치, 교사/학생 AppId·폴더 분리 | `config/installer.iss`, `scripts/package-windows.cjs` |

### 분석 결론

- AI 요청 계층이 OpenAI 호환 제공자에 맞춰져 있어 OpenAI 계열 확장은 작은 변경으로 가능하다.
- Anthropic API는 OpenAI 호환이 아니므로 공식 Messages API를 직접 호출하는 어댑터가 필요하다.
- Ollama는 로컬 OpenAI 호환 엔드포인트를 제공하므로 ClassTime이 런타임·모델 저장소·전용 포트를 관리하면 된다.
- 업데이트 다운로드는 이미 스트리밍·해시 검증이 있으나 진행률, 속도, 취소, 재시도, 채널, 설정 UI가 없다.
- 설치 마법사는 현재 사용자 설치이며 `%APPDATA%`의 사용자 데이터와 분리되어 있어, 앱 폴더만 정리하고 사용자 데이터는 보존하는 업데이트가 가능하다.

## 2. 구현 단계

### 1단계: AI 시스템 통합 및 서비스 확장

- 제공자 메타데이터에 `category`(cli/account/key/local), 무료 여부, 키 발급 주소, 모델, 도구 호출 지원 여부를 추가한다.
- 기존 제공자(Claude Code CLI, Codex CLI, ChatGPT 요금제, OpenRouter, Cloudflare, Gemini)를 유지한다.
- OpenAI, Anthropic(Claude API), Groq, DeepSeek, Grok(xAI), Mistral, Ollama, Gemini CLI, GitHub Copilot CLI를 추가한다.
- AI 설정 상단에 `전체 / CLI / 계정 연동 / API 키 / 로컬` 탭을 추가한다.
- 학생 설정 최상단에 미성년자 이용약관·개인정보 안내를 추가한다.
- 무료/무료 할당량/구독/학교/로컬 표시를 추가하고 OpenRouter 무료 전용 정책을 유지한다.
- OpenAI 호환 제공자별 JSON 응답 안정화(관대한 파싱, JSON 모드 폴백)와 tool calling 전달을 추가한다.

### 2단계: Ollama 내장 및 모델 관리

- `core/ai/ollama.cjs`: 공식 Windows 배포본 다운로드·압축 해제, 전용 포트(기본 11535) 실행, 종료, 버전 기록.
- 기존 Ollama 설치가 있으면 충돌하지 않도록 별도 포트·별도 모델 폴더를 사용하고, 사용자가 지정한 외부/교내 서버 주소를 지원한다.
- 모델 목록, 다운로드 진행률, 취소, 삭제, 저장 공간 표시.
- 앱 종료 시 ClassTime이 시작한 Ollama 프로세스만 종료한다.

### 3단계: 모델 선별, 자동 추천, 도구 호출 개선

- 5단계 후보 모델(Qwen3.5 2B/4B/9B/27B/35B)과 한국어·프로그래밍·JSON·Tool Calling 평가 항목을 정의한다.
- CPU, RAM, GPU/VRAM, 디스크 여유 공간을 수집해 적합 모델과 추천 이유·예상 성능을 표시한다.
- 무료 사용량 소진 시 유료 모델로 자동 전환하지 않는다.
- 학생 AI의 기존 권한(테스트·정답·교사 메모 접근 금지)은 변경하지 않는다.

### 4단계: 업데이트 UI 및 설정 개선

- 상단 제목 표시줄에 다운로드 진행률, 용량, 속도, 예상 남은 시간, 취소/재시도, 설치 버튼을 표시한다.
- 설정에 현재 버전·최신 버전, 수동/자동 확인, 자동 다운로드, 종료 시 설치, 설치 후 재실행, 채널, 변경사항, 캐시 관리를 추가한다.

### 5단계: 자동 설치 및 복구

- 업데이트 버튼 → 저장(렌더러 flush) → 설치 파일 SHA-256 재검증 → 종료 → Inno Setup `/SILENT` 설치(진행 창 표시) → 재실행 순서로 진행하며, 앞의 네 단계는 상단에, 설치는 Setup 진행 창에 표시한다.
- Inno Setup `[InstallDelete]`로 앱 폴더의 이전 번들만 정리하고 사용자 데이터는 건드리지 않는다.
- 설치 실패 시 기존 버전이 유지되고, 다음 실행에서 복구 안내와 재시도를 제공한다.
- 교사/학생 설치 폴더·AppId·업데이트 설정을 분리한다.

### 6단계: 통합 테스트 및 배포 검증

- `npm test` 전체 테스트, UI 빌드, 교사/학생 패키징, Inno Setup 컴파일을 검증한다.
- 실제로 검증하지 못한 항목(실제 GitHub 릴리스 다운로드, 실제 Ollama 모델 pull, 코드 서명 등)은 아래 표에 구분해 기록한다.

## 3. 검증 기록

구현 완료 후 아래와 같이 검증했다. 실기·네트워크·서명이 필요한 항목은 완료로 표시하지 않는다.

| 항목 | 상태 | 비고 |
| --- | --- | --- |
| AI 제공자 단위 테스트 (13개 제공자, JSON/tool call, Anthropic 어댑터) | 통과 | `npm test` (471개 중 462 통과, 9 건너뜀) |
| AI 설정 UI 탭/분류/무료 표시/학생 안내 | 통과 | UI 빌드 및 기존 설정 테스트 통과 (`src/shared/ai-settings.mjs`) |
| Ollama 추천·주소·pull 진행률 단위 테스트 | 통과 | `tests/ai-ollama.test.cjs` 5개 통과 |
| Ollama 실제 런타임 다운로드·모델 pull | 미검증 | 네트워크·실기 필요 |
| 업데이트 진행률·취소·캐시·설정·채널 단위 테스트 | 통과 | `tests/app-update.test.cjs` 7개 통과 |
| 실제 GitHub 릴리스 설치 파일 다운로드 | 미검증 | 네트워크 필요 (테스트는 고정 fixture 사용) |
| Inno Setup 무인 설치·재실행 | 부분 검증 | `dist:student`·`dist:teacher`로 컴파일 성공. 실제 설치·재실행은 Windows 실기 필요 |
| 교사/학생 빌드 | 통과 | `ClassTime-Student-1.0.2-x64-Setup.exe`, `ClassTime-Teacher-1.0.2-x64-Setup.exe` 생성 |
| 전체 테스트 | 통과 | `node --test tests/*.test.cjs` 0 실패 |
| 코드 서명 | 미검증 | 서명 인증서 없음 (electron-builder가 서명 생략) |

> 실제 검증하지 못한 항목은 구현 완료로 표시하지 않는다.

## 4. 구현 결과 요약

- **AI 통합**: `core/ai/providers.cjs`에 CLI 4종(Claude Code, Codex, Gemini, GitHub Copilot), 계정 2종(ChatGPT 요금제, OpenRouter 무료), API 키 8종(OpenAI, Anthropic, Gemini, Groq, DeepSeek, Grok, Mistral, Cloudflare), 로컬 1종(Ollama)을 등록했다. 제공자별 `category`·`free`·`toolCalling`·`keyHint`·`consoleUrl`를 포함하며, Anthropic은 공식 Messages API 어댑터로 호출한다.
- **AI 설정 UI**: 상단 `전체 / CLI / 계정 연동 / API 키 / 로컬` 탭, 서비스별 무료·구독·유료·학교·로컬 배지, 학생 최상단 미성년자 안내를 추가했다. 무료 사용량 소진 시 유료로 자동 전환하지 않는다.
- **내장 로컬 AI**: `core/ai/ollama.cjs`가 공식 Windows 배포본을 내려받아 ClassTime 전용 폴더·포트(11535)·모델 저장소로 실행한다. 기존 Ollama 설치는 건드리지 않으며, 교사 PC·학교 서버 주소를 지정하면 그 서버에 연결한다. 모델 pull 진행률·취소·삭제·자동 시작·하드웨어 기반 5단계 추천을 제공한다.
- **업데이트**: `electron/app-update.cjs`가 채널(stable/beta), 자동 확인·다운로드, 속도·남은 시간·취소, 캐시 정리를 지원한다. 상단 제목 표시줄에 진행률·용량·속도·남은 시간·취소·재시도·설치 버튼을 표시하고, 설정에 버전·채널·자동화·변경 사항·캐시 관리 섹션을 추가했다.
- **자동 설치·복구**: 업데이트 시 렌더러 flush로 작업을 저장하고 SHA-256을 재검증한 뒤, 설치 프로그램을 분리 실행(detached)하고 앱을 종료한다. Inno Setup이 앱 번들만 정리하고 사용자 데이터는 보존하며, `relaunch` 작업이 선택되면 새 버전을 자동 실행한다. 실패하면 복구 마커를 남겨 다음 실행에서 안내·재시도한다.
- **설치 진행 표시(2026-12-14)**: '지금 업데이트'를 누르면 상단에 `업데이트 설치 준비 → 현재 작업 저장 → 설치 파일 무결성 확인 → ClassTime 종료` 단계를 비결정형 진행 표시줄과 함께 표시한다(이 단계들은 측정 가능한 비율이 없어 퍼센트를 표시하지 않는다). 설치 프로그램은 `/VERYSILENT` 대신 `/SILENT`로 실행해 ClassTime 종료 후에도 Inno Setup의 실제 파일 복사 진행 창이 남는다. 메시지 상자를 숨기지 않아 설치 중 오류를 Setup이 직접 안내하고, `/LOG`로 `app-update-install.log`를 남겨 복구 안내에 경로를 표시한다. 설치 후 재실행을 끈 경우 `/CLASSTIMEUPDATE` 표시가 있는 업데이트에서만 Setup이 완료 메시지를 띄운다. 설치 시작 실패는 즉시 안내하고 기존 복구 마커로 다음 실행 때 재시도를 제공한다. 명령줄 구성은 `installerArguments()`(`electron/app-update.cjs`) 하나로 교사·학생·종료 시 자동 업데이트가 공유한다. 별도 업데이트 프로그램은 만들지 않았다.
- **설치 진행 창이 뒤에 숨는 문제(2026-12-22)**: Setup은 ClassTime 창이 닫힌 뒤 시작되므로 Windows가 전면 전환을 막아, 진행 창이 다른 앱 뒤에 열려 백그라운드 설치처럼 보였다(격리 테스트 빌드로 `visible=True topmost=False foreground=False` 확인). `config/installer.iss`가 `/CLASSTIMEUPDATE` 무인 설치에서만 설치 페이지부터 진행 창을 항상 위(`HWND_TOPMOST`)로 올린다. 이 수정은 새 버전의 설치 파일에 들어 있으므로 다음 업데이트부터 적용된다. 같은 날 '종료할 때 설치'의 기본값을 켬으로 바꿨다. 이전 버전이 저장한 `settings.json`에는 선택 여부와 관계없이 `installOnQuit: false`가 들어 있으므로, `version: 2` 표시가 없는 파일의 이 값은 무시한다.
