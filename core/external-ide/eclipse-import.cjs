'use strict';
// Eclipse has no command-line import. ClassTime compiles a tiny plug-in against the Eclipse
// the student actually has and puts classtime.import_1.0.0.jar in that Eclipse's dropins folder.
// The plug-in watches the workspace for .classtime-import and opens that project. With no marker
// it does nothing. See docs/COMPETITION_DESIGN.md §3.2.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');

const PLUGIN_VERSION = '1';
const JAR_NAME = 'classtime.import_1.0.0.jar';
const IMPORT_MARKER = '.classtime-import';
const IMPORT_RESULT = '.classtime-import-result';

const PLUGIN_JAVA = `package classtime;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

import org.eclipse.core.resources.IProject;
import org.eclipse.core.resources.IProjectDescription;
import org.eclipse.core.resources.IWorkspace;
import org.eclipse.core.resources.ResourcesPlugin;
import org.eclipse.core.runtime.IPath;
import org.eclipse.core.runtime.IProgressMonitor;
import org.eclipse.core.runtime.IStatus;
import org.eclipse.core.runtime.Path;
import org.eclipse.core.runtime.Status;
import org.eclipse.core.runtime.jobs.Job;
import org.eclipse.ui.IStartup;

public class ImportStartup implements IStartup {
  public void earlyStartup() {
    Job job = new Job("ClassTime project import") {
      protected IStatus run(IProgressMonitor monitor) {
        importMarkedProject();
        schedule(1000);
        return Status.OK_STATUS;
      }
    };
    job.setSystem(true);
    job.schedule(400);
  }

  static void importMarkedProject() {
    IWorkspace workspace = ResourcesPlugin.getWorkspace();
    File root = workspace.getRoot().getLocation().toFile();
    File marker = new File(root, "${IMPORT_MARKER}");
    if (!marker.isFile()) return;
    String projectDir;
    try {
      projectDir = new String(Files.readAllBytes(marker.toPath()), StandardCharsets.UTF_8).trim();
    } catch (Exception error) {
      writeResult(root, "error\\n" + error.getMessage());
      return;
    }
    if (!marker.delete()) return;
    if (projectDir.length() == 0) return;
    try {
      IPath descriptionPath = new Path(projectDir).append(".project");
      IProjectDescription description = workspace.loadProjectDescription(descriptionPath);
      IProject project = workspace.getRoot().getProject(description.getName());
      if (!project.exists()) project.create(description, null);
      if (!project.isOpen()) project.open(null);
      writeResult(root, "ok\\n" + description.getName());
    } catch (Exception error) {
      writeResult(root, "error\\n" + String.valueOf(error.getMessage()));
    }
  }

  static void writeResult(File root, String text) {
    try {
      Files.write(new File(root, "${IMPORT_RESULT}").toPath(), text.getBytes(StandardCharsets.UTF_8));
    } catch (Exception ignored) {}
  }
}
`;

const MANIFEST = `Manifest-Version: 1.0
Bundle-ManifestVersion: 2
Bundle-Name: ClassTime Import
Bundle-SymbolicName: classtime.import;singleton:=true
Bundle-Version: 1.0.0
Bundle-RequiredExecutionEnvironment: JavaSE-1.8
Require-Bundle: org.eclipse.ui.workbench,org.eclipse.core.runtime,org.eclipse.core.resources,org.eclipse.core.jobs,org.eclipse.equinox.common
Bundle-ActivationPolicy: lazy
`;

const PLUGIN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<?eclipse version="3.4"?>
<plugin>
  <extension point="org.eclipse.ui.startup">
    <startup class="classtime.ImportStartup"/>
  </extension>
