'use strict';
// The student's .classtime files (docs/FILE_FORMAT.md): open, first-time setup, login, the remembered
// login of this PC, autosave into the file, recovery copies, and the recent-files list.
//
// An open file is a StudentDocument: the decrypted data in memory with the same interface the learning
// IPC used with the old SQLite store (get / mutate / replace / snapshot / timeline …). Every change
// schedules an encrypted write of the whole file (atomic: temporary file, fsync, rename).
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const file = require('./classtime-file.cjs');
const { newSession, recoverPending, profile: checkProfile } = require('./learning.cjs');
const { writeAtomic, writeIfUnchanged, fingerprint } = require('./atomic-file.cjs');
const { lectureLanguages } = require('./lecture-languages.cjs');

const TIMELINE_LIMIT = 200, TIMELINE_MERGE_MS = 60_000, SNAPSHOT_LIMIT = 20, RECOVERY_COPIES = 5;
const SAVE_DELAY_MS = 800, RECOVERY_EVERY_MS = 2 * 60_000;
const LOGIN_FAILURES = 5, LOGIN_LOCK_MS = 30_000;
const assert = (value, message) => { if (!value) throw new Error(message); };

class StudentDocument {
  constructor({ filename, header, dek, data, recoveryDir, originalDigest = null, write = writeAtomic, kdf = file.SCRYPT, onSaved = () => {}, onError = () => {}, onWritten = () => {} }) {
    Object.assign(this, { filename, header, dek, data, recoveryDir, originalDigest, write, kdf, onSaved, onError, onWritten });
    this.timer = null; this.saving = Promise.resolve(); this.dirty = false; this.closed = false; this.lastRecovery = 0; this.failed = null;
    this.nextTimelineId = Math.max(0, ...data.timeline.map(e => e.id || 0)) + 1;
  }
  get profile() { return this.data.profile; }
  get workspaceId() { return this.data.session.workspace.id; }
  check(profileId, workspaceId) { assert(profileId === this.profile.id && workspaceId === this.workspaceId, '열린 학습 파일이 아닙니다.'); }

  // ---- the session (same shape as core/learning.cjs) --------------------------------------
  get(profileId, workspaceId) { return profileId === this.profile.id && workspaceId === this.workspaceId ? structuredClone(this.data.session) : null; }
  put(session) {
    assert(session.workspace.id === this.workspaceId, '다른 수업의 학습 상태입니다.');
    this.data.session = structuredClone({ ...session, profile: this.profile }); this.changed();
  }
  mutate(profileId, workspaceId, callback) {
    this.check(profileId, workspaceId);
    const session = structuredClone(this.data.session);
    const result = callback(session);
    this.data.session = session; this.changed();
    return result ?? structuredClone(session);
  }
  snapshot(session, reason) {
    this.data.snapshots.push({ id: randomUUID(), reason, createdAt: new Date().toISOString(), session: structuredClone(session) });
    this.data.snapshots.splice(0, Math.max(0, this.data.snapshots.length - SNAPSHOT_LIMIT)); this.changed();
  }
  /** Show another name for the same student (an online lesson follows its account). Keys, signature and student ID stay. */
  setIdentity(identity) {
    const next = { ...checkProfile({ ...this.profile, ...identity }), id: this.profile.id };
    this.data.profile = next;
    this.data.session = { ...this.data.session, profile: structuredClone(next) };
    this.changed();
  }
  replace(session, reason) { this.snapshot(this.data.session, reason); this.put(session); return session; }
  history(profileId, workspaceId) { this.check(profileId, workspaceId); return this.data.snapshots.map(({ id, reason, createdAt }) => ({ id, reason, createdAt })).reverse(); }
  snapshotSession(id, profileId, workspaceId) {
    this.check(profileId, workspaceId);
    const found = this.data.snapshots.find(s => s.id === id); if (!found) throw new Error('복원 지점이 없습니다.');
    return structuredClone(found.session);
  }
  recover() { if (Object.values(this.data.session.progress).some(p => p.attempts.some(a => a.status === 'pending'))) { recoverPending(this.data.session); this.changed(); } }

