import { describe, expect, it } from 'vitest';
import { Entitlements, ErrorResponse } from '../../../../packages/api-contract/src/index.ts';
import type { SystemDbContext } from '../../src/db/context.ts';
import { DEFAULT_FREE_LAUNCH_NOTICE, normalizeFreeLaunchNotice } from '../../src/services/entitlements.ts';
import { runAutomaticStorageCleanup } from '../../src/services/storage-cleanup.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, type Handler } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

function freeLaunchFakeDb(options: {
  freeLaunchEnabled?: boolean;
  cleanupEnabled?: boolean;
  launchNotice?: string;
  cleanupRow?: Record<string, unknown>;
} = {}) {
  const freeLaunchEnabled = options.freeLaunchEnabled ?? true;
  const cleanupEnabled = options.cleanupEnabled ?? false;
  const routes: Record<string, Handler> = {
    'GET /rest/v1/service_feature_flags': (call) => {
      const code = call.url.searchParams.get('code');
      if (code === 'eq.free_launch_mode') return Response.json([{ enabled: freeLaunchEnabled }]);
      if (code === 'eq.automatic_storage_cleanup') return Response.json([{ enabled: cleanupEnabled }]);
      return Response.json([]);
    },
    'GET /rest/v1/service_launch_policies': () =>
      Response.json([
        {
          code: 'free_open_launch',
          active: true,
          launch_notice: options.launchNotice ?? '비공개 교육 운영 안내',
          max_workspaces: null,
          max_published_workspaces: 5,
          max_students_per_workspace: 40,
          storage_bytes: 200_000_000,
          max_workspace_storage_bytes: 50_000_000,
          max_file_bytes: 10_000_000,
          workspace_history_days: 14,
          student_history_days: 14,
          trash_retention_days: 14,
          backup_retention_days: 30,
          submission_retention_days: 180,
        },
      ]),
    'GET /rest/v1/service_launch_policy_features': () =>
      Response.json([
        { feature_code: 'grading.hidden_tests' },
        { feature_code: 'cloud.schedule_publish' },
        { feature_code: 'authoring.database' },
      ]),
    'POST /rest/v1/rpc/run_storage_retention_cleanup': () =>
      Response.json([
        options.cleanupRow ?? {
          skipped: !cleanupEnabled,
          reason: cleanupEnabled ? 'ok' : 'flag_disabled',
          pruned_workspace_versions: cleanupEnabled ? 2 : 0,
          pruned_student_versions: cleanupEnabled ? 1 : 0,
          pruned_workspace_backups: 0,
          marked_delete_pending: cleanupEnabled ? 1 : 0,
          object_keys_to_delete: cleanupEnabled ? ['workspaces/w1/files/old.bin'] : [],
        },
      ]),
    'POST /rest/v1/rpc/mark_storage_objects_deleted': () => Response.json(1),
  };

  return fakeDb(
    {
      flags: {
        free_launch_mode: freeLaunchEnabled,
        automatic_storage_cleanup: cleanupEnabled,
      },
    },
    routes,
  );
}

function makeSystemCtx(requestId: string, fetcher: typeof fetch): SystemDbContext {
  return {
    requestId,
    isolatedDelete: (storage, key) => storage.delete(key),
    env: {
      SUPABASE_URL: 'http://supabase.test',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_only',
      SUPABASE_SECRET_KEY: 'sb_secret_test_only',
    } as unknown as Env,
    deps: {
      fetch: fetcher,
      now: () => new Date(),
    } as unknown as SystemDbContext['deps'],
  };
}

