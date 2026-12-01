import type { SpendUnitPrices } from '@helper-lambdas/spendStop/contract';
import type { PricingInfo } from '@stacktape/pricing/catalog';

/**
 * The unit prices spend protection writes into the stage's settings record, and the monthly cost of the monitoring
 * itself.
 *
 * Prices are looked up by the product names of `@stacktape/pricing` (`pricingProducts`), the same names the price
 * snapshot on the deploying machine uses. Until that snapshot is merged (B2, `cost/b2-deploy-price`), the lookup runs
 * on `SPEND_PRICE_FIXTURE`: AWS's public list prices of 25 Nov 2026 for us-east-1 and eu-west-1, copied from B2's
 * regional fixtures. Another region gets the us-east-1 prices and the record says `source: 'fixture'`. Swapping in the
 * snapshot is one call: `setSpendPricing(snapshot.products, snapshot.createdAt, 'snapshot')` before synthesis.
 */

const usd = (pricePerUnit: number, unit: string) => ({ unit, pricePerUnit: String(pricePerUnit), currency: 'USD' });

/** Product names of `@stacktape/pricing` (see `pricingProducts` on the B2 branch). */
export const SPEND_PRICE_PRODUCTS = {
  lambdaGbSecondX86: 'Lambda-execution-time',
  lambdaGbSecondArm: 'Lambda-execution-time-arm',
  lambdaRequest: 'Lambda-price-per-request',
  fargateVcpuX86: 'ECS-cpu-AMD64-Linux',
  fargateGbX86: 'ECS-memory-AMD64-Linux',
  fargateVcpuArm: 'ECS-cpu-ARM-Linux',
  fargateGbArm: 'ECS-memory-ARM-Linux',
  auroraAcu: 'RDS-serverless-V2-aurora-postgresql',
  dynamoDbWrite: 'DynamoDB-onDemand-write',
  dynamoDbRead: 'DynamoDB-onDemand-read',
  httpApiRequest: 'ApiGateway-http-api-requests',
  logIngestion: 'CloudWatch-logs-ingestion',
  natGatewayData: 'VPC-nat-gateway-data'
} as const;

export const SPEND_PRICE_FIXTURE: PricingInfo = {
  [SPEND_PRICE_PRODUCTS.lambdaGbSecondX86]: {
    'us-east-1': usd(0.0000166667, 'Lambda-GB-Second'),
    'eu-west-1': usd(0.0000166667, 'Lambda-GB-Second')
  },
  [SPEND_PRICE_PRODUCTS.lambdaGbSecondArm]: {
    'us-east-1': usd(0.0000133334, 'Lambda-GB-Second'),
    'eu-west-1': usd(0.0000133334, 'Lambda-GB-Second')
  },
  [SPEND_PRICE_PRODUCTS.lambdaRequest]: {
    'us-east-1': usd(0.0000002, 'Requests'),
    'eu-west-1': usd(0.0000002, 'Requests')
  },
  [SPEND_PRICE_PRODUCTS.fargateVcpuX86]: { 'us-east-1': usd(0.04048, 'hours'), 'eu-west-1': usd(0.04048, 'hours') },
  [SPEND_PRICE_PRODUCTS.fargateGbX86]: { 'us-east-1': usd(0.004445, 'hours'), 'eu-west-1': usd(0.004445, 'hours') },
  [SPEND_PRICE_PRODUCTS.fargateVcpuArm]: { 'us-east-1': usd(0.03238, 'hours'), 'eu-west-1': usd(0.03238, 'hours') },
  [SPEND_PRICE_PRODUCTS.fargateGbArm]: { 'us-east-1': usd(0.00356, 'hours'), 'eu-west-1': usd(0.00356, 'hours') },
  [SPEND_PRICE_PRODUCTS.auroraAcu]: { 'us-east-1': usd(0.12, 'ACU-Hr'), 'eu-west-1': usd(0.14, 'ACU-Hr') },
  [SPEND_PRICE_PRODUCTS.dynamoDbWrite]: {
    'us-east-1': usd(0.000000625, 'WriteRequestUnits'),
    'eu-west-1': usd(0.000000705, 'WriteRequestUnits')
  },
  [SPEND_PRICE_PRODUCTS.dynamoDbRead]: {
    'us-east-1': usd(0.000000125, 'ReadRequestUnits'),
    'eu-west-1': usd(0.0000001415, 'ReadRequestUnits')
  },
  [SPEND_PRICE_PRODUCTS.httpApiRequest]: {
    'us-east-1': usd(0.000001, 'Requests'),
    'eu-west-1': usd(0.00000111, 'Requests')
  },
  [SPEND_PRICE_PRODUCTS.logIngestion]: { 'us-east-1': usd(0.5, 'GB'), 'eu-west-1': usd(0.57, 'GB') },
  [SPEND_PRICE_PRODUCTS.natGatewayData]: { 'us-east-1': usd(0.045, 'GB'), 'eu-west-1': usd(0.048, 'GB') }
};
const FIXTURE_DATE = '2026-11-25';

