# 클리오 AI (CLI · 계정 연동 · API 키 · 로컬 AI)

ClassTime은 기본적으로 오프라인이지만, 교사·학생이 **앱 설정 > 클리오 AI**에서 로그인하면 AI 기능을 쓸 수 있습니다.
AI 요청은 사람이 버튼을 눌렀을 때만 메인 프로세스에서 시작합니다. 화면(페이지)은 계속 네트워크에 접근할 수 없고 자격 증명도 받지 않습니다. 코드 실행·채점은 오프라인 그대로입니다.

설정 화면 상단의 **기본 AI 설정**에서 서비스·모델·노력 레벨을 지정합니다. 아래의 **CLI / 계정 연동 / API 키 / 로컬** 탭은 연결 방식별 설명과 서비스 관리를 제공하며, 각 서비스에 `무료`, `무료 할당량`, `내 구독`, `유료 API`, `로컬 · 무료` 배지가 붙습니다. ClassTime은 무료 모델을 유료 모델로 자동 변경하지 않습니다. 무료 할당량이 있는 API는 공급자 계정의 결제 설정에 따라 같은 모델에서도 과금될 수 있습니다.

## 연결 방법 (`electron/ai-ipc.cjs`, `src/shared/ai-settings.mjs`, `core/ai/providers.cjs`)

| 서비스 | 연결 | 요청 |
| --- | --- | --- |
| Claude Code CLI (`claude-code-cli`) | 로컬에 Claude Code CLI 설치 및 CLI 로그인 | `claude -p` 비대화형 실행 |
| Codex CLI (`codex-cli`) | 로컬에 Codex CLI 설치 및 `codex login` | `codex exec` 비대화형 실행 |
| Gemini CLI (`gemini-cli`) | 로컬에 Gemini CLI 설치 및 지원되는 조직용 인증 설정 | `gemini` 비대화형 실행 |
| GitHub Copilot CLI (`github-copilot-cli`) | 로컬에 Copilot CLI 설치 및 GitHub 계정 로그인 | `copilot` 비대화형 실행 |
| ChatGPT 요금제 (`chatgpt`) | OpenAI 공식 **Sign in with ChatGPT** (OAuth 코드 + PKCE S256, 시스템 브라우저) | Responses API (공식 `openai` SDK, `store:false`, 스트리밍) |
| OpenRouter 무료 (`openrouter`) | OpenRouter 공식 OAuth 코드 + PKCE S256 (만 18세 이상 사용자) | OpenRouter의 OpenAI 호환 Chat Completions, `:free` 모델만 |
| Cloudflare Workers AI (`cloudflare`) | 개인 Account ID 및 API Token | 공식 Workers AI REST API |
| OpenAI API (`openai`) | OpenAI API 키 | OpenAI Chat Completions |
| Claude API (`anthropic`) | Anthropic API 키 | Anthropic 공식 Messages API |
| Google AI Studio (`gemini`) | Google AI Studio에서 발급한 Gemini API 키 | Gemini OpenAI 호환 Chat Completions |
| Groq (`groq`) | Groq API 키 | Groq OpenAI 호환 Chat Completions |
| DeepSeek (`deepseek`) | DeepSeek API 키 | DeepSeek OpenAI 호환 Chat Completions |
| Grok (`grok`) | xAI API 키 | xAI OpenAI 호환 Chat Completions |
| Mistral (`mistral`) | Mistral API 키 | Mistral OpenAI 호환 Chat Completions |
| Ollama 로컬 (`ollama`) | ClassTime 내장 런타임 또는 교사 PC·학교 서버 주소 | 로컬 Ollama의 OpenAI 호환 Chat Completions |

### 로컬 AI (Ollama, `core/ai/ollama.cjs`)

