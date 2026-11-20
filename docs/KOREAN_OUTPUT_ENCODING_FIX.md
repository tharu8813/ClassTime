# Korean output and grading: Windows CP949 / UTF-8

## Root cause

ClassTime previously converted each `child_process` stdout/stderr data chunk
with `Buffer.toString('utf8')`. On a Korean Windows machine, `System.out` may
write CP949 bytes despite source code being compiled with UTF-8. For example:

- `짝수` in CP949: `C2 A6 BC F6`, which decodes as `¦��`/similar gibberish in UTF-8.
- `홀수` in CP949: `C8 A6 BC F6`, which decodes as `Ȧ��` in UTF-8.

## Fix

1. The Java child is started with `-Dfile.encoding=UTF-8`,
   `-Dstdout.encoding=UTF-8`, `-Dstderr.encoding=UTF-8`, and compatibility
   `-Dsun.stdout.encoding=UTF-8` / `-Dsun.stderr.encoding=UTF-8` for older JDKs.
2. Full raw byte streams are collected before decoding to prevent split multi-
   byte UTF-8 sequences across Node.js data chunks.
3. Decode strict UTF-8 first. If the bytes aren't valid UTF-8 **on Windows**,
   fall back to WHATWG `euc-kr` (CP949-compatible for Korean Windows output).
4. UTF-8 is explicitly passed to `javac -encoding UTF-8` (already present).
5. The same processing covers grading, direct execution, and compiler errors.

## Verification

- Unit tests with original CP949 byte sequences for `짝수`, `홀수` pass.
- UTF-8 Korean buffer-splitting test passes.
- Java code `System.out.println(n % 2 == 0 ? "짝수" : "홀수")`
  passes four grade cases locally.
- Windows Java 17/21 CP949 output still needs a real Windows acceptance test;
  the CI/container uses a Linux JDK 21.

Potential edge case: certain legacy encodings can produce byte sequences that
are also syntactically valid UTF-8. Enforced JVM UTF-8 output is the primary
mechanism; the CP949 decoder is a fallback, not a universal encoding detector.

## v0.2 추가 언어 Windows 인코딩 대응

- Python: 격리 옵션 `-I`가 `PYTHONIOENCODING` 등의 환경변수를 무시하는 문제를 고려하여 실행 인자로 `-X utf8`을 명시합니다.
- C#: 별도 빌드 파일 `ClassTimeConsole.cs`의 `ModuleInitializer`에서 `Console.InputEncoding`과 `Console.OutputEncoding`을 BOM 없는 UTF-8로 설정합니다. 학생 소스 코드는 변경하지 않습니다.
- C/C++: GCC/G++ 빌드에 `-finput-charset=UTF-8` 및 `-fexec-charset=UTF-8`을 추가해 한글 리터럴을 UTF-8로 컴파일하도록 지정합니다.
- Java: 기존 UTF-8 실행 옵션과 Windows CP949 결과 복원 기능을 유지합니다.

참고: 여기서의 인코딩 보정은 문자 출력·채점에 관한 것으로, 학생 코드의 시스템 접근 격리와는 별개입니다.