</plugin>
`;

function parseImportResult(text) {
  const lines = String(text || '').split(/\r?\n/);
  if (lines[0] === 'ok') return { ok: true, message: lines[1] || '' };
  if (lines[0] === 'error') return { ok: false, message: lines.slice(1).join('\n') || '가져오지 못했습니다.' };
  return null;
}
function projectRegistered(eclipseWorkspace, name) {
  return fs.existsSync(path.join(eclipseWorkspace, '.metadata', '.plugins', 'org.eclipse.core.resources', '.projects', name));
}
function workspaceLocked(eclipseWorkspace) {
  const lock = path.join(eclipseWorkspace, '.metadata', '.lock');
  if (!fs.existsSync(lock)) return false;
  let fd;
  try { fd = fs.openSync(lock, 'r+'); return false; }
  catch (error) { return error?.code === 'EBUSY' || error?.code === 'EPERM'; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already closed */ } }
}

function crc32(buffer) {
  let c = ~0;
  for (const byte of buffer) {
    c ^= byte;
    for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
/** Uncompressed zip. JAR needs META-INF/MANIFEST.MF as the first entry. */
function zipStore(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8'), data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt32LE(crc, 16);
    directory.writeUInt32LE(data.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt32LE(offset, 42);
    parts.push(local, name, data);
    central.push(directory, name);
    offset += local.length + name.length + data.length;
  }
  const centralDir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralDir, end]);
}

function fileUrlToPath(spec) {
  if (!spec?.startsWith('file:')) return null;
  const rest = decodeURIComponent(spec.replace(/^file:\/*/, ''));
  return /^[A-Za-z]:/.test(rest) || rest.startsWith('/') ? rest : null;
}
/** Eclipse Installer keeps bundles in a shared p2 pool; bundles.info points at them. */
function bundleDirectories(eclipseExe) {
  const root = path.dirname(eclipseExe);
  const dirs = new Set([path.join(root, 'plugins')]);
  let text = '';
  try { text = fs.readFileSync(path.join(root, 'configuration', 'org.eclipse.equinox.simpleconfigurator', 'bundles.info'), 'utf8'); } catch { return [...dirs]; }
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const spec = line.split(',')[2];
    const file = spec?.startsWith('file:') ? fileUrlToPath(spec) : spec ? path.resolve(root, spec) : null;
    if (file && fs.existsSync(file)) dirs.add(path.dirname(file));
  }
  return [...dirs];
}
function pluginJars(directories) {
  const entries = [];
  for (const dir of (Array.isArray(directories) ? directories : [directories]).filter(Boolean)) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) entries.push({ name, file: path.join(dir, name) });
  }
  const required = ['org.eclipse.ui.workbench_', 'org.eclipse.core.resources_', 'org.eclipse.core.runtime_', 'org.eclipse.core.jobs_', 'org.eclipse.equinox.common_'];
  const jars = [], missing = [];
  for (const prefix of [...required, 'org.eclipse.osgi_']) {
    const hit = entries.filter(entry => entry.name.startsWith(prefix)).sort((a, b) => a.name.localeCompare(b.name)).at(-1);
    if (hit) jars.push(hit.file);
    else if (required.includes(prefix)) missing.push(prefix.slice(0, -1));
  }
  return { jars, missing };
}

function run(file, args) {
  return new Promise(resolve => execFile(file, args, { windowsHide: true, timeout: 60_000, maxBuffer: 4_000_000 },
    (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || error?.message || '') })));
}

function findJavac(explicit) {
  const file = process.platform === 'win32' ? 'javac.exe' : 'javac';
  if (explicit && fs.existsSync(explicit)) return explicit;
  const roots = [process.env.JAVA_HOME, path.join(__dirname, '..', '..', 'vendor', 'jdk')];
  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    roots.push(path.join(programFiles, 'Java'), path.join(programFiles, 'Eclipse Adoptium'));
  }
  const queue = roots.filter(Boolean).map(dir => ({ dir, depth: 0 }));
  const seen = new Set();
  while (queue.length) {
    const { dir, depth } = queue.shift();
    if (seen.has(dir)) continue;
    seen.add(dir);
    const hit = path.join(dir, 'bin', file);
    if (fs.existsSync(hit)) return hit;
    if (depth >= 2) continue;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== 'bin' && entry.name !== 'lib' && entry.name !== 'jmods') queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
    }
  }
  return null;
}

async function compileImportPlugin({ javac, pluginsDir, eclipseExe, jarPath }) {
  const found = pluginJars(pluginsDir ? [pluginsDir] : bundleDirectories(eclipseExe));
  if (found.missing.length) throw new Error(`이 Eclipse에서 ${found.missing[0]} 플러그인을 찾지 못했습니다.`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-eclipse-import-'));
  try {
    const source = path.join(work, 'ImportStartup.java');
    const classes = path.join(work, 'classes');
    fs.mkdirSync(classes, { recursive: true });
    fs.writeFileSync(source, PLUGIN_JAVA);
    const common = ['-encoding', 'UTF-8', '-cp', found.jars.join(path.delimiter), '-d', classes, source];
    // Class file 55 loads in Eclipse 2020-12 (Java 11) and in current Eclipse.
    let compiled = await run(javac, ['--release', '11', ...common]);
    if (compiled.code !== 0) compiled = await run(javac, ['-source', '11', '-target', '11', ...common]);
    if (compiled.code !== 0) throw new Error(compiled.stderr.trim().split('\n').at(-1) || 'javac 실패');
    const files = [{ name: 'META-INF/MANIFEST.MF', data: MANIFEST.replace(/\n/g, '\r\n') }, { name: 'plugin.xml', data: PLUGIN_XML }];
    const walk = (dir, prefix) => {
      for (const name of fs.readdirSync(dir)) {
        const absolute = path.join(dir, name);
        if (fs.statSync(absolute).isDirectory()) walk(absolute, `${prefix}${name}/`);
        else files.push({ name: `${prefix}${name}`, data: fs.readFileSync(absolute) });
      }
    };
    walk(classes, '');
    fs.mkdirSync(path.dirname(jarPath), { recursive: true });
    fs.writeFileSync(jarPath, zipStore(files));
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

/**
 * Make sure this Eclipse can import a ClassTime project. Writes one jar into dropins.
 * @returns {{ ok: boolean, clean?: boolean, reason?: string }}
 */
async function ensureEclipseImportPlugin({ eclipseExe, userData, javac }) {
  if (!eclipseExe || !fs.existsSync(eclipseExe)) return { ok: false, reason: 'Eclipse 실행 파일이 없습니다.' };
  const eclipseRoot = path.dirname(eclipseExe);
  const compiler = typeof javac === 'function' ? await javac() : (javac || findJavac());
  if (!compiler) return { ok: false, reason: 'JDK(javac)를 찾지 못했습니다.' };
  const built = path.join(userData, 'eclipse-import', JAR_NAME);
  const stamp = path.join(userData, 'eclipse-import', 'version');
  let currentStamp = '';
  try { currentStamp = fs.readFileSync(stamp, 'utf8'); } catch { /* first build */ }
  try {
    if (!fs.existsSync(built) || currentStamp !== PLUGIN_VERSION) {
      await compileImportPlugin({ javac: compiler, eclipseExe, jarPath: built });
      fs.mkdirSync(path.dirname(stamp), { recursive: true });
      fs.writeFileSync(stamp, PLUGIN_VERSION);
    }
  } catch (error) { return { ok: false, reason: error.message }; }
  const dropins = path.join(eclipseRoot, 'dropins');
  const installed = path.join(dropins, JAR_NAME);
  let clean = false;
  try {
    fs.mkdirSync(dropins, { recursive: true });
    const same = fs.existsSync(installed) && fs.readFileSync(installed).equals(fs.readFileSync(built));
    if (!same) { fs.copyFileSync(built, installed); clean = true; }
  } catch (error) {
    if (!fs.existsSync(installed)) return { ok: false, reason: 'Eclipse 폴더에 가져오기 기능을 넣지 못했습니다. Eclipse를 종료한 뒤 다시 시도하세요.' };
  }
  return { ok: true, clean };
}

module.exports = {
  PLUGIN_JAVA, MANIFEST, PLUGIN_XML, JAR_NAME, IMPORT_MARKER, IMPORT_RESULT, PLUGIN_VERSION,
  parseImportResult, projectRegistered, workspaceLocked, zipStore, pluginJars, bundleDirectories, findJavac, compileImportPlugin, ensureEclipseImportPlugin
};