- ClassTime이 관리하는 **별도 런타임 폴더·모델 폴더·전용 포트(학생 11535, 교사 11536)**를 씁니다. 사용자가 따로 설치한 Ollama와 모델은 그대로 남습니다.
- **로컬 AI 설치**를 누르면 공식 `ollama/ollama` GitHub 릴리스의 Windows 배포본을 내려받아 압축을 풀고, **시작/종료**로 ClassTime이 직접 실행·종료합니다. 다운로드 진행률·취소를 표시하고, 앱을 닫으면 ClassTime이 시작한 프로세스만 종료합니다.
- 모델은 내려받기(pull) 진행률·취소·삭제·저장 공간을 보여 줍니다. 다운로드 목록에는 Qwen3.5 2B/4B/9B/27B/35B의 5단계 후보를 제공합니다. 모델별 비교 실측은 로드맵에 검증 대상으로 기록했습니다.
- **내 PC에 맞는 모델 추천**은 CPU·RAM·GPU VRAM·디스크 여유 공간을 확인해 단계·이유·예상 속도를 알려 줍니다.
- **교사 PC·학교 AI 서버**에 Ollama가 있으면 주소(`http://192.168.0.10:11434`)를 입력해 연결할 수 있습니다. 연결한 서버의 모델은 서버에서 관리합니다.


### Claude Code CLI와 Codex CLI

