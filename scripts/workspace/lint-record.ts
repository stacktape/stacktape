// The record of lint problems that existed when a rule was switched on: `eslint-suppressions.json` at the root of the
// public repository and at the root of apps/console. `bun lint` reads and writes it; lint-astro.ts keeps the counts for
// .astro files in it too, under the .astro file's own name. See docs/development.md#lint.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const recordFileName = 'eslint-suppressions.json';

/** File name, relative to the record's directory, then rule, then how many problems of that rule are recorded. */
export type LintRecord = Record<string, Record<string, { count: number }>>;

export const parseRecord = (text: string): LintRecord => {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new Error(`${recordFileName} is not an object of files.`);
  const record: LintRecord = {};
  for (const [file, rules] of Object.entries(parsed)) {
    if (typeof rules !== 'object' || rules === null) throw new Error(`${recordFileName}: ${file} has no rules.`);
    record[file] = {};
    for (const [rule, entry] of Object.entries(rules)) {
      const count = typeof entry === 'object' && entry !== null && 'count' in entry ? entry.count : undefined;
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 1)
        throw new Error(`${recordFileName}: ${file} ${rule} has no positive count.`);
      record[file][rule] = { count };
    }
  }
  return record;
};

export const readRecord = (file: string): LintRecord =>
  existsSync(file) ? parseRecord(readFileSync(file, 'utf8')) : {};

/** Writes the record the way `bun lint` does: keys sorted, two-space indent, no final newline. */
export const formatRecord = (record: LintRecord) => {
  const sorted: LintRecord = {};
  for (const [file, rules] of Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const names = Object.keys(rules).sort();
    if (names.length === 0) continue;
    sorted[file] = Object.fromEntries(names.map((rule) => [rule, { count: rules[rule]?.count ?? 0 }]));
  }
  return JSON.stringify(sorted, null, 2);
};

export const writeRecord = (file: string, record: LintRecord) => writeFileSync(file, formatRecord(record));

/** The recorded count of each rule, over every file. */
export const ruleTotals = (record: LintRecord) => {
  const totals = new Map<string, number>();
  for (const rules of Object.values(record))
    for (const [rule, { count }] of Object.entries(rules)) totals.set(rule, (totals.get(rule) ?? 0) + count);
  return totals;
};