describe('Phase 8A free launch policy', () => {
  it('normalizes the archived public-launch notice while preserving custom notices and safe defaults', async () => {
    const legacy = '현재 ClassTime 2.0은 정식 출시 기념 무료 공개 기간으로 운영 중이며, 모든 주요 수업·채점·동기화 기능을 결제 없이 이용하실 수 있습니다. 서비스 안정화를 위해 계정별 저장 용량 및 동시 운영 수업 수에는 기본 한도가 적용됩니다. 추후 유료 요금제 또는 정책 변경이 도입될 경우 최소 30일 전에 공지하며, 로컬 수업 파일(.classtime/.classworkspace) 및 기존 학습 기록은 안전하게 보존됩니다.';
    expect(normalizeFreeLaunchNotice(legacy)).toBe(DEFAULT_FREE_LAUNCH_NOTICE);
    expect(normalizeFreeLaunchNotice('   ')).toBe(DEFAULT_FREE_LAUNCH_NOTICE);
    expect(normalizeFreeLaunchNotice(null)).toBe(DEFAULT_FREE_LAUNCH_NOTICE);
    expect(normalizeFreeLaunchNotice('사용자 지정 공지')).toBe('사용자 지정 공지');
    const db = freeLaunchFakeDb({ launchNotice: legacy });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const res = await request('/v1/me/entitlements', { headers: bearer(await signer.sign(validClaims())) });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: unknown };
    const parsed = Entitlements.parse(data);
    expect(parsed.serviceMode).toBe('free_open_launch');
    expect(parsed.launchNotice).toBe(DEFAULT_FREE_LAUNCH_NOTICE);
    expect(parsed.launchNotice).not.toContain('정식 출시 기념');
  });

  it('applies free_launch_mode overrides to GET /v1/me/entitlements without mutating catalog', async () => {
    const db = freeLaunchFakeDb({ freeLaunchEnabled: true });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const res = await request('/v1/me/entitlements', {
      headers: bearer(await signer.sign(validClaims())),
    });

    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: unknown };
    const parsed = Entitlements.parse(data);
    expect(parsed.serviceMode).toBe('free_open_launch');
    expect(parsed.launchNotice).toBe('비공개 교육 운영 안내');
    expect(parsed.planCode).toBe('free');
    expect(parsed.features).toContain('grading.hidden_tests');
    expect(parsed.features).toContain('cloud.schedule_publish');
    expect(parsed.features).toContain('local_editor');
    expect(parsed.limits['storageBytes']).toBe(200_000_000);
    expect(parsed.limits['maxWorkspaceStorageBytes']).toBe(50_000_000);
    expect(parsed.limits['maxFileBytes']).toBe(10_000_000);
    expect(parsed.limits['maxPublishedWorkspaces']).toBe(5);
    expect(parsed.limits['maxStudentsPerWorkspace']).toBe(40);
  });

  it('restores original free catalog limits when free_launch_mode = false', async () => {
    const db = freeLaunchFakeDb({ freeLaunchEnabled: false });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const res = await request('/v1/me/entitlements', {
      headers: bearer(await signer.sign(validClaims())),
    });

    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: unknown };
    const parsed = Entitlements.parse(data);
    expect(parsed.serviceMode).toBe('standard');
    expect(parsed.launchNotice).toBeNull();
    expect(parsed.features).toEqual(['local_editor']);
  });

  it('blocks POST /v1/billing/trial:claim with 403 trial_disabled_during_free_launch when free_launch_mode = true', async () => {
    const db = freeLaunchFakeDb({ freeLaunchEnabled: true });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const res = await request('/v1/billing/trial:claim', {
      method: 'POST',
      headers: {
        ...bearer(await signer.sign(validClaims())),
        'Idempotency-Key': crypto.randomUUID(),
      },
    });

    expect(res.status).toBe(403);
    const err = ErrorResponse.parse(await res.json());
    expect(err.error.code).toBe('trial_disabled_during_free_launch');
  });

  it('rejects uploads exceeding free_launch_mode maxFileBytes (10 MB) with 413 payload_too_large', async () => {
    const db = freeLaunchFakeDb({ freeLaunchEnabled: true });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const body = JSON.stringify({
      purpose: 'workspace_file',
      sizeBytes: 10_000_001,
      sha256: 'a'.repeat(64),
      scope: { workspaceId: '11111111-1111-4111-8111-111111111111' },
    });
    const res = await request('/v1/storage/uploads', {
      method: 'POST',
      headers: {
        ...bearer(await signer.sign(validClaims())),
        'Idempotency-Key': crypto.randomUUID(),
        'Content-Type': 'application/json',
        'Content-Length': String(body.length),
      },
      body,
    });

    expect(res.status).toBe(413);
    const err = ErrorResponse.parse(await res.json());
    expect(err.error.code).toBe('payload_too_large');
  });

  it('runs automatic storage retention cleanup safely based on automatic_storage_cleanup flag', async () => {
    const dbDisabled = freeLaunchFakeDb({ cleanupEnabled: false });
    const deletedKeys: string[] = [];
    const fakeBucket = {
      head: async () => ({ customMetadata: { requestId: 'old.bin' } }),
      delete: async (key: string) => {
        deletedKeys.push(key);
      },
    } as unknown as R2Bucket;

    const { isolatedDelete, ...ordinary } = makeSystemCtx('ordinary', async () => {
      throw Error('Cleanup touched DB without a delete capability');
    });
    expect(await runAutomaticStorageCleanup(ordinary, fakeBucket))
      .toMatchObject({ skipped: true, reason: 'physical_cleanup_disabled' });
    const skipped = await runAutomaticStorageCleanup(makeSystemCtx('req-1', dbDisabled.fetch), fakeBucket);
    expect(skipped.skipped).toBe(true);
    expect(skipped.reason).toBe('flag_disabled');
    expect(deletedKeys).toEqual([]);

    const dbEnabled = freeLaunchFakeDb({ cleanupEnabled: true });
    const executed = await runAutomaticStorageCleanup(makeSystemCtx('req-2', dbEnabled.fetch), fakeBucket);
    expect(executed.skipped).toBe(false);
    expect(executed.prunedWorkspaceVersions).toBe(2);
    expect(executed.prunedStudentVersions).toBe(1);
    expect(executed.deletedR2Objects).toBe(1);
    expect(deletedKeys).toEqual(['workspaces/w1/files/old.bin']);
    expect(executed.markedDeletedRows).toBe(1);
    expect([executed.absentR2Objects, executed.heldR2Objects]).toEqual([0, 0]);
    for (const object of [null, { customMetadata: { requestId: 'foreign' } },
      { customMetadata: { requestId: 'old.bin', restoreJobId: 'held' } },
      { customMetadata: { backupWriteToken: 'archive' } }]) {
      const guarded = freeLaunchFakeDb({ cleanupEnabled: true });
      const result = await runAutomaticStorageCleanup(makeSystemCtx('req-3', guarded.fetch),
        { ...fakeBucket, head: async () => object } as unknown as R2Bucket);
      expect(result.deletedR2Objects).toBe(0);
      expect(result.markedDeletedRows).toBe(0);
      // Absent bytes stay delete_pending (never marked deleted) but are now counted for review.
      expect([result.absentR2Objects, result.heldR2Objects]).toEqual(object === null ? [1, 0] : [0, 1]);
      expect(guarded.callsTo('POST', '/rest/v1/rpc/mark_storage_objects_deleted')).toHaveLength(0);
    }
    expect(deletedKeys).toEqual(['workspaces/w1/files/old.bin']);
    expect(TEST_USER_ID).toBeTruthy();
  });
});