/**
 * Prices the snapshot does not hold, from AWS's public pricing pages: data transfer out to the internet (first tier,
 * after the free 100 GB) and CloudFront data transfer out in North America and Europe (first tier, after the free 1 TB).
 */
const INTERNET_EGRESS_USD_PER_GB = 0.09;
const CDN_USD_PER_GB = 0.085;

let pricing: { products: PricingInfo; asOf: string; source: SpendUnitPrices['source'] } = {
  products: SPEND_PRICE_FIXTURE,
  asOf: FIXTURE_DATE,
  source: 'fixture'
};

/** Replaces the fixture with the price snapshot the deploy loaded. */
export const setSpendPricing = (products: PricingInfo, asOf: string, source: SpendUnitPrices['source']) => {
  pricing = { products, asOf: asOf.slice(0, 10), source };
};

const regionalPrice = (products: PricingInfo, productName: string, region: string) => {
  const byRegion = products[productName];
  const entry = byRegion?.[region] ?? (pricing.source === 'fixture' ? byRegion?.['us-east-1'] : undefined);
  const price = entry && entry.currency === 'USD' ? Number(entry.pricePerUnit) : Number.NaN;
  return Number.isFinite(price) ? price : null;
};

export const getSpendUnitPrices = (region: string): SpendUnitPrices => {
  const { products, asOf, source } = pricing;
  const price = (productName: string) => regionalPrice(products, productName, region);
  const p = SPEND_PRICE_PRODUCTS;
  return {
    asOf,
    source,
    lambdaGbSecond: { x86: price(p.lambdaGbSecondX86), arm: price(p.lambdaGbSecondArm) },
    lambdaRequest: price(p.lambdaRequest),
    fargateVcpuHour: { x86: price(p.fargateVcpuX86), arm: price(p.fargateVcpuArm) },
    fargateGbHour: { x86: price(p.fargateGbX86), arm: price(p.fargateGbArm) },
    auroraAcuHour: price(p.auroraAcu),
    dynamoDbWriteRequestUnit: price(p.dynamoDbWrite),
    dynamoDbReadRequestUnit: price(p.dynamoDbRead),
    httpApiRequest: price(p.httpApiRequest),
    logIngestionGb: price(p.logIngestion),
    natGatewayGb: price(p.natGatewayData),
    internetEgressGb: INTERNET_EGRESS_USD_PER_GB,
    cdnGb: CDN_USD_PER_GB
  };
};

/** CloudWatch list prices, the same in us-east-1 and eu-west-1. */
const CLOUDWATCH = {
  /** `GetMetricData`, per metric requested. */
  metricRead: 0.01 / 1000,
  /** One custom metric series for a whole month. */
  customMetricMonth: 0.3,
  /** `PutMetricData`, per request. */
  putRequest: 0.01 / 1000,
  logIngestionGb: 0.5
};
const TICKS_PER_MONTH = (30 * 24 * 60) / 5;
const BASELINE_READS_PER_MONTH = 30 * 24;
/** Measured on real AWS (`spend-protection-canary`): the check's average duration per tick, with 256 MB. */
export const CHECK_SECONDS_PER_TICK = 1.2;
const CHECK_MEMORY_GB = 0.25;
const CHECK_LOG_BYTES_PER_TICK = 1500;

export type MonitoringCost = {
  monthlyUsd: number;
  metricReadsUsd: number;
  stackMetricUsd: number;
  checkFunctionUsd: number;
  metrics: number;
};

/**
 * What the monitoring itself costs a month at list prices, before free tiers: CloudWatch metric reads (every metric,
 * every five minutes, plus the hourly read of the normal), the stack's `EstimatedSpendUsdPerHour` series and its
 * writes, and the stage check's own compute, requests and logs. Per-resource series exist only while a resource is
 * over its alert level and are left out.
 */
export const estimateMonitoringCost = ({ metrics, region }: { metrics: number; region: string }): MonitoringCost => {
  const prices = getSpendUnitPrices(region);
  const metricReadsUsd = metrics * (TICKS_PER_MONTH + BASELINE_READS_PER_MONTH) * CLOUDWATCH.metricRead;
  const stackMetricUsd = CLOUDWATCH.customMetricMonth + TICKS_PER_MONTH * CLOUDWATCH.putRequest;
  const checkFunctionUsd =
    TICKS_PER_MONTH * CHECK_SECONDS_PER_TICK * CHECK_MEMORY_GB * (prices.lambdaGbSecond.x86 ?? 0.0000166667) +
    TICKS_PER_MONTH * (prices.lambdaRequest ?? 0.0000002) +
    (TICKS_PER_MONTH * CHECK_LOG_BYTES_PER_TICK * CLOUDWATCH.logIngestionGb) / 1024 ** 3;
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    monthlyUsd: round(metricReadsUsd + stackMetricUsd + checkFunctionUsd),
    metricReadsUsd: round(metricReadsUsd),
    stackMetricUsd: round(stackMetricUsd),
    checkFunctionUsd: round(checkFunctionUsd),
    metrics
  };
};
