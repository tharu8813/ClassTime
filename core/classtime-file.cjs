'use strict';
// .classtime (docs/FILE_FORMAT.md): the lesson file a teacher distributes, which the student's work is
// then saved into, encrypted under the student's name and password.
//
//   "CLASSTIME" · format version (1 byte) · header length (uint32 BE) · header JSON · body
//
// fresh  : body = gzip(JSON { workspace, distribution })          header.bodyHash = sha256(body)
// locked : body = AES-256-GCM(gzip(JSON data)) under a random data key (DEK). The DEK is wrapped by a
//          scrypt key from name + password, and (optionally) for the teacher's recovery key (X25519).
//          Format 3 appends a fresh lesson file, containing only the teacher's public material.
const crypto = require('node:crypto');
const { gzipSync, gunzipSync } = require('node:zlib');
const { normalizeWorkspace } = require('./workspace.cjs');
const { AI_NOTICE } = require('./ai-guard.cjs');

const MAGIC = Buffer.from('CLASSTIME', 'ascii');
const FORMAT = 2;
const RESET_FORMAT = 3;
const KIND = 'classtime.lesson';
const LIMITS = Object.freeze({ header: 256 * 1024, body: 80_000_000, expanded: 200_000_000 });
const MAX_FILE_SIZE = 2 * (MAGIC.length + 5 + LIMITS.header + LIMITS.body);
// New passwords are wrapped with N = 2^16 (about twice the work of 2^15 per guess): the 4-character minimum stays,
// but trying every short password against a copied file takes longer. Files keep the cost they were saved with.
const SCRYPT = Object.freeze({ N: 1 << 16, r: 8, p: 1 });
const assert = (value, message) => { if (!value) throw new Error(message); };
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const b64 = buffer => Buffer.from(buffer).toString('base64');
const unb64 = (text, what) => { assert(typeof text === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(text), `${what} 형식 오류`); return Buffer.from(text, 'base64'); };
const isUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/** Wrong name and wrong password give the same message; nothing tells which one was wrong. */
class AuthError extends Error { constructor() { super('이름 또는 비밀번호가 맞지 않습니다.'); this.code = 'CLASSTIME_AUTH'; } }

function isClassTimeFile(buffer) { return Buffer.isBuffer(buffer) && buffer.length > MAGIC.length + 5 && buffer.subarray(0, MAGIC.length).equals(MAGIC); }

function encode(header, body, resetSource = null) {
  // The AI-assistant notice (core/ai-guard.cjs) comes first in the plaintext header of every .classtime file.
  const { notice, ...rest } = header;
  const json = Buffer.from(JSON.stringify({ notice: AI_NOTICE, ...rest }), 'utf8');
  assert(json.length <= LIMITS.header && body.length <= LIMITS.body, '수업 파일이 너무 큽니다.');
  const prefix = Buffer.alloc(MAGIC.length + 5);
  MAGIC.copy(prefix); prefix.writeUInt8(resetSource ? RESET_FORMAT : FORMAT, MAGIC.length); prefix.writeUInt32BE(json.length, MAGIC.length + 1);
  return Buffer.concat(resetSource ? [prefix, json, body, resetSource] : [prefix, json, body]);
}

/** Header and body of a .classtime file, checked for shape and size (not decrypted). */
function parse(buffer) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
  assert(isClassTimeFile(buffer), 'ClassTime 수업 파일(.classtime)이 아닙니다.');
  const version = buffer.readUInt8(MAGIC.length);
  assert(version === FORMAT || version === RESET_FORMAT, version > RESET_FORMAT ? '더 새로운 ClassTime에서 만든 파일입니다. 프로그램을 업데이트하세요.' : '지원하지 않는 수업 파일 버전입니다.');
  const length = buffer.readUInt32BE(MAGIC.length + 1), start = MAGIC.length + 5;
  assert(length > 0 && length <= LIMITS.header && start + length <= buffer.length, '수업 파일 헤더가 손상되었습니다.');
  let header;
  try { header = JSON.parse(buffer.subarray(start, start + length).toString('utf8')); } catch { throw new Error('수업 파일 헤더가 손상되었습니다.'); }
  assert(header && header.kind === KIND && ['fresh', 'locked'].includes(header.state), '수업 파일 형식이 올바르지 않습니다.');
  assert(isUuid(header.workspaceId) || /^[\w-]{1,100}$/.test(header.workspaceId || ''), '수업 ID 오류');
  assert(typeof header.title === 'string' && header.title.length <= 200, '수업 제목 오류');
  let body = buffer.subarray(start + length), resetSource = null;
  if (version === RESET_FORMAT) {
    const size = header.resetSourceSize;
    assert(header.state === 'locked' && Number.isInteger(size) && size > 0 && size < body.length && size <= MAX_FILE_SIZE / 2, '초기 수업 데이터 크기 오류');
    resetSource = body.subarray(body.length - size);
    body = body.subarray(0, body.length - size);
  }
  assert(body.length > 0 && body.length <= LIMITS.body, '수업 파일 본문 크기 오류');
  if (header.state === 'fresh') assert(header.bodyHash === sha(body), '수업 파일이 손상되었습니다(내용 해시 불일치).');
  else checkStudentHeader(header.student);
  return { header, body, resetSource };
}

