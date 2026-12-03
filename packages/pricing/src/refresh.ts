import { fileURLToPath } from 'node:url';
import { collectAllPrices, type downloadSimplePricingInfo } from './internal/pricing';
import { createPriceSnapshot, encodePriceSnapshot, type PriceSnapshot } from './snapshot';

/**
 * Builds the price snapshot from AWS's public price files: `refresh:catalog:aws-prices` runs it before each release
 * and commits the result as the copy the CLI and the Console use (`@stacktape/pricing/bundled`). The prices are
 * validated, so a refresh that read only part of an offer throws `InvalidPriceSnapshotError` and writes nothing.
 */
export const buildPriceSnapshot = async ({
  now = () => new Date(),
  downloadPricing
}: {
  now?: () => Date;
  /** Tests replace the download of each offer. */
  downloadPricing?: typeof downloadSimplePricingInfo;
} = {}): Promise<PriceSnapshot> =>
  createPriceSnapshot({
    products: await collectAllPrices(downloadPricing ? { downloadPricing } : {}),
    createdAt: now()
  });

/** The committed module `bundledPriceSnapshot` reads. */
export const BUNDLED_SNAPSHOT_MODULE = fileURLToPath(new URL('../generated/aws-prices.ts', import.meta.url));

/** The source of that module: the snapshot file as base64, so every bundler and runtime loads it as plain code. */
export const bundledSnapshotModuleSource = (snapshot: PriceSnapshot) =>
  [
    '// Written by `pnpm --filter @stacktape/cli run refresh:catalog:aws-prices`. Do not edit.',
    '',
    '/** The price snapshot (`encodePriceSnapshot`) as base64. Read it with `bundledPriceSnapshot`. */',
    'export const AWS_PRICES_SNAPSHOT_GZIP_BASE64: string =',
    `  '${Buffer.from(encodePriceSnapshot(snapshot)).toString('base64')}';`,
    ''
  ].join('\n');
