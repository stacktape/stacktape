import { gunzipSync, gzipSync } from 'node:zlib';
import type { PricingInfo, RegionalPricingInfo } from './catalog';

/**
 * The published price snapshot: every product the price table holds, in every region, as one gzip-compressed JSON
 * file. The Console's daily price loader publishes it after a complete refresh, the public refresh script builds the
 * copy bundled with the CLI, and the CLI reads either one with `parsePriceSnapshot`.
 *
 * A change that older CLIs cannot read needs a new `formatVersion` and a new published path; additive product names do
 * not.
 */
export const PRICE_SNAPSHOT_FORMAT = 'stacktape-aws-prices';
export const PRICE_SNAPSHOT_FORMAT_VERSION = 1;

export type PriceSnapshot = {
  format: typeof PRICE_SNAPSHOT_FORMAT;
  formatVersion: typeof PRICE_SNAPSHOT_FORMAT_VERSION;
  /** When the prices were read from AWS's public price files (ISO 8601). */
  createdAt: string;
  products: PricingInfo;
};

/**
 * One product from every offer and the static prices. A refresh that stopped half-way, or a truncated file, lacks at
 * least one of them and is refused rather than read as "free".
 */
export const PRICE_SNAPSHOT_REQUIRED_PRODUCTS = [
  'ECS-cpu-AMD64-Linux',
  'EFS-storage',
  'ElastiCache-instance-cache.t4g.micro',
  'ElastiCache-instance-valkey-cache.t4g.micro',
  'ElastiCache-serverless-storage-valkey',
  'EC2-instance-t3.micro-Linux',
  'EC2-load-balancer-application',
  'VPC-nat-gateway',
  'RDS-instance-db.t4g.micro-postgres',
  'RDS-gp3-storage-postgres',
  'RDS-serverless-V2-aurora-postgresql',
  'OpenSearch-instance-t3.small.search',
  'S3-storage',
  'DynamoDB-storage',
  'ApiGateway-http-api-requests',
  'Lambda-price-per-request',
  'Lambda-execution-time-provisioned',
  'CloudWatch-alarm',
  'CloudWatch-logs-ingestion',
  'WAF-firewall',
  'Events-published-messages',
  'EC2-public-ip'
] as const;

/**
 * Each required regional product must have a price in these regions and in at least `PRICE_SNAPSHOT_MIN_REGIONS`
 * regions in all, so a refresh that read only part of an offer file is refused. (December 2026: 23 to 38.)
 */
export const PRICE_SNAPSHOT_REQUIRED_REGIONS = [
  'us-east-1',
  'us-west-2',
  'eu-west-1',
  'eu-central-1',
  'ap-southeast-1'
];
export const PRICE_SNAPSHOT_MIN_REGIONS = 20;

/**
 * Products per family with many sizes, at about half of what a complete refresh produced in December 2026 (EC2 1,427,
 * RDS 2,686, OpenSearch 244, ElastiCache 185).
 */
export const PRICE_SNAPSHOT_MIN_PRODUCTS: Record<string, number> = {
  'EC2-instance-': 700,
  'RDS-instance-': 1300,
  'OpenSearch-instance-': 120,
  'ElastiCache-instance-': 90
};

export class InvalidPriceSnapshotError extends Error {
  constructor(problem: string) {
    super(`The price snapshot is not usable: ${problem}`);
    this.name = 'InvalidPriceSnapshotError';
  }
}

/** A price in USD that is a plain non-negative number, never an empty string or `NaN` that would read as free. */
const isRegionalPrice = (value: unknown): value is RegionalPricingInfo => {
  const price = value as RegionalPricingInfo;
  return (
    typeof price === 'object' &&
    price !== null &&
    typeof price.unit === 'string' &&
    price.currency === 'USD' &&
    typeof price.pricePerUnit === 'string' &&
    /^\d+(\.\d+)?([eE]-?\d+)?$/.test(price.pricePerUnit) &&
    Number.isFinite(Number(price.pricePerUnit))
  );
};

