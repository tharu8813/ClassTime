import type { WorkspaceDraft } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import { uuidToOpaqueId } from '../storage/opaque-id.ts';
import { isPublicationQuiz, projectPublicationQuiz } from './publication-quiz.ts';

/**
 * Snapshot manifest builder and 6-digit join code cryptographic helpers
 * (`PUBLICATION_ENROLLMENT_API_CONTRACT.md` §2.2, §3.1).
 */

export interface SnapshotManifestBuildResult {
  studentBytes: Uint8Array;
  studentSha256: string;
  privateBytes: Uint8Array;
  privateSha256: string;
  problems: { problemId: string; gradingVersion: number }[];
  studentDependencyRequestIds: string[];
  privateDependencyRequestIds: string[];
}

const FORBIDDEN_STUDENT_KEYS = new Set([
  'privateMaterials',
  'quizMaterials',
  'privateMaterial',
  'teacherNotes',
  'referenceCode',
  'answerObjectRequestId',
  'answerSha256',
  'gradingSettings',
  'officialOnly',
]);

async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function assertNoPrivateDataInStudentManifest(node: unknown, path = '$'): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      assertNoPrivateDataInStudentManifest(node[i], `${path}[${i}]`);
    }
    return;
  }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_STUDENT_KEYS.has(key)) {
        throw new ApiError('forbidden', {
          details: [{ field: `${path}.${key}`, issue: 'private_data_leak_blocked' }],
        });
      }
      assertNoPrivateDataInStudentManifest(value, `${path}.${key}`);
    }
  }
}

/** Verify the immutable student manifest before restoring selection; never infer it from the mutable draft. */
export async function readSealedLessonIds(bytes: Uint8Array, expected: {
  workspaceId: string; snapshotId: string; sourceDraftRevision: number; sha256: string;
}): Promise<string[]> {
  const invalid = () => new ApiError('upstream_unavailable', { status: 502, details: [{ issue: 'published_selection_unavailable' }] });
  if (!/^[a-f0-9]{64}$/.test(expected.sha256) || await sha256HexBytes(bytes) !== expected.sha256) throw invalid();
  let manifest: unknown;
  try { manifest = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw invalid(); }
  if (!manifest || typeof manifest !== 'object') throw invalid();
  const raw = manifest as Record<string, unknown>;
  const meta = raw['meta'] as Record<string, unknown> | undefined;
  if (raw['format'] !== 'classtime.manifest' || raw['version'] !== 1 || raw['kind'] !== 'publication_student'
    || meta?.['workspaceId'] !== expected.workspaceId || meta?.['snapshotId'] !== expected.snapshotId
    || meta?.['sourceDraftRevision'] !== expected.sourceDraftRevision || !Array.isArray(raw['lessons']) || raw['lessons'].length === 0) throw invalid();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const ids: string[] = [];
  for (const lesson of raw['lessons']) {
    if (!lesson || typeof lesson.id !== 'string' || !uuid.test(lesson.id)) throw invalid();
    ids.push(lesson.id.toLowerCase());
  }
  if (new Set(ids).size !== ids.length) throw invalid();
  return ids;
}

/**
 * Select the complete set of lessons for a new immutable course snapshot.
 * IDs are cloud lesson UUIDs, never local legacy IDs. Preserve original order.
 * Filter before any test hydration, upload or dependency registration.
 */
export function selectSnapshotLessons(draft: WorkspaceDraft, lessonIds: readonly string[]): WorkspaceDraft {
  const selected = new Set(lessonIds.map(id => id.toLowerCase()));
  if (selected.size === 0 || selected.size !== lessonIds.length) {
    throw new ApiError('invalid_request', { details: [{ field: 'lessonIds', issue: 'empty_or_duplicate_selection' }] });
  }
  const lessons = draft.lessons.filter(l => typeof l['id'] === 'string' && selected.has(l['id'].toLowerCase()));
  if (lessons.length !== selected.size) {
    throw new ApiError('invalid_request', { details: [{ field: 'lessonIds', issue: 'unknown_lesson' }] });
  }
  const problems = draft.problems.filter(p => typeof p['lessonId'] === 'string' && selected.has(p['lessonId'].toLowerCase()));
  const populated = new Set(problems.map(p => String(p['lessonId']).toLowerCase()));
  if ([...selected].some(id => !populated.has(id))) {
    throw new ApiError('invalid_request', { details: [{ field: 'lessonIds', issue: 'empty_lesson' }] });
  }
  const problemIds = new Set(problems.map(p => p['id']));
  const belongs = (row: Record<string, unknown>) => problemIds.has(row['problemId']);
  const problemLibraries = draft.problemLibraries.filter(belongs);
  const libraryIds = new Set(problemLibraries.map(row => row['libraryId']));
  return {
    ...draft,
    lessons,
    problems,
    projectNodes: draft.projectNodes.filter(belongs),
    tests: draft.tests.filter(belongs),
    privateMaterials: draft.privateMaterials.filter(belongs),
    problemLibraries,
    libraries: draft.libraries.filter(l => libraryIds.has(l['id'])),
  };
}