function checkStudentHeader(student) {
  assert(student && isUuid(student.id), '학생 ID 오류');
  const { kdf } = student;
  assert(kdf?.name === 'scrypt' && [1 << 14, 1 << 15, 1 << 16, 1 << 17].includes(kdf.N) && kdf.r === 8 && kdf.p === 1, '암호 설정 오류');
  unb64(kdf.salt, '솔트');
  for (const part of ['iv', 'tag', 'data']) unb64(student.wrapped?.[part], '잠금 키');
  for (const part of ['iv', 'tag']) unb64(student.cipher?.[part], '암호문');
  assert(/^[a-f0-9]{64}$/.test(student.keyId || ''), '키 지문 오류');
  unb64(student.publicKey, '서명 공개 키');
}

// ------------------------------------------------------------------------------------------- fresh
function publicOnly(workspace) {
  for (const lesson of workspace.lessons) for (const problem of lesson.problems) {
    assert(!problem.deferredGrading || !problem.tests.length, '추후 채점 문제에는 교사 테스트를 배포할 수 없습니다.');
    assert(!problem.teacherNotes && !problem.referenceCode, '교사 전용 정보가 들어 있는 수업 파일입니다.');
    // 객관식·빈칸·단답형 answers are sealed (core/quiz.cjs sealQuiz) before a lesson is distributed.
    assert(!problem.quiz || problem.quiz.sealed, '정답이 그대로 들어 있는 수업 파일입니다.');
  }
  return workspace;
}
/** A lesson as the teacher distributes it: only public tests, no teacher notes. */
function encodeFresh({ workspace, distribution, recoveryKey = null }) {
  const lesson = publicOnly(normalizeWorkspace(workspace));
  assert(distribution && typeof distribution.id === 'string' && /^[a-f0-9]{64}$/.test(distribution.contentHash || ''), '배포 정보 오류');
  const body = gzipSync(Buffer.from(JSON.stringify({ notice: AI_NOTICE, workspace: lesson, distribution }), 'utf8'));
  return encode({ kind: KIND, state: 'fresh', workspaceId: lesson.id, title: lesson.title, distributionId: distribution.id,
    contentVersion: distribution.metadata?.contentVersion ?? 1, bodyHash: sha(body), createdAt: new Date().toISOString(),
    ...(recoveryKey ? { recoveryKey } : {}) }, body);
}
function readFresh(parsed) {
  assert(parsed.header.state === 'fresh', '이미 학생 정보가 설정된 수업 파일입니다.');
  const lesson = JSON.parse(gunzipSync(parsed.body, { maxOutputLength: LIMITS.expanded }).toString('utf8'));
  const workspace = publicOnly(normalizeWorkspace(lesson.workspace));
  assert(workspace.id === parsed.header.workspaceId && lesson.distribution?.id === parsed.header.distributionId, '수업 파일 식별 정보 불일치');
  return { workspace, distribution: lesson.distribution, recoveryKey: parsed.header.recoveryKey || null };
}

// ----------------------------------------------------------------------------------------- locking
const normalizeName = name => String(name ?? '').normalize('NFC').trim();
// Keep PIN compatibility; longer passwords are opt-in. Login never applies the new-password policy.
const PASSWORD_PATTERN = /^[0-9]{6}$/;
const PASSWORD_MESSAGE = '비밀번호는 숫자 6자리 또는 12~128자의 긴 비밀번호로 정하세요.';
function validNewPassword(password) {
  return typeof password === 'string' && (PASSWORD_PATTERN.test(password) ||
    (password.length >= 12 && password.length <= 128 && password.trim().length > 0 && !password.includes('\0')));
}
function checkPassword(password) {
  assert(validNewPassword(password), PASSWORD_MESSAGE);
  return password;
}
function passwordKey(name, password, kdf) {
  const input = Buffer.from(`${normalizeName(name)}\u0000${password}`, 'utf8');
  return new Promise((resolve, reject) => crypto.scrypt(input, unb64(kdf.salt, '솔트'), 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * kdf.N * kdf.r + 1024 * 1024 },
    (error, key) => error ? reject(error) : resolve(key)));
}
function seal(key, plaintext, aad) {
  const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv: b64(iv), tag: b64(cipher.getAuthTag()), data };
}
function open(key, { iv, tag }, data, aad) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, unb64(iv, 'IV'));
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(unb64(tag, '태그'));
  return Buffer.concat([decipher.update(data), decipher.final()]);
}
const bodyAad = header => Buffer.from(`classtime/${FORMAT}/${header.workspaceId}/${header.student.id}`, 'utf8');
const keyId = dek => sha(Buffer.concat([Buffer.from('classtime-dek/'), dek]));

