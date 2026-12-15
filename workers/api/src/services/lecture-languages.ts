import type { LanguageCount } from '../../../../packages/api-contract/src/index.ts';
import type { LanguageCountRow } from '../db/workspaces.ts';

/**
 * Language counts by lecture id. The language bar is decoration: when the counts cannot be read
 * (for example before the migration is applied) the list is still served, without languages.
 */
export async function lectureLanguages<Row extends LanguageCountRow>(
  ids: string[],
  load: (ids: string[]) => Promise<Row[]>,
  idOf: (row: Row) => string,
): Promise<(id: string) => { languages?: LanguageCount[] }> {
  if (ids.length === 0) return () => ({});
  let rows: Row[];
  try {
    rows = await load(ids);
    if (!Array.isArray(rows)) return () => ({});
  } catch {
    return () => ({});
  }
  const byId = new Map<string, LanguageCount[]>();
  for (const row of rows) {
    const list = byId.get(idOf(row)) ?? [];
    list.push({ language: row.language as LanguageCount['language'], problems: Number(row.problem_count) });
    byId.set(idOf(row), list);
  }
  for (const list of byId.values()) list.sort((a, b) => b.problems - a.problems || a.language.localeCompare(b.language));
  return (id) => ({ languages: byId.get(id) ?? [] });
}
