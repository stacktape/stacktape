import { readFileSync } from 'node:fs';
import { bundledSnapshotPath } from '@domain-services/price-estimate/snapshot';
import type { SpendUnitPrices } from '@helper-lambdas/spendStop/contract';
import { getRegionalPrice, pricingProducts } from '@stacktape/pricing/catalog';
import { parsePriceSnapshot, type PriceSnapshot } from '@stacktape/pricing/snapshot';
import { localStatePaths } from 'src/config/local-state-paths';

/**
 * The unit prices spend protection writes into the stage's settings record, and the monthly cost of the monitoring
 * itself.
 *
 * Prices come from the AWS price snapshot on the deploying machine (`@stacktape/pricing/snapshot`): the newest of the
 * copy the last command downloaded and the copy bundled with this CLI. A feature's settings are computed synchronously,
 * so the snapshot is read from disk here rather than downloaded; the deploy's own price estimate keeps the downloaded
 * copy fresh. A price the snapshot does not have is `null`, and the meters that need it estimate nothing.
 */

const products = {
  lambdaGbSecondX86: pricingProducts.AWSLambda.duration().name,
  lambdaGbSecondArm: pricingProducts.AWSLambda.durationArm().name,
  lambdaRequest: pricingProducts.AWSLambda.request().name,
  fargateVcpuX86: pricingProducts.AmazonECS.cpu({ cpuArchitecture: 'AMD64' }).name,
  fargateGbX86: pricingProducts.AmazonECS.memory({ cpuArchitecture: 'AMD64' }).name,
  fargateVcpuArm: pricingProducts.AmazonECS.cpu({ cpuArchitecture: 'ARM' }).name,
  fargateGbArm: pricingProducts.AmazonECS.memory({ cpuArchitecture: 'ARM' }).name,
  auroraAcu: pricingProducts.AmazonRDS.serverlessV2({ databaseEngine: 'aurora-postgresql' }).name,
  dynamoDbWrite: pricingProducts.AmazonDynamoDB.onDemandWriteCapacity().name,
  dynamoDbRead: pricingProducts.AmazonDynamoDB.onDemandReadCapacity().name,
  httpApiRequest: pricingProducts.AmazonApiGateway.httpApiRequests().name,
  logIngestion: pricingProducts.AmazonCloudWatch.logsIngestion().name,
  natGatewayData: pricingProducts.AmazonVPC.natGatewayData().name
};

/**
 * Prices the snapshot does not hold, from AWS's public pricing pages: data transfer out to the internet (first tier,
 * after the free 100 GB) and CloudFront data transfer out in North America and Europe (first tier, after the free 1 TB).
 */
const INTERNET_EGRESS_USD_PER_GB = 0.09;
const CDN_USD_PER_GB = 0.085;

const readSnapshot = (path: string): PriceSnapshot | undefined => {
  try {
    return parsePriceSnapshot(new Uint8Array(readFileSync(path)));
  } catch {
    return undefined;
  }
};

let snapshot: PriceSnapshot | null | undefined;
/** The newest local copy, read once per command. */
const localSnapshot = () => {
  if (snapshot === undefined) {
    const copies = [readSnapshot(localStatePaths.priceSnapshotCacheFile()), readSnapshot(bundledSnapshotPath)].filter(
      (copy): copy is PriceSnapshot => Boolean(copy)
    );
    snapshot = copies.toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null;
  }
  return snapshot;
};

export const getSpendUnitPrices = (region: string): SpendUnitPrices => {
  const prices = localSnapshot();
  const price = (productName: string) =>
    prices ? (getRegionalPrice(prices.products, productName, region)?.pricePerUnit ?? null) : null;
  const p = products;
  return {
    asOf: prices?.createdAt.slice(0, 10) ?? 'unknown',
    source: 'snapshot',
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