/** Teacher recovery: the DEK sealed for the workspace's X25519 public key. */
function wrapForRecovery(dek, recoveryKey) {
  const teacher = crypto.createPublicKey({ key: unb64(recoveryKey, '복구 키'), format: 'der', type: 'spki' });
  assert(teacher.asymmetricKeyType === 'x25519', '복구 키 형식 오류');
  const ephemeral = crypto.generateKeyPairSync('x25519'), salt = crypto.randomBytes(16);
  const shared = crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: teacher });
  const key = Buffer.from(crypto.hkdfSync('sha256', shared, salt, 'classtime-recovery', 32));
  const wrapped = seal(key, dek);
  return { ephemeral: b64(ephemeral.publicKey.export({ format: 'der', type: 'spki' })), salt: b64(salt), iv: wrapped.iv, tag: wrapped.tag, data: b64(wrapped.data) };
}
function unwrapRecovery(recovery, privateKeyDer) {
  const own = crypto.createPrivateKey({ key: Buffer.from(privateKeyDer), format: 'der', type: 'pkcs8' });
  const ephemeral = crypto.createPublicKey({ key: unb64(recovery.ephemeral, '복구 키'), format: 'der', type: 'spki' });
  const shared = crypto.diffieHellman({ privateKey: own, publicKey: ephemeral });
  const key = Buffer.from(crypto.hkdfSync('sha256', shared, unb64(recovery.salt, '솔트'), 'classtime-recovery', 32));
  try { return open(key, recovery, unb64(recovery.data, '복구 키')); } catch { throw new Error('이 워크스페이스의 복구 키로 열 수 없는 파일입니다.'); }
}
/** A new X25519 key pair for a workspace: the private half stays in the .classworkspace. */
function createRecoveryKeyPair() {
  const pair = crypto.generateKeyPairSync('x25519');
  return { publicKey: b64(pair.publicKey.export({ format: 'der', type: 'spki' })), privateKey: b64(pair.privateKey.export({ format: 'der', type: 'pkcs8' })) };
}

async function wrapForPassword(dek, name, password, kdfOptions = SCRYPT) {
  const kdf = { name: 'scrypt', N: kdfOptions.N, r: kdfOptions.r, p: kdfOptions.p, salt: b64(crypto.randomBytes(16)) };
  const wrapped = seal(await passwordKey(name, checkPassword(password), kdf), dek, Buffer.from('classtime-dek'));
  return { kdf, wrapped: { iv: wrapped.iv, tag: wrapped.tag, data: b64(wrapped.data) } };
}

function encodeLocked(header, dek, data) {
  assert(keyId(dek) === header.student.keyId, '데이터 키 불일치');
  const sealed = seal(dek, gzipSync(Buffer.from(JSON.stringify(data), 'utf8')), bodyAad(header));
  const { workspace, distribution } = data.session;
  const resetSource = encodeFresh({ workspace, distribution, recoveryKey: header.recoveryKey });
  const next = { ...header, state: 'locked', title: workspace.title, distributionId: distribution.id, contentVersion: distribution.metadata?.contentVersion ?? 1,
    savedAt: new Date().toISOString(), resetSourceSize: resetSource.length, student: { ...header.student, cipher: { alg: 'aes-256-gcm', iv: sealed.iv, tag: sealed.tag } } };
  delete next.bodyHash;
  return encode(next, sealed.data, resetSource);
}

/**
 * First opening of a fresh file: the student's identity and password. Returns the locked file, the data
 * key (kept in memory while the file is open) and the decrypted data.
 */
