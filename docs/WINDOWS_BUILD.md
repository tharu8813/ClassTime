# Windows에서 ClassTime 빌드하기

Windows x64에 저장소의 Node.js 의존성과 Inno Setup 7 또는 6을 준비합니다. Inno Setup을 다른 위치에 풀었다면 PowerShell에서 `$env:INNO_SETUP_COMPILER`에 `ISCC.exe`의 전체 경로를 지정합니다.

```powershell
npm.cmd ci
npm.cmd run fetch:java
npm.cmd run dist:windows
```

학생·교사용 설치 파일은 `release/windows`에, 설치 전 앱은 `release/student/win-unpacked`와 `release/teacher/win-unpacked`에 생성됩니다. 한 앱만 빌드할 때는 `dist:student` 또는 `dist:teacher`를 실행하세요.

기본 설치 위치는 현재 사용자 폴더의 `Programs\ClassTime`입니다. 무인 설치에서 바탕 화면 바로 가기를 생략하려면 `/VERYSILENT /NORESTART /MERGETASKS=!desktopicon`을 사용하세요. 이전 NSIS 설치본이 있는 PC에서는 새 설치 파일을 실행하기 전에 이전 앱을 제거하세요.

패키지에는 Temurin JDK와 [제3자 라이선스 고지](../THIRD_PARTY_NOTICES.md)가 포함됩니다. 개발 중에는 `npm.cmd run start:student` 또는 `npm.cmd run start:teacher`로 실행할 수 있습니다. [VS Code 디버깅 안내](VSCODE_DEBUGGING.md)
