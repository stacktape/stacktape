import { beforeAll, describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { StacktapeConfig } from '@stacktape/config';
import type { PricingInfo } from './catalog';
import { getCumulatedPriceInfoForStack } from './estimator';
import { parsePricingCsvFile } from './internal/pricing';
import { PRICE_SNAPSHOT_FORMAT, PRICE_SNAPSHOT_FORMAT_VERSION } from './snapshot';
import { createSnapshotPriceSource } from './source';
import { summarizeEstimate } from './summary';

// Rows copied verbatim from AWS's public price files (publication dates are in each file's preamble), for us-east-1,
// eu-west-1 and ap-south-1. Every expected amount below is computed from the rate printed next to it, not from code.
const HOURS = 720;
const RATES = {
  fargateCpu: { 'us-east-1': 0.04048, 'eu-west-1': 0.04048, 'ap-south-1': 0.04256 },
  fargateMemory: { 'us-east-1': 0.004445, 'eu-west-1': 0.004445, 'ap-south-1': 0.004655 },
  fargateCpuArm: { 'eu-west-1': 0.03238, 'ap-south-1': 0.02383 },
  fargateMemoryArm: { 'eu-west-1': 0.00356, 'ap-south-1': 0.00261 },
  natGateway: { 'us-east-1': 0.045, 'eu-west-1': 0.048, 'ap-south-1': 0.056 },
  publicIp: 0.005,
  alarm: 0.1,
  auroraServerlessV2: { 'eu-west-1': 0.14 },
  provisionedConcurrency: { 'eu-west-1': 0.000004646 }
};

let products: PricingInfo;

beforeAll(async () => {
  const directories = [join(import.meta.dir, 'fixtures', 'regional')];
  products = {};
  for (const directory of directories) {
    for (const file of readdirSync(directory)) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- a handful of small fixture files
      Object.assign(products, await parsePricingCsvFile(join(directory, file)));
    }
  }
  Object.assign(products, await parsePricingCsvFile(join(import.meta.dir, 'fixtures', 'AmazonEC2.csv')));
  products['EC2-public-ip'] = { ALL_REGIONS: { currency: 'USD', unit: 'hr', pricePerUnit: '0.005' } };
  products['ApiGateway-http-api-requests'] = {
    'eu-west-1': { currency: 'USD', unit: 'Requests', pricePerUnit: '0.0000011100' },
    'ap-south-1': { currency: 'USD', unit: 'Requests', pricePerUnit: '0.0000011100' }
  };
});

const estimate = async (stackConfig: object, region: string, sharedNetwork?: boolean) => {
  const priceSource = createSnapshotPriceSource({
    format: PRICE_SNAPSHOT_FORMAT,
    formatVersion: PRICE_SNAPSHOT_FORMAT_VERSION,
    createdAt: '2026-11-30T00:00:00.000Z',
    products
  });
  const result = await getCumulatedPriceInfoForStack({
    stackConfig: stackConfig as StacktapeConfig,
    region,
    sharedNetwork,
    priceSource
  });
  return { result, summary: summarizeEstimate({ estimate: result, region, pricesAsOf: '2026-11-30T00:00:00.000Z' }) };
};

const webService = (properties: Record<string, unknown> = {}, resources: Record<string, unknown> = {}) => ({
  type: 'web-service',
  properties: {
    packaging: { type: 'stacktape-image-buildpack', properties: { entryfilePath: 'src/index.ts' } },
    resources: { cpu: 0.5, memory: 1024, ...resources },
    ...properties
  }
});

