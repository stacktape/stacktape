import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import bundledSnapshotFile from '@generated/aws-price/aws-prices.json.gz' with { type: 'file' };
import { parsePriceSnapshot, type PriceSnapshot } from '@stacktape/pricing/snapshot';
import { withTimeout } from '@utils/misc';
import { localStatePaths } from 'src/config/local-state-paths';

/**
 * Prices for cost estimates, without a Stacktape account and without sending anything about the user.
 *
 * The Console's daily price loader publishes one snapshot of AWS's list prices at a public address. The CLI downloads
 * it with a plain GET, keeps the last valid copy, and falls back to the copy bundled when this CLI was built. Offline,
 * blocked or with a broken download, an estimate still works; it is just based on older prices, and the caller shows
 * how old they are.
 *
 * `STACKTAPE_PRICE_SNAPSHOT_URL` replaces the address (tests, the dev Console); `off` uses only the bundled copy.
 */
export const PRICE_SNAPSHOT_URL = 'https://prices.stacktape.com/v1/aws-prices.json.gz';

/** A downloaded copy younger than this is used without contacting the network. The Console refreshes once a day. */
const CACHE_FRESH_MS = 6 * 60 * 60 * 1000;
/** A download that takes longer is abandoned and the cached or bundled prices are used. */
const DOWNLOAD_TIMEOUT_MS = 4000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The copy bundled at build time. A compiled executable embeds it (an absolute path in its virtual file system) and a
 * source run reads it from the checkout; the dev bundle copies it next to its own file and refers to it relatively.
 */
const bundledSnapshotPath = isAbsolute(bundledSnapshotFile)
  ? bundledSnapshotFile
  : join(import.meta.dir, bundledSnapshotFile);

export type LoadedPriceSnapshot = {
  snapshot: PriceSnapshot;
  /** `downloaded` now, `cached` from an earlier download, or `bundled` with this CLI. */
  origin: 'downloaded' | 'cached' | 'bundled';
  /** Whole days since the prices were read from AWS. */
  ageDays: number;
  /** Why the download did not provide the prices, when it was attempted and failed. For debug output. */
  downloadProblem?: string;
};

type LoadOptions = {
  url?: string;
  cacheFile?: string;
  bundledPath?: string;
  fetchImpl?: typeof fetch;
  downloadTimeoutMs?: number;
  now?: () => number;
};

const readSnapshotFile = async (path: string) => parsePriceSnapshot(new Uint8Array(await readFile(path)));

const writeCache = async (cacheFile: string, bytes: Uint8Array) => {
  try {
    await mkdir(dirname(cacheFile), { recursive: true });
    // A command killed mid-write must not leave a truncated copy where the next one reads it.
    const temporaryFile = `${cacheFile}.${process.pid}.tmp`;
    await writeFile(temporaryFile, bytes);
    await rename(temporaryFile, cacheFile);
  } catch {
    // An unwritable home only means the next command downloads again.
  }
};

/** The published file, within `timeoutMs` for the request and the body together. */
const download = ({ url, fetchImpl, timeoutMs }: { url: string; fetchImpl: typeof fetch; timeoutMs: number }) => {
  const abort = new AbortController();
  const work = (async () => {
    const response = await fetchImpl(url, { signal: abort.signal });
    if (!response.ok) throw new Error(`the price download returned HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { bytes, snapshot: parsePriceSnapshot(bytes) };
  })();
  return withTimeout(work, timeoutMs, `the price download took longer than ${timeoutMs / 1000} s`, () => abort.abort());
};

const createdAtOf = (snapshot: PriceSnapshot) => Date.parse(snapshot.createdAt);

/** The copy with the newest prices; on a tie, the first one given. */
const newest = <Copy extends { snapshot: PriceSnapshot }>(...copies: (Copy | undefined)[]): Copy | undefined =>
  copies.reduce<Copy | undefined>(
    (best, copy) => (!copy ? best : !best || createdAtOf(copy.snapshot) > createdAtOf(best.snapshot) ? copy : best),
    undefined
  );

type Copy = { snapshot: PriceSnapshot; origin: LoadedPriceSnapshot['origin'] };

/**
 * The newest of the downloaded, cached and bundled prices. Every copy is compared, so neither a published file that
 * stopped being refreshed nor an old cache ever replaces newer prices, and `off` reads only the bundled copy.
 */
export const loadPriceSnapshotUncached = async ({
  url = process.env.STACKTAPE_PRICE_SNAPSHOT_URL || PRICE_SNAPSHOT_URL,
  cacheFile = localStatePaths.priceSnapshotCacheFile(),
  bundledPath = bundledSnapshotPath,
  fetchImpl = globalThis.fetch,
  downloadTimeoutMs = DOWNLOAD_TIMEOUT_MS,
  now = Date.now
}: LoadOptions = {}): Promise<LoadedPriceSnapshot> => {
  const result = ({ snapshot, origin }: Copy, downloadProblem?: string): LoadedPriceSnapshot => ({
    snapshot,
    origin,
    // A clock behind the price date reads as today rather than as a negative age.
    ageDays: Math.max(0, Math.floor((now() - createdAtOf(snapshot)) / DAY_MS)),
    ...(downloadProblem ? { downloadProblem } : {})
  });
  const bundled: Copy | undefined = await readSnapshotFile(bundledPath)
    .then((snapshot) => ({ snapshot, origin: 'bundled' as const }))
    .catch(() => undefined);
  if (url === 'off') {
    if (!bundled) throw new Error('No usable prices: downloading is off and the bundled copy is unreadable.');
    return result(bundled);
  }

  const cached: Copy | undefined = await readSnapshotFile(cacheFile)
    .then((snapshot) => ({ snapshot, origin: 'cached' as const }))
    .catch(() => undefined);
  const cacheAgeMs = cached
    ? await stat(cacheFile)
        .then(({ mtimeMs }) => now() - mtimeMs)
        .catch(() => undefined)
    : undefined;
  // A copy written "in the future" (the clock was set back) is not fresh: its age is unknown.
  if (cacheAgeMs !== undefined && cacheAgeMs >= 0 && cacheAgeMs < CACHE_FRESH_MS) {
    return result(newest(cached, bundled)!);
  }

  let downloadProblem: string | undefined;
  try {
    const downloaded = await download({ url, fetchImpl, timeoutMs: downloadTimeoutMs });
    const copy: Copy = { snapshot: downloaded.snapshot, origin: 'downloaded' };
    // Replace the cache only with prices at least as new; an older published file is used for nothing.
    if (!cached || createdAtOf(copy.snapshot) >= createdAtOf(cached.snapshot)) {
      await writeCache(cacheFile, downloaded.bytes);
    }
    return result(newest(copy, cached, bundled)!);
  } catch (error) {
    downloadProblem = error instanceof Error ? error.message : String(error);
  }

  const best = newest(cached, bundled);
  if (!best) {
    throw new Error(`No usable prices: the download failed (${downloadProblem}) and the bundled copy is unreadable.`);
  }
  return result(best, downloadProblem);
};

let loading: Promise<LoadedPriceSnapshot> | undefined;

/** The prices for this command, loaded once however many estimates it makes. */
export const loadPriceSnapshot = (): Promise<LoadedPriceSnapshot> => {
  loading ??= loadPriceSnapshotUncached();
  return loading;
};
