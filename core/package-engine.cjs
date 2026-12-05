'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const tar = require('tar');
const { normalizeWorkspace, validSourcePath } = require('./workspace.cjs');
const { isQuiz, sealQuiz } = require('./quiz.cjs');
const { assessmentIssue, projectAssessment, assertPublicAssessment } = require('./assessment-policy.cjs');

const LIMITS = Object.freeze({ compressed: 25_000_000, expanded: 100_000_000, entries: 5000, file: 10_000_000 });
const sha = value => createHash('sha256').update(value).digest('hex');
const assert = (value, message) => { if (!value) throw new Error(message); };
function validEntry(name) {
  // resx/config/settings/xml/txt/edmx/tt: files of Visual Studio projects solved in an external IDE.
  return validSourcePath(name) && !name.startsWith('@') && /\.(json|md|java|py|c|cpp|h|cs|jar|resx|config|settings|xml|txt|edmx|tt)$/.test(name);
}
// `seal(contentHash)` may add metadata that depends on the content hash (the student signature of a .classresult).
async function encodePackage(kind, entries, metadata = {}, { seal = null } = {}) {
  assert(['classtime.distribution', 'classtime.submission'].includes(kind), '패키지 종류 오류');
  assert(Array.isArray(entries) && entries.length < LIMITS.entries, '패키지 파일 개수 초과');
  const names = new Set(); let total = 0;
  const checked = entries.map(entry => {
    assert(validEntry(entry.path) && entry.path.toLowerCase() !== 'manifest.json' && !names.has(entry.path.toLowerCase()), '패키지 경로 오류/중복');
    assert(kind !== 'classtime.submission' || !entry.path.endsWith('.jar'), '제출 파일에 JAR을 넣을 수 없습니다.');
    names.add(entry.path.toLowerCase());
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    total += data.length;
    assert(data.length <= LIMITS.file && total <= LIMITS.expanded, '패키지 크기 초과');
    return { path: entry.path, data, size: data.length, sha256: sha(data) };
  });
  const files = checked.map(({ path, size, sha256 }) => ({ path, size, sha256 }));
  const contentHash = sha(JSON.stringify(files));
  const manifest = { kind, schemaVersion: 3, id: randomUUID(), createdAt: new Date().toISOString(),
    metadata: seal ? { ...metadata, ...seal(contentHash) } : metadata, files, contentHash };
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-package-'));
  try {
    for (const entry of [...checked, { path: 'manifest.json', data: JSON.stringify(manifest) }]) {
      const target = path.join(root, ...entry.path.split('/'));
      await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, entry.data, { flag: 'wx' });
    }
    const chunks = []; let size = 0;
    for await (const chunk of tar.c({ cwd: root, gzip: true, portable: true, noMtime: true }, ['manifest.json', ...checked.map(e => e.path)])) {
      size += chunk.length; assert(size <= LIMITS.compressed, '압축 파일 크기 초과'); chunks.push(chunk);
    }
    return { buffer: Buffer.concat(chunks), manifest };
  } finally {
    assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep), '임시 패키지 경로 오류');
    await fs.rm(root, { recursive: true, force: true });
  }
}
async function decodePackage(buffer, expectedKind) {
  buffer = Buffer.from(buffer);
  assert(buffer.length <= LIMITS.compressed, '압축 파일 크기 초과');
  let expanded;
  try { expanded = gunzipSync(buffer, { maxOutputLength: LIMITS.expanded }); } catch { throw new Error('손상되었거나 너무 큰 압축 파일'); }
  const entries = new Map(); let size = 0;
  await new Promise((resolve, reject) => {
    const parser = new tar.Parser({ strict: true, onReadEntry(entry) {
      try {
        assert(entry.type === 'File' && validEntry(entry.path) && !entries.has(entry.path.toLowerCase()), '링크·특수 파일·잘못된 경로 또는 중복 파일');
        assert(entries.size < LIMITS.entries && entry.size <= LIMITS.file, '패키지 파일 제한 초과');
        const chunks = []; let length = 0;
        entries.set(entry.path.toLowerCase(), { path: entry.path, data: null });
        entry.on('data', chunk => {
          length += chunk.length; size += chunk.length;
          if (length > LIMITS.file || size > LIMITS.expanded) return parser.abort(new Error('압축 해제 크기 초과'));
          chunks.push(chunk);
        });
        entry.on('end', () => { entries.get(entry.path.toLowerCase()).data = Buffer.concat(chunks); });
      } catch (error) { parser.abort(error); }
    } });
    parser.on('error', reject); parser.on('end', resolve); parser.end(expanded);
  });
  const manifestEntry = entries.get('manifest.json');
  assert(manifestEntry?.data, '패키지 manifest가 없습니다.');
  const manifest = JSON.parse(manifestEntry.data.toString('utf8'));
  assert(manifest.schemaVersion === 3 && manifest.kind === expectedKind && typeof manifest.id === 'string', '지원하지 않는 패키지 버전/종류');
  assert(Array.isArray(manifest.files) && manifest.files.length === entries.size - 1 && manifest.contentHash === sha(JSON.stringify(manifest.files)), 'manifest 파일 목록/해시 오류');
  const declared = new Set();
  for (const file of manifest.files) {
    assert(typeof file.path === 'string' && file.path !== 'manifest.json' && !declared.has(file.path.toLowerCase()), 'manifest 중복 경로');
    declared.add(file.path.toLowerCase());
    const entry = entries.get(file.path.toLowerCase());
    assert(entry?.path === file.path && entry.data?.length === file.size && sha(entry.data) === file.sha256, '파일 해시 또는 크기 불일치');
    assert(expectedKind !== 'classtime.submission' || !file.path.endsWith('.jar'), '제출 JAR은 허용되지 않습니다.');
  }
  entries.delete('manifest.json');
  return { manifest, entries: new Map([...entries.values()].map(e => [e.path, e.data])) };
}
async function createDistribution(raw, contentVersion = 1, { requiredToolchains = [] } = {}) {
  const workspace = normalizeWorkspace(raw);
  assert(Number.isSafeInteger(contentVersion) && contentVersion > 0, '배포 콘텐츠 버전 오류');
  const publicWorkspace = structuredClone(workspace);
  for (const lesson of publicWorkspace.lessons) for (const problem of lesson.problems) {
    problem.teacherNotes = '';
    delete problem.referenceCode;
    const issue = assessmentIssue(problem);
    assert(!issue, issue);
    projectAssessment(problem);
    // Quiz answers travel only as salted hashes (docs/FILE_FORMAT.md "문제 형식"); the teacher's re-grade uses the plaintext.
    if (isQuiz(problem)) problem.quiz = sealQuiz(problem);
  }
  const entries = [{ path: 'workspace/workspace.json', data: JSON.stringify(publicWorkspace) }];
  for (const lesson of publicWorkspace.lessons) for (const problem of lesson.problems) for (const file of problem.files) {
    entries.push({ path: `source/${file.id}.${file.path.split('.').pop()}`, data: file.content });
  }
  for (const lib of publicWorkspace.libraries) entries.push({ path: `libraries/${lib.id}${path.extname(lib.name).toLowerCase()}`, data: Buffer.from(lib.data, 'base64') });
  // R6: which runtimes the lesson needs, with the teacher PC's versions as a hint for offline packs.
  const required = requiredToolchains.filter(r => ['java', 'python', 'csharp', 'c'].includes(r?.language)).slice(0, 10)
    .map(r => ({ language: r.language, version: typeof r.version === 'string' ? r.version.slice(0, 40) : null }));
  return encodePackage('classtime.distribution', entries, { workspaceId: workspace.id, contentVersion, ...(required.length ? { requiredToolchains: required } : {}) });
}
async function readDistribution(buffer) {
  const decoded = await decodePackage(buffer, 'classtime.distribution');
  const workspace = normalizeWorkspace(decoded.entries.get('workspace/workspace.json')?.toString('utf8'));
  assert(decoded.manifest.metadata.workspaceId === workspace.id, '배포 워크스페이스 ID 불일치');
  const expected = new Set(['workspace/workspace.json']);
  for (const lesson of workspace.lessons) for (const problem of lesson.problems) {
    assertPublicAssessment(problem);
    assert(!problem.teacherNotes && !problem.referenceCode, '교사 전용 정보가 포함된 배포 파일');
    assert(!isQuiz(problem) || problem.quiz.sealed, '정답이 그대로 들어 있는 배포 파일');
    for (const file of problem.files) {
      const key = `source/${file.id}.${file.path.split('.').pop()}`; expected.add(key);
      assert(decoded.entries.get(key)?.toString('utf8') === file.content, '시작 코드 불일치');
    }
  }
  for (const lib of workspace.libraries) {
    const key = `libraries/${lib.id}${path.extname(lib.name).toLowerCase()}`; expected.add(key);
    assert(sha(decoded.entries.get(key) || '') === lib.sha256, '라이브러리 해시 불일치');
  }
  assert(decoded.entries.size === expected.size && [...decoded.entries.keys()].every(key => expected.has(key)), '예상하지 못한 배포 파일');
  return { workspace, distribution: decoded.manifest };
}
module.exports = { LIMITS, sha, encodePackage, decodePackage, createDistribution, readDistribution };
