'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const fsSync = require('node:fs');
const MEMORY = { gcc: 1024 };
const SOURCE = { c: /\.c$/i, cpp: /\.(cpp|cc|cxx|c\+\+)$/i };
// Injected with -include into interactive runs only: Windows' CRT has no line buffering, so without it
// printf("이름: ") stays in the buffer while scanf waits. Grading builds never include it.
const CONSOLE_SHIM = `/* ClassTime: interactive console (docs/RUNTIME_DESIGN.md §3.4) */
#include <stdio.h>
#ifdef __cplusplus
extern "C" {
#endif
static void __attribute__((constructor)) classtime_console_unbuffered(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  setvbuf(stderr, NULL, _IONBF, 0);
}
#ifdef __cplusplus
}
#endif
`;
async function resolve(language, toolchains) {
    const gccRoot = toolchains.c;
    if (!gccRoot || !fsSync.existsSync(gccRoot)) throw new Error('C/C++ 컴파일러(GCC) 실행 환경이 없습니다. 앱 설정 › 실행 환경에서 설치하거나 이 PC의 MinGW GCC를 가져오세요.');
    const inspected = require('../../toolchain/layout.cjs').inspect('c', gccRoot)[0];
    if (!inspected.complete) throw new Error(`GCC 구성이 완전하지 않습니다: ${inspected.missing.join(', ')}`);
    const bin = name => path.join(path.resolve(gccRoot), 'bin', process.platform === 'win32' ? `${name}.exe` : name);
    return { id: `gcc:${inspected.version}:${path.resolve(gccRoot)}`, root: path.resolve(gccRoot), version: inspected.version, compiler: { c: bin('gcc'), cpp: bin('g++') }[language] };

}
async function compile({ language, files, internal, out, toolchain, run, consoleShim, diagnosticsOnly }) {
  let ran;
      // Relative paths, so messages read "main.c:3:5: error: …". Headers are found next to the sources.
      const sources = files.filter(f => SOURCE[language].test(f.path)).map(f => f.path);
      if (!sources.length) return { failure: { ok: false, output: `컴파일할 ${language === 'c' ? '.c' : '.cpp'} 파일이 없습니다.`, diagnostics: [] } };
      const shim = [];
      if (consoleShim) { await fs.writeFile(path.join(internal, 'classtime_console.h'), CONSOLE_SHIM, 'utf8'); shim.push('-include', path.join(internal, 'classtime_console.h')); }
      ran = await run(toolchain.compiler, [language === 'c' ? '-std=c17' : '-std=c++17', '-O0', '-g', '-Wall', '-fdiagnostics-color=never', '-finput-charset=UTF-8', '-fexec-charset=UTF-8',
        ...shim, ...(diagnosticsOnly ? ['-fsyntax-only', ...sources] : ['-static', '-o', path.join(out, 'program.exe'), ...sources, '-lm'])], MEMORY.gcc);

  return { ran };
}
function launch({ work, args }) {
return { binary: path.join(work, '.classtime', 'out', 'program.exe'), roots: [], language: 'native', args };
}
module.exports = { resolve, compile, launch };
