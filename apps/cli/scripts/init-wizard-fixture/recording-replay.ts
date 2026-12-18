/**
 * The fixture's deploy from a recording: the stdout of a real `stacktape deploy --agent`, one JSONL record per line.
 *
 * Each record is handed over at its own time from the first record, `speed` times faster than recorded, with its times
 * moved to now on the (virtual, see `clock-shim.ts`) clock. Played on a clock as fast as the replay, every time the page
 * computes is the recording's. The outcome is what `runDeploy` in `src/init/run-init.ts` makes of the same stream.
 */

import { readFileSync } from 'node:fs';

export type RecordedOutcome = {
  ok: boolean;
  code: string;
  message: string;
  /** The `data` of the result record: for a deploy, `{ result: { stackInfo, ... } }`. */
  data?: unknown;
};

type Entry = { at: number; record: Record<string, unknown> } | { at: number; line: string };

/** The recording's lines with their time from its first record, in milliseconds. Blank lines are left out. */
export const readRecording = (path: string): { entries: Entry[]; firstTs: number } => {
  const entries: Entry[] = [];
  let firstTs: number | undefined;
  let at = 0;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (line.trim() === '') continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      // What the real child prints besides its records still reaches the page, as a raw line.
      entries.push({ at, line });
      continue;
    }
    if (typeof record !== 'object' || record === null || Array.isArray(record)) {
      entries.push({ at, line });
      continue;
    }
    const ts = Date.parse(String((record as { ts?: unknown }).ts));
    if (!Number.isNaN(ts)) {
      firstTs ??= ts;
      at = Math.max(at, ts - firstTs);
    }
    entries.push({ at, record: record as Record<string, unknown> });
  }
  return { entries, firstTs: firstTs ?? 0 };
};

/** A record with its times moved by `shift`: `ts`, and the epoch milliseconds of `since` in progress details. */
const moved = (record: Record<string, unknown>, shift: number): Record<string, unknown> => {
  const move = (value: unknown, key?: string): unknown => {
    if (key === 'since' && typeof value === 'number' && value > 1e12) return value + shift;
    if (key === 'ts' && typeof value === 'string' && !Number.isNaN(Date.parse(value))) {
      return new Date(Date.parse(value) + shift).toISOString();
    }
    if (Array.isArray(value)) return value.map((entry) => move(entry));
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, move(entry, name)]));
    }
    return value;
  };
  return move(record) as Record<string, unknown>;
};

/**
 * What the wizard makes of the stream: its one result record is the outcome. A second one makes the stream invalid,
 * and without any the deploy ended the way a child that died does (a recording has no exit code; it never succeeds
 * without saying so).
 */
export const outcomeOf = (results: ReadonlyArray<Record<string, unknown>>): RecordedOutcome => {
  if (results.length === 0) {
    return {
      ok: false,
      code: 'DEPLOY_FAILED',
      message: 'The deploy stopped without an error message. Check the deploy log below.'
    };
  }
  if (results.length > 1) {
    return {
      ok: false,
      code: 'DEPLOY_PROTOCOL_INVALID',
      message: "Couldn't tell if the deploy succeeded because of an internal error. Check the deploy log below."
    };
  }
  const [result] = results;
  return {
    ok: result!.ok === true,
    code: String(result!.code),
    message: String(result!.message),
    ...(result!.data === undefined ? {} : { data: result!.data })
  };
};

/** The public address of each of `names` that a deploy result carries, the way `readResourceUrl` picks it. */
export const addressesIn = (data: unknown, names: readonly string[]): Array<{ resourceName: string; url: string }> => {
  const resources = (data as { result?: { stackInfo?: { resources?: Record<string, unknown> } } } | undefined)?.result
    ?.stackInfo?.resources;
  const addresses: Array<{ resourceName: string; url: string }> = [];
  for (const resourceName of names) {
    const params = (resources?.[resourceName] as { referenceableParams?: Record<string, { value?: unknown }> })
      ?.referenceableParams;
    const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);
    const candidate = [params?.url?.value, first(params?.cdnCustomDomainUrls?.value), params?.cdnUrl?.value].find(
      (value): value is string => typeof value === 'string' && value.startsWith('https://')
    );
    if (candidate !== undefined) addresses.push({ resourceName, url: candidate.split(', ')[0]! });
  }
  return addresses;
};

/** Plays the recording at `path`. Resolves with its outcome once its last line is out. */
export const replayRecording = async ({
  path,
  speed,
  emit,
  onLine
}: {
  path: string;
  speed: number;
  emit: (record: Record<string, unknown>) => void;
  onLine: (line: string) => void;
}): Promise<RecordedOutcome> => {
  const { entries, firstTs } = readRecording(path);
  // `Date` is the virtual clock when `speed` is not 1; `performance.now()` is always real.
  const shift = Date.now() - firstTs;
  const startedAt = performance.now();
  const results: Array<Record<string, unknown>> = [];
  for (const entry of entries) {
    const wait = startedAt + entry.at / speed - performance.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    if ('line' in entry) {
      onLine(entry.line);
      continue;
    }
    const record = moved(entry.record, shift);
    if (record.type === 'result') results.push(record);
    emit(record);
  }
  return outcomeOf(results);
};