export async function buildSnapshotManifests(
  draft: WorkspaceDraft,
  snapshotId: string,
): Promise<SnapshotManifestBuildResult> {
  const problems = Array.isArray(draft.problems) ? draft.problems : [];
  if (problems.length === 0) {
    throw new ApiError('invalid_request', { details: [{ field: 'problems', issue: 'empty_snapshot' }] });
  }

  const problemAssessmentMode = new Map<string, string>();
  const problemRefs: { problemId: string; gradingVersion: number }[] = [];

  for (const raw of problems) {
    const p = raw as Record<string, unknown>;
    const problemId = String(p['id'] ?? '');
    const gradingVersion = Number(p['gradingVersion'] ?? 1);
    const assessmentMode = String(p['assessmentMode'] ?? 'learning');
    problemAssessmentMode.set(problemId, assessmentMode);
    problemRefs.push({ problemId, gradingVersion });
  }

  const quizMaterials: Array<{problemId:string;problemType:string;localProblemId:string;quizPrompt:unknown}> = [];
  const studentProblems = await Promise.all(problems.map(async raw => {
    const p = raw as Record<string,unknown>;
    if (!isPublicationQuiz(p.problemType)) {
      if (p.quizPrompt != null || p.quiz != null) throw new ApiError('invalid_request',{details:[{field:'quizPrompt',issue:'unexpected_quiz'}]});
      return p;
    }
    // Never copy an alternate quiz payload through the generic problem spread.
    if (p.quiz != null) throw new ApiError('invalid_request',{details:[{field:'quizPrompt',issue:'ambiguous_quiz'}]});
    const projected = await projectPublicationQuiz(p);
    quizMaterials.push({problemId:String(p.id),problemType:projected.problemType,localProblemId:projected.localProblemId,quizPrompt:projected.privatePrompt});
    const student:Record<string,unknown> = {...p,quizPrompt:projected.publicPrompt};
    delete student['quiz'];
    if (projected.assessmentMode==='assessment') { delete student['aiHelp']; delete student['aiTutorGuidance']; }
    return student;
  }));
  quizMaterials.sort((a,b)=>a.problemId.localeCompare(b.problemId));

  const rawProjectNodes = Array.isArray(draft.projectNodes) ? draft.projectNodes : [];
  const rawTests = Array.isArray(draft.tests) ? draft.tests : [];
  const rawLibraries = Array.isArray(draft.libraries) ? draft.libraries : [];
  const rawProblemLibraries = Array.isArray(draft.problemLibraries) ? draft.problemLibraries : [];
  const rawPrivateMaterials = Array.isArray(draft.privateMaterials) ? draft.privateMaterials : [];

  const depRequestIds = new Set<string>();

  const studentProjectNodes = rawProjectNodes.map((raw) => {
    const n = raw as Record<string, unknown>;
    const reqId = typeof n['objectRequestId'] === 'string' ? n['objectRequestId'] : null;
    if (reqId) depRequestIds.add(reqId);
    return {
      id: n['id'],
      problemId: n['problemId'],
      legacyId: n['legacyId'] ?? null,
      path: n['path'],
      nodeType: n['nodeType'],
      objectId: reqId ? uuidToOpaqueId(reqId) : null,
      sha256: n['sha256'] ?? null,
      sizeBytes: n['sizeBytes'] ?? null,
      readOnly: Boolean(n['readOnly']),
      allowStudentDelete: Boolean(n['allowStudentDelete']),
      allowStudentRename: Boolean(n['allowStudentRename']),
      requiredGuiForm: n['requiredGuiForm'] ?? null,
    };
  });

  const studentLibraries = rawLibraries.map((raw) => {
    const lib = raw as Record<string, unknown>;
    const reqId = typeof lib['objectRequestId'] === 'string' ? lib['objectRequestId'] : null;
    if (reqId) depRequestIds.add(reqId);
    return {
      id: lib['id'],
      legacyId: lib['legacyId'] ?? null,
      name: lib['name'],
      purpose: lib['purpose'],
      objectId: reqId ? uuidToOpaqueId(reqId) : null,
      sha256: lib['sha256'] ?? null,
      sizeBytes: lib['sizeBytes'] ?? null,
    };
  });

  // Strictly exclude hidden tests, officialOnly tests, and any test belonging to an `assessment` problem.
  const studentTests = rawTests
    .filter((raw) => {
      const t = raw as Record<string, unknown>;
      const problemId = String(t['problemId'] ?? '');
      const mode = problemAssessmentMode.get(problemId) ?? 'learning';
      if (mode === 'assessment') return false;
      if (t['visibility'] === 'hidden') return false;
      if (t['officialOnly'] === true) return false;
      return true;
    })
    .map((raw) => {
      const t = raw as Record<string, unknown>;
      return {
        id: t['id'],
        problemId: t['problemId'],
        legacyId: t['legacyId'] ?? null,
        testType: t['testType'],
        visibility: 'public',
        required: t['required'] !== false,
        weight: t['weight'] ?? 1,
        position: t['position'] ?? 0,
        config: t['config'] ?? {},
      };
    });

  const createdAt = new Date().toISOString();

  const studentManifest = {
    format: 'classtime.manifest',
    version: 1,
    kind: 'publication_student',
    meta: {
      workspaceId: draft.workspace.id,
      snapshotId,
      sourceDraftRevision: Number(draft.workspace.draftRevision),
      createdAt,
    },
    workspace: {
      id: draft.workspace.id,
      title: draft.workspace.title,
      description: draft.workspace.description,
      settings: draft.workspace.settings,
      sourceSchemaVersion: draft.workspace.sourceSchemaVersion,
    },
    lessons: draft.lessons,
    problems: studentProblems,
    projectNodes: studentProjectNodes,
    tests: studentTests,
    libraries: studentLibraries,
    problemLibraries: rawProblemLibraries,
  };

  assertNoPrivateDataInStudentManifest(studentManifest);

  const privateManifest = {
    format: 'classtime.manifest',
    version: 1,
    kind: 'publication_private',
    meta: {
      workspaceId: draft.workspace.id,
      snapshotId,
      sourceDraftRevision: Number(draft.workspace.draftRevision),
      createdAt,
    },
    privateMaterials: rawPrivateMaterials,
    ...(quizMaterials.length ? {quizMaterials} : {}),
    hiddenTests: rawTests.filter((raw) => {
      const t = raw as Record<string, unknown>;
      const mode = problemAssessmentMode.get(String(t['problemId'] ?? '')) ?? 'learning';
      return mode === 'assessment' || t['visibility'] === 'hidden' || t['officialOnly'] === true;
    }),
  };

  const privateDeps = new Set<string>();
  for (const material of privateManifest.privateMaterials) {
    const id=material['answerObjectRequestId'];
    if(typeof id==='string') privateDeps.add(id.toLowerCase());
  }
  for (const test of privateManifest.hiddenTests) {
    const id=test['objectRequestId'];
    if(typeof id==='string') privateDeps.add(id.toLowerCase());
  }
  const encoder = new TextEncoder();
  const studentBytes = encoder.encode(JSON.stringify(studentManifest));
  const privateBytes = encoder.encode(JSON.stringify(privateManifest));

  const [studentSha256, privateSha256] = await Promise.all([
    sha256HexBytes(studentBytes),
    sha256HexBytes(privateBytes),
  ]);

  return {
    studentBytes,
    studentSha256,
    privateBytes,
    privateSha256,
    problems: problemRefs,
    studentDependencyRequestIds: [...depRequestIds],
    privateDependencyRequestIds: [...privateDeps],
  };
}

/**
 * Uniformly samples a 6-digit numeric join code (`000000`–`999999`) via rejection sampling.
 */
export function generateSixDigitJoinCode(): string {
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    const val = buf[0]!;
    if (val < limit) {
      return String(val % 1_000_000).padStart(6, '0');
    }
  }
}

/**
 * Computes lowercase 64-char hex HMAC-SHA256 of a 6-digit join code using `JOIN_CODE_HMAC_SECRET`.
 * Fails closed with 503 if the secret is missing.
 */
export async function hmacJoinCode(secret: string | undefined, code: string): Promise<string> {
  if (!secret || secret.trim().length === 0) {
    throw new ApiError('upstream_unavailable', {
      status: 503,
      cause: new Error('JOIN_CODE_HMAC_SECRET binding missing'),
    });
  }
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(code));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
