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
 * Every product the estimator can show a price for: the list `products.test.ts` checks against AWS's rates, product by
 * product (instance hours by sample sizes). A snapshot without one of them is refused, so a refresh that stopped
 * half-way or lost rows is never read as "free" and never published.
 */
export const PRICE_SNAPSHOT_REQUIRED_PRODUCTS = [
  'ApiGateway-http-api-requests',
  'CloudMap-api-calls',
  'CloudMap-registered-resource',
  'CloudWatch-custom-metric',
  'EC2-ebs-gp3-storage',
  'RDS-aurora-io-optimized-storage',
  'RDS-instance-io-optimized-db.r6g.large-aurora-mysql',
  'RDS-instance-io-optimized-db.r6g.large-aurora-postgresql',
  'RDS-serverless-V2-io-optimized-aurora-mysql',
  'RDS-serverless-V2-io-optimized-aurora-postgresql',
  'Route53-hosted-zone',
  'CloudWatch-alarm',
  'CloudWatch-logs-ingestion',
  'CloudWatch-logs-storage',
  'DynamoDB-onDemand-read',
  'DynamoDB-onDemand-write',
  'DynamoDB-storage',
  'DynamoDB-pitr-storage',
  'DynamoDB-provisioned-read',
  'DynamoDB-provisioned-write',
  'EC2-instance-t3.micro-Linux',
  'EC2-instance-m5.large-Linux',
  'EC2-instance-t4g.nano-Linux',
  'EC2-load-balancer-application',
  'EC2-load-balancer-lcu-application',
  'EC2-load-balancer-network',
  'EC2-load-balancer-lcu-network',
  'EC2-public-ip',
  'ECS-cpu-AMD64-Linux',
  'ECS-memory-AMD64-Linux',
  'ECS-cpu-ARM-Linux',
  'ECS-memory-ARM-Linux',
  'EFS-storage',
  'EFS-elastic-reads',
  'EFS-elastic-writes',
  'EFS-provisioned-throughput',
  'ElastiCache-instance-cache.t4g.micro',
  'ElastiCache-instance-valkey-cache.t4g.micro',
  'ElastiCache-serverless-storage-valkey',
  'ElastiCache-serverless-ecpu-valkey',
  'Events-published-messages',
  'Lambda-price-per-request',
  'Lambda-execution-time',
  'Lambda-execution-time-arm',
  'Lambda-execution-time-provisioned',
  'Lambda-execution-time-provisioned-arm',
  'Lambda-provisioned-concurrency',
  'Lambda-provisioned-concurrency-arm',
  'Lambda-price-for-storage',
  'Lambda-edge-execution-time',
  'Lambda-edge-price-per-request',
  'Lambda-durable-operations',
  'Lambda-durable-data-written',
  'Lambda-durable-data-retained',
  'OpenSearch-instance-t3.small.search',
  'OpenSearch-instance-m5.large.search',
  'OpenSearch-storage-GP3',
  'OpenSearch-storage-iops',
  'OpenSearch-storage-throughput',
  'RDS-instance-db.t4g.micro-postgres',
  'RDS-instance-multi-az-db.t4g.micro-postgres',
  'RDS-instance-db.r6g.large-postgres',
  'RDS-instance-multi-az-db.r6g.large-postgres',
  'RDS-gp3-storage-postgres',
  'RDS-gp3-storage-multi-az-postgres',
  'RDS-instance-db.r6g.large-aurora-postgresql',
  'RDS-gp2-storage-aurora-postgresql',
  'RDS-aurora-io-requests',
  'RDS-serverless-V2-aurora-postgresql',
  'S3-storage',
  'S3-get-requests',
  'S3-put-requests',
  'VPC-nat-gateway',
  'VPC-nat-gateway-data',
  'WAF-firewall',
  'WAF-firewall-rule',
  'WAF-firewall-requests'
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
