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
