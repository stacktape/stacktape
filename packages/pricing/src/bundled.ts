import { AWS_PRICES_SNAPSHOT_GZIP_BASE64 } from '../generated/aws-prices';
import { parsePriceSnapshot, type PriceSnapshot } from './snapshot';

let snapshot: PriceSnapshot | undefined;

/**
 * The AWS list prices the CLI and the Console price with. `refresh:catalog:aws-prices` reads them from AWS's public
 * price files before each release and commits them, so they are as old as the build; `createdAt` says when they were
 * read. Decoded on the first call (about 70 ms and 15 MB of memory), then shared by the process.
 */
export const bundledPriceSnapshot = (): PriceSnapshot =>
  (snapshot ??= parsePriceSnapshot(Buffer.from(AWS_PRICES_SNAPSHOT_GZIP_BASE64, 'base64')));
