# ClassTime

[![Windows 11 x64](https://img.shields.io/badge/Windows%2011-x64-2563eb)](https://github.com/tharu8813/ClassTime/releases)
![오프라인 수업](https://img.shields.io/badge/%EC%88%98%EC%97%85-%EC%98%A4%ED%94%84%EB%9D%BC%EC%9D%B8-0f766e)
![지원 언어 5종](https://img.shields.io/badge/%EC%A7%80%EC%9B%90%20%EC%96%B8%EC%96%B4-5%EC%A2%85-7c3aed)
![미리보기](https://img.shields.io/badge/%EB%B0%B0%ED%8F%AC-%EB%AF%B8%EB%A6%AC%EB%B3%B4%EA%B8%B0-b45309)

ClassTime은 **Windows용 오프라인 코딩 수업 앱**입니다. 선생님은 문제와 채점 기준을 담은 수업 파일을 배포하고, 학생은 학생용 앱에서 코드를 작성하고 정답을 확인한 뒤 제출 파일을 저장합니다. 수업 파일과 제출 파일은 USB나 학교에서 쓰는 파일 공유 방법으로 주고받을 수 있습니다.

| 학생용 · ClassTime Student | 교사용 · ClassTime Editor |
| :---: | :---: |
| <img src="electron/icons/student.png" width="64" height="64" alt="ClassTime Student 아이콘"> | <img src="electron/icons/teacher.png" width="64" height="64" alt="ClassTime Editor 아이콘"> |
| 수업 열기, 코드 실행과 정답 확인, 제출 파일 저장 | 문제와 채점 기준 만들기, 수업 배포, 제출 등록과 성적 확인 |

## 다운로드와 설치

[GitHub Releases](https://github.com/tharu8813/ClassTime/releases)에서 Windows 11 x64용 설치 파일을 받으세요. 학생은 `ClassTime-Student-…-Setup.exe`, 선생님은 `ClassTime-Teacher-…-Setup.exe`를 실행합니다. 설치할 폴더와 바탕 화면 바로 가기 생성 여부를 선택할 수 있습니다.

## 학생이 수업을 푸는 방법

1. **수업 가져오기**에서 선생님이 준 `.classworkspace` 파일을 엽니다.
2. 문제를 읽고 코드를 작성합니다. **실행**(F5)으로 동작을 확인하고, **정답 확인**(Ctrl+Enter)으로 공개 테스트를 채점합니다. 작성한 코드와 진행 상태는 이 PC에 자동 저장됩니다.
3. **제출 파일 저장**에서 이름·반·번호를 확인한 뒤 `.classresult` 파일을 저장해 선생님께 전달합니다. 제출자 정보는 이 단계에서 입력합니다.

## 선생님이 수업을 운영하는 방법

1. **새 워크스페이스**를 만들고 수업, 문제 설명, 시작 코드와 테스트를 작성합니다.
2. **학생용 수업 배포**에서 배포본을 저장해 전달합니다. 학생은 공개 테스트로 연습하고, 비공개 테스트는 교사 원본에 보관됩니다.
3. 원본을 다시 열고 **공식 성적 → 제출 파일 가져오기**에서 학생의 `.classresult`를 등록합니다. 교사 원본의 채점 기준으로 다시 채점하며, 결과를 CSV 성적표로 내보낼 수 있습니다.

## 지원 언어와 오프라인 사용

**Java, Python, C#, C, C++**을 지원합니다. Java 실행 환경은 설치 파일에 들어 있습니다. 다른 언어는 **앱 설정 → 실행 환경**에서 준비하세요. 인터넷 연결이 없는 PC에서는 미리 준비한 오프라인 실행 환경 팩(`.ctpack`)을 가져올 수 있습니다. 필요한 실행 환경을 준비한 뒤에는 인터넷 없이도 수업 열기, 실행, 채점, 제출 파일 저장이 가능합니다.

[빌드 안내](docs/WINDOWS_BUILD.md) · [제3자 라이선스](THIRD_PARTY_NOTICES.md)
