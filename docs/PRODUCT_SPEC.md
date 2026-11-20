# ClassTime v0.2 제품 설계

## 개발 목표

Student와 Teacher를 서로 다른 Windows 실행 파일로 배포하고, 교사 수업 파일과 학생 결과 파일을 연결해 완전 오프라인 교육을 지원한다.

- 학생 앱: 수업 불러오기, 이름별 로컬 자동 저장·자동 복구, 코드 편집, 실행, 테스트·채점, 제출 파일 생성
- 선생님 앱: 문제별 언어·배점·시작 코드·테스트 구성, 수업 파일 생성 및 재편집, 결과 파일 다중 불러오기, CSV
- 공통 실행 언어: Java, Python, C, C++, C#
- Java 코드 편집기: Monaco 기본 자동완성, 선택적 로컬 JDT LS. 나머지 언어는 Monaco 하이라이트·기본 편집.

## 수업 파일 v2

기존 v1 Java 수업은 읽기 변환하여 사용한다. 원본 파일은 변경되지 않는다.

```json
{
  "kind": "classtime.lesson",
  "schemaVersion": 2,
  "id": "uuid",
  "title": "자료구조 수업",
  "description": "기초 문제 풀이",
  "tasks": [{
    "id": "task-uuid",
    "title": "첫 출력",
    "language": "python",
    "description": "화면에 인사말 출력",
    "hint": "print 함수를 활용하세요.",
    "points": 10,
    "starterCode": "print('Hello')",
    "tests": [{"input": "", "expectedOutput": "Hello\\n", "visibility": "public"}]
  }]
}
```

수업 파일은 JSON 형식 `.classtime`이며 학생 측 코드 및 테스트 내역을 포함한다. 출력 비교는 CRLF 및 끝 공백 차이를 허용한다. 비공개 테스트는 교육 UI에서만 숨기며 파일 내에서 추출할 수 있다.

## 제출 파일 v2

학생 이름·수업 ID·문제별 소스 코드·문제별 채점 통과 여부·배점·제출 시간이 포함된다. `.classresult` 파일은 변조 가능하다. 선생님 앱은 안전한 텍스트 표시만 수행하고 학생 코드를 실행하지 않는다.

## 실행 안전 요구사항

현재 제한: 실행 5초·컴파일 15초·출력 64KiB. 이는 보안 격리가 아니며, 일반 학생용 학교 배포 전 보완이 필수이다. 테스트 입력이 제출 파일에 그대로 공개되는 구조의 보안 한계를 고지한다.

## 미완료 우선 과제

Windows 완전 오프라인 설치 검증, OS 샌드박스, 다섯 언어 전체 SDK 번들, C#/Python/C/C++ 고급 자동완성, 실제 GUI 자동 테스트, 파일 손상 복구 및 충돌 해결.