/** Throws `InvalidPriceSnapshotError` unless `value` is a complete snapshot of a format version this code reads. */
export const validatePriceSnapshot = (value: unknown): PriceSnapshot => {
  const snapshot = value as Partial<PriceSnapshot> | null;
  if (typeof snapshot !== 'object' || snapshot === null) throw new InvalidPriceSnapshotError('it is not an object.');
  if (snapshot.format !== PRICE_SNAPSHOT_FORMAT) throw new InvalidPriceSnapshotError('it has an unknown format.');
  if (snapshot.formatVersion !== PRICE_SNAPSHOT_FORMAT_VERSION) {
    throw new InvalidPriceSnapshotError(`format version ${String(snapshot.formatVersion)} is not supported.`);
  }
  if (typeof snapshot.createdAt !== 'string' || Number.isNaN(Date.parse(snapshot.createdAt))) {
    throw new InvalidPriceSnapshotError('it has no valid creation time.');
  }
  const products = snapshot.products;
  if (typeof products !== 'object' || products === null || Array.isArray(products)) {
    throw new InvalidPriceSnapshotError('it has no products.');
  }
  for (const [productName, regions] of Object.entries(products)) {
    if (typeof regions !== 'object' || regions === null || !Object.values(regions).every(isRegionalPrice)) {
      throw new InvalidPriceSnapshotError(`product ${productName} has a malformed price.`);
    }
  }
  const missing = PRICE_SNAPSHOT_REQUIRED_PRODUCTS.filter((productName) => {
    const regions = products[productName];
    if (!regions) return true;
    if (regions.ALL_REGIONS) return false;
    return (
      Object.keys(regions).length < PRICE_SNAPSHOT_MIN_REGIONS ||
      PRICE_SNAPSHOT_REQUIRED_REGIONS.some((region) => !regions[region])
    );
  });
  if (missing.length) {
    throw new InvalidPriceSnapshotError(
      `it lacks ${missing.join(', ')} (or their regional prices), so the refresh that produced it was partial.`
    );
  }
  const names = Object.keys(products);
  const thin = Object.entries(PRICE_SNAPSHOT_MIN_PRODUCTS).filter(
    ([prefix, minimum]) => names.filter((name) => name.startsWith(prefix)).length < minimum
  );
  if (thin.length) {
    throw new InvalidPriceSnapshotError(
      `it has too few ${thin.map(([prefix]) => `${prefix}*`).join(', ')} products, so the refresh that produced it was partial.`
    );
  }
  return snapshot as PriceSnapshot;
};

const sortKeys = <Value>(record: Record<string, Value>): Record<string, Value> =>
  Object.fromEntries(
    Object.keys(record)
      .toSorted()
      .map((key) => [key, record[key]])
  );

/** A validated snapshot with sorted product and region keys, so the same prices always produce the same bytes. */
export const createPriceSnapshot = ({ products, createdAt }: { products: PricingInfo; createdAt: Date }) =>
  validatePriceSnapshot({
    format: PRICE_SNAPSHOT_FORMAT,
    formatVersion: PRICE_SNAPSHOT_FORMAT_VERSION,
    createdAt: createdAt.toISOString(),
    products: sortKeys(Object.fromEntries(Object.entries(products).map(([name, regions]) => [name, sortKeys(regions)])))
  });

/** The published file: gzip-compressed JSON. */
export const encodePriceSnapshot = (snapshot: PriceSnapshot): Uint8Array =>
  gzipSync(JSON.stringify(validatePriceSnapshot(snapshot)), { level: 9 });

/** Reads a published or bundled file. Throws `InvalidPriceSnapshotError` for anything that is not a complete snapshot. */
export const parsePriceSnapshot = (bytes: Uint8Array): PriceSnapshot => {
  let json: string;
  try {
    json = gunzipSync(bytes).toString('utf8');
  } catch {
    throw new InvalidPriceSnapshotError('it is not a gzip file, or it is truncated.');
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new InvalidPriceSnapshotError('it is not valid JSON.');
  }
  return validatePriceSnapshot(value);
};
