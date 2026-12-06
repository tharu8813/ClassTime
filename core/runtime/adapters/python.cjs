'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const fsSync = require('node:fs');
const MEMORY = { python: 512 };
function pythonEntry(files, preferred) {
  const py = files.filter(f => f.path.endsWith('.py'));
  return (preferred && py.find(f => f.path === preferred)) || py.find(f => f.path === 'main.py') || py.find(f => /^[^/]+\.py$/.test(f.path)) || py[0] || null;
}

async function resolve(language, toolchains) {
  const root = toolchains[language];
  if (!root || !fsSync.existsSync(root)) {
    const label = language === 'python' ? 'Python' : '.NET SDK';
    throw new Error(`${label} 실행 환경이 없습니다. 앱 설정 › 실행 환경에서 설치하거나 이 PC의 ${label}을(를) 가져오세요.`);
  }
    const version = require('../../toolchain/layout.cjs').inspect(language, root)[0].version;
    return { id: `python:${version}:${path.resolve(root)}`, root: path.resolve(root), version, python: path.join(root, process.platform === 'win32' ? 'python.exe' : 'bin/python3') };

}
async function compile({ files, work, toolchain, run }) {
  let ran;
      // Syntax check only (nothing is written): markers before the program runs.
      const sources = files.filter(f => f.path.endsWith('.py')).map(f => f.path);
      if (!sources.length) return { failure: { ok: false, output: '실행할 .py 파일이 없습니다.', diagnostics: [] } };
      // Report only the SyntaxError (file, line, caret), not this checker's own traceback frames.
      const check = ['import sys, traceback', 'bad = 0', 'for f in sys.argv[1:]:', '    try:', "        compile(open(f, encoding='utf-8').read(), f, 'exec')",
        '    except SyntaxError as e:', '        bad = 1', "        sys.stderr.write(''.join(traceback.format_exception_only(type(e), e)))", 'sys.exit(bad)'].join('\n');
      ran = await run(toolchain.python, ['-I', '-B', '-X', 'utf8', '-c', check, ...sources], MEMORY.python);

  return { ran };
}
function launch({ language, files, toolchain, config, args, work }) {
        const entry = pythonEntry(files, config.entry);
        if (!entry) throw new Error('실행할 .py 파일이 없습니다.');
        // -u: unbuffered, so prompts appear before input(); -E -s instead of -I keeps the script folder on sys.path (R2).
        return { binary: toolchain.python, roots: [toolchain.root], language, args: ['-E', '-s', '-B', ...(config.batch ? [] : ['-u']), '-X', 'utf8', path.join(work, ...entry.path.split('/')), ...args] };

}
module.exports = { resolve, compile, launch, pythonEntry };
