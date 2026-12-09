'use strict';
// Finds the JDK home that owns a `java`/`javac` binary. For a normal install the binary lives in <home>/bin,
// so its real path two levels up is the home. A launcher shim breaks that: Oracle's installer puts
// `C:\Program Files\Common Files\Oracle\Java\javapath\{java,javac}.exe` on PATH, and those resolve to
// `...\Oracle\Java\javapath_target_<n>\javac.exe`, whose "home" has no bin folder. Then the JVM is asked
// for its own `java.home`, and JAVA_HOME and the bundled JDK are the fallbacks.
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { executableName } = require('./tool-resolver.cjs');

const PROBE_TIMEOUT_MS = 10000;
const probed = new Map();

async function hasBinary(home, name) {
  if (!home) return false;
  try { return (await fs.stat(path.join(home, 'bin', name))).isFile(); } catch { return false; }
}

// The JVM that runs the binary prints its system properties, `java.home` among them, on stderr.
// javac takes JVM options with a -J prefix.
function probeJavaHome(binary) {
  const javac = /^javac(\.exe)?$/i.test(path.basename(binary));
  const args = javac ? ['-J-XshowSettings:properties', '-version'] : ['-XshowSettings:properties', '-version'];
  return new Promise(resolve => {
    execFile(binary, args, { timeout: PROBE_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve(parseJavaHome(`${stderr || ''}\n${stdout || ''}`));
    });
  });
}

function parseJavaHome(text) {
  const match = /^\s*java\.home\s*=\s*(.+?)\s*$/m.exec(String(text || ''));
  return match ? match[1] : null;
}

/**
 * @param {string} binary path of `java` or `javac` (as found on PATH or configured)
 * @param {{ probe?: (binary: string) => Promise<string|null>, env?: NodeJS.ProcessEnv, bundled?: string }} [options]
 * @returns {Promise<string>} the JDK home; for an unresolvable shim, the two-levels-up guess as before
 */
async function resolveJavaHome(binary, { probe = probeJavaHome, env = process.env, bundled = path.join(__dirname, '..', '..', 'vendor', 'jdk') } = {}) {
  const base = path.basename(binary), name = path.extname(base) ? base : executableName(base);
  const real = await fs.realpath(binary).catch(() => binary);
  const derived = path.dirname(path.dirname(real));
  if (await hasBinary(derived, name)) return derived;
  const key = path.resolve(real).toLowerCase();
  if (probe === probeJavaHome && probed.has(key)) return probed.get(key);
  let home = null;
  for (const candidate of [() => probe(binary), () => env.JAVA_HOME, () => bundled]) {
    const value = await Promise.resolve().then(candidate).catch(() => null);
    if (value && await hasBinary(value, name)) { home = path.resolve(await fs.realpath(value).catch(() => value)); break; }
  }
  if (!home) return derived;
  if (probe === probeJavaHome) probed.set(key, home);
  return home;
}

module.exports = { resolveJavaHome, parseJavaHome, probeJavaHome };
