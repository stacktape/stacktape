import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import bundledSnapshotFile from '@generated/aws-price/aws-prices.json.gz' with { type: 'file' };
import { parsePriceSnapshot, type PriceSnapshot } from '@stacktape/pricing/snapshot';
import { localStatePaths } from 'src/config/local-state-paths';

/**
 * Prices for cost estimates, without a Stacktape account and without sending anything about the user.
 *
 * The Console's daily price loader publishes one snapshot of AWS's list prices at a public address. The CLI downloads
 * it with a plain GET, keeps the last valid copy, and falls back to the copy bundled when this CLI was built. Offline,
 * blocked or with a broken download, an estimate still works; it is just based on older prices, and the caller shows
 * how old they are.
 *
 * `STACKTAPE_PRICE_SNAPSHOT_URL` replaces the address (tests, the dev Console); `off` disables downloading.
 */
export const PRICE_SNAPSHOT_URL = 'https://prices.stacktape.com/v1/aws-prices.json.gz';

/** A downloaded copy younger than this is used without contacting the network. The Console refreshes once a day. */
const CACHE_FRESH_MS = 6 * 60 * 60 * 1000;
/** A download that takes longer is abandoned and the cached or bundled prices are used. */
const DOWNLOAD_TIMEOUT_MS = 8000;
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

const download = async ({ url, fetchImpl }: { url: string; fetchImpl: typeof fetch }) => {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`the price download returned HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { bytes, snapshot: parsePriceSnapshot(bytes) };
};

const newer = (left: PriceSnapshot | undefined, right: PriceSnapshot | undefined) =>
  !left ? right : !right ? left : Date.parse(right.createdAt) > Date.parse(left.createdAt) ? right : left;

export const loadPriceSnapshotUncached = async ({
  url = process.env.STACKTAPE_PRICE_SNAPSHOT_URL || PRICE_SNAPSHOT_URL,
  cacheFile = localStatePaths.priceSnapshotCacheFile(),
  bundledPath = bundledSnapshotPath,
  fetchImpl = globalThis.fetch,
  now = Date.now
}: LoadOptions = {}): Promise<LoadedPriceSnapshot> => {
  const result = (snapshot: PriceSnapshot, origin: LoadedPriceSnapshot['origin'], downloadProblem?: string) => ({
    snapshot,
    origin,
    ageDays: Math.max(0, Math.floor((now() - Date.parse(snapshot.createdAt)) / DAY_MS)),
    ...(downloadProblem ? { downloadProblem } : {})
  });

  const cached = await readSnapshotFile(cacheFile).catch(() => undefined);
  const cachedAt = cached
    ? await stat(cacheFile)
        .then(({ mtimeMs }) => mtimeMs)
        .catch(() => 0)
    : 0;
  if (cached && now() - cachedAt < CACHE_FRESH_MS) return result(cached, 'cached');

  let downloadProblem: string | undefined;
  if (url !== 'off') {
    try {
      const downloaded = await download({ url, fetchImpl });
      await writeCache(cacheFile, downloaded.bytes);
      // A published file that stopped being refreshed must not replace newer prices bundled with this CLI.
      const bundled = await readSnapshotFile(bundledPath).catch(() => undefined);
      return newer(downloaded.snapshot, bundled) === bundled
        ? result(bundled!, 'bundled')
        : result(downloaded.snapshot, 'downloaded');
    } catch (error) {
      downloadProblem = error instanceof Error ? error.message : String(error);
    }
  }

  const bundled = await readSnapshotFile(bundledPath).catch(() => undefined);
  // An upgraded CLI can bundle newer prices than an old download.
  const best = newer(cached, bundled);
  if (!best)
    throw new Error(
      `No usable prices: the download failed (${downloadProblem ?? 'disabled'}) and the bundled copy is unreadable.`
    );
  return result(best, best === cached ? 'cached' : 'bundled', downloadProblem);
};

let loading: Promise<LoadedPriceSnapshot> | undefined;

/** The prices for this command, loaded once however many estimates it makes. */
export const loadPriceSnapshot = (): Promise<LoadedPriceSnapshot> => {
  loading ??= loadPriceSnapshotUncached();
  return loading;
};
