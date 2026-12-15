import { z } from 'zod';
import { Timestamp, Uuid } from './common.ts';
import { OpaqueId } from './storage.ts';

export const LEGACY_ID = /^[A-Za-z0-9_-]{1,100}$/;
export const WORKSPACE_PERMISSIONS = ['owner', 'edit', 'grade', 'clone'] as const;
export const PROBLEM_TYPES = ['choice', 'blank', 'short', 'theory', 'console', 'method', 'class'] as const;
export const CODE_LANGUAGES = ['java', 'python', 'c', 'cpp', 'csharp'] as const;
export const DIFFICULTIES = ['beginner', 'intermediate', 'advanced'] as const;
export const ASSESSMENT_MODES = ['learning', 'assignment', 'assessment'] as const;
export const TEST_TYPES = ['console', 'method', 'junit', 'unittest', 'gui'] as const;
export const TEST_VISIBILITIES = ['public', 'hidden'] as const;
export const LIBRARY_PURPOSES = ['junit', 'classpath', 'assembly'] as const;

export const DRAFT_ENTITY_TYPES = [
  'workspace',
  'lesson',
  'problem',
  'project_node',
  'test',
  'library',
  'problem_library',
  'private_material',
] as const;

export const DRAFT_OPS = ['upsert', 'delete', 'move'] as const;

/** `components.schemas.WorkspaceCreate` */
export const WorkspaceCreate = z.strictObject({
  title: z.string().trim().min(1).max(150),
  description: z.string().max(20000).optional(),
  localWorkspaceId: z.string().regex(LEGACY_ID).optional(),
  organizationId: Uuid.nullable().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  sourceSchemaVersion: z.int().min(1).max(3).optional(),
});
export type WorkspaceCreate = z.infer<typeof WorkspaceCreate>;

/** `components.schemas.WorkspacePatch` */
export const WorkspacePatch = z
  .strictObject({
    title: z.string().trim().min(1).max(150).optional(),
    description: z.string().max(20000).optional(),
    localWorkspaceId: z.string().regex(LEGACY_ID).nullable().optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
    sourceSchemaVersion: z.int().min(1).max(3).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field is required' });
export type WorkspacePatch = z.infer<typeof WorkspacePatch>;

/** `components.schemas.WorkspaceCloneRequest` */
export const WorkspaceCloneRequest = z.strictObject({
  title: z.string().trim().min(1).max(150).optional(),
  localWorkspaceId: z.string().regex(LEGACY_ID).optional(),
  organizationId: Uuid.nullable().optional(),
});
export type WorkspaceCloneRequest = z.infer<typeof WorkspaceCloneRequest>;

/** `components.schemas.LanguageCount`: code problems per language, for the language bar in the lecture lists. */
export const LanguageCount = z.object({
  language: z.enum(CODE_LANGUAGES),
  problems: z.int().min(1),
});
export type LanguageCount = z.infer<typeof LanguageCount>;

/** `components.schemas.Workspace` */
export const Workspace = z.object({
  id: Uuid,
  title: z.string(),
  description: z.string(),
  organizationId: Uuid.nullable(),
  localWorkspaceId: z.string().nullable(),
  sourceSchemaVersion: z.int().nullable(),
  settings: z.record(z.string(), z.unknown()),
  draftRevision: z.int().min(1),
  permissions: z.array(z.enum(WORKSPACE_PERMISSIONS)),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  deletedAt: Timestamp.nullable(),
  languages: z.array(LanguageCount).optional(),
});
export type Workspace = z.infer<typeof Workspace>;

/** `components.schemas.WorkspaceCloneResult` */
export const WorkspaceCloneResult = z.object({
  workspace: Workspace,
  skippedObjectCount: z.int().min(0),
});
export type WorkspaceCloneResult = z.infer<typeof WorkspaceCloneResult>;

/** `components.schemas.WorkspaceTrashEntry` */
export const WorkspaceTrashEntry = z.object({
  workspaceId: Uuid,
  title: z.string(),
  organizationId: Uuid.nullable(),
  draftRevision: z.int().min(1),
  deletedAt: Timestamp,
  retainUntil: Timestamp,
  canRestore: z.boolean(),
});
export type WorkspaceTrashEntry = z.infer<typeof WorkspaceTrashEntry>;

/** `components.schemas.WorkspacePurgeResult` */
export const WorkspacePurgeResult = z.object({
  workspaceId: Uuid,
  purgedAt: Timestamp,
});
export type WorkspacePurgeResult = z.infer<typeof WorkspacePurgeResult>;

/** `components.schemas.WorkspaceVersionCreate` */
export const WorkspaceVersionCreate = z.strictObject({
  objectId: OpaqueId,
  label: z.string().max(150).optional(),
});
export type WorkspaceVersionCreate = z.infer<typeof WorkspaceVersionCreate>;

/** `components.schemas.WorkspaceVersion` */
export const WorkspaceVersion = z.object({
  id: Uuid,
  workspaceId: Uuid,
  draftRevision: z.int().min(1),
  objectId: OpaqueId,
  label: z.string(),
  createdBy: Uuid,
  createdAt: Timestamp,
  retainUntil: Timestamp,
  canRestore: z.boolean(),
});
export type WorkspaceVersion = z.infer<typeof WorkspaceVersion>;

/** `components.schemas.WorkspaceDraft` */
export const WorkspaceDraft = z.object({
  workspace: Workspace,
  lessons: z.array(z.record(z.string(), z.unknown())),
  problems: z.array(z.record(z.string(), z.unknown())),
  projectNodes: z.array(z.record(z.string(), z.unknown())),
  tests: z.array(z.record(z.string(), z.unknown())),
  libraries: z.array(z.record(z.string(), z.unknown())),
  problemLibraries: z.array(z.record(z.string(), z.unknown())),
  privateMaterials: z.array(z.record(z.string(), z.unknown())),
});
export type WorkspaceDraft = z.infer<typeof WorkspaceDraft>;

/** `components.schemas.DraftChangeBatch` */
export const DraftChangeBatch = z.strictObject({
  changes: z
    .array(
      z.strictObject({
        op: z.enum(DRAFT_OPS),
        entity: z.enum(DRAFT_ENTITY_TYPES),
        id: Uuid.optional(),
        legacyId: z.string().regex(LEGACY_ID).optional(),
        fields: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .min(1)
    .max(500),
});
export type DraftChangeBatch = z.infer<typeof DraftChangeBatch>;

/** `components.schemas.DraftSyncResult` */
export const DraftSyncResult = z.object({
  draftRevision: z.int().min(1),
  updatedAt: Timestamp,
  idMap: z.record(z.string(), Uuid),
});
export type DraftSyncResult = z.infer<typeof DraftSyncResult>;