  // ---- timeline: code (autosaves within a minute merge, Ctrl+S seals), run, check ----------
  addTimeline(profileId, workspaceId, problemId, entry, { mergeWithinMs = 0 } = {}) {
    this.check(profileId, workspaceId);
    const list = this.data.timeline, last = [...list].reverse().find(e => e.problemId === problemId);
    if (mergeWithinMs && entry.kind === 'code' && last?.kind === 'code' && last.title === entry.title && !last.sealed && Date.now() - Date.parse(last.createdAt) < mergeWithinMs) {
      Object.assign(last, entry); this.changed(); return;
    }
    list.push({ ...entry, id: this.nextTimelineId++, problemId, createdAt: new Date().toISOString() });
    const mine = list.filter(e => e.problemId === problemId);
    if (mine.length > TIMELINE_LIMIT) { const drop = new Set(mine.slice(0, mine.length - TIMELINE_LIMIT)); this.data.timeline = list.filter(e => !drop.has(e)); }
    this.changed();
  }
  sealTimeline(profileId, workspaceId, problemId) {
    this.check(profileId, workspaceId);
    const last = [...this.data.timeline].reverse().find(e => e.problemId === problemId);
    if (last?.kind === 'code' && !last.sealed) { last.sealed = true; this.changed(); }
  }
  timeline(profileId, workspaceId, problemId) {
    this.check(profileId, workspaceId);
    return structuredClone(this.data.timeline.filter(e => e.problemId === problemId).slice(-TIMELINE_LIMIT));
  }

