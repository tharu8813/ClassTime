# VS Code에서 ClassTime 디버깅하기

## 1. 개발 도구 설치

- Node.js 22 이상과 npm
- Visual Studio Code (내장 JavaScript Debugger)
- 개발 중 실행하려는 언어의 로컬 실행 도구: JDK, Python, GCC/G++, .NET SDK

## 2. 앱 실행하기

VS Code에서 프로젝트 폴더를 열고 **터미널 > 새 터미널**에서:

```powershell
npm.cmd install
npm.cmd test
npm.cmd run debug:student
```

선생님 앱은 `npm.cmd run debug:teacher`로 실행할 수 있습니다. `debug:*`는 Vite로 Renderer 코드를 빌드하며 JS 소스맵을 생성한 뒤 Electron 개발자 도구를 엽니다.

## 3. 중단점으로 추적하기

1. VS Code 왼쪽 `실행 및 디버그` 화면으로 이동합니다.
2. `ClassTime: Main + Renderer 동시 연결`을 선택하고 실행합니다.
3. Electron 메인 로직은 `electron/main.cjs`에, 학생 UI 로직은 `src/student.js`, 선생님 UI 로직은 `src/teacher.js`에 중단점을 설정합니다.
4. Java/C/C++/Python/C# 실행·채점 문제라면 `core/multi-runner.cjs`에 중단점을 두세요.
5. Electron을 종료한 후 다시 `npm.cmd run debug:*`를 실행하면 새 소스 코드로 빌드합니다.

| 디버그 항목 | 포트 | 대상으로 하는 코드 |
|---|---:|---|
| Node Inspector | 9229 | Electron 메인, 파일 I/O, 채점 실행기 |
| Chromium DevTools | 9222 | 학생/선생님 Renderer, Monaco, 이벤트 |

브레이크포인트가 멈추지 않으면 Electron의 포트가 열려 있는지, 이전 프로세스가 포트를 사용 중이지 않은지 확인하세요. `--inspect=9229`와 `--remote-debugging-port=9222`는 **개발 중 로컬 PC에서만** 사용하세요. 운영 배포판에는 포함되지 않습니다.

## 4. UI를 고치고 다시 실행하는 법

새로운 Renderer 코드가 빌드될 때마다 소스맵이 생성되므로 VS Code에서 원래 JS 파일과 대응시킬 수 있습니다. 현재 `debug:*` 명령은 자동 Hot Reload가 아닌 **빌드 후 실행** 방식입니다. 수정한 소스 코드는 앱을 다시 시작해야 적용됩니다.

선택적으로 VS Code의 `터미널 > 작업 실행`에서 `ClassTime: UI 빌드`나 `ClassTime: 전체 테스트`를 선택할 수도 있습니다.

## 5. 채점 버그 진단

```
code:grade (Renderer)
→ ipcMain.handle('code:grade', ...) (electron/main.cjs)
→ gradeCode() (core/multi-runner.cjs)
→ prepare() → runBinary() → compareOutput()
→ 결과 전송 → Renderer 피드백
```

`core/multi-runner.cjs`를 단위 테스트로 확인하려면:

```powershell
node --test tests/multi-runner.test.cjs
node --test tests/code-five-languages.test.cjs
```

**주의:** 여기서 의미하는 디버깅은 *ClassTime 개발 과정의 Electron/JavaScript 디버깅*입니다. 학생이 작성한 C#/Java/C/C++/Python 코드를 단계별 실행하는 기능은 아직 ClassTime UI에 포함되지 않았습니다.

## 6. 편의 설정

- `.vscode/settings.json`은 `.classtime`, `.classprogress`, `.classresult`를 JSON으로 인식합니다.
- `jsconfig.json`은 소스 코드 탐색과 JavaScript 정의 이동을 위한 편집기 구성을 제공합니다.
- `.vscode/extensions.json`에는 Java/Python/C/C++/C# 개발을 위한 확장 추천을 정리했습니다.
