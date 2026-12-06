'use strict';
const fsSync = require('node:fs');
const path = require('node:path');

function executableName(file) { return process.platform === 'win32' ? file + '.exe' : file; }
function findTool(name, dirs = []) {
  for (const d of [...dirs, ...(process.env.PATH || '').split(path.delimiter).filter(Boolean)]) {
    try { const file = path.join(d, executableName(name)); if (fsSync.statSync(file).isFile()) return file; } catch {}
  }
  return name;
}
function toolFor(language, name, toolchains = {}) {
  const configured = toolchains[language] || toolchains[name];
  if (typeof configured === 'string') {
    if (fsSync.existsSync(configured) && fsSync.statSync(configured).isDirectory()) return findTool(name, [configured, path.join(configured, 'bin')]);
    return configured;
  }
  if (name === 'java' || name === 'javac') {
    if (toolchains.jdk) return path.join(toolchains.jdk, 'bin', executableName(name));
    return findTool(name, [toolchains.jdk ? path.join(toolchains.jdk, 'bin') : '',
      process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin') : ''].filter(Boolean));
  }
  return findTool(name, [toolchains[name] ? path.join(toolchains[name], 'bin') : ''].filter(Boolean));
}
module.exports = { executableName, toolFor };