async function lockFresh(parsed, { identity, password, session, kdf = SCRYPT }) {
  const lesson = readFresh(parsed);
  const id = crypto.randomUUID(), dek = crypto.randomBytes(32);
  const signing = crypto.generateKeyPairSync('ed25519');
  const profile = { ...identity, id };
  const student = { id, keyId: keyId(dek), publicKey: b64(signing.publicKey.export({ format: 'der', type: 'spki' })),
    ...(await wrapForPassword(dek, identity.name, password, kdf)),
    ...(lesson.recoveryKey ? { recovery: wrapForRecovery(dek, lesson.recoveryKey) } : {}) };
  const header = { kind: KIND, state: 'locked', workspaceId: parsed.header.workspaceId, title: parsed.header.title,
    distributionId: parsed.header.distributionId, contentVersion: parsed.header.contentVersion, createdAt: parsed.header.createdAt,
    ...(lesson.recoveryKey ? { recoveryKey: lesson.recoveryKey } : {}), student };
  const data = { schemaVersion: 1, profile, session: session(profile, lesson), timeline: [], snapshots: [],
    signingKey: b64(signing.privateKey.export({ format: 'der', type: 'pkcs8' })), createdAt: new Date().toISOString() };
  return { header, dek, data, buffer: encodeLocked(header, dek, data) };
}

async function unlockWithPassword(parsed, name, password) {
  assert(parsed.header.state === 'locked', '아직 학생 정보가 설정되지 않은 수업 파일입니다.');
  const { student } = parsed.header;
  let dek;
  try { dek = open(await passwordKey(name, String(password ?? ''), student.kdf), student.wrapped, unb64(student.wrapped.data, '잠금 키'), Buffer.from('classtime-dek')); }
  catch { throw new AuthError(); }
  if (keyId(dek) !== student.keyId) throw new AuthError();
  return dek;
}
function decrypt(parsed, dek) {
  const { header } = parsed;
  assert(header.state === 'locked' && keyId(dek) === header.student.keyId, '이 파일의 데이터 키가 아닙니다.');
  let plain;
  try { plain = open(dek, header.student.cipher, parsed.body, bodyAad(header)); } catch { throw new Error('학습 데이터가 손상되었거나 변조되었습니다.'); }
  const data = JSON.parse(gunzipSync(plain, { maxOutputLength: LIMITS.expanded }).toString('utf8'));
  assert(data?.schemaVersion === 1 && data.profile?.id === header.student.id && data.session?.workspace?.id === header.workspaceId, '학습 데이터 형식 오류');
  return data;
}
/** New password (by the student, or by the teacher after recovery): same data key, new wrapping. */
async function rewrap(header, dek, name, password, kdf = SCRYPT) {
  return { ...header, student: { ...header.student, ...(await wrapForPassword(dek, name, password, kdf)) } };
}
/**
 * New password with a new data key: anything holding the old key (a login remembered on some PC, someone who
 * knew the old password and kept a copy of the key) cannot open later saves. Re-encrypt the data with encodeLocked.
 */
async function rekey(header, name, password, kdf = SCRYPT) {
  const dek = crypto.randomBytes(32);
  const student = { ...header.student, keyId: keyId(dek), ...(await wrapForPassword(dek, name, password, kdf)),
    ...(header.recoveryKey ? { recovery: wrapForRecovery(dek, header.recoveryKey) } : {}) };
  return { header: { ...header, student }, dek };
}
function recoverKey(parsed, recoveryPrivateKey) {
  const { student } = parsed.header;
  assert(parsed.header.state === 'locked', '학생 정보가 설정되지 않은 파일입니다.');
  assert(student.recovery, '이 파일은 교사 복구를 지원하지 않습니다(이전 버전에서 잠근 파일).');
  const dek = unwrapRecovery(student.recovery, unb64(recoveryPrivateKey, '복구 키'));
  assert(keyId(dek) === student.keyId, '복구한 키가 맞지 않습니다.');
  return dek;
}

// ------------------------------------------------------------------------------------- signatures
function signingPayload({ contentHash, workspaceId, distributionId, studentId }) {
  return Buffer.from(JSON.stringify(['classtime.submission/1', contentHash, workspaceId, distributionId, studentId]), 'utf8');
}
function sign(data, fields) {
  const key = crypto.createPrivateKey({ key: unb64(data.signingKey, '서명 키'), format: 'der', type: 'pkcs8' });
  return b64(crypto.sign(null, signingPayload(fields), key));
}
function verify(publicKey, signature, fields) {
  try {
    const key = crypto.createPublicKey({ key: unb64(publicKey, '공개 키'), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ed25519' && crypto.verify(null, signingPayload(fields), key, unb64(signature, '서명'));
  } catch { return false; }
}

module.exports = { MAGIC, FORMAT, KIND, LIMITS, MAX_FILE_SIZE, SCRYPT, AuthError, isClassTimeFile, parse, encodeFresh, readFresh, lockFresh,
  unlockWithPassword, decrypt, encodeLocked, rewrap, rekey, recoverKey, createRecoveryKeyPair, keyId, sign, verify, normalizeName, checkPassword, validNewPassword, PASSWORD_PATTERN, PASSWORD_MESSAGE };
