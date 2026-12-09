const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), fsSync = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawnSync } = require('node:child_process');
const { resolveJavaHome, parseJavaHome, probeJavaHome } = require('../core/runtime/java-home.cjs');
const { executableName } = require('../core/runtime/tool-resolver.cjs');

const JAVAC = executableName('javac'), JAVA = executableName('java');

// <root>/Common Files/Oracle/Java/javapath/javac(.exe) is Oracle's launcher shim: two levels up is
// <root>/Common Files/Oracle/Java, which has no bin folder. <root>/jdk is the real JDK it launches.
async function layout() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-java-home-'));
  const shimDir = path.join(root, 'Common Files', 'Oracle', 'Java', 'javapath');
  const jdk = path.join(root, 'jdk'), other = path.join(root, 'other-jdk');
  for (const dir of [shimDir, path.join(jdk, 'bin'), path.join(other, 'bin')]) await fs.mkdir(dir, { recursive: true });
  for (const file of [path.join(shimDir, JAVAC), path.join(shimDir, JAVA), path.join(jdk, 'bin', JAVAC), path.join(jdk, 'bin', JAVA),
    path.join(other, 'bin', JAVAC), path.join(other, 'bin', JAVA)]) await fs.writeFile(file, '');
  await fs.writeFile(path.join(jdk, 'release'), 'JAVA_VERSION="21.0.1"\n');
  return { root, shim: path.join(shimDir, JAVAC), shimJava: path.join(shimDir, JAVA), jdk: await fs.realpath(jdk), other: await fs.realpath(other),
    cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}
const none = { env: {}, bundled: path.join(os.tmpdir(), 'ct-no-such-jdk') };

test('일반 JDK 설치는 bin 두 단계 위를 그대로 쓰고 JVM을 묻지 않는다', async () => {
  const t = await layout();
  try {
    let asked = 0;
    const home = await resolveJavaHome(path.join(t.jdk, 'bin', JAVAC), { ...none, probe: async () => { asked++; return t.other; } });
    assert.equal(home, t.jdk);
    assert.equal(asked, 0);
  } finally { await t.cleanup(); }
});

test('Oracle javapath 심은 JVM이 알려 준 java.home으로 실제 JDK를 찾는다', async () => {
  const t = await layout();
  try {
    const asked = [];
    const home = await resolveJavaHome(t.shim, { ...none, probe: async binary => { asked.push(binary); return t.jdk; } });
    assert.equal(home, t.jdk);
    assert.deepEqual(asked, [t.shim]);
    assert.notEqual(home, path.join(t.root, 'Common Files', 'Oracle', 'Java'));
    assert.ok(fsSync.existsSync(path.join(home, 'bin', JAVA)));
    assert.equal(await resolveJavaHome(t.shimJava, { ...none, probe: async () => t.jdk }), t.jdk);
  } finally { await t.cleanup(); }
});

test('심에서 JVM을 묻지 못하면 JAVA_HOME, 그다음 내장 JDK를 쓴다', async () => {
  const t = await layout();
  try {
    const failing = async () => { throw new Error('probe failed'); };
    assert.equal(await resolveJavaHome(t.shim, { probe: failing, env: { JAVA_HOME: t.other }, bundled: t.jdk }), t.other);
    assert.equal(await resolveJavaHome(t.shim, { probe: async () => null, env: {}, bundled: t.jdk }), t.jdk);
    // A java.home without javac (a JRE) does not count.
    await fs.rm(path.join(t.other, 'bin', JAVAC));
    assert.equal(await resolveJavaHome(t.shim, { probe: async () => t.other, env: {}, bundled: t.jdk }), t.jdk);
    // Nothing found: the old two-levels-up guess, so the caller reports the missing binary as before.
    assert.equal(await resolveJavaHome(t.shim, { probe: async () => null, ...none }),
      path.join(await fs.realpath(t.root), 'Common Files', 'Oracle', 'Java'));
  } finally { await t.cleanup(); }
});

test('-XshowSettings:properties 출력에서 java.home을 읽는다', () => {
  const output = 'Property settings:\n    file.encoding = UTF-8\n    java.home = C:\\Program Files\\Java\\jdk-21\r\n    java.version = 21.0.1\n';
  assert.equal(parseJavaHome(output), 'C:\\Program Files\\Java\\jdk-21');
  assert.equal(parseJavaHome('openjdk version "21"'), null);
});

const pathJavac = (() => {
  const found = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['javac'], { encoding: 'utf8', windowsHide: true });
  return found.status === 0 ? found.stdout.split(/\r?\n/)[0].trim() : '';
})();
test('PATH의 javac(심 포함)로 javac가 있는 실제 JDK 홈을 찾는다', { skip: pathJavac ? false : 'PATH에 javac 없음' }, async () => {
  const probed = await probeJavaHome(pathJavac);
  assert.ok(probed && fsSync.existsSync(path.join(probed, 'bin', JAVA)), `java.home: ${probed}`);
  const home = await resolveJavaHome(pathJavac);
  assert.ok(fsSync.existsSync(path.join(home, 'bin', JAVAC)), `JDK home: ${home}`);
  assert.ok(fsSync.existsSync(path.join(home, 'bin', JAVA)), `JDK home: ${home}`);
});
