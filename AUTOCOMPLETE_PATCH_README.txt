ClassTime v0.1 Java 기본 자동완성 패치
====================================

문제: Main.java에서 Sys를 입력해도 No suggestions가 나옴.
원인: 기존 Monaco Java 지원은 문법 색상만 등록하고 자동완성 제공자를 등록하지 않음.

적용 방법 (이미 이전 실행 오류 패치를 적용한 ClassTime-v0.1-starter 기준):
1. ClassTime 프로그램 종료
2. 이 ZIP의 src 폴더를 기존 ClassTime-v0.1-starter 폴더에 복사하고 같은 파일 덮어쓰기
3. tests 폴더도 복사 (선택, 자동완성 단위 테스트 추가)
4. 프로젝트 폴더에서 PowerShell 실행:
   npm.cmd test
   npm.cmd start

이 패치는 node_modules를 재설치할 필요가 없습니다.

실행 후 테스트:
- Sys -> System / System.out.println
- System.out.pr -> println(), printf(), print()
- Math.sq -> sqrt()
- sout -> System.out.println(...);
- Ctrl+Space -> 자동완성 팝업

주의: 이는 가벼운 규칙 기반 Java 자동완성입니다.
JDT LS 없이 Java 전체 타입 추론, 모든 JDK API 지원, import 자동 구성,
실시간 문법·컴파일 오류 검사는 구현되지 않았습니다.

검증: Node.js 단위 테스트 16개 통과 (모델 환경의 JDK 21).
Electron GUI 실제 동작과 Windows 빌드는 아직 검증되지 않았습니다.
