/** Helpers for the `ClassTime-Client` header (docs/backend/API_CONTRACT.md 1.6, 1.14). */

export type ClientKind = 'student' | 'editor' | 'web';

export interface ClientIdentity {
  kind: ClientKind;
  version: string;
}

/** e.g. `student/2.1.0 (win32-x64)`. The platform part is optional and never stored. */
const CLIENT_HEADER = /^(student|editor|web)\/(\d{1,4}\.\d{1,4}\.\d{1,4})(?: \([A-Za-z0-9_.-]{1,40}\))?$/;

/** Returns `null` when the header is absent, `undefined` when present but malformed. */
export function parseClientHeader(value: string | undefined | null): ClientIdentity | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (value.length > 80) return undefined;
  const match = CLIENT_HEADER.exec(value);
  if (!match) return undefined;
  return { kind: match[1] as ClientKind, version: match[2] as string };
}

/** Compares `major.minor.patch` strings. Returns <0, 0 or >0. Non-numeric parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
