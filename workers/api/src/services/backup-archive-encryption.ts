import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import { MAX_REVIEW_BACKUP_ARCHIVE_BYTES } from './backup-archive.ts';
import { invalidBackupSource } from './backup-draft-source.ts';

const encoder = new TextEncoder();
const MAGIC = encoder.encode('CTBE0001');
const NONCE_OFFSET = MAGIC.length + 4;
const HEADER_BYTES = NONCE_OFFSET + 12;
const TAG_BYTES = 16;

const CanonicalId = Uuid.refine(id => id === id.toLowerCase());
const Scope = z.strictObject({
  backupId: CanonicalId,
  sourceWorkspaceId: CanonicalId,
  ownerId: CanonicalId,
  billingAccountId: CanonicalId,
});
type Scope = z.infer<typeof Scope>;

/** Each isolated environment gets its own server-held 256-bit HKDF master
 * keys. Keep previous versions readable until their final backup expires. */
export type ReviewBackupKeyring = {
  readonly environmentId: string;
  readonly keys: ReadonlyMap<number, CryptoKey>;
};

export async function importReviewBackupMasterKey(bytes: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  if (bytes.byteLength !== 32) return invalidBackupSource();
  return crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey']);
}

export function reviewEncryptedBackupSize(archiveBytes: number): number {
  if (!Number.isSafeInteger(archiveBytes) || archiveBytes <= 0) return invalidBackupSource();
  if (archiveBytes > MAX_REVIEW_BACKUP_ARCHIVE_BYTES) throw new ApiError('payload_too_large');
  return archiveBytes + HEADER_BYTES + TAG_BYTES;
}

function encryptionContext(scope: Scope, keyring: ReviewBackupKeyring, version: number) {
  const parsed = Scope.safeParse(scope);
  const environment = CanonicalId.safeParse(keyring.environmentId);
  if (!parsed.success || !environment.success || !Number.isInteger(version) || version < 1 || version > 2_147_483_647) {
    return invalidBackupSource();
  }
  const identity = parsed.data;
  const masterKey = keyring.keys.get(version);
  if (!masterKey) return invalidBackupSource();
  return {
    masterKey,
    salt: encoder.encode(environment.data),
    scopeBytes: encoder.encode(JSON.stringify([
      'CTBE0001', 'CTBK0001', version, environment.data, identity.backupId,
      identity.sourceWorkspaceId, identity.ownerId, identity.billingAccountId,
    ])),
  };
}

async function deriveKey(context: ReturnType<typeof encryptionContext>, usage: 'encrypt' | 'decrypt') {
  return crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: context.salt, info: context.scopeBytes,
  }, context.masterKey, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

function encryptionParams(header: Uint8Array<ArrayBuffer>, scopeBytes: Uint8Array) {
  const additionalData = new Uint8Array(HEADER_BYTES + scopeBytes.length);
  additionalData.set(header);
  additionalData.set(scopeBytes, HEADER_BYTES);
  return { name: 'AES-GCM', iv: header.subarray(NONCE_OFFSET), additionalData, tagLength: 128 };
}

/** The caller independently verifies CTBK0001 before sealing any object. */
export async function encryptReviewBackupArchive(
  plaintext: Uint8Array<ArrayBuffer>, scope: Scope, keyring: ReviewBackupKeyring, version: number,
) {
  const bytes = new Uint8Array(reviewEncryptedBackupSize(plaintext.byteLength));
  const context = encryptionContext(scope, keyring, version);
  bytes.set(MAGIC);
  new DataView(bytes.buffer).setUint32(MAGIC.length, version);
  const header = bytes.subarray(0, HEADER_BYTES);
  crypto.getRandomValues(header.subarray(NONCE_OFFSET));
  let ciphertext: ArrayBuffer;
  try {
    const key = await deriveKey(context, 'encrypt');
    ciphertext = await crypto.subtle.encrypt(encryptionParams(header, context.scopeBytes), key, plaintext);
  } catch {
    return invalidBackupSource();
  }
  bytes.set(new Uint8Array(ciphertext), HEADER_BYTES);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return { bytes, storedSha256: Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') };
}

/** Scope and version come from trusted server records. The caller must also
 * verify the complete encrypted object's size and storage hash. */
export async function decryptReviewBackupArchive(
  bytes: Uint8Array<ArrayBuffer>, scope: Scope, keyring: ReviewBackupKeyring, version: number,
) {
  reviewEncryptedBackupSize(bytes.byteLength - HEADER_BYTES - TAG_BYTES);
  const header = bytes.subarray(0, HEADER_BYTES);
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  if (!MAGIC.every((byte, index) => byte === header[index]) || view.getUint32(MAGIC.length) !== version) {
    return invalidBackupSource();
  }
  const context = encryptionContext(scope, keyring, version);
  try {
    const key = await deriveKey(context, 'decrypt');
    return new Uint8Array(await crypto.subtle.decrypt(
      encryptionParams(header, context.scopeBytes), key, bytes.subarray(HEADER_BYTES),
    ));
  } catch {
    return invalidBackupSource();
  }
}