describe('containers', () => {
  test('prices arm64 tasks at the ARM Fargate rate of the region', async () => {
    for (const region of ['eu-west-1', 'ap-south-1'] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one region per case
      const { result } = await estimate({ resources: { api: webService({}, { architecture: 'arm64' }) } }, region);
      const task = (0.5 * RATES.fargateCpuArm[region] + 1 * RATES.fargateMemoryArm[region] + RATES.publicIp) * HOURS;
      expect(result.resourcesBreakdown.api.priceInfo.totalMonthlyFlat).toBeCloseTo(task, 8);
      expect(result.incomplete).toBe(false);
    }
  });

  test('x86 stays the default', async () => {
    const { result } = await estimate({ resources: { api: webService() } }, 'ap-south-1');
    const task =
      (0.5 * RATES.fargateCpu['ap-south-1'] + 1 * RATES.fargateMemory['ap-south-1'] + RATES.publicIp) * HOURS;
    expect(result.resourcesBreakdown.api.priceInfo.totalMonthlyFlat).toBeCloseTo(task, 8);
  });

  test('an explicit minimum of zero tasks has no fixed cost, and scaling shows the upper bound', async () => {
    const { result, summary } = await estimate(
      { resources: { api: webService({ scaling: { minInstances: 0, maxInstances: 2 } }) } },
      'eu-west-1'
    );
    expect(result.resourcesBreakdown.api.priceInfo.totalMonthlyFlat).toBe(0);
    expect(summary.fixed.resources).toEqual([]);
    const upper = result.resourcesBreakdown.api.priceInfo.costBreakdown
      .map(({ pricePerMonthUpper }) => (typeof pricePerMonthUpper === 'number' ? pricePerMonthUpper : 0))
      .reduce((sum, value) => sum + value, 0);
    expect(upper).toBeCloseTo(2 * (0.5 * 0.04048 + 0.004445 + RATES.publicIp) * HOURS, 8);
  });

  test('a task behind the NAT has no public IPv4 address; the NAT is priced at the regional rate', async () => {
    for (const region of ['us-east-1', 'eu-west-1', 'ap-south-1'] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one region per case
      const { result, summary } = await estimate(
        { resources: { api: webService({ usePrivateSubnetsWithNAT: true }) } },
        region
      );
      expect(result.resourcesBreakdown.api.priceInfo.totalMonthlyFlat).toBeCloseTo(
        (0.5 * RATES.fargateCpu[region] + RATES.fargateMemory[region]) * HOURS,
        8
      );
      expect(result.resourcesBreakdown['vpc nat'].priceInfo.totalMonthlyFlat).toBeCloseTo(
        2 * (RATES.natGateway[region] + RATES.publicIp) * HOURS,
        8
      );
      expect(summary.usage).toContainEqual(
        expect.objectContaining({
          resourceName: 'vpc nat',
          description: 'Data processed by the NAT Gateways',
          pricePerUnit: RATES.natGateway[region],
          unit: 'GB'
        })
      );
    }
  });

  test('a stage in the shared network does not pay for a NAT of its own', async () => {
    const { result } = await estimate(
      { resources: { api: webService({ usePrivateSubnetsWithNAT: true }) } },
      'eu-west-1',
      true
    );
    expect(result.resourcesBreakdown['vpc nat'].priceInfo.totalMonthlyFlat).toBe(0);
    expect(result.resourcesBreakdown['vpc nat'].customComment).toContain('shared NAT instance');
  });

  test('Spot tasks are usage at most the on-demand rate, and the on-demand base stays fixed', async () => {
    const all = await estimate(
      { resources: { api: webService({ scaling: { minInstances: 3 } }, { useSpotInstances: true }) } },
      'eu-west-1'
    );
    // Only the three public IPv4 addresses are known in advance.
    expect(all.result.resourcesBreakdown.api.priceInfo.totalMonthlyFlat).toBeCloseTo(3 * RATES.publicIp * HOURS, 8);
    expect(all.summary.usage.some(({ description }) => description.includes('on Spot (3 tasks'))).toBe(true);

    const base = await estimate(
      {
        resources: {
          api: webService(
            { scaling: { minInstances: 3, maxInstances: 6 } },
            { useSpotInstances: { onDemandInstances: 1 } }
          )
        }
      },
      'eu-west-1'
    );
    expect(base.result.resourcesBreakdown.api.priceInfo.totalMonthlyFlat).toBeCloseTo(
      ((0.5 * 0.04048 + 0.004445) * 1 + 3 * RATES.publicIp) * HOURS,
      8
    );
    expect(base.summary.usage.some(({ description }) => description.includes('on Spot (2 tasks'))).toBe(true);
  });

  test('a size that comes from an unresolved directive is not priced instead of becoming NaN', async () => {
    const { result, summary } = await estimate(
      { resources: { api: webService({}, { cpu: "$CliArgs('cpu')" }) } },
      'eu-west-1'
    );
    expect(Number.isNaN(result.flatMonthlyCost)).toBe(false);
    expect(result.resourcesBreakdown.api.priceInfo.incomplete).toBe(true);
    expect(summary.unpriced).toContainEqual(expect.objectContaining({ resourceName: 'api' }));
  });
});

