<div align="center">
  <img src="docs/classtime-icon.svg" width="88" height="88" alt="">
  <h1>ClassTime</h1>
  <p><strong>파일로 열고, 코드로 답하는 수업</strong></p>
  <p>선생님은 수업을 만들고, 학생은 코드를 실행하고 채점합니다.<br>수업 배포부터 제출까지 파일로 주고받는 오프라인 코딩 수업 앱입니다.</p>
  <p>
    <a href="https://github.com/tharu8813/ClassTime/releases/latest"><img src="https://img.shields.io/github/v/release/tharu8813/ClassTime?style=flat-square&amp;label=Release&amp;color=2563eb" alt="최신 릴리즈"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-475569?style=flat-square" alt="MIT 라이선스"></a>
    <img src="https://img.shields.io/badge/Windows%2011-x64-475569?style=flat-square" alt="Windows 11 x64">
    <img src="https://img.shields.io/badge/Electron-Desktop-334155?style=flat-square&amp;logo=electron&amp;logoColor=white" alt="Electron 데스크톱 앱">
    <img src="https://img.shields.io/badge/Offline-Classroom-166534?style=flat-square" alt="오프라인 수업">
    <a href="https://tharu8813.github.io/ClassTime/clio/"><img src="https://img.shields.io/badge/Clio-AI-6d28d9?style=flat-square" alt="클리오 AI"></a>
  </p>
  <p aria-label="지원 프로그래밍 언어">
    <img src="https://img.shields.io/badge/Java-375A7F?style=flat-square&amp;logo=openjdk&amp;logoColor=white" alt="Java">
    <img src="https://img.shields.io/badge/Python-3776AB?style=flat-square&amp;logo=python&amp;logoColor=white" alt="Python">
    <img src="https://img.shields.io/badge/C%23-512BD4?style=flat-square&amp;logo=dotnet&amp;logoColor=white" alt="C#">
    <img src="https://img.shields.io/badge/C-364F6B?style=flat-square&amp;logo=c&amp;logoColor=white" alt="C">
    <img src="https://img.shields.io/badge/C%2B%2B-00599C?style=flat-square&amp;logo=cplusplus&amp;logoColor=white" alt="C++">
  </p>
  <p><a href="https://github.com/tharu8813/ClassTime/releases/latest"><strong>최신 설치 파일 다운로드 ↓</strong></a></p>
  <p><a href="https://tharu8813.github.io/ClassTime/">홈페이지</a> · <a href="https://tharu8813.github.io/ClassTime/student/">학생 안내</a> · <a href="https://tharu8813.github.io/ClassTime/teacher/">교사 안내</a> · <a href="https://tharu8813.github.io/ClassTime/clio/">Clio AI</a></p>
</div>

> **ClassTime 2.0 개발 안내:** 단일 교사 기반 비공개 무료 교육 프로그램으로 안정화 중입니다. 기존 오프라인 기능은 유지합니다. 온라인 강의와 계정 동기화는 비공개 환경에서 동작을 확인했고 현재 화면 사용성 개선과 최종 안정화 단계이며 일반 공개 서비스나 유료 구독을 제공한다는 의미가 아닙니다. [운영 정책](docs/backend/PRIVATE_CLASSROOM_POLICY.md) · [개발 현황](docs/roadmaps/CURRENT_DEVELOPMENT_STATUS.md)

---

## 내 역할에 맞는 앱

| <img src="electron/icons/student.png" width="20" alt=""> ClassTime Student | <img src="electron/icons/teacher.png" width="20" alt=""> ClassTime Editor |
| :--- | :--- |
| [![학생 앱에서 코드와 문제 설명을 함께 보는 화면](docs/screenshots/student.png)](docs/screenshots/student.png) | [![교사 앱에서 입력과 예상 출력을 설정하는 화면](docs/screenshots/teacher.png)](docs/screenshots/teacher.png) |
| 문제를 풀고, 코드를 실행하고, 정답을 확인합니다. 학습 기록에서는 저장 전후의 코드를 비교할 수 있습니다. | 문제, 시작 코드, 채점 테스트를 만들고, 학생 제출을 원본 기준으로 다시 채점합니다. 성적표는 CSV로 저장할 수 있습니다. |
| `ClassTime-Student-…-x64-Setup.exe` | `ClassTime-Teacher-…-x64-Setup.exe` |

앱을 처음 열면 **시작 마법사**에서 역할별 화면을 살펴보고 테마, 코드 글꼴 크기, 시작 화면을 고를 수 있습니다. **앱 설정 → 일반 → 시작 마법사 다시 열기**에서 다시 볼 수 있습니다.

## 수업을 주고받는 순서

| 순서 | 사용하는 파일 | 할 일 |
| :--- | :--- | :--- |
| **1. 수업 만들기** | `.classworkspace` | 선생님이 **새 워크스페이스**에서 문제를 만들고, **학생용 수업 파일 만들기**로 배포 파일을 저장합니다. |
| **2. 문제 풀기** | `.classtime` | 학생이 받은 파일을 열고, 처음에는 학생 정보와 비밀번호를 설정합니다. **실행**(`F5`)과 **정답 확인**(`Ctrl+Enter`)을 사용할 수 있고, 코드와 학습 기록은 파일에 자동 저장됩니다. |
| **3. 제출하고 채점하기** | `.classresult` | 학생이 **제출 파일 만들기**로 만든 파일을 전달하면, 선생님이 교사 원본의 **공식 성적**에서 가져와 재채점합니다. |

