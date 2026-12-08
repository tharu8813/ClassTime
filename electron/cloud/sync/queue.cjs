'use strict';
// Persistent offline sync queue in Main process (<userData>/cloud-queue.sqlite).
// Lazy-opened so unconfigured start-up writes nothing to disk (docs/backend/OFFLINE_SYNC.md 4).
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_BACKOFF = Object.freeze({ baseMs: 60_000, maxMs: 3_600_000 });

function createSyncQueue({ userData, now = Date.now, uuid = randomUUID, random = Math.random, backoff = DEFAULT_BACKOFF } = {}) {
  if (!userData) throw new TypeError('userData directory is required');
  const dbPath = path.join(userData, 'cloud-queue.sqlite');
  const limits = { ...DEFAULT_BACKOFF, ...backoff };
  let db = null;

  function ensureDb() {
    if (db) return db;
    fs.mkdirSync(userData, { recursive: true });
    db = new DatabaseSync(dbPath);
    db.exec(`PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS sync_queue (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        resource_key TEXT NOT NULL,
        workspace_path TEXT NOT NULL,
        cloud_workspace_id TEXT,
        payload_ref TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        account_id_hash TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,
        last_error_code TEXT,
        last_error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_sync_queue_status ON sync_queue(account_id_hash, status, next_attempt_at);
      CREATE INDEX IF NOT EXISTS idx_sync_queue_resource ON sync_queue(resource_key, status);`);
    return db;
  }

  function hasDatabaseFile() {
    return Boolean(db) || fs.existsSync(dbPath);
  }

  function toPublicRow(row) {
    return {
      id: row.id,
      kind: row.kind,
      resourceKey: row.resource_key,
      cloudWorkspaceId: row.cloud_workspace_id ?? null,
      status: row.status,
      attempts: row.attempts,
      nextAttemptAt: row.next_attempt_at,
      lastErrorCode: row.last_error_code ?? null,
      lastErrorMessage: row.last_error_message ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function enqueue({ kind, resourceKey, workspacePath, cloudWorkspaceId = null, payloadRef, payloadHash, accountIdHash, idempotencyKey = uuid() }) {
    const conn = ensureDb();
    const ts = new Date(now()).toISOString();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const existing = conn.prepare(`SELECT id, payload_hash, idempotency_key FROM sync_queue
        WHERE account_id_hash = ? AND resource_key = ? AND kind = ? AND status = 'pending' LIMIT 1`)
        .get(accountIdHash, resourceKey, kind);
      if (existing) {
        const nextKey = existing.payload_hash === payloadHash ? existing.idempotency_key : idempotencyKey;
        conn.prepare(`UPDATE sync_queue SET workspace_path = ?, cloud_workspace_id = ?, payload_ref = ?, payload_hash = ?,
          idempotency_key = ?, next_attempt_at = 0, last_error_code = NULL, last_error_message = NULL, updated_at = ? WHERE id = ?`)
          .run(workspacePath, cloudWorkspaceId, payloadRef, payloadHash, nextKey, ts, existing.id);
        conn.exec('COMMIT');
        return toPublicRow(conn.prepare('SELECT * FROM sync_queue WHERE id = ?').get(existing.id));
      }
      const id = uuid();
      conn.prepare(`INSERT INTO sync_queue(
        id, kind, resource_key, workspace_path, cloud_workspace_id, payload_ref, payload_hash,
        account_id_hash, idempotency_key, status, attempts, next_attempt_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, 0, ?, ?)`)
        .run(id, kind, resourceKey, workspacePath, cloudWorkspaceId, payloadRef, payloadHash, accountIdHash, idempotencyKey, ts, ts);
      conn.exec('COMMIT');
      return toPublicRow(conn.prepare('SELECT * FROM sync_queue WHERE id = ?').get(id));
    } catch (error) { try { conn.exec('ROLLBACK'); } catch {} throw error; }
  }

  function list({ accountIdHash = null, status = null } = {}) {
    if (!hasDatabaseFile()) return [];
    const conn = ensureDb();
    const clauses = [];
    const args = [];
    if (accountIdHash) { clauses.push('account_id_hash = ?'); args.push(accountIdHash); }
    if (status) { clauses.push('status = ?'); args.push(status); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return conn.prepare(`SELECT * FROM sync_queue ${where} ORDER BY created_at ASC`).all(...args).map(toPublicRow);
  }

  function countPending({ accountIdHash = null } = {}) {
    if (!hasDatabaseFile()) return 0;
    const conn = ensureDb();
    if (accountIdHash) {
      return conn.prepare("SELECT COUNT(*) AS n FROM sync_queue WHERE account_id_hash = ? AND status IN ('pending', 'in_flight')").get(accountIdHash).n;
    }
    return conn.prepare("SELECT COUNT(*) AS n FROM sync_queue WHERE status IN ('pending', 'in_flight')").get().n;
  }

  function claimNext({ accountIdHash, maxGlobal = 2 } = {}) {
    if (!hasDatabaseFile()) return null;
    const conn = ensureDb();
    const tsMs = now();
    const tsIso = new Date(tsMs).toISOString();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const globalInFlight = conn.prepare("SELECT COUNT(*) AS n FROM sync_queue WHERE status = 'in_flight'").get().n;
      if (globalInFlight >= maxGlobal) { conn.exec('COMMIT'); return null; }
      const candidate = conn.prepare(`SELECT * FROM sync_queue
        WHERE account_id_hash = ? AND status = 'pending' AND next_attempt_at <= ?
          AND NOT EXISTS (SELECT 1 FROM sync_queue q2 WHERE q2.resource_key = sync_queue.resource_key AND q2.status = 'in_flight')
        ORDER BY created_at ASC LIMIT 1`).get(accountIdHash, tsMs);
      if (!candidate) { conn.exec('COMMIT'); return null; }
      conn.prepare("UPDATE sync_queue SET status = 'in_flight', updated_at = ? WHERE id = ?").run(tsIso, candidate.id);
      conn.exec('COMMIT');
      return {
        ...toPublicRow({ ...candidate, status: 'in_flight', updated_at: tsIso }),
        workspacePath: candidate.workspace_path,
        payloadRef: candidate.payload_ref,
        payloadHash: candidate.payload_hash,
        accountIdHash: candidate.account_id_hash,
        idempotencyKey: candidate.idempotency_key
      };
    } catch (error) { try { conn.exec('ROLLBACK'); } catch {} throw error; }
  }

  function markCompleted(id) {
    if (!hasDatabaseFile()) return false;
    const conn = ensureDb();
    const info = conn.prepare('DELETE FROM sync_queue WHERE id = ?').run(id);
    return info.changes > 0;
  }

  function computeBackoffMs(attempts, retryAfterMs = null) {
    if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) return Math.min(retryAfterMs, limits.maxMs);
    const exp = Math.min(limits.baseMs * (2 ** Math.max(0, attempts - 1)), limits.maxMs);
    return Math.round(exp + exp * 0.2 * random());
  }

  function markRetryableFailure(id, { errorCode = 'network_unavailable', errorMessage = '', retryAfterMs = null } = {}) {
    if (!hasDatabaseFile()) return null;
    const conn = ensureDb();
    const row = conn.prepare('SELECT attempts FROM sync_queue WHERE id = ?').get(id);
    if (!row) return null;
    const attempts = row.attempts + 1;
    const nextAttemptAt = now() + computeBackoffMs(attempts, retryAfterMs);
    const tsIso = new Date(now()).toISOString();
    conn.prepare(`UPDATE sync_queue SET status = 'pending', attempts = ?, next_attempt_at = ?,
      last_error_code = ?, last_error_message = ?, updated_at = ? WHERE id = ?`)
      .run(attempts, nextAttemptAt, errorCode, String(errorMessage || '').slice(0, 300), tsIso, id);
    return toPublicRow(conn.prepare('SELECT * FROM sync_queue WHERE id = ?').get(id));
  }

  function markPaused(id, { status = 'failed', errorCode = 'invalid_request', errorMessage = '' } = {}) {
    if (!hasDatabaseFile()) return null;
    const conn = ensureDb();
    const tsIso = new Date(now()).toISOString();
    conn.prepare(`UPDATE sync_queue SET status = ?, last_error_code = ?, last_error_message = ?, updated_at = ? WHERE id = ?`)
      .run(status, errorCode, String(errorMessage || '').slice(0, 300), tsIso, id);
    const row = conn.prepare('SELECT * FROM sync_queue WHERE id = ?').get(id);
    return row ? toPublicRow(row) : null;
  }

  function pauseAccountForAuth(accountIdHash) {
    if (!hasDatabaseFile() || !accountIdHash) return 0;
    const conn = ensureDb();
    const tsIso = new Date(now()).toISOString();
    const info = conn.prepare(`UPDATE sync_queue SET status = 'paused_auth', last_error_code = 'unauthorized', updated_at = ?
      WHERE account_id_hash = ? AND status IN ('pending', 'in_flight')`).run(tsIso, accountIdHash);
    return info.changes;
  }

  function resumeAccountAfterAuth(accountIdHash) {
    if (!hasDatabaseFile() || !accountIdHash) return 0;
    const conn = ensureDb();
    const tsIso = new Date(now()).toISOString();
    const info = conn.prepare(`UPDATE sync_queue SET status = 'pending', next_attempt_at = 0, last_error_code = NULL, updated_at = ?
      WHERE account_id_hash = ? AND status = 'paused_auth'`).run(tsIso, accountIdHash);
    return info.changes;
  }

  function resetInFlightOnStartup() {
    if (!hasDatabaseFile()) return 0;
    const conn = ensureDb();
    const tsIso = new Date(now()).toISOString();
    const info = conn.prepare("UPDATE sync_queue SET status = 'pending', next_attempt_at = 0, updated_at = ? WHERE status = 'in_flight'").run(tsIso);
    return info.changes;
  }

  function retryPaused({ accountIdHash, id = null } = {}) {
    if (!hasDatabaseFile()) return 0;
    const conn = ensureDb();
    const tsIso = new Date(now()).toISOString();
    if (id) {
      const info = conn.prepare(`UPDATE sync_queue SET status = 'pending', next_attempt_at = 0, last_error_code = NULL, last_error_message = NULL, updated_at = ?
        WHERE id = ? AND account_id_hash = ?`).run(tsIso, id, accountIdHash);
      return info.changes;
    }
    const info = conn.prepare(`UPDATE sync_queue SET status = 'pending', next_attempt_at = 0, last_error_code = NULL, last_error_message = NULL, updated_at = ?
      WHERE account_id_hash = ? AND status IN ('paused_auth', 'failed', 'conflict')`).run(tsIso, accountIdHash);
    return info.changes;
  }

  function close() {
    if (db) { try { db.close(); } catch {} db = null; }
  }

  return {
    enqueue, list, countPending, claimNext, markCompleted, markRetryableFailure,
    markPaused, pauseAccountForAuth, resumeAccountAfterAuth, resetInFlightOnStartup, retryPaused,
    close
  };
}

module.exports = { createSyncQueue, DEFAULT_BACKOFF };
