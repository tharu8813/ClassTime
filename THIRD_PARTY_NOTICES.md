# 제3자 구성 요소 고지 (Third-party notices)

라이선스 원문과 제3자 고지는 ClassTime 설치 폴더 또는 각 실행 환경의 원본 배포본에서 확인할 수 있습니다. 경로는 ClassTime 설치 폴더를 기준으로 적었습니다.

## 설치 파일에 들어 있는 것

| 구성 요소 | 버전 | 라이선스 | 원문 위치 · 출처 |
|---|---|---|---|
| Electron (Chromium, Node.js 포함) | 45 | MIT 및 Chromium·Node.js 구성 요소별 라이선스 | `LICENSE.electron.txt`, `LICENSES.chromium.html` · https://www.electronjs.org |
| Eclipse Temurin JDK (OpenJDK) | 25.0.5.1+2 | GPL-2.0 with Classpath Exception | `resources/jdk/legal/` 및 JDK 최상위 고지 파일 · https://adoptium.net |
| JUnit Platform Console Standalone | 1.14.4 | EPL-2.0 (포함된 picocli: Apache-2.0, univocity-parsers: Apache-2.0) | `resources/junit/licenses/` · https://junit.org |
| Monaco Editor, marked, node-tar 및 npm 의존성 | 패키지별 | 패키지별 | `resources/licenses/npm/`의 각 패키지 폴더 |

`resources/native/ClassTimeSandbox.exe`(실행 격리 도우미)는 ClassTime의 일부입니다.

## 선택 실행 환경

실행 환경 팩(`.ctpack`)이나 앱의 **실행 환경** 메뉴에서 설치하는 도구는 원래 배포본의 라이선스와 함께 제공됩니다. 학생용 설치 파일에 별도로 번들한 도구의 고지는 각 도구의 `resources` 하위 폴더에서 확인할 수 있습니다.

| 구성 요소 | 버전 | 라이선스 | 출처 |
|---|---|---|---|
| CPython (NuGet `python` 패키지) | 3.12–3.15 | PSF-2.0 | https://www.python.org |
| .NET SDK | 10.0 | MIT (일부 구성 요소는 `ThirdPartyNotices.txt`) | https://dotnet.microsoft.com |
| WinLibs GCC (MinGW-w64) | 16.2.0 | GCC: GPL-3.0 with GCC Runtime Library Exception; MinGW-w64: ZPL·BSD 등 | https://winlibs.com |
| Eclipse Temurin JDK 17·21·25 | — | GPL-2.0 with Classpath Exception | https://adoptium.net |
| Eclipse JDT Language Server | — | EPL-2.0 및 구성 요소별 라이선스 | `resources/jdtls/` · https://github.com/eclipse-jdtls/eclipse.jdt.ls |

## 소스 코드

설치 파일에 들어가는 Temurin 25.0.5.1+2의 대응 소스는 [Temurin 소스 아카이브](https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5.1%2B2/OpenJDK25U-jdk-sources_25.0.5.1_2.tar.gz)에서 확인할 수 있습니다. 실행 환경으로 따로 설치한 JDK와 GCC의 대응 소스는 각 배포본의 버전에 맞는 업스트림 릴리스에서 확인하세요.