## 오프라인에서도 수업을 계속

**Java · Python · C# · C · C++**를 지원합니다. Java 실행 환경은 설치 파일에 포함되어 있습니다. 다른 언어는 **앱 설정 → 실행 환경**에서 준비하거나 `.ctpack` 실행 환경 팩을 가져올 수 있습니다.

실행 환경을 준비하면 인터넷 없이 수업 열기, 실행·채점, 제출 파일 저장을 할 수 있습니다. 학교에서 쓰는 파일 공유 방식이나 USB로 수업 파일과 제출 파일을 전달하세요.

## Clio AI

선생님은 문제와 테스트를 만드는 데 도움을 받을 수 있고, 학생은 선생님이 허용한 문제에서 개념 설명과 힌트를 받을 수 있습니다.

**Clio Lens** (클리오 렌즈) — 코드를 읽는 것을 넘어, 이해하는 경험. 학생용 Clio AI의 인터랙티브 코드 시각화 시스템으로, 클리오가 편집기 안에서 직접 움직이며 주석·하이라이트·메모·관계·흐름·집중·힌트·체크리스트·변수·오류 추적·코드 비교 10가지 스킬로 코드를 강조하고 설명을 남기고 관계를 그려 줍니다. Clio AI를 사용하려면 인터넷 연결이 필요합니다.

여러 AI 서비스 중에서 고를 수 있습니다.

- **CLI**: Claude Code, Codex, Gemini, GitHub Copilot — 각 CLI를 설치하고 터미널에서 로그인하면 그 계정의 사용량으로 동작합니다.
- **계정 연동**: ChatGPT 요금제(공식 로그인), OpenRouter 무료 모델(만 18세 이상).
- **API 키**: OpenAI, Anthropic(Claude), Google AI Studio(Gemini), Groq, DeepSeek, Grok(xAI), Mistral, 개인 Cloudflare Workers AI(Account ID + API Token).
- **로컬**: ClassTime이 관리하는 내장 Ollama. 내 PC 성능을 분석해 알맞은 모델을 추천하고, 무료로 오프라인 실행합니다. 기존에 설치한 Ollama는 건드리지 않으며, 교사 PC·학교 서버 주소를 지정해 연결할 수도 있습니다.

클리오 AI 설정은 상단의 공통 기본 AI 설정과 하단의 `CLI / 계정 연동 / API 키 / 로컬` 연결 탭으로 나뉘며, 서비스별로 무료 전용, 무료 할당량, 구독 및 유료 API를 표시합니다. ClassTime은 무료 모델을 유료 모델로 바꾸지 않습니다. 무료 할당량이 있는 API의 실제 과금은 공급자 계정의 결제 설정을 따릅니다. 자세한 연결 방법은 [클리오 AI 안내](docs/AI_ASSIST.md)를 보세요.

[![Clio가 교사 워크스페이스에서 코딩 문제를 만드는 실제 사용 장면](docs/screenshots/clio-preview.gif)](https://tharu8813.github.io/ClassTime/assets/videos/clio-demo.mp4)

[▶ 전체 영상 재생](https://tharu8813.github.io/ClassTime/assets/videos/clio-demo.mp4) · [Clio 사용 안내](https://tharu8813.github.io/ClassTime/clio/)

## 앱 업데이트

인터넷에 연결하면 앱이 새 버전을 확인합니다. 새 버전은 백그라운드에서 내려받으며, 상단 제목 표시줄에 진행률·용량·속도·남은 시간이 표시됩니다. 다운로드 중에는 **취소**, 실패하면 **다시 시도**를 쓸 수 있습니다.

**업데이트 설치**를 누르면 작업을 저장하고 설치 파일의 SHA-256을 다시 확인한 뒤, 프로그램을 종료하고 설치를 시작합니다. 기본값은 설치 후 다시 열기입니다. 사용자 설정, 인증 정보, 수업·워크스페이스, 코드 기록과 로컬 AI 데이터는 앱 설치 폴더 바깥에 보관합니다. 이전 실행 파일로 앱을 열 수 있으면 설치 실패 안내와 재시도를 제공합니다.

앱 설정의 **업데이트**에서 현재·최신 버전, 다운로드 상세와 변경 사항을 확인할 수 있습니다. 자동 확인, 자동 다운로드, 종료 시 설치, 설치 후 다시 열기, 안정·베타 채널을 바꾸거나 캐시를 정리할 수 있습니다. 배포 검증 범위는 [AI·업데이트 로드맵](docs/AI_UPDATE_ROADMAP.md)을 참고하세요.

---

[개발 및 설계 문서](docs/README.md) · [Windows 빌드 안내](WINDOWS_BUILD.md) · [파일 형식](docs/FILE_FORMAT.md) · [MIT 라이선스](LICENSE) · [제3자 라이선스](THIRD_PARTY_NOTICES.md) · [보안 정책 및 취약점 신고](SECURITY.md)
