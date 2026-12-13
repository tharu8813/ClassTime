import { describe, expect, it, vi } from 'vitest';
import { MAX_REVIEW_BACKUP_ARCHIVE_BYTES } from '../../src/services/backup-archive.ts';
import {
  decryptReviewBackupArchive, encryptReviewBackupArchive, importReviewBackupMasterKey, reviewEncryptedBackupSize,
} from '../../src/services/backup-archive-encryption.ts';
import { STORAGE_UPLOAD_LIMIT_BYTES } from '../../src/middleware/body-limit.ts';

const masterKey = () => importReviewBackupMasterKey(crypto.getRandomValues(new Uint8Array(32)));

async function fixture() {
  const scope = {
    backupId: crypto.randomUUID(), sourceWorkspaceId: crypto.randomUUID(),
    ownerId: crypto.randomUUID(), billingAccountId: crypto.randomUUID(),
  };
  const keyring = { environmentId: crypto.randomUUID(), keys: new Map([[1, await masterKey()], [2, await masterKey()]]) };
  const utf8 = new TextEncoder().encode('합성 UTF-8 🗝');
  const plaintext = new Uint8Array([...utf8, 0, 255, 128, 10]);
  const encrypted = await encryptReviewBackupArchive(plaintext, scope, keyring, 1);
  return { scope, keyring, plaintext, encrypted };
}

describe('review backup archive encryption', () => {
  it('round-trips binary and UTF-8 data with old and current key versions', async () => {
    const { plaintext, encrypted, scope, keyring } = await fixture();
    const latest = await encryptReviewBackupArchive(plaintext, scope, keyring, 2);
    const retry = await encryptReviewBackupArchive(plaintext, scope, keyring, 1);
    expect(retry.bytes.subarray(12, 24)).not.toEqual(encrypted.bytes.subarray(12, 24));
    expect(retry.storedSha256).not.toEqual(encrypted.storedSha256);
    expect(encrypted.bytes.byteLength).toBe(plaintext.byteLength + 40);
    const digest = await crypto.subtle.digest('SHA-256', encrypted.bytes);
    const expectedHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    expect(encrypted.storedSha256).toBe(expectedHash);
    expect(await decryptReviewBackupArchive(encrypted.bytes, scope, keyring, 1)).toEqual(plaintext);
    expect(await decryptReviewBackupArchive(latest.bytes, scope, keyring, 2)).toEqual(plaintext);
  });

  it.each([0, 11, 12, 24, -1])('rejects corruption at envelope offset %d', async offset => {
    const { encrypted, scope, keyring } = await fixture();
    const changed = encrypted.bytes.slice();
    const index = offset < 0 ? changed.length - 1 : offset;
    changed[index] = changed[index]! ^ 0x80;
    await expect(decryptReviewBackupArchive(changed, scope, keyring, 1)).rejects.toMatchObject({ code: 'state_conflict' });
  });

  it('rejects a truncated header and unavailable or mismatched key versions', async () => {
    const { encrypted, scope, keyring } = await fixture();
    await expect(importReviewBackupMasterKey(new Uint8Array(31))).rejects.toMatchObject({ code: 'state_conflict' });
    await expect(decryptReviewBackupArchive(encrypted.bytes.subarray(0, 23), scope, keyring, 1))
      .rejects.toMatchObject({ code: 'state_conflict' });
    await expect(decryptReviewBackupArchive(encrypted.bytes, scope, keyring, 2))
      .rejects.toMatchObject({ code: 'state_conflict' });
    await expect(decryptReviewBackupArchive(encrypted.bytes, scope, { ...keyring, keys: new Map() }, 1))
      .rejects.toMatchObject({ code: 'state_conflict' });
  });

  it('rejects different keys, environments and backup scope', async () => {
    const { encrypted, keyring, scope } = await fixture();
    for (const wrongKeyring of [
      { ...keyring, environmentId: crypto.randomUUID() },
      { ...keyring, keys: new Map([[1, await masterKey()]]) },
    ]) {
      await expect(decryptReviewBackupArchive(encrypted.bytes, scope, wrongKeyring, 1))
        .rejects.toMatchObject({ code: 'state_conflict' });
    }
    for (const name of ['ownerId', 'billingAccountId', 'backupId', 'sourceWorkspaceId'] as const) {
      await expect(decryptReviewBackupArchive(encrypted.bytes, { ...scope, [name]: crypto.randomUUID() }, keyring, 1))
        .rejects.toMatchObject({ code: 'state_conflict' });
    }
  });

  it('accounts for envelope overhead before storage and bounds both crypto paths', async () => {
    const { keyring, scope } = await fixture();
    const oversized = new Uint8Array(MAX_REVIEW_BACKUP_ARCHIVE_BYTES + 41);
    expect(reviewEncryptedBackupSize(MAX_REVIEW_BACKUP_ARCHIVE_BYTES)).toBeLessThan(STORAGE_UPLOAD_LIMIT_BYTES);
    expect(reviewEncryptedBackupSize(9_999_960)).toBe(10_000_000);
    expect(reviewEncryptedBackupSize(9_999_961)).toBeGreaterThan(10_000_000);
    await expect(encryptReviewBackupArchive(oversized, scope, keyring, 1)).rejects.toMatchObject({ code: 'payload_too_large' });
    await expect(decryptReviewBackupArchive(oversized, scope, keyring, 1)).rejects.toMatchObject({ code: 'payload_too_large' });
  });

  it('keeps plaintext and key material out of diagnostics on success and failure', async () => {
    const logs = (['debug', 'info', 'log', 'warn', 'error'] as const)
      .map(level => vi.spyOn(console, level).mockImplementation(() => {}));
    try {
      const { encrypted, scope, keyring, plaintext } = await fixture();
      await expect(decryptReviewBackupArchive(encrypted.bytes, scope, keyring, 1)).resolves.toEqual(plaintext);
      const failure: unknown = await decryptReviewBackupArchive(encrypted.bytes, scope,
        { ...keyring, keys: new Map([[1, await masterKey()]]) }, 1).catch((error: unknown) => error);
      expect(failure).toMatchObject({
        code: 'state_conflict',
        userMessage: '백업 원본의 파일 무결성을 확인하지 못했습니다.',
      });
      expect(failure).not.toHaveProperty('cause');
      for (const log of logs) expect(log).not.toHaveBeenCalled();
    } finally {
      for (const log of logs) log.mockRestore();
    }
  });
});
