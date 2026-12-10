import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DB_GUARD_ERRORS } from '../../src/db/errors.ts';

/**
 * Static guards for the DB access rules (docs/backend/DATABASE_ACCESS.md 2.1, ADR-0005):
 *  - only repository modules in src/db/ import the privileged (server key) client;
 *  - only src/db/privileged.ts reads the SUPABASE_SECRET_KEY value;
 *  - the guard-message table matches messages that really exist in the archived migrations.
 */

const srcDir = fileURLToPath(new URL('../../src', import.meta.url).href);
const migrationsDir = fileURLToPath(new URL('../../../../supabase/migrations', import.meta.url).href);

function listTs(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listTs(path) : path.endsWith('.ts') ? [path] : [];
  });
}

const files = listTs(srcDir).map((path) => ({ rel: relative(srcDir, path).split(sep).join('/'), text: readFileSync(path, 'utf8') }));

describe('privileged client boundary', () => {
  it('only src/db/* modules import db/privileged.ts', () => {
    const importers = files.filter((f) => /from\s+['"][^'"]*privileged(\.ts)?['"]/.test(f.text)).map((f) => f.rel);
    expect(importers.length).toBeGreaterThan(0);
    for (const rel of importers) expect(rel, rel).toMatch(/^db\/[a-z-]+\.ts$/);
    // Routes, services and middleware never import it.
    expect(importers.filter((rel) => /^(routes|services|middleware|auth|http)\//.test(rel))).toEqual([]);
  });

  it('only db/privileged.ts reads the SUPABASE_SECRET_KEY value', () => {
    const readers = files.filter((f) => /\.SUPABASE_SECRET_KEY\b|\[['"]SUPABASE_SECRET_KEY['"]\]/.test(f.text)).map((f) => f.rel);
    expect(readers).toEqual(['db/privileged.ts']);
    // The name may appear elsewhere only as documentation or the health presence list.
    const mentions = files.filter((f) => f.text.includes('SUPABASE_SECRET_KEY')).map((f) => f.rel).sort();
    expect(mentions).toEqual(['db/privileged.ts', 'env.d.ts', 'routes/system.ts']);
  });

  it('repository functions in privileged modules take a context first (no free-standing actor ids)', () => {
    for (const f of files.filter((file) => /^db\/(entitlements|billing|sessions|service-flags|workspaces|storage|publications|enrollments|progress|submissions|grading|announcements|privacy|service-status|support|admin|classroom-owner)\.ts$/.test(file.rel))) {
      const exported = [...f.text.matchAll(/export async function (\w+)\(([^)]*)\)/g)];
      expect(exported.length, f.rel).toBeGreaterThan(0);
      for (const [, name, params] of exported) expect(params, `${f.rel} ${name}`).toMatch(/^ctx: (DbContext|SystemDbContext)\b/);
    }
  });

  it('admin modules never reference student code, submissions, grades, or deferred billing refund tables', () => {
    const adminFiles = files.filter((f) => f.rel === 'routes/admin.ts' || f.rel === 'db/admin.ts' || f.rel === 'services/admin.ts');
    expect(adminFiles.length).toBe(3);
    const combined = adminFiles.map((f) => f.text).join('\n');
    for (const forbidden of [
      'student_progress',
      'student_code_versions',
      'grading_runs',
      'billing_refund_review_queue',
      'billing_fulfillment_queue',
      'billing_payment_summary',
      'submissions',
    ]) {
      expect(combined).not.toContain(forbidden);
    }
  });
});

describe('guard message table ↔ migrations', () => {
  const sql = readdirSync(migrationsDir).filter((n) => n.endsWith('.sql')).map((n) => readFileSync(join(migrationsDir, n), 'utf8')).join('\n');
  const raised = [...sql.matchAll(/raise exception '([^']+)'/g)].map((m) => m[1] as string);

  it('every rule matches at least one message raised by a migration', () => {
    for (const rule of DB_GUARD_ERRORS) {
      expect(raised.some((message) => rule.match.test(message)), String(rule.match)).toBe(true);
    }
  });

  it('the messages Phase 3 and Phase 5A APIs can hit are mapped', () => {
    for (const message of [
      'Teacher role required',
      'Trial already claimed',
      'Existing subscription must be resolved first',
      'Unresolved payment requires reconciliation',
      'Joining disabled',
      'Publication required for join code',
      'Deleted workspace cannot be published',
      'Sealed snapshot required',
      'Schedule must start in future',
      'Snapshot requires at least one problem',
      'Join code rate limit exceeded',
      'Enrollment blocked',
      'Enrollment not active',
      'Invalid join request',
      'Draft revision conflict',
      'Resubmission request already open',
      'Manual grade reason required',
      'Score exceeds published maximum',
      'Reported score exceeds maximum',
      'Current visible live problem required',
      'Practice mode not available',
      'Active time cannot decrease',
      'Authorized grader required',
      'Submission deadline passed',
      'Attempt limit exceeded',
      'Student file scope mismatch',
      'Active deletion request already exists',
      'Invalid privacy request',
    ]) {
      expect(raised).toContain(message);
      expect(DB_GUARD_ERRORS.some((rule) => rule.match.test(message)), message).toBe(true);
    }
  });
});
