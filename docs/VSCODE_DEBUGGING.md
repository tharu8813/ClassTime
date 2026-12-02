# VS Code에서 ClassTime 디버깅하기

## F5 한 번으로 실행·연결 (권장)

1. VS Code에서 **ClassTime 저장소의 루트 폴더**를 엽니다 (`package.json`이 보이는 폴더).
2. 최초 한 번 `npm.cmd install`로 의존성을 설치합니다.
3. `Ctrl+Shift+D`를 누르고 **ClassTime: 학생 앱** 또는 **ClassTime: 교사 앱**을 선택합니다.
4. **F5**를 누르면 Vite UI 빌드 후 Electron이 실행됩니다. `classtime://app/src/student.html` 또는 `classtime://app/src/teacher.html`이 로드되면 메인(9229) 및 화면(9222) 디버거가 연결됩니다.
5. Electron 창을 닫으면 디버그 호스트도 종료됩니다. 다시 F5를 누를 때에는 이전 ClassTime Electron 창과 디버그 세션을 종료해야 합니다.

개별 테스트를 디버깅하려면 `tests/`에서 테스트 파일을 열고 **ClassTime: 현재 테스트 파일**을 선택합니다. **작업 실행** 메뉴에서 **ClassTime: UI 빌드** 또는 **ClassTime: 전체 테스트**를 실행할 수 있습니다.

## 중단점 추천

| 파일 | 디버깅 대상 |
|---|---|
| `electron/main.cjs` | 파일 열기·저장, IPC 채널, Student/Teacher 구분 |
| `src/student.js` | 문제 선택, Monaco Editor, 실행/채점 버튼 |
| `src/teacher.js` | 교사 수업 편집·내보내기 |
| `core/multi-runner.cjs` | Java/Python/C/C++/C# 실행·컴파일·채점 |
| `core/course-v2.cjs` | `.classtime` 스키마 및 결과 형식 |

터미널에서 `npm.cmd run debug:student` 또는 `npm.cmd run debug:teacher`를 실행하면 앱과 개발자 도구가 열립니다.

## 오류가 발생할 때

**`Could not find any debuggable target at http://127.0.0.1:9222`**

- **ClassTime: 학생 앱** 또는 **ClassTime: 교사 앱**을 선택하고 F5로 다시 실행하세요. 앱이 시작되면 디버거가 연결됩니다.
- 포트가 이미 사용 중이면 디버그 호스트가 시작을 중단하고 명확한 오류를 출력합니다. 이전 ClassTime 창을 종료하세요.
- 터미널에서 `Invoke-RestMethod http://127.0.0.1:9222/json/list`로 `type: page` 대상의 URL이 `classtime://app/src/student.html` 또는 `classtime://app/src/teacher.html`인지 확인하세요.
- `npm.cmd run build:ui`가 실패한다면 빌드 오류를 먼저 수정하세요.
- 화면만 보이고 브레이크포인트가 동작하지 않는다면 `src/student.js`, `src/teacher.js` 파일의 소스맵 매핑을 확인하세요.

VS Code의 디버깅은 **ClassTime 앱 자체의 JavaScript 코드를 디버깅**하는 기능입니다. 학생이 작성한 Java/Python/C/C++/C# 코드를 줄 단위 디버깅하는 기능은 별도 개발 대상입니다.

## 오프라인 사용

이 기능은 로컬 127.0.0.1 주소로만 디버거에 연결합니다. 인터넷을 사용하지 않지만, 최초 `npm.cmd install`과 컴파일러/SDK 설치 시에는 인터넷이 필요할 수 있습니다. 디버그 포트 9222/9229는 **개발할 때만** 열어야 하며, 배포용 앱에는 포함하지 않습니다.

## 화면 파일 경로 검사

Vite는 멀티페이지 입력인 `src/student.html`, `src/teacher.html`을 각각 `dist/src/student.html`, `dist/src/teacher.html`로 빌드합니다. Electron의 `classtime://app/src/{role}.html` URL 및 VS Code 디버거의 페이지 필터는 동일한 경로를 사용해야 합니다.

`npm.cmd run build:ui`는 Vite 빌드가 끝난 뒤 두 HTML 파일의 존재 여부를 확인합니다. 오류가 생기면 `dist/src/` 파일을 확인하세요.