describe('functions, workflows and monitoring', () => {
  const packaging = { type: 'js-bundle', properties: { entryfilePath: 'src/handler.ts' } };

  test('provisioned concurrency is a fixed cost for every second it is configured', async () => {
    const { result } = await estimate(
      { resources: { api: { type: 'function', properties: { packaging, memory: 1024, provisionedConcurrency: 2 } } } },
      'eu-west-1'
    );
    expect(result.resourcesBreakdown.api.priceInfo.totalMonthlyFlat).toBeCloseTo(
      2 * 1 * RATES.provisionedConcurrency['eu-west-1'] * HOURS * 3600,
      8
    );
  });

  test('alarms are a fixed cost per alarm metric', async () => {
    const { result } = await estimate(
      {
        resources: {
          api: {
            type: 'function',
            properties: {
              packaging,
              alarms: [{ trigger: { type: 'lambda-error-rate' } }, { trigger: { type: 'lambda-duration' } }]
            }
          }
        }
      },
      'eu-west-1'
    );
    expect(result.resourcesBreakdown.api.priceInfo.totalMonthlyFlat).toBeCloseTo(2 * RATES.alarm, 10);
  });

  test('a workflow pays for its two built-in run alarms and its durable operations are usage-priced', async () => {
    const { result, summary } = await estimate(
      { resources: { onboarding: { type: 'durable-workflow', properties: { packaging } } } },
      'eu-west-1'
    );
    expect(result.resourcesBreakdown.onboarding.priceInfo.totalMonthlyFlat).toBeCloseTo(4 * RATES.alarm, 10);
    expect(summary.usage).toContainEqual(
      expect.objectContaining({
        resourceName: 'onboarding',
        description: 'Durable operations (each step, wait and callback of a run)',
        pricePerUnit: 0.0000086
      })
    );
    const replaced = await estimate(
      {
        resources: {
          onboarding: {
            type: 'durable-workflow',
            properties: { packaging, alarms: [{ trigger: { type: 'durable-workflow-failed-runs' } }] }
          }
        }
      },
      'eu-west-1'
    );
    // The user's failed-runs alarm replaces the built-in one: two metrics of the other built-in alarm, plus one.
    expect(replaced.result.resourcesBreakdown.onboarding.priceInfo.totalMonthlyFlat).toBeCloseTo(3 * RATES.alarm, 10);
  });
});

const serverlessV2 = (minCapacity?: number) => ({
  type: 'relational-database',
  properties: {
    credentials: { masterUserPassword: 'x' },
    engine: {
      type: 'aurora-postgresql-serverless-v2',
      properties: minCapacity === undefined ? {} : { minCapacity }
    }
  }
});

describe('databases', () => {
  test('Aurora Serverless v2 that can pause has no fixed capacity cost', async () => {
    const { result, summary } = await estimate({ resources: { db: serverlessV2() } }, 'eu-west-1');
    // Only the public IPv4 address bills while it is paused.
    expect(result.resourcesBreakdown.db.priceInfo.totalMonthlyFlat).toBeCloseTo(RATES.publicIp * HOURS, 8);
    expect(result.resourcesBreakdown.db.customComment).toContain('pauses');
    expect(summary.usage).toContainEqual(
      expect.objectContaining({
        resourceName: 'db',
        pricePerUnit: RATES.auroraServerlessV2['eu-west-1'],
        unit: 'ACU-Hr'
      })
    );
  });

  test('Aurora Serverless v2 with a minimum capacity pays for it every hour', async () => {
    const { result } = await estimate({ resources: { db: serverlessV2(1) } }, 'eu-west-1');
    expect(result.resourcesBreakdown.db.priceInfo.totalMonthlyFlat).toBeCloseTo(
      (1 * RATES.auroraServerlessV2['eu-west-1'] + RATES.publicIp) * HOURS,
      8
    );
  });
});

describe('resources Stacktape cannot price', () => {
  test('a CDK construct is named as unpriced, never priced as zero and complete', async () => {
    const { result, summary } = await estimate(
      { resources: { construct: { type: 'aws-cdk-construct', properties: { moduleName: 'm', constructName: 'c' } } } },
      'eu-west-1'
    );
    expect(result.incomplete).toBe(true);
    expect(result.unpricedResources).toEqual(['construct']);
    expect(summary.unpriced).toEqual([
      {
        resourceName: 'construct',
        reason: 'Stacktape cannot see which resources the construct creates.',
        fixedCostUnknown: true
      }
    ]);
    expect(summary.fixed.monthlyUsd).toBe(0);
  });

  test('MongoDB Atlas is a third-party charge, not part of the AWS fixed cost', async () => {
    products['Atlas-MongoDB-M10'] = { ALL_REGIONS: { currency: 'USD', unit: 'hr', pricePerUnit: '0.08' } };
    const { summary } = await estimate(
      { resources: { mongo: { type: 'mongo-db-atlas-cluster', properties: { clusterTier: 'M10' } } } },
      'eu-west-1'
    );
    expect(summary.fixed.monthlyUsd).toBe(0);
    expect(summary.thirdParty).toEqual([
      expect.objectContaining({ resourceName: 'mongo', vendor: 'MongoDB Atlas', monthlyUsd: 57.6 })
    ]);
  });
});
