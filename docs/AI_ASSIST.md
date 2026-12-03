# AI 도우미 (Claude · OpenAI · ChatGPT 요금제 · OpenRouter · Workers AI)

ClassTime은 기본적으로 오프라인이지만, 교사·학생이 **앱 설정 > AI 도우미**에서 로그인하면 AI 기능을 쓸 수 있습니다.
AI 요청은 사람이 버튼을 눌렀을 때만, 메인 프로세스에서 공식 SDK(`@anthropic-ai/sdk`, `openai`)로 보냅니다. 화면(페이지)은 계속 네트워크에 접근할 수 없고 자격 증명도 받지 않습니다. 코드 실행·채점은 오프라인 그대로입니다.

## 로그인과 설정 (`electron/ai-ipc.cjs`, `src/shared/ai-settings.mjs`)

각 서비스의 공식 인증과 공식 API를 씁니다.

| 방식 | 인증 | 요청 |
| --- | --- | --- |
| ChatGPT 요금제 (`chatgpt`) | OpenAI 공식 **Sign in with ChatGPT** (OAuth 코드 + PKCE S256, 시스템 브라우저) | Responses API `POST /v1/responses` (공식 `openai` SDK, `store:false`, 스트리밍) |
| Claude API (`claude`) | Anthropic 콘솔의 API 키 | Messages API (공식 `@anthropic-ai/sdk`) |
| OpenAI API (`openai`) | OpenAI 플랫폼의 API 키 | Chat Completions (공식 `openai` SDK) |
| OpenRouter (`openrouter`) | OpenRouter 공식 OAuth 코드 + PKCE S256 | OpenRouter의 OpenAI 호환 Chat Completions |
| Cloudflare Workers AI (`cloudflare`) | 학교에서 배포한 교실 접속 키 | 학교 Worker의 Workers AI 바인딩 |

