---
name: external-ide
description: Java Eclipse 및 C# Visual Studio 프로젝트·DB 설정
version: 1.1.0
roles: [teacher]
dependencies: [problem-authoring]
tools: []
---

# 외부 IDE
- externalIde: {enabled:true, editInClassTime:false, projectName?, csharp:{framework:"v4.7.2"|"v4.8"|"v4.8.1",efModel:"student"|"provided",projectType:"console"|"windows-forms"}, java:{compliance:12,windowBuilder:true,projectType:"console"|"swing"}}. C#은 Visual Studio, Java는 Eclipse로 자동 연결됩니다. Java 콘솔은 Main.java, Swing은 실행 클래스와 화면 클래스의 패키지 경로 및 settings.mainClass를 일치시키세요. C# 콘솔과 화면 프로젝트의 projectType을 명시하고, 화면 프로젝트는 Program.cs, Form 클래스, Designer.cs, resx 구조로 준비하세요. Java 화면 프로젝트는 externalIde.enabled:false와 java.projectType:"swing"으로 내부 실행할 수 있습니다. Eclipse를 명시한 경우에만 enabled:true로 설정하고 C# 화면 프로젝트는 enabled:true를 유지하세요. 기존 externalIde 전체 교체 시 database와 다른 설정을 보존하세요. projectName은 문자 또는 밑줄로 시작하는 문자·숫자·밑줄 64자 이내입니다.


## 데이터베이스 프로젝트
- externalIde.database: {engine:"none"|"mysql"|"mssql",name, schema?, structure?, data?}. DB 검사에는 외부 IDE enabled:true가 필요합니다. name은 문자·숫자·밑줄로 64자 이내, schema는 교사용 DDL(최대 200,000자)입니다. 접속 비밀번호·서버 비밀값을 요청하거나 설정에 쓰지 마세요.
- structure는 실제 DB에서 확인한 테이블 구조({engine,views,tables:[{name,columns,primaryKey,uniques,foreignKeys}]})이며 data는 테이블 이름별 행 배열(각 셀 문자열 또는 null)입니다. 스키마 변경 시 오래된 구조·데이터가 불일치하지 않도록 교사에게 재구축을 안내하세요. 확인되지 않은 DB 구조를 조회 결과인 것처럼 만들지 마세요.
- 외부 IDE/DB 설정은 전체 객체 교체이므로 read_problem으로 기존 database, java, csharp, editInClassTime 등의 값을 읽고 변경 대상이 아닌 값은 보존하세요. AI는 저장된 정의를 수정할 수 있지만 DB 서버 연결·DDL 실행·검증·데이터 가져오기·IDE 실행은 직접 수행할 수 없습니다.
