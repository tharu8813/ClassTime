# ClassTime AI 통합 · 업데이트 개선 로드맵

작성일: 2026-12-05
대상: 교사용 ClassTime Editor(`--teacher`), 학생용 ClassTime Student(`--student`)

## 1. 현재 구조 분석

| 영역 | 현재 구현 | 파일 |
| --- | --- | --- |
| AI 제공자 | CLI 4종(Claude Code, Codex, Gemini, GitHub Copilot), 계정 3종(ChatGPT 요금제, OpenRouter 무료, Cloudflare), API 키 6종, 로컬 Ollama | `core/ai/providers.cjs`, `core/ai/cli.cjs`, `core/ai/chatgpt-auth.cjs`, `core/ai/ollama.cjs` |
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

- 업데이트 버튼 → 저장(렌더러 flush) → 설치 파일 SHA-256 재검증 → 종료 → Inno Setup 무인 설치 → 재실행 순서로 진행한다.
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

- **AI 통합**: `core/ai/providers.cjs`에 CLI 4종(Claude Code, Codex, Gemini, GitHub Copilot), 계정 3종(ChatGPT 요금제, OpenRouter 무료, Cloudflare), API 키 6종(OpenAI, Anthropic, Gemini, Groq, DeepSeek, Grok, Mistral), 로컬 1종(Ollama)을 등록했다. 제공자별 `category`·`free`·`toolCalling`·`keyHint`·`consoleUrl`를 포함하며, Anthropic은 공식 Messages API 어댑터로 호출한다.
- **AI 설정 UI**: 상단 `전체 / CLI / 계정 연동 / API 키 / 로컬` 탭, 서비스별 무료·구독·유료·학교·로컬 배지, 학생 최상단 미성년자 안내를 추가했다. 무료 사용량 소진 시 유료로 자동 전환하지 않는다.
- **내장 로컬 AI**: `core/ai/ollama.cjs`가 공식 Windows 배포본을 내려받아 ClassTime 전용 폴더·포트(11535)·모델 저장소로 실행한다. 기존 Ollama 설치는 건드리지 않으며, 교사 PC·학교 서버 주소를 지정하면 그 서버에 연결한다. 모델 pull 진행률·취소·삭제·자동 시작·하드웨어 기반 5단계 추천을 제공한다.
- **업데이트**: `electron/app-update.cjs`가 채널(stable/beta), 자동 확인·다운로드, 속도·남은 시간·취소, 캐시 정리를 지원한다. 상단 제목 표시줄에 진행률·용량·속도·남은 시간·취소·재시도·설치 버튼을 표시하고, 설정에 버전·채널·자동화·변경 사항·캐시 관리 섹션을 추가했다.
- **자동 설치·복구**: 업데이트 시 렌더러 flush로 작업을 저장하고 SHA-256을 재검증한 뒤, 설치 프로그램을 분리 실행(detached)하고 앱을 종료한다. Inno Setup이 앱 번들만 정리하고 사용자 데이터는 보존하며, `relaunch` 작업이 선택되면 새 버전을 자동 실행한다. 실패하면 복구 마커를 남겨 다음 실행에서 안내·재시도한다.