  // ---- saving -----------------------------------------------------------------------------------
  changed() {
    if (this.closed) return;
    this.dirty = true; clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.flush().catch(() => {}); }, SAVE_DELAY_MS);
  }
  encode() { return file.encodeLocked(this.header, this.dek, this.data); }
  async writeOriginal(buffer) {
    if (this.originalDigest === null) { await this.write(this.filename, buffer); }
    else { this.originalDigest = await writeIfUnchanged(this.filename, buffer, this.originalDigest, this.write); }
  }
  /** Write now (waits for a write in progress). Throws when neither the file nor a recovery copy could be written. */
  flush() {
    clearTimeout(this.timer); this.timer = null;
    const run = this.saving.catch(() => {}).then(async () => {
      if (!this.dirty) return { saved: false };
      let buffer;
      try { buffer = this.encode(); }
      catch (error) {
        this.failed = error.message;
        this.onError(error);
        throw error;
      }
      this.dirty = false;
      try {
        await this.writeOriginal(buffer);
        this.failed = null;
        try { this.onWritten(this); } catch { /* the check ledger is best effort */ }
        if (Date.now() - this.lastRecovery > RECOVERY_EVERY_MS) await this.keepRecovery(buffer).catch(() => {});
        this.onSaved({ at: new Date().toISOString() }); return { saved: true };
      } catch (error) {
        // The file may be gone (USB removed) or read-only: keep the work in the recovery folder.
        this.failed = error.message;
        const copy = await this.keepRecovery(buffer).catch(() => null);
        this.dirty = true;
        const failure = new Error(copy ? `학습 파일에 저장하지 못해 복구 사본에 저장했습니다: ${error.message}` : `학습 파일에 저장하지 못했습니다: ${error.message}`);
        failure.recovery = copy; this.onError(failure);
        if (!copy) throw failure;
        return { saved: false, recovery: copy };
      }
    });
    this.saving = run; return run;
  }
  async keepRecovery(buffer = this.encode()) {
    if (!this.recoveryDir) return null;
    const dir = path.join(this.recoveryDir, this.profile.id);
    await fs.mkdir(dir, { recursive: true });
    const target = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.classtime`);
    await writeAtomic(target, buffer); this.lastRecovery = Date.now();
    const copies = (await fs.readdir(dir)).filter(n => n.endsWith('.classtime')).sort();
    for (const old of copies.slice(0, Math.max(0, copies.length - RECOVERY_COPIES))) await fs.rm(path.join(dir, old), { force: true });
    return target;
  }
  /** Save a copy of the whole (encrypted) file somewhere else, e.g. a USB stick. */
  async saveCopy(target) {
    const normalize = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
    if (normalize(target) === normalize(this.filename)) throw new Error('복구 사본은 원본과 다른 경로에 저장하세요.');
    await this.flush().catch(() => {}); await writeAtomic(target, this.encode()); return target;
  }
  /** A new password also gets a new data key (core/classtime-file.cjs rekey). */
  async changePassword(password) {
    const run = this.saving.catch(() => {}).then(async () => {
      const next = await file.rekey(this.header, this.profile.name, password, this.kdf);
      const buffer = file.encodeLocked(next.header, next.dek, this.data);
      await this.writeOriginal(buffer);
      this.header = next.header;
      this.dek = next.dek;
      this.failed = null;
      try { this.onWritten(this); } catch { /* the check ledger is best effort */ }
      return { saved: true };
    });
    this.saving = run;
    return run;
  }
  async close() {
    if (this.closed) return;
    await this.flush();
    this.closed = true;
    clearTimeout(this.timer);
  }
}

/**
 * @param keyring  { available(): boolean, encrypt(Buffer) → Buffer, decrypt(Buffer) → Buffer } — Electron safeStorage
 *                 (DPAPI on Windows: only this Windows account on this PC can decrypt). Tests pass a fake.
 */
/**
 * Check chances spent per problem, as far as they are settled (a pending check is not counted yet: a system error
 * gives it back). Problems moved to `archived` by a lesson update keep their count under the same ID.
 */
function spentChecks(session) {
  const spent = {};
  const note = (id, progress) => {
    if (!progress || typeof id !== 'string') return;
    const pending = (progress.attempts || []).filter(a => a.status === 'pending');
    const used = Math.max(0, (Number.isInteger(progress.used) ? progress.used : 0) - pending.filter(a => !a.bonus).length);
    const bonusUsed = progress.bonusUsed === true && !pending.some(a => a.bonus);
    const seen = spent[id] || { used: 0, bonusUsed: false };
    spent[id] = { used: Math.max(seen.used, used), bonusUsed: seen.bonusUsed || bonusUsed };
  };
  for (const [id, progress] of Object.entries(session.progress || {})) note(id, progress);
  for (const item of session.archived || []) if (item?.problem && item.progress) note(item.problem.id, item.progress);
  return spent;
}

function createStudentFiles({ userData, keyring = null, write = writeAtomic, kdf = file.SCRYPT, now = () => Date.now() }) {
  const recentFile = path.join(userData, 'recent-lessons.json'), keyringFile = path.join(userData, 'login-keys.json');
  // Check ledger (anti rollback): the most check chances each student file has spent on this PC. Opening an older
  // copy of the same file (copied back over the current one, or an old USB copy) cannot give used checks back.
  // Keyed by a hash of the file's student ID and lesson ID: no names, no code.
  const ledgerFile = path.join(userData, 'check-ledger.json');
  const ledgerKey = header => createHash('sha256').update(JSON.stringify(['classtime-ledger/1', header.student.id, header.workspaceId])).digest('hex');
  let ledgerWrite = Promise.resolve();
  const recoveryDir = path.join(userData, 'recovery');
  const readJson = (name, fallback) => { try { return JSON.parse(fsSync.readFileSync(name, 'utf8')); } catch { return fallback; } };
  // Login lockout: kept on disk so restarting the app does not reset the count. It is still local to this
  // Windows account and app-data folder (an installed app refuses --user-data-dir), and deleting the folder
  // starts over: this is a speed bump, not an identity check.
  const failuresFile = path.join(userData, 'login-failures.json');
  const FAILURE_RETENTION_MS = 24 * 60 * 60 * 1000;
  let failuresWrite = Promise.resolve();
  function loadFailures() {
    const all = readJson(failuresFile, {}), cutoff = now() - FAILURE_RETENTION_MS;
    if (!all || typeof all !== 'object' || Array.isArray(all)) return {};
    return Object.fromEntries(Object.entries(all).filter(([, value]) =>
      value && Number.isInteger(value.count) && Number.isFinite(value.at) && value.at >= cutoff));
  }
  let failures = loadFailures();
  function saveFailures() {
    failuresWrite = failuresWrite.catch(() => {}).then(() => writeAtomic(failuresFile, JSON.stringify(failures))).catch(() => {});
    return failuresWrite;
  }
  function failLogin(key, state) { failures[key] = state; return saveFailures(); }
  function clearLogin(key) { if (!(key in failures)) return Promise.resolve(); delete failures[key]; return saveFailures(); }

  // ---- recent files (paths and titles only; never names) ----------------------------------------
  // Downloaded online lectures live in <userData>/cloud-lessons under their enrollment ID (electron/cloud/enrollment/cache.cjs).
  // `online` tells the screen not to show that internal file name. Derived on read, so older lists are covered too.
  const onlineRoot = (path.resolve(userData, 'cloud-lessons') + path.sep).toLowerCase();
  function storedRecent() { const list = readJson(recentFile, []); return Array.isArray(list) ? list.filter(e => typeof e?.path === 'string') : []; }
  function recent() { return storedRecent().map(e => ({ ...e, exists: fsSync.existsSync(e.path), online: path.resolve(e.path).toLowerCase().startsWith(onlineRoot) })); }
  async function remember(filename, header, workspace) {
    const entry = { path: path.resolve(filename), title: header.title, workspaceId: header.workspaceId, state: header.state, openedAt: new Date().toISOString(), languages: lectureLanguages(workspace) };
    const list = [entry, ...storedRecent().filter(e => path.resolve(e.path).toLowerCase() !== entry.path.toLowerCase())].slice(0, 20);
    await writeAtomic(recentFile, JSON.stringify(list, null, 1));
  }
  async function forgetRecent(filename) {
    const list = storedRecent().filter(e => path.resolve(e.path).toLowerCase() !== path.resolve(filename).toLowerCase());
    await writeAtomic(recentFile, JSON.stringify(list, null, 1));
  }

  // ---- this PC's remembered logins --------------------------------------------------------------
  const canRemember = () => !!keyring?.available?.();
  function rememberedKey(header) {
    if (!canRemember()) return null;
    const entry = readJson(keyringFile, {})[header.student.id];
    if (!entry || entry.keyId !== header.student.keyId) return null;
    try { const dek = keyring.decrypt(Buffer.from(entry.sealed, 'base64')); return file.keyId(dek) === header.student.keyId ? dek : null; } catch { return null; }
  }
  async function storeKey(header, dek, keep) {
    const all = readJson(keyringFile, {});
    if (keep && canRemember()) all[header.student.id] = { keyId: header.student.keyId, sealed: keyring.encrypt(dek).toString('base64'), savedAt: new Date().toISOString() };
    else delete all[header.student.id];
    await writeAtomic(keyringFile, JSON.stringify(all));
  }

  // ---- recovery copies ---------------------------------------------------------------------------
  async function newestRecovery(header) {
    if (header.state !== 'locked') return null;
    const dir = path.join(recoveryDir, header.student.id);
    let names; try { names = (await fs.readdir(dir)).filter(n => n.endsWith('.classtime')).sort(); } catch { return null; }
    for (const name of names.reverse()) {
      try {
        const parsed = file.parse(await fs.readFile(path.join(dir, name)));
        // Same lesson, same data key (copies from before a password change cannot be opened with the new key).
        if (parsed.header.workspaceId === header.workspaceId && parsed.header.student?.keyId === header.student.keyId
          && parsed.header.savedAt > (header.savedAt || '')) return { path: path.join(dir, name), savedAt: parsed.header.savedAt };
      } catch { /* a damaged copy is skipped */ }
    }
    return null;
  }

  async function read(filename) {
    const stat = await fs.stat(filename);
    assert(stat.isFile(), '파일이 아닙니다.');
    assert(stat.size <= file.MAX_FILE_SIZE, '수업 파일이 너무 큽니다.');
    return fs.readFile(filename);
  }

  /** What the start screen needs before setup or login. */
  async function inspect(filename) {
    const parsed = file.parse(await read(filename)), { header } = parsed;
    const info = { path: path.resolve(filename), state: header.state, title: header.title, workspaceId: header.workspaceId,
      contentVersion: header.contentVersion, canRemember: canRemember() };
    if (header.state === 'locked') Object.assign(info, { studentId: header.student.id, remembered: !!rememberedKey(header), savedAt: header.savedAt || null, recovery: await newestRecovery(header) });
    return info;
  }

  async function resetProgress(filename, studentId, chooseSource, confirm) {
    const original = await read(filename), { header, resetSource } = file.parse(original);
    assert(header.state === 'locked' && header.student.id === studentId, '학습 파일이 바뀌었습니다. 다시 열어 주세요.');
    if (!await confirm(header.title, !resetSource)) return null;
    const source = resetSource ?? await chooseSource();
    if (!source) return null;
    const fresh = file.parse(source);
    assert(fresh.header.state === 'fresh' && fresh.header.workspaceId === header.workspaceId && fresh.header.distributionId === header.distributionId,
      '같은 버전의 수업 배포 파일을 선택해 주세요.');
    const lesson = file.readFresh(fresh);
    assert(lesson.recoveryKey === (header.recoveryKey || null), '이 학습 파일에 해당하는 수업 배포 파일을 선택해 주세요.');
    await writeIfUnchanged(filename, source, fingerprint(original), write);
    await clearLogin(path.resolve(filename).toLowerCase());
    return { path: path.resolve(filename), state: 'fresh', title: fresh.header.title, workspaceId: fresh.header.workspaceId, canRemember: canRemember() };
  }

  function readLedger() { const all = readJson(ledgerFile, {}); return all && typeof all === 'object' && !Array.isArray(all) ? all : {}; }
  function recordChecks(doc) {
    const key = ledgerKey(doc.header), spent = spentChecks(doc.data.session);
    ledgerWrite = ledgerWrite.catch(() => {}).then(async () => {
      const all = readLedger(), entry = all[key] && typeof all[key] === 'object' ? all[key] : {};
      let changed = !all[key];
      for (const [id, { used, bonusUsed }] of Object.entries(spent)) {
        const seen = entry[id] || {};
        const next = { used: Math.max(Number.isInteger(seen.used) ? seen.used : 0, used), bonusUsed: seen.bonusUsed === true || bonusUsed };
        if (next.used !== seen.used || next.bonusUsed !== seen.bonusUsed) { entry[id] = next; changed = true; }
      }
      if (changed) { all[key] = entry; await writeAtomic(ledgerFile, JSON.stringify(all)); }
    }).catch(() => {});
    return ledgerWrite;
  }
  /** Raise the opened file's used checks to what this PC has seen for the same student file. */
  function applyLedger(doc) {
    const entry = readLedger()[ledgerKey(doc.header)];
    if (!entry || typeof entry !== 'object') return;
    let raised = false;
    const raise = (id, progress) => {
      const seen = entry[id]; if (!seen || !progress) return;
      if (Number.isInteger(seen.used) && seen.used > progress.used) { progress.used = Math.min(seen.used, 1000); raised = true; }
      if (seen.bonusUsed === true && !progress.bonusUsed) { progress.bonusUsed = true; raised = true; }
    };
    const session = doc.data.session;
    for (const [id, progress] of Object.entries(session.progress || {})) raise(id, progress);
    for (const item of session.archived || []) if (item?.problem && item.progress) raise(item.problem.id, item.progress);
    if (raised) doc.changed();
  }

  function document(filename, parsed, dek, data, originalDigest) {
    const doc = new StudentDocument({ filename: path.resolve(filename), header: parsed.header, dek, data, recoveryDir, originalDigest, write, kdf, onWritten: recordChecks });
    doc.recover(); applyLedger(doc); return doc;
  }

  /**
   * First opening of a distributed file. `adopt` carries work from an older ClassTime (the learning.sqlite
   * session and its timeline) into the new file instead of a fresh start.
   */
  async function setup(filename, { identity, password, remember: keep = false, adopt = null }) {
    const original = await read(filename), parsed = file.parse(original);
    assert(parsed.header.state === 'fresh', '이미 학생 정보가 설정된 파일입니다. 로그인하세요.');
    const student = checkProfile({ ...identity, id: 'pending' }); delete student.id;
    assert(student.grade, '학년을 입력하세요.');
    const locked = await file.lockFresh(parsed, { identity: student, password, kdf,
      session: (profile, lesson) => adopt ? { ...structuredClone(adopt.session), profile } : newSession(profile, lesson.workspace, lesson.distribution) });
    if (adopt?.timeline?.length) {
      locked.data.timeline = adopt.timeline.slice(-TIMELINE_LIMIT * 50).map((entry, index) => ({ ...entry, id: index + 1 }));
      locked.buffer = file.encodeLocked(locked.header, locked.dek, locked.data);
    }
    await writeIfUnchanged(filename, locked.buffer, fingerprint(original), write);
    const opened = file.parse(locked.buffer);
    await storeKey(opened.header, locked.dek, keep); await remember(filename, opened.header, locked.data.session.workspace);
    return document(filename, opened, locked.dek, locked.data, fingerprint(locked.buffer));
  }

  async function login(filename, { name, password, remember: keep = false, useRecovery = false }) {
    const key = path.resolve(filename).toLowerCase(), state = failures[key];
    if (state && state.count >= LOGIN_FAILURES && now() - state.at < LOGIN_LOCK_MS) {
      throw new Error(`로그인에 여러 번 실패했습니다. ${Math.ceil((LOGIN_LOCK_MS - (now() - state.at)) / 1000)}초 뒤에 다시 시도하세요.`);
    }
    const original = await read(filename);
    let parsed = file.parse(original);
    let dek;
    try { dek = await file.unlockWithPassword(parsed, name, password); }
    catch (error) {
      if (error.code === 'CLASSTIME_AUTH') await failLogin(key, { count: (state && now() - state.at < LOGIN_LOCK_MS ? state.count : 0) + 1, at: now() });
      throw error;
    }
    await clearLogin(key);
    if (useRecovery) parsed = await recoveryInstead(parsed, dek);
    await storeKey(parsed.header, dek, keep); const data = file.decrypt(parsed, dek);
    await remember(filename, parsed.header, data.session.workspace);
    const doc = document(filename, parsed, dek, data, fingerprint(original));
    if (useRecovery && parsed.header.savedAt > file.parse(original).header.savedAt) doc.changed();
    return doc;
  }

  /** Same PC, same Windows account, login remembered: open without asking. */
  async function openRemembered(filename, { useRecovery = false } = {}) {
    const original = await read(filename);
    let parsed = file.parse(original);
    if (parsed.header.state !== 'locked') return null;
    const dek = rememberedKey(parsed.header); if (!dek) return null;
    if (useRecovery) parsed = await recoveryInstead(parsed, dek);
    const data = file.decrypt(parsed, dek);
    await remember(filename, parsed.header, data.session.workspace);
    const doc = document(filename, parsed, dek, data, fingerprint(original));
    if (useRecovery && parsed.header.savedAt > file.parse(original).header.savedAt) doc.changed();
    return doc;
  }
  async function recoveryInstead(parsed, dek) {
    const copy = await newestRecovery(parsed.header); if (!copy) return parsed;
    const candidate = file.parse(await fs.readFile(copy.path));
    assert(candidate.header.student.id === parsed.header.student.id, '복구 사본의 학생이 다릅니다.');
    file.decrypt(candidate, dek);
    return candidate;
  }
  async function logout(studentId) { const all = readJson(keyringFile, {}); delete all[studentId]; await writeAtomic(keyringFile, JSON.stringify(all)); }
  /** Keep (or stop keeping) the open file's login on this PC, e.g. after a password change gave it a new key. */
  const rememberLogin = (doc, keep) => storeKey(doc.header, doc.dek, keep);
  const isRemembered = doc => !!rememberedKey(doc.header);

  return { recent, remember, forgetRecent, inspect, setup, resetProgress, login, openRemembered, logout, rememberLogin, isRemembered, canRemember, recoveryDir };
}

module.exports = { createStudentFiles, spentChecks, StudentDocument, TIMELINE_LIMIT, TIMELINE_MERGE_MS, SNAPSHOT_LIMIT };