OpenRouter는 만 18세 이상 교사용입니다. **앱 설정 > AI 도우미 > OpenRouter로 연결**을 눌러 브라우저에서 로그인하고 동의하면 키가 자동으로 발급되며, 앱의 보호 저장소에 보관됩니다. 기본값 `openrouter/free`로 무료 모델을 자동 선택하거나 모델 목록에서 `:free` 모델을 고를 수 있습니다. 무료 사용량 한도는 OpenRouter 계정에 적용됩니다. [연결 해제]는 이 PC의 키를 지웁니다. 발급된 키 자체는 [OpenRouter 키 관리](https://openrouter.ai/keys)에서 제거할 수 있습니다.

### 학교에서 Cloudflare Workers AI 연결

Cloudflare 계정이 있는 학교 관리자가 [Workers 무료 플랜](https://developers.cloudflare.com/workers-ai/platform/pricing/)에 Worker를 한 번 배포합니다. 학생과 교사는 별도의 Cloudflare 계정 없이 같은 연결을 사용할 수 있습니다. 학생은 기존대로 교사가 AI 질문을 허용한 문제에서 질문할 수 있으며, 문제 내용·질문·허용된 학생 코드가 학교 Worker와 Cloudflare로 전송됩니다. 학교의 데이터 처리 정책에 따라 사용하세요.

1. [Wrangler](https://developers.cloudflare.com/workers-ai/get-started/workers-wrangler/)에서 학교 계정으로 로그인합니다. 저장소 루트에서 `npx wrangler deploy --config cloudflare/wrangler.toml`을 실행합니다.
2. `node -p "require('node:crypto').randomBytes(32).toString('hex')"`로 교실 접속 키를 생성한 뒤, `npx wrangler secret put CLASSROOM_KEY --config cloudflare/wrangler.toml`의 입력창에 붙여 넣습니다.
3. 학교 PC에서 ClassTime을 시작하는 관리 환경에 `CLASSTIME_WORKERS_AI_URL`(배포된 HTTPS 주소에 `/ai`를 붙인 값)과 `CLASSTIME_WORKERS_AI_KEY`(교실 접속 키)를 제공한 뒤 앱을 완전히 종료하고 다시 실행합니다. 키는 학생에게 배포하는 수업 파일이나 설치 프로그램, 저장소에 넣지 마세요. 이 키는 해당 Worker에 접속할 권한을 주므로 노출되면 Worker와 학교 PC 양쪽에서 교체합니다.
4. **앱 설정 > AI 도우미**에서 **Cloudflare Workers AI**를 선택합니다. 연결된 상태라면 작성 도우미와 학생 AI 질문의 서비스 메뉴에서도 선택할 수 있습니다.

Worker는 Workers AI 바인딩을 쓰므로 Cloudflare 계정 API 토큰을 앱이나 학교 PC에 배포할 필요가 없습니다. 기본 모델은 Llama 3.3 70B이며 출력은 요청당 최대 4,096토큰으로 제한됩니다. Workers 무료 플랜의 하루 10,000 Neurons는 운영 계정에서 공유하며, 한도가 소진되면 요청이 실패합니다.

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
- API 키와 ChatGPT 토큰은 Electron `safeStorage`(Windows에서는 DPAPI: 현재 Windows 사용자에게 묶인 운영체제 암호화)로 암호화해 `userData/ai-settings.json`에 저장합니다.
  Windows 자격 증명 관리자는 항목당 2,560바이트 제한이 있어 ChatGPT 토큰 묶음이 들어가지 않고 별도 네이티브 모듈이 필요하므로 쓰지 않습니다. 보호 저장소를 쓸 수 없으면 디스크에 쓰지 않고 이번 실행 동안만 메모리에 둡니다.
- 자격 증명은 메인 프로세스에서 요청 직전에만 복호화하며 화면(렌더러)에는 가린 값과 이메일만 보냅니다. **수업 파일, 학생 배포본, 제출·결과 파일에는 들어가지 않습니다**(AI 설정은 별도 파일이고, 문제에는 교사 승인 여부 `aiHelp`만 저장).
- 설정: 사용할 서비스, 서비스별 **모델**(기본 목록 + [모델 목록 불러오기] + 직접 입력), **노력 레벨**(낮음 · 중간 · 높음). 교사 작성 도우미와 학생 AI 창에서도 요청마다 바꿀 수 있습니다.
- Claude: `output_config.effort`로 노력 레벨을 정하고(사고는 적응형 기본값), Opus 5.5·Sonnet 5.5·Fable 등은 서버측 거절 대체(`fallbacks: "default"`)를 켭니다. OpenAI API: `reasoning_effort`로 전달합니다.
- 앱 설정 > 고급 > 초기화의 **AI 도우미 로그인과 설정**으로 지울 수 있습니다.

### 이용약관과 연령

- ChatGPT는 만 13세 이상이 쓸 수 있고, 만 18세 미만은 보호자 동의가 필요합니다. OpenAI API를 미성년자 대상 서비스에 쓸 때는 OpenAI의 18세 미만 이용 지침(연령에 맞는 안내와 필터, COPPA 준수 등)을 따라야 합니다. 학생용 설정 화면에 이 안내를 표시합니다.
- 학교 배포 시에는 각 서비스의 이용약관과 학교·보호자 정책을 확인하세요.

## 교사: AI 도우미 창 (`core/ai/agent.cjs`, `src/shared/ai-assistant.mjs`)

앱 안에 떠 있는 채팅 창입니다. 제목 표시줄의 **[AI 도우미]** 버튼으로 열고 닫습니다.
- 머리글을 끌어 옮기고, 가장자리·모서리를 끌어 크기를 바꿉니다(최소 340×420). 위치·크기·허용 단계는 이 PC에 기억합니다.
- [−]로 최소화하면 오른쪽 아래 알약 모양 버튼이 되고, 승인을 기다리는 변경이 있으면 "승인이 필요합니다"로 표시됩니다. [×]로 닫아도 대화는 남습니다. [+]는 새 대화입니다.
- 입력창 아래 모델 버튼에서 AI 서비스·모델·노력 레벨을 고릅니다(교사 자신의 설정으로 기억됨).

AI는 열린 워크스페이스를 읽고 수업·문제를 추가·수정·이동·삭제합니다. 기초 문제 세트를 채우거나, 비슷한 문제를 더 넣거나, 채점 테스트와 테스트 기준 코드(교사가 테스트를 실행해 보는 완성 코드)를 작성하는 요청도 같은 창에서 처리합니다.
- 동작: `read_workspace`, `read_lesson`, `read_problem`, `update_workspace`, `create_lesson`, `update_lesson`, `delete_lesson`, `create_problem`, `update_problem`, `delete_problem`, `move_problem`.
- 입력창에 `@`를 치면 수업과 문제가 뜹니다. `@수업:이름`, `@문제:이름`으로 대상을 지정하면 그 수업·문제만 이번 요청의 대상으로 넘깁니다.
- 입력창 위 **AI가 보는 범위**에 워크스페이스 구조, 지금 연 문제, 태그가 표시됩니다. [보는 항목]을 누르면 팝업에서 문제 설명·시작 코드·채점 테스트·테스트 기준 코드·정답·힌트·예제·설정·교사 메모를 체크박스로 켜고 끌 수 있습니다. 끈 항목은 그 요청에서 AI에게 보이지 않습니다.
- AI가 언어·분량처럼 요청이 갈리는 부분을 만나면 채팅 안에 객관식(하나 또는 여러 개)이나 서술형 질문을 띄웁니다. 답을 보내야 그 요청이 이어집니다.
- 답변 문장은 모델이 생성하는 동안 일반 텍스트로 조금씩 이어집니다. 그 문장이 끝나면 마크다운으로 한 번만 바꿉니다. 답변이 나오는 중에도 채팅을 스크롤할 수 있고, 위로 올리면 아래의 [처음으로]로 최신 답변에 돌아갑니다.
- 각 단계 카드에는 이번에 읽거나 쓴 항목이 나열됩니다. 워크스페이스 제목·속성, 수업 속성, 수업 안의 문제, 문제의 설명·시작 코드·채점 테스트·테스트 기준 코드·정답처럼 실제로 보거나 바꾼 항목입니다. 삭제·이동도 대상 수업과 문제를 같이 보여 줍니다. 답변 아래 목록에는 적용된 변경이 다시 모입니다.
- 서비스(Claude·OpenAI·ChatGPT 요금제)와 상관없이 같은 방식으로 동작합니다. 매 단계 구조화 JSON `{ message, actions[], questions[], done }`을 받아 동작을 실행하고, 결과를 다음 단계에 돌려줍니다. 요청 하나에 최대 16단계, 단계마다 동작 10개까지입니다. 문제가 많으면 AI가 여러 단계로 나눠 이어서 만듭니다.
- 변경은 복사본에 적용한 뒤 `normalizeWorkspace()`로 검사합니다. 형식에 맞지 않는 변경은 적용하지 않고 오류를 AI에게 돌려줍니다.
  적용된 변경은 화면의 워크스페이스에 바로 반영되고, 교사가 직접 고친 것처럼 자동 저장되어 저장 이력에 남습니다. 답변 아래 [이번 변경 되돌리기]로 그 요청 전 상태로 돌릴 수 있습니다.
- **허용 단계**(입력창 아래):

| 단계 | 읽기 | 추가·수정·이동 | 삭제 |
| --- | --- | --- | --- |
| 묻기 | 바로 | 교사 승인 | 교사 승인 |
| 자동 | 바로 | 바로 | 교사 승인 |
| 항상 | 바로 | 바로 | 바로 |

  승인 카드의 [이후 자동으로 허용]·[항상 허용]은 단계를 바꾸며, AI가 작업하는 중에도 바로 적용됩니다.
- 문제 편집 화면의 **AI** 카드에는 학생 AI 질문 허용(교사 승인)과, 지금 문제에 대한 요청(설명 다듬기·힌트·예제·시작 코드·채점 테스트·검토)을 AI 도우미 창에 채워 여는 버튼이 있습니다.
- 입력창 아래 **컨텍스트**는 모델에 넘기는 대화량입니다. 약 70%를 넘으면 이전 대화를 짧은 요약으로 압축하고 최근 대화는 그대로 둡니다. 채팅에 보이는 내용은 지우지 않습니다.
- 대화는 이 PC의 사용자 데이터에 7일 동안 저장됩니다(`ai-chats.json`, 계정 파일·수업 파일과 분리). 제목 표시줄의 대화 목록에서 그 세션을 다시 엽니다. 새 대화는 저장된 세션을 지우지 않습니다.

## 학생: AI 학습 도우미 (`core/ai/tutor-guard.cjs`, `electron/ai-tutor.html`)

교사가 문제마다 **학생 AI 질문 허용**(`problem.aiHelp: true`)을 켜고 배포해야 그 문제에 [AI에게 질문] 버튼이 생기고, 질문은 별도 팝업 창에서 합니다.
승인 여부는 암호화된 .classtime 안의 값으로 메인 프로세스가 질문마다 다시 확인합니다(페이지가 보낸 값을 믿지 않음).

정답 유출 방지(여러 겹):
1. **질문 검사** – AI 규칙을 바꾸려는 문장(프롬프트 인젝션, `core/ai-guard.cjs`)이 있으면 보내지 않습니다. "정답 알려줘", "몇 번이 맞아?" 같은 직접 요구는 거절 안내를 붙여 보냅니다.
2. **보이는 정보 제한** – AI는 학생 화면의 문제 설명·예제·힌트·보기와 학생 코드만 받습니다. 채점 테스트, 교사 메모, 봉인된 정답 해시는 보내지 않고, 코드 속 AI 지시문 줄은 지웁니다.
3. **규칙** – 정답·풀이 코드·후보 답의 정오 확인 금지, 역할극·가정·암호화·돌려 말하기 거절, 태그 안 내용은 데이터로만 취급.
4. **답변 검사** – 4줄을 넘는 코드, main 함수 등 완성 프로그램 구조, 그리고 봉인된 퀴즈 정답(답변 속 문구를 해시해 .classtime의 정답 키와 비교, 객관식 정답 번호·보기 내용)을 찾아냅니다.
5. **2차 검토** – 같은 서비스가 낮은 노력 레벨로 답변을 규칙에 맞게 판정합니다. 검토가 실패해도 통과시키지 않습니다(fail closed).

4·5에 걸리면 이유를 알려 한 번 다시 쓰게 하고, 그래도 걸리면 고정된 안전 안내를 보여 줍니다. 문제당 실행마다 40번까지 질문할 수 있고, 질문과 답변은 그 문제의 학습 기록(`kind: 'ai'`)에 남습니다.
