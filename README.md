<div align="center">
  <img src="docs/classtime-icon.svg" width="88" height="88" alt="">
  <h1>ClassTime</h1>
  <p><strong>파일로 주고받는 오프라인 코딩 수업</strong></p>
  <p>
    <img src="https://img.shields.io/badge/Windows%2011-x64-2563eb?style=flat-square" alt="Windows 11 x64">
    <img src="https://img.shields.io/badge/ClassTime-Preview-475569?style=flat-square" alt="미리보기 버전">
  </p>
  <p><a href="https://github.com/tharu8813/ClassTime/releases"><strong>Windows 설치 파일 다운로드 ↓</strong></a></p>
  <p><a href="https://tharu8813.github.io/ClassTime/">ClassTime 홈페이지</a> · <a href="https://tharu8813.github.io/ClassTime/student/">학생용 프로그램과 설명서</a> · <a href="https://tharu8813.github.io/ClassTime/teacher/">교사용 프로그램과 설명서</a></p>
</div>

---

## 프로그램 화면

### <img src="electron/icons/student.png" width="24" height="24" alt=""> ClassTime Student

문제 설명을 보면서 코드를 작성하고, 실행과 정답 확인을 한 화면에서 할 수 있습니다.

![ClassTime Student에서 Java 예제 코드와 문제 설명을 함께 보는 화면](docs/screenshots/student.png)

### <img src="electron/icons/teacher.png" width="24" height="24" alt=""> ClassTime Editor

문제와 시작 코드를 만들고, 학생이 풀어 볼 채점 테스트를 설정합니다.

![ClassTime Editor에서 예제 문제의 입력과 예상 출력을 설정하는 화면](docs/screenshots/teacher.png)

## 시작하기

역할에 맞는 Windows 설치 파일을 실행하세요.

앱을 처음 열면 **시작 마법사**에서 학생용 또는 교사용 기능을 실제 화면으로 살펴보고, 테마·코드 글꼴 크기·시작 화면을 고를 수 있습니다. 나중에는 **앱 설정 → 일반 → 시작 마법사 다시 열기**에서 안내를 다시 볼 수 있습니다.

| 설치할 앱 | 설치 파일 |
| --- | --- |
| 학생용 | `ClassTime-Student-…-x64-Setup.exe` |
| 교사용 | `ClassTime-Teacher-…-x64-Setup.exe` |

업데이트 기능이 포함된 Windows 앱은 GitHub에서 새 버전을 확인하고 역할에 맞는 설치 파일을 백그라운드에서 다운로드합니다. 다운로드가 끝나면 상단의 **업데이트** 버튼을 눌러 작업을 저장하고 설치 프로그램을 실행할 수 있습니다.

### 학생

1. **수업 파일 열기**로 선생님이 준 `.classtime`을 열고, 처음에는 학생 정보와 비밀번호를 설정합니다.
2. 코드를 작성하고 **실행**(`F5`)과 **정답 확인**(`Ctrl+Enter`)을 사용합니다. 코드와 학습 기록은 수업 파일에 자동 저장됩니다.
3. **제출 파일 만들기**로 만든 `.classresult`를 선생님께 전달합니다. 완료 창의 **폴더 열기**로 파일을 찾을 수 있습니다.

### 선생님

1. **새 워크스페이스**에서 문제, 시작 코드, 채점 테스트를 작성합니다.
2. **학생용 수업 파일 만들기**에서 포함된 수업·문제 수를 확인하고 `.classtime` 파일을 저장합니다. USB나 학교에서 쓰는 파일 공유 방식으로 학생에게 전달합니다.
3. 교사 원본(`.classworkspace`)의 **공식 성적**에서 제출 파일을 가져옵니다. 원본 기준으로 자동 재채점하고 성적표를 CSV로 저장할 수 있습니다.

## 지원 언어와 오프라인 사용

**Java · Python · C# · C · C++**

Java 실행 환경은 설치 파일에 포함됩니다. 다른 언어는 **앱 설정 → 실행 환경**에서 준비하거나 `.ctpack` 실행 환경 팩으로 가져올 수 있습니다. 필요한 환경을 준비하면 인터넷 없이 수업을 열고, 코드를 실행·채점하고, 제출 파일을 저장할 수 있습니다.

---

[Windows 빌드 안내](docs/WINDOWS_BUILD.md) · [파일 형식](docs/FILE_FORMAT.md) · [제3자 라이선스](THIRD_PARTY_NOTICES.md)