ClassTime 설정에서 CLI를 설치하거나 로그인하지는 않습니다. [Claude Code 설치 안내](https://docs.anthropic.com/en/docs/claude-code/setup)에 따라 설치한 뒤 터미널에서 `claude`로 로그인하거나, [Codex CLI 안내](https://developers.openai.com/codex/cli)에 따라 설치한 뒤 `codex login`으로 로그인하고 ClassTime을 다시 실행하세요. 앱은 PATH에서 `claude`와 `codex` 명령을 확인합니다. CLI가 없거나 인증되지 않은 경우 해당 CLI의 오류를 표시합니다.

요청은 비대화형 모드로 전달합니다. ClassTime은 임시 빈 작업 폴더에서 Claude Code 도구를 비활성화하고, Codex에는 읽기 전용 샌드박스를 사용합니다. CLI가 관리하는 로그인 정보는 ClassTime이 읽거나 복사하지 않습니다. **CLI 인증은 현재 운영체제 사용자에게 공통 적용**되므로, 같은 Windows 계정을 사용하는 학생은 해당 CLI 계정의 사용량을 공유할 수 있습니다. 공용 PC에서는 학생별 CLI 계정 분리가 필요합니다.

Gemini CLI의 개인 Google 계정 로그인 지원은 종료됐습니다. 현재 이용 가능한 조직용 인증 방식은 Google 안내를 확인하세요. [Google 지원 종료 안내](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals)

### Google AI Studio API 키

[Google AI Studio API 키 페이지](https://aistudio.google.com/apikey)에서 키를 발급한 뒤 **앱 설정 → 클리오 AI → API 키 → Google AI Studio**에 붙여 넣으세요. 키를 확인해 해당 계정에서 사용할 수 있는 Gemini 모델 목록을 불러옵니다. 키와 기본 설정은 사람별 프로필에 저장되며, 이용량·무료 할당량·초과 요금은 Google 계정과 정책에 따릅니다. 교사·학생 모두 서비스가 표시됩니다. 학생은 연결 시 만 18세 이상 및 이용 조건을 확인해야 합니다. Gemini API는 미성년자가 접근할 가능성이 있는 배포 환경에서는 사용하지 마세요. 자기 확인만으로 배포 약관 준수가 보장되지는 않습니다. [Gemini API 약관](https://ai.google.dev/gemini-api/terms)

OpenRouter는 만 18세 이상 교사와 학생이 연결할 수 있습니다. 학생 프로필은 연결 전 이용 자격을 확인합니다. **앱 설정 > 클리오 AI > OpenRouter로 연결**을 눌러 브라우저에서 로그인하고 동의하면 키가 자동으로 발급되며, 앱의 보호 저장소에 보관됩니다. 기본값 `openrouter/free`로 무료 모델을 자동 선택하거나 모델 목록에서 `:free` 모델을 고를 수 있습니다. 무료 사용량 한도는 OpenRouter 계정에 적용됩니다. [연결 해제]는 이 PC의 키를 지웁니다. 발급된 키 자체는 [OpenRouter 키 관리](https://openrouter.ai/keys)에서 제거할 수 있습니다.

### 개인 Cloudflare Workers AI 연결

1. [Cloudflare 대시보드](https://dash.cloudflare.com/)에서 본인 계정의 Account ID를 확인합니다.
2. [API Token 관리](https://dash.cloudflare.com/profile/api-tokens)에서 해당 계정에 한정한 Workers AI 읽기/실행 권한이 있는 토큰을 발급합니다. 글로벌 API 키나 타인의 키를 쓰지 마세요.
3. 앱 설정 → 클리오 AI → API 키 → Cloudflare Workers AI에서 Account ID와 API Token을 입력하고 연결합니다. 모델 목록을 조회한 뒤 사용 가능한 모델을 선택합니다.
4. 별도 Worker 배포나 환경 변수 설정은 필요하지 않습니다. 기존 학교 접속 키는 개인 토큰이 아니므로 새로 연결해야 합니다.

무료 플랜의 사용량은 계정별로 적용됩니다. 일부 모델은 유료 플랜이 필요하며 유료 계정은 초과 과금될 수 있습니다. [가격 및 제한](https://developers.cloudflare.com/workers-ai/platform/pricing/) · [공식 REST API](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/). 개인 토큰은 기존 보호 저장소에 암호화하여 보관합니다. 서비스 이용 자격과 개인정보 정책을 먼저 확인하세요.

### Groq 및 Mistral

Groq는 무료 한도가 있으나 일부 모델은 Enterprise 전용이며 모델과 토큰 제한은 계정에 따릅니다. 직접 접속 고객은 만 18세 이상이어야 합니다. [모델](https://console.groq.com/docs/models) · [약관](https://console.groq.com/docs/legal/services-agreement). Mistral Free는 일반 Chat API 사용량을 제공하지 않습니다. 키 발급/모델 조회가 성공해도 채팅 요청은 HTTP 402로 실패할 수 있습니다. [Mistral 사용량 정책](https://docs.mistral.ai/admin/billing-usage/usage-limits/).

### Sign in with ChatGPT (`core/ai/chatgpt-auth.cjs`)

근거 문서: https://developers.openai.com/siwc , https://developers.openai.com/siwc/token-sharing-open-source , https://developers.openai.com/siwc/ui-ux-guidelines

- 공개 문서상 **오픈 소스·로컬 실행 앱** 경로를 따릅니다. 유료 배포나 원격 호스팅 앱은 OpenAI의 신청(관심 등록) 절차가 필요합니다.
- [Continue with ChatGPT] → 기본 브라우저에서 `auth.openai.com` 로그인·동의 → `http://127.0.0.1:<포트>/auth/callback`(1455 우선, `localhost` 아님)으로 돌아옵니다.
  ClassTime은 ChatGPT 비밀번호·쿠키를 보지 않습니다. 시스템 브라우저는 `auth.openai.com`, `chatgpt.com`의 https 주소만 엽니다.
- 처음에는 `client_id=dynamic_agent_client`, 설치별 `ext_agent_host_id`(urn:uuid), `agent_name_hint=ClassTime`으로 등록하고, 콜백으로 받은 발급 앱 ID(`oaiapp_…`)를 그 사람의 기록에 저장해 다시 씁니다.
- 범위: `openid profile email offline_access resource.invoke chatgpt.tokens.use.direct`, `resource=https://api.openai.com/v1`.
  ID 토큰은 OpenAI JWKS로 RS256 서명, `iss`, `aud`(발급 앱 ID), `exp`, `nonce`를 확인합니다. **`chatgpt.tokens.use.direct`가 허용되지 않으면** 저장하지 않고 토큰을 철회한 뒤 이유를 안내합니다.
- 액세스 토큰(1시간)은 만료 5분 전에 갱신하며(사람별로 직렬화, `scope` 생략) 회전된 리프레시 토큰을 함께 저장합니다. 갱신이 거부되면 연결을 지우고 다시 연결하게 합니다. [연결 해제]는 OpenAI 철회 엔드포인트를 호출합니다.
- 요청: `instructions`에 시스템 문구, `input`에 대화, `store:false`. 문서상 허용되지 않는 필드(temperature, max_output_tokens, metadata, user, previous_response_id 등)는 보내지 않습니다.
  `reasoning.effort`와 `text.format`(JSON 스키마)을 먼저 보내고, 요금제 경로가 지원하지 않는 기능이라고 거절하면 둘을 빼고 JSON 지시를 `instructions`에 넣어 한 번 다시 보냅니다.
- 모델 목록은 `GET /v1/models`의 `models[]` 중 `visibility == "list"`를 씁니다. `subscription_sharing_*`, `chatpass_v2_*` 오류는 한국어 안내로 바꿉니다.
- UI 지침: 버튼 문구 "Continue with ChatGPT", 첫 연결 때 요금제 사용 안내 창과 [Manage usage](https://chatgpt.com/settings/usage), 사용 중에는 "Using ChatGPT plan" 표시(설정, 작성 도우미, 학생 AI 창).

### 사람별 계정과 자격 증명 보관

- 계정은 **사람마다** 따로 연결합니다. 교사 앱은 `teacher`, 학생 앱은 열린 `.classtime` 학습 파일의 학생 프로필(`student:<profile id>`)이 주인입니다.
  학습 파일을 열고 로그인하기 전에는 연결할 수 없고, 같은 PC의 다른 학생 프로필은 그 계정을 쓰지 못합니다. 기본 서비스·모델·노력 레벨도 사람별입니다.
- API 키(OpenAI·Anthropic·Google AI Studio·Groq·DeepSeek·Grok·Mistral)와 ChatGPT/OpenRouter 토큰은 Electron `safeStorage`(Windows에서는 DPAPI: 현재 Windows 사용자에게 묶인 운영체제 암호화)로 암호화해 `userData/ai-settings.json`에 저장합니다. Claude Code/Codex/Gemini/Copilot CLI 인증 정보는 각 CLI가 관리하며 ClassTime 설정 파일에 복사하지 않습니다.
  Windows 자격 증명 관리자는 항목당 2,560바이트 제한이 있어 ChatGPT 토큰 묶음이 들어가지 않고 별도 네이티브 모듈이 필요하므로 쓰지 않습니다. 보호 저장소를 쓸 수 없으면 디스크에 쓰지 않고 이번 실행 동안만 메모리에 둡니다.
- 저장된 자격 증명은 메인 프로세스에서 요청 직전에만 복호화하며 화면(렌더러)에는 가린 값과 이메일만 보냅니다. **수업 파일, 학생 배포본, 제출·결과 파일에는 들어가지 않습니다**(AI 설정은 별도 파일이고, 문제에는 교사 승인 여부 `aiHelp`만 저장).
- 설정: 사용할 서비스, 서비스별 **모델**(기본 목록 + [모델 목록 불러오기] + 직접 입력), **노력 레벨**(낮음 · 중간 · 높음). 교사 작성 도우미와 학생 AI 창에서도 요청마다 바꿀 수 있습니다.
- Gemini: Google AI Studio의 OpenAI 호환 API 엔드포인트를 사용하며 `reasoning_effort`를 전달합니다. Claude API는 Anthropic 공식 Messages API를 사용합니다. ChatGPT 요금제는 공식 Sign in with ChatGPT 흐름을 그대로 사용합니다. 도구 호출과 JSON 구조화 응답은 제공자별 지원 여부에 따라 자동으로 조정됩니다.
- 앱 설정 > 고급 > 초기화의 **클리오 AI 로그인과 설정**으로 지울 수 있습니다.

### 이용약관과 연령

- 학생용 AI 설정 최상단에 미성년자 이용 안내를 표시합니다. 만 14세 미만은 보호자 동의가 필요하고, 만 18세 미만은 서비스별 연령 기준과 학교·보호자의 안내를 따라야 합니다.
- ChatGPT는 만 13세 이상이 쓸 수 있고, 만 18세 미만은 보호자 동의가 필요합니다. 서비스마다 가입 연령과 무료 사용량이 다르므로 각 제공자의 이용약관을 확인하세요.
- ClassTime은 서비스 제공자의 공식 로그인·인증만 사용하며, 비공식 API나 인증 우회를 사용하지 않습니다.
- 학교 배포 시에는 각 서비스의 이용약관과 학교·보호자 정책을 확인하세요.

## 교사: 클리오 AI 창 (`core/ai/agent.cjs`, `src/shared/ai-assistant.mjs`)

도우미 이름은 **클리오 AI**입니다. 제목 표시줄의 **[클리오 AI]** 버튼으로 열고 닫습니다. 넓은 창에서 시작 코드를 편집할 때는 오른쪽의 **문제 설명 / Clio** 탭으로 전환합니다. 완성 코드 옆에서는 **채점 테스트 / Clio** 탭을 사용합니다. 경계선을 끌어 패널 너비를 조절할 수 있으며, 좁은 창에서는 Clio가 팝업으로 열립니다.
- 하단 작성 영역은 `src/shared/ai-composer.mjs`가 공통 구성합니다. 교사 화면의 입력창·도구줄·컨텍스트 게이지 배치를 기준으로 하며, 학생 화면에는 교사용 허용 단계 대신 학생용 기능을 표시합니다.
- 고정 버튼으로 두 방식을 바꿀 수 있습니다. 떠 있는 창은 머리글을 끌어 옮기고 가장자리·모서리를 끌어 크기를 바꿉니다. 위치·크기·허용 단계는 이 PC에 기억합니다.
- [−]로 최소화하면 오른쪽 아래 알약 모양 버튼이 되고, 승인을 기다리는 변경이 있으면 "승인이 필요합니다"로 표시됩니다. [×]로 닫아도 대화는 남습니다. [+]는 새 대화입니다.
- 입력창 아래 모델 버튼에서 AI 서비스·모델·노력 레벨을 고릅니다(교사 자신의 설정으로 기억됨).
- 답변의 코드 블록은 언어별 구문 강조를 적용하며, 머리글의 [전체 복사]로 코드를 그대로 복사할 수 있습니다.

AI는 열린 워크스페이스를 읽고 수업·문제를 추가·수정·이동·삭제합니다. 기초 문제 세트를 채우거나, 비슷한 문제를 더 넣거나, 채점 테스트와 테스트 기준 코드(교사가 테스트를 실행해 보는 완성 코드)를 작성하는 요청도 같은 창에서 처리합니다.
- 동작: `read_workspace`, `read_lesson`, `read_problem`, `update_workspace`, `create_lesson`, `update_lesson`, `delete_lesson`, `create_problem`, `update_problem`, `delete_problem`, `move_problem`.
- 입력창에 `@`를 치면 수업과 문제가 뜹니다. 대상을 지정하면 세부 읽기와 변경 범위가 지정한 수업·문제로 제한됩니다. 태그를 참고 자료로 쓰면서 다른 항목도 변경하려면 이번 요청에서 [@로 지정한 대상만 변경]을 끕니다. 워크스페이스의 기본 구조는 계속 참고할 수 있습니다.
- **AI가 보는 범위**의 [보는 항목]에서 문제 설명·시작 코드·채점 테스트·테스트 기준 코드·정답·힌트·예제·설정·교사 메모를 켜고 끌 수 있습니다. 끈 항목은 이번 요청의 워크스페이스 읽기에서 제외됩니다.
- AI가 언어·분량처럼 요청이 갈리는 부분을 만나면 입력창 위에 객관식(하나 또는 여러 개)이나 서술형 질문을 띄웁니다. 답을 보내면 채팅에는 질문과 답변 요약만 남고, 그다음 요청이 이어집니다.
- [대화]에는 답변과 질문이, [변경]에는 생성·수정·이동·삭제 카드가 모입니다. 읽기 내역과 변경 전후는 필요할 때 펼칩니다. [최신 메시지로]를 누르면 대화 아래쪽으로 이동합니다.
- 답변은 작성되는 동안에도 제목, 강조, 목록, 표, 코드 블록을 Markdown으로 표시합니다.
- [계획]을 켜면 작업을 복사본에 먼저 만들어 보여 줍니다. 변경 전후를 검토하고 적용할 작업을 선택합니다. 선행 작업이 필요한 경우에는 함께 선택해야 합니다.
- [검사]에서 이 대화가 생성하거나 수정한 문제의 채점을 실행합니다. 기존 채점기로 테스트 기준 코드나 외부 IDE 프로젝트를 확인하고 결과와 실패 내용을 표시합니다.
- AI가 작업 중일 때 [지시 추가]를 누르면 이미 적용한 변경은 유지하고, 남은 작업을 다음 단계에서 조정합니다. 계획을 작성 중이면 이전 초안을 제외하고 새 지시로 다시 계획합니다. 질문이나 검토에 답해야 할 때는 해당 응답을 먼저 처리합니다.
- [예약]은 현재 요청이 끝난 뒤 같은 워크스페이스에서 별도 요청을 보냅니다. 작업이 실패하거나 중지되면 예약은 화면에 남습니다.
- 서비스(Claude Code CLI·Codex CLI·ChatGPT 요금제·Gemini 등)와 상관없이 같은 방식으로 동작합니다. 매 단계 구조화 JSON `{ message, actions[], questions[], done }`을 받아 동작을 실행하고, 결과를 다음 단계에 돌려줍니다. 요청 하나에 최대 16단계, 단계마다 일반 동작 10개까지입니다. 수업·문제는 한 번에 하나씩 생성하고, 생성 결과의 ID를 확인한 뒤 다음 항목으로 이어갑니다. 계획 모드에서는 순서대로 만든 초안을 모아 함께 검토할 수 있습니다. 검증에 실패한 동작은 오류를 반영해 한 번만 다시 시도합니다.
- 변경은 복사본에서 검사한 뒤 화면에 반영합니다. 답변에는 실제 적용·실패·거부 건수와 저장 결과가 표시됩니다. [이번 변경 되돌리기]로 바로 되돌리거나, 대화를 다시 연 뒤 [작업 전 저장본 복원]을 이용할 수 있습니다.
- **허용 단계**(입력창 아래):

| 단계 | 읽기 | 추가·수정·이동 | 삭제 |
| --- | --- | --- | --- |
| 묻기 | 바로 | 교사 승인 | 교사 승인 |
| 자동 | 바로 | 바로 | 교사 승인 |
| 항상 | 바로 | 바로 | 바로 |

  승인 카드의 모드 전환은 이후 작업에도 적용됩니다.
- 문제 편집 화면의 **AI** 카드에는 학생 AI 질문 허용(교사 승인)과, 지금 문제에 대한 요청(설명 다듬기·힌트·예제·시작 코드·채점 테스트·검토)을 클리오 AI 창에 채워 여는 버튼이 있습니다.
- 입력창 아래 **컨텍스트**는 모델에 넘기는 대화량입니다. 약 70%를 넘으면 이전 대화를 짧은 요약으로 압축하고 최근 대화는 그대로 둡니다. 채팅에 보이는 내용은 지우지 않습니다.
- 대화는 이 PC에 7일 동안 워크스페이스별로 저장됩니다. [대화 목록]에서 질문과 답변, 작업 내역, 이전 저장본을 다시 열 수 있습니다. 이전 형식 대화는 목록에서 열람할 수 있습니다.

## 학생: 클리오 AI 학습 (`core/ai/tutor-guard.cjs`, `src/shared/ai-tutor.mjs`)

학생 튜터도 **클리오 AI**라는 이름으로 표시됩니다. 교사가 문제마다 **학생 AI 질문 허용**(`problem.aiHelp: true`)을 켜고 배포해야 그 문제에서만 상단 Clio 버튼과 [Clio에게 질문] 버튼을 사용할 수 있습니다. 처음 Clio를 열면 창 안에 사용 안내가 표시되며, **동의하고 사용하기**를 눌러야 문제 정보와 대화를 불러오고 질문할 수 있습니다. 동의하지 않고 닫을 수 있으며, 동의는 앱을 실행하는 동안 유지되고 앱을 다시 시작하면 다시 확인합니다. 코딩 문제에서는 편집기 오른쪽의 **문제 설명 / Clio** 탭으로 전환합니다. 객관식·빈칸·단답형에서는 같은 자리에 **답안 / Clio** 탭이 표시됩니다. 패널 경계선을 끌어 너비를 조절할 수 있습니다. 상단에는 **AI가 보고 있는 문제**와 문제 이름만 표시됩니다. 교사 Clio와 같은 AI 서비스·모델·노력 선택기, 보내기/중지 버튼, 입력창 아래 컨텍스트 게이지를 사용하며, 헤더 버튼으로 IDE 내부 패널과 떠 있는 팝업을 전환할 수 있습니다. 질문을 보낼 때 편집 중인 코드를 먼저 저장하므로 AI는 최신 코드와 현재 문제를 함께 참고합니다.
승인 여부는 암호화된 .classtime 안의 값으로 메인 프로세스가 질문마다 다시 확인합니다(페이지가 보낸 값을 믿지 않음). 학생 Clio의 컨텍스트 게이지에는 대화뿐 아니라 매 요청에 포함되는 현재 문제와 안전 안내도 계산되므로, 새 대화에서도 0%가 아닐 수 있습니다.

정답 유출 방지(여러 겹):

1. **질문 검사** – 빈 질문, 길이 제한, AI 규칙을 바꾸려는 프롬프트 인젝션만 사전 검사합니다. 정답이라는 단어, 관련 문법, 힌트 요청은 차단하지 않습니다.
2. **보이는 정보 제한** – 학생이 보는 문제 설명·예제·힌트·보기와 학생 코드만 전달합니다. 채점 테스트, 교사 메모, 봉인된 정답 해시는 생성·검토 모델 모두에 보내지 않습니다.
3. **초안 생성** – 실제 정답과 완성 답안을 직접 제공하지 않는 한 관련 개념, 문법, 오류 설명, 예제, 부분 코드, 단계별 힌트를 적극 제공하도록 합니다. 정답을 요구해도 정답 대신 힌트를 줍니다.
4. **별도 AI 검토** – 완성된 후보 답변과 주석·메모·강조를 동일한 연결 모델에 별도 요청으로 검토합니다. 명백한 퀴즈 정답은 앱 내부에서도 확인합니다. 승인된 답변만 채팅과 편집기에 표시합니다.
5. **재생성** – 검토가 거절되거나 필요한 도구가 누락된 경우 최대 두 번 다시 생성하고 검토합니다. 검토 실패 시 미승인 답변을 표시하지 않습니다.

초안은 검토 전 학생에게 스트리밍하지 않습니다. 생성·검토·재생성 진행 상태를 표시합니다. 일반 질문은 생성과 검토 두 번의 모델 요청을 사용하므로 기존보다 응답 시간과 API 사용량이 늘어날 수 있습니다. 모델의 판정이 완벽하다고 보장하지는 않습니다. 학생별 연결과 교사의 문제별 AI 사용 허용 정책은 유지합니다.

질문과 답변은 그 문제의 학습 기록(`kind: 'ai'`)과 학생 프로필의 Clio 대화 기록에 남습니다. 학생 Clio의 [대화 목록]은 문제별 대화만 보여 주고, [새 대화]로 새 세션을 시작할 수 있습니다. 대화는 교사 Clio와 같이 이 PC에 7일 동안 보관됩니다.

### 연결 진단과 오류 확인

기본 AI 설정의 **실제 응답 테스트**는 등록한 API 또는 Ollama 모델에 작은 JSON 요청을 전송하여 답변 가능 여부를 점검합니다. 수업 내용·학생 코드는 전송하지 않으며 API 사용량이 발생할 수 있습니다. 모델 목록 조회 성공은 채팅 호출 권한·잔여 한도를 보장하지 않습니다. 온라인 API는 무응답 90초, 전체 요청 4분 제한을 적용하며, 오류에는 서비스·모델·HTTP 상태 및 간결한 원인을 표시합니다. 실패한 교사 작업 카드는 오류 상세를 자동으로 펼칩니다. 다른 유료 모델로 자동 전환하지 않습니다.

### 태그된 수업 재구성

`@수업`으로 지정한 수업을 처음부터 다시 만드는 요청에서는 기존 수업의 삭제를 보류하고, 동일한 제목의 새 수업 검증이 성공할 때만 같은 ID와 위치에서 교체합니다. 다른 수업의 생성·수정 권한은 확대하지 않습니다. 동일한 범위 위반이나 거부된 작업을 반복하면 중단합니다. 외부 IDE 설정은 각 문제에 지정하며 C#은 Visual Studio, Java는 Eclipse를 사용합니다.

### 채팅 화면 갱신

교사용 작업 카드의 상태·제목은 기존 DOM에 반영하며 상세·변경 전후 내용은 실제 변경 시에만 교체합니다. 채팅 턴과 작업 카드에 반복되던 등장 애니메이션 및 변경 적용 시 전체 화면 빛 효과를 제거했습니다. 학생용 채팅도 스크롤을 올려 읽는 동안 자동으로 맨 아래로 이동하지 않습니다. 새 질문은 사용자 메시지 뒤에 대기 상태를 한 번만 추가합니다.

### AI 개별 작업 복원

교사용 Clio가 수업·문제의 추가, 수정, 이동, 삭제를 실제로 반영하기 직전에 워크스페이스 저장본을 고정합니다. 완료 카드의 **이 작업 직전으로 복원**을 누르면 해당 저장본으로 전체 워크스페이스가 돌아갑니다. 이후 작업과 교사의 직접 편집도 함께 되돌아가므로 확인창을 표시하며, 현재 상태는 저장 이력과 백업에 보존합니다. 계획 모드의 여러 변경은 원래처럼 한 번에 반영하므로 계획 전체의 공통 복원 지점을 사용합니다. 대화를 다시 열어도 복원 지점은 유지되지만, 워크스페이스 저장 이력은 최근 80개까지만 보관합니다. 만료된 저장본은 복원할 수 없습니다. 묻기/자동/항상 승인 정책은 변경하지 않습니다.
