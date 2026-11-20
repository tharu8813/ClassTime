`npm.cmd run fetch:java`로 `config/java-runtime.json`에 고정된 Eclipse Temurin 25.0.5.1+2 (Windows x64)를 준비합니다. 원본 ZIP SHA-256을 확인하고 JDK의 라이선스·고지·소스를 포함한 파일을 그대로 보존합니다. 실행 바이너리는 Git에 포함하지 않습니다.

JDK 선택은 현재 빌드용 기본 프리셋이며 다른 JDK를 설정 화면에서 선택할 수 있습니다. 문제의 언어 버전은 별도로 상속/지정합니다.

- [Temurin 라이선스 안내](https://adoptium.net/docs/faq)
- [해당 바이너리 및 대응 소스](https://github.com/adoptium/temurin25-binaries/releases/tag/jdk-25.0.5.1%2B2)
- 대응 소스 URL과 고정 해시는 `config/java-runtime.json`에 기록합니다. 외부 배포 시 함께 제공할 소스와 고지를 확인하세요.
