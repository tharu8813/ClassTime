---
name: external-ide
description: Java Eclipse 및 C# Visual Studio 프로젝트 설정
---

# 외부 IDE
- externalIde: {enabled:true, editInClassTime:false, projectName?, csharp:{framework:"v4.7.2"|"v4.8"|"v4.8.1",efModel:"student"|"provided",projectType:"console"|"windows-forms"}, java:{compliance:12,windowBuilder:true,projectType:"console"|"swing"}}. C#은 Visual Studio, Java는 Eclipse로 자동 연결됩니다. Java 콘솔은 Main.java, Swing은 실행 클래스와 화면 클래스의 패키지 경로 및 settings.mainClass를 일치시키세요. C# 콘솔과 화면 프로젝트의 projectType을 명시하고, 화면 프로젝트는 Program.cs, Form 클래스, Designer.cs, resx 구조로 준비하세요. 외부 IDE를 요청하면 각 코드 문제에 externalIde.enabled:true와 해당 언어를 설정하세요. projectName은 문자 또는 밑줄로 시작하는 문자·숫자·밑줄 64자 이내입니다.
