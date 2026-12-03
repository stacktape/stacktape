import { beforeAll, describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { StacktapeConfig } from '@stacktape/config';
import type { PricingInfo } from './catalog';
import { getCumulatedPriceInfoForStack } from './estimator';
import { collectAllPrices, parsePricingCsvFile } from './internal/pricing';
import { PRICE_SNAPSHOT_FORMAT, PRICE_SNAPSHOT_FORMAT_VERSION } from './snapshot';
import { createSnapshotPriceSource } from './source';
import { summarizeEstimate } from './summary';

// Rows copied verbatim from AWS's public price files, for us-east-1, eu-west-1 and ap-south-1 (`products.test.ts`
// checks each rate against AWS's price pages). Every expected amount below is computed from the rate next to it.
const HOURS = 720;
const RATES = {
  fargateCpu: { 'us-east-1': 0.04048, 'eu-west-1': 0.04048, 'ap-south-1': 0.04256 },
  fargateMemory: { 'us-east-1': 0.004445, 'eu-west-1': 0.004445, 'ap-south-1': 0.004655 },
  fargateCpuArm: { 'eu-west-1': 0.03238, 'ap-south-1': 0.02383 },
  fargateMemoryArm: { 'eu-west-1': 0.00356, 'ap-south-1': 0.00261 },
  natGateway: { 'us-east-1': 0.045, 'eu-west-1': 0.048, 'ap-south-1': 0.056 },
  alb: { 'us-east-1': 0.0225, 'eu-west-1': 0.0252 },
  valkeyServerlessStorage: { 'us-east-1': 0.084, 'eu-west-1': 0.094 },
  publicIp: 0.005,
  /** Cloud Map: one registered instance per task, per month; the stack's namespace is one Route 53 hosted zone. */
  cloudMapPerTaskMonthly: 0.1,
  hostedZoneMonthly: 0.5,
  /** eu-west-1. */
  gp3: 0.088,
  t4gNano: 0.0046,
  alarm: 0.1,
  auroraServerlessV2: { 'eu-west-1': 0.14 },
  provisionedConcurrency: { 'eu-west-1': 0.000004646 },
  provisionedExecution: { 'eu-west-1': 0.0000108407 },
  onDemandExecution: 0.0000166667,
  logsIngestion: { 'eu-west-1': 0.57 }
};

let products: PricingInfo;

beforeAll(async () => {
  products = await collectAllPrices({ downloadDirectory: 'unused', downloadPricing: async () => ({}) });
  const directory = join(import.meta.dir, 'fixtures', 'regional');
  for (const file of readdirSync(directory)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- a handful of small fixture files
    Object.assign(products, await parsePricingCsvFile(join(directory, file)));
  }
});

const estimate = async (
  stackConfig: object,
  region: string,
  sharedNetwork?: boolean,
  ioOptimizedDatabases?: string[]
) => {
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
    ioOptimizedDatabases,
    priceSource
  });
  return { result, summary: summarizeEstimate({ estimate: result, region, pricesAsOf: '2026-11-30T00:00:00.000Z' }) };
};

const fixedOf = (summary: Awaited<ReturnType<typeof estimate>>['summary'], resourceName: string) =>
  summary.fixed.resources.find((line) => line.resourceName === resourceName);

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
      const task =
        (0.5 * RATES.fargateCpuArm[region] + 1 * RATES.fargateMemoryArm[region] + RATES.publicIp) * HOURS +
        RATES.cloudMapPerTaskMonthly;
      expect(result.resourcesBreakdown.api.priceInfo.totalMonthlyFlat).toBeCloseTo(task, 8);
    }
  });

  test('a public Application Load Balancer bills its hours and one public IPv4 per zone, three zones (review P1-1)', async () => {
    for (const region of ['us-east-1', 'eu-west-1'] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one region per case
      const { summary } = await estimate(
        {
          resources: {
            api: webService(
              { loadBalancing: { type: 'application-load-balancer' }, scaling: { minInstances: 0 } },
              { cpu: 0.25, memory: 512 }
            )
          }
        },
        region
      );
      // $28.94 in Ireland, $27.00 in N. Virginia, as the reviewer computed from AWS's page.
      expect(fixedOf(summary, 'api')?.monthlyUsd).toBe(
        Math.round((RATES.alb[region] + 3 * RATES.publicIp) * HOURS * 100) / 100
      );
      expect(summary.usage).toContainEqual(
        expect.objectContaining({ resourceName: 'api', pricePerUnit: 0.008, unit: 'LCU-Hrs' })
      );
    }
  });

  test('scaling from zero tasks is shown with what the maximum costs, never as nothing (review P1-7)', async () => {
    const { summary } = await estimate(
      { resources: { api: webService({ scaling: { minInstances: 0, maxInstances: 4 } }) } },
      'eu-west-1'
    );
    expect(fixedOf(summary, 'api')).toEqual({
      resourceName: 'api',
      monthlyUsd: 0,
      upToMonthlyUsd:
        Math.round((4 * (0.5 * 0.04048 + 0.004445 + RATES.publicIp) * HOURS + 4 * RATES.cloudMapPerTaskMonthly) * 100) /
        100
    });
  });

  test('tasks behind the NAT have no public IPv4 address; the NAT is priced at the regional rate', async () => {
    for (const region of ['us-east-1', 'eu-west-1', 'ap-south-1'] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one region per case
      const { result, summary } = await estimate(
        { resources: { api: webService({ usePrivateSubnetsWithNAT: true }) } },
        region
      );
      expect(result.resourcesBreakdown.api.priceInfo.totalMonthlyFlat).toBeCloseTo(
        (0.5 * RATES.fargateCpu[region] + RATES.fargateMemory[region]) * HOURS + RATES.cloudMapPerTaskMonthly,
        8
      );
      expect(result.resourcesBreakdown['vpc nat'].priceInfo.totalMonthlyFlat).toBeCloseTo(
        2 * (RATES.natGateway[region] + RATES.publicIp) * HOURS,
        8
      );
      expect(summary.usage).toContainEqual(
        expect.objectContaining({ resourceName: 'vpc nat', pricePerUnit: RATES.natGateway[region], unit: 'GB' })
      );
    }
  });

  test('in the shared network the NAT is a note, not a charge or a usage line (review P1-6)', async () => {
    const { summary } = await estimate(
      { resources: { api: webService({ usePrivateSubnetsWithNAT: true }) } },
      'eu-west-1',
      true
    );
    expect(fixedOf(summary, 'vpc nat')).toBeUndefined();
    expect(summary.usage.filter(({ resourceName }) => resourceName === 'vpc nat')).toEqual([]);
    expect(summary.notes).toEqual([
      {
        resourceName: 'vpc nat',
        note: 'This stage uses the shared NAT instance of the non-production network in this region. Its stack pays for it once for all such stages.'
      }
    ]);
  });

  test('container logs are billed per GB ingested and stored (review P1-5)', async () => {
    const { summary } = await estimate(
      { resources: { worker: { ...webService(), type: 'worker-service' } } },
      'eu-west-1'
    );
    expect(summary.usage).toContainEqual(
      expect.objectContaining({ resourceName: 'worker', pricePerUnit: RATES.logsIngestion['eu-west-1'], unit: 'GB' })
    );
    expect(summary.usage).toContainEqual(
      expect.objectContaining({ resourceName: 'worker', pricePerUnit: 0.03, unit: 'GB-Mo' })
    );
  });

  test('behind an HTTP API, each task’s Cloud Map registration and the stack’s namespace are priced; discovery calls are usage', async () => {
    const { result, summary } = await estimate(
      { resources: { api: webService({ scaling: { minInstances: 2, maxInstances: 3 } }), other: webService() } },
      'eu-west-1'
    );
    const cloudMap = result.resourcesBreakdown.api.priceInfo.costBreakdown.find(
      ({ name }) => name === 'CloudMap-registered-resource'
    );
    expect(cloudMap?.pricePerMonth).toBeCloseTo(2 * RATES.cloudMapPerTaskMonthly, 8);
    expect(cloudMap?.pricePerMonthUpper).toBeCloseTo(3 * RATES.cloudMapPerTaskMonthly, 8);
    // One namespace for the stack, however many workloads register in it.
    expect(result.resourcesBreakdown['service discovery'].priceInfo.totalMonthlyFlat).toBe(RATES.hostedZoneMonthly);
    expect(fixedOf(summary, 'service discovery')?.monthlyUsd).toBe(RATES.hostedZoneMonthly);
    expect(summary.unpriced.filter(({ reason }) => reason.includes('Cloud Map'))).toEqual([]);
    expect(summary.usage).toContainEqual(
      expect.objectContaining({ resourceName: 'api', description: 'Cloud Map discovery calls', pricePerUnit: 0.000001 })
    );
    expect(summary.fixed.incomplete).toBe(false);
  });

  test('Service Connect’s Cloud Map use is included by AWS: a private service pays only for the namespace (Astra P0 5)', async () => {
    const { result } = await estimate(
      {
        resources: {
          internal: { ...webService({ scaling: { minInstances: 10, maxInstances: 10 } }), type: 'private-service' }
        }
      },
      'eu-west-1'
    );
    const names = result.resourcesBreakdown.internal.priceInfo.costBreakdown.map(({ name }) => name);
    expect(names.filter((name) => name.startsWith('CloudMap-'))).toEqual([]);
    expect(result.resourcesBreakdown['service discovery'].priceInfo.totalMonthlyFlat).toBe(RATES.hostedZoneMonthly);
  });

  test('a bastion’s 8 GB gp3 root volume is in its fixed price (Astra P0 9)', async () => {
    const { result } = await estimate({ resources: { jump: { type: 'bastion' } } }, 'eu-west-1');
    const volume = result.resourcesBreakdown.jump.priceInfo.costBreakdown.find(
      ({ name }) => name === 'EC2-ebs-gp3-storage'
    );
    expect(volume?.pricePerMonth).toBeCloseTo(8 * RATES.gp3, 8);
    expect(result.resourcesBreakdown.jump.priceInfo.incomplete).toBe(false);
  });

  test('ha-ec2 NAT instances include their gp3 root volumes and the failover check, as `stacktape cost` prices them (Astra P0 8)', async () => {
    const { result } = await estimate(
      { stackConfig: { nat: 'ha-ec2' }, resources: { api: webService({ usePrivateSubnetsWithNAT: true }) } },
      'eu-west-1'
    );
    const nat = result.resourcesBreakdown['vpc nat'].priceInfo;
    const monthlyOf = (name: string) => nat.costBreakdown.find((item) => item.name === name)?.pricePerMonth;
    expect(monthlyOf('EC2-instance-t4g.nano-Linux')).toBeCloseTo(2 * HOURS * RATES.t4gNano, 8);
    expect(monthlyOf('EC2-public-ip')).toBeCloseTo(2 * HOURS * RATES.publicIp, 8);
    expect(monthlyOf('EC2-ebs-gp3-storage')).toBeCloseTo(16 * RATES.gp3, 8);
    // 43,200 one-second runs of a 2 GB function: 86,400 GB-seconds and 43,200 requests.
    expect(monthlyOf('Lambda-execution-time')).toBeCloseTo(86_400 * RATES.onDemandExecution, 8);
    expect(monthlyOf('Lambda-price-per-request')).toBeCloseTo(43_200 * 0.0000002, 8);
    expect(nat.incomplete).toBe(false);
  });

  test('a deployed I/O-Optimized Aurora cluster is priced at its own rates, with no I/O charge (Astra P0 4)', async () => {
    const config = {
      resources: {
        db: {
          type: 'relational-database',
          properties: {
            engine: { type: 'aurora-postgresql-serverless-v2', properties: { minCapacity: 0, maxCapacity: 4 } }
          }
        }
      }
    };
    const { result, summary } = await estimate(config, 'eu-west-1', false, ['db']);
    const capacity = result.resourcesBreakdown.db.priceInfo.costBreakdown.find(({ name }) =>
      name.startsWith('RDS-serverless-V2')
    );
    expect(capacity?.name).toBe('RDS-serverless-V2-io-optimized-aurora-postgresql');
    // 4 ACU at the I/O-Optimized $0.19 an ACU-hour: $547.20 a month at most, not $403.20 at the Standard rate.
    expect(capacity?.pricePerMonthUpper).toBeCloseTo(4 * 0.19 * HOURS, 6);
    const usage = summary.usage.filter(({ resourceName }) => resourceName === 'db');
    expect(usage.map(({ description }) => description)).toContain('Aurora storage (I/O-Optimized)');
    expect(usage.find(({ description }) => description === 'Aurora storage (I/O-Optimized)')?.pricePerUnit).toBe(0.248);
    expect(usage.some(({ description }) => description === 'Aurora I/O requests')).toBe(false);
    // The same config without the scan's fact is Aurora Standard.
    const standard = await estimate(config, 'eu-west-1');
    expect(
      standard.result.resourcesBreakdown.db.priceInfo.costBreakdown.some(
        ({ name }) => name === 'RDS-aurora-io-requests'
      )
    ).toBe(true);
  });

  test('a load balancer needs no Cloud Map: no registration and no namespace', async () => {
    const { result } = await estimate(
      { resources: { api: webService({ loadBalancing: { type: 'application-load-balancer' } }) } },
      'eu-west-1'
    );
    expect(result.resourcesBreakdown['service discovery']).toBeUndefined();
    expect(result.resourcesBreakdown.api.priceInfo.costBreakdown.some(({ name }) => name.startsWith('CloudMap-'))).toBe(
      false
    );
  });

  test('an explicit HTTP API is priced exactly like the default one (re-check P1-3)', async () => {
    const byDefault = await estimate({ resources: { api: webService() } }, 'eu-west-1');
    const explicit = await estimate(
      { resources: { api: webService({ loadBalancing: { type: 'http-api-gateway' } }) } },
      'eu-west-1'
    );
    expect(explicit.summary).toEqual(byDefault.summary);
    expect(explicit.summary.fixed.incomplete).toBe(false);
  });

  test('Spot tasks are usage at most the on-demand rate, and the on-demand base stays fixed', async () => {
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
      ((0.5 * 0.04048 + 0.004445) * 1 + 3 * RATES.publicIp) * HOURS + 3 * RATES.cloudMapPerTaskMonthly,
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
    expect(summary.unpriced).toContainEqual(expect.objectContaining({ resourceName: 'api', fixedCostUnknown: true }));
  });
});

describe('functions, workflows and monitoring', () => {
  const packaging = { type: 'js-bundle', properties: { entryfilePath: 'src/handler.ts' } };

  test('provisioned concurrency is fixed; executions within it and above it are separate meters (review P1-4)', async () => {
    const { summary } = await estimate(
      { resources: { api: { type: 'function', properties: { packaging, memory: 1024, provisionedConcurrency: 2 } } } },
      'eu-west-1'
    );
    expect(fixedOf(summary, 'api')?.monthlyUsd).toBe(
      Math.round(2 * RATES.provisionedConcurrency['eu-west-1'] * HOURS * 3600 * 100) / 100
    );
    expect(summary.usage).toContainEqual({
      resourceName: 'api',
      description: 'Lambda compute within provisioned concurrency',
      pricePerUnit: RATES.provisionedExecution['eu-west-1'],
      unit: 'Lambda-GB-Second',
      basis: { per: 'each second of run time', amount: '1,024 MB' }
    });
    expect(summary.usage).toContainEqual({
      resourceName: 'api',
      description: 'Lambda compute above provisioned concurrency',
      pricePerUnit: RATES.onDemandExecution,
      unit: 'Lambda-GB-Second',
      basis: { per: 'each second of run time', amount: '1,024 MB' }
    });
  });

  test('alarms bill per metric they watch: an error-rate alarm watches two (review P1-5)', async () => {
    const { summary } = await estimate(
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
    expect(fixedOf(summary, 'api')?.monthlyUsd).toBe(0.3);
  });

  test('a workflow bills its two built-in run alarms (two metrics each); replacing one keeps two metrics (review P1-5)', async () => {
    const builtIn = await estimate(
      { resources: { onboarding: { type: 'durable-workflow', properties: { packaging } } } },
      'eu-west-1'
    );
    expect(fixedOf(builtIn.summary, 'onboarding')?.monthlyUsd).toBe(0.4);
    expect(builtIn.summary.usage).toContainEqual(
      expect.objectContaining({ resourceName: 'onboarding', pricePerUnit: 0.0000086, unit: 'DurableOperations' })
    );
    expect(builtIn.summary.unpriced).toContainEqual(
      expect.objectContaining({
        resourceName: 'onboarding',
        reason: 'the custom CloudWatch metrics and invocations of the failed-run check'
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
    expect(fixedOf(replaced.summary, 'onboarding')?.monthlyUsd).toBe(0.4);
  });

  test('alarms that are not a list, or of a kind the estimator cannot count, are named instead of guessed (review P1-9)', async () => {
    const { summary } = await estimate(
      {
        resources: {
          api: { type: 'function', properties: { packaging, alarms: "$CustomDirective('alarms')" } },
          other: { type: 'function', properties: { packaging, alarms: [{ trigger: { type: 'lambda-custom' } }] } }
        }
      },
      'eu-west-1'
    );
    // The YAML string's length must not become a number of alarms.
    expect(fixedOf(summary, 'api')).toBeUndefined();
    expect(summary.unpriced).toContainEqual(
      expect.objectContaining({ resourceName: 'api', reason: 'CloudWatch alarms (their definition could not be read)' })
    );
    expect(summary.unpriced).toContainEqual(
      expect.objectContaining({ resourceName: 'other', reason: 'a CloudWatch alarm of type lambda-custom' })
    );
  });

  test('CloudFormation overrides are named as not priced: they can change a size (review P1-9)', async () => {
    const { summary } = await estimate(
      { resources: { api: { ...webService(), overrides: { ecsTaskDefinition: { Cpu: '4096' } } } } },
      'eu-west-1'
    );
    expect(summary.unpriced).toContainEqual({
      resourceName: 'api',
      reason: 'changes made by its CloudFormation overrides',
      fixedCostUnknown: false,
      alwaysBills: true
    });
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

describe('databases and caches', () => {
  test('Aurora that can pause has no fixed capacity; storage, I/O and capacity up to the maximum are shown (review P1-3, P1-7)', async () => {
    const { summary } = await estimate({ resources: { db: serverlessV2() } }, 'eu-west-1');
    expect(fixedOf(summary, 'db')).toEqual({
      resourceName: 'db',
      monthlyUsd: Math.round(RATES.publicIp * HOURS * 100) / 100,
      upToMonthlyUsd: Math.round((10 * RATES.auroraServerlessV2['eu-west-1'] + RATES.publicIp) * HOURS * 100) / 100
    });
    expect(summary.usage).toContainEqual(
      expect.objectContaining({ resourceName: 'db', description: 'Aurora I/O requests', pricePerUnit: 0.00000022 })
    );
    expect(summary.usage).toContainEqual(
      expect.objectContaining({ resourceName: 'db', description: 'Aurora storage', pricePerUnit: 0.11 })
    );
    expect(summary.unpriced).toContainEqual(
      expect.objectContaining({ resourceName: 'db', reason: 'backup storage beyond the size of the database' })
    );
  });

  test('Aurora Serverless v2 with a minimum capacity pays for it every hour', async () => {
    const { summary } = await estimate({ resources: { db: serverlessV2(1) } }, 'eu-west-1');
    expect(fixedOf(summary, 'db')?.monthlyUsd).toBe(
      Math.round((RATES.auroraServerlessV2['eu-west-1'] + RATES.publicIp) * HOURS * 100) / 100
    );
  });

  test('Valkey Serverless bills at least 100 MB of data, at the Valkey rate (review P0-3)', async () => {
    for (const region of ['us-east-1', 'eu-west-1'] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one region per case
      const { summary } = await estimate(
        { resources: { cache: { type: 'redis', properties: { engine: { type: 'valkey-serverless' } } } } },
        region
      );
      // $6.05 in N. Virginia, $6.77 in Ireland.
      expect(fixedOf(summary, 'cache')?.monthlyUsd).toBe(
        Math.round(0.1 * RATES.valkeyServerlessStorage[region] * HOURS * 100) / 100
      );
      expect(summary.usage.filter(({ resourceName }) => resourceName === 'cache').map(({ unit }) => unit)).toEqual([
        'GB-Hours',
        'ElastiCacheProcessingUnit'
      ]);
    }
  });

  test('a Redis OSS node is priced at its base rate, not the Extended Support rate (review P0-3)', async () => {
    const { summary } = await estimate(
      {
        resources: {
          cache: {
            type: 'redis',
            properties: { engine: { type: 'redis', properties: { instanceSize: 'cache.t4g.micro' } } }
          }
        }
      },
      'eu-west-1'
    );
    expect(fixedOf(summary, 'cache')?.monthlyUsd).toBe(Math.round(0.017 * HOURS * 100) / 100);
  });
});

describe('resources Stacktape cannot price', () => {
  test('a CDK construct is named as unpriced, and the fixed total is a lower bound', async () => {
    const { result, summary } = await estimate(
      { resources: { construct: { type: 'aws-cdk-construct', properties: { moduleName: 'm', constructName: 'c' } } } },
      'eu-west-1'
    );
    expect(result.unpricedResources).toEqual(['construct']);
    expect(summary.unpriced).toEqual([
      {
        resourceName: 'construct',
        reason: 'Stacktape cannot see which resources the construct creates.',
        fixedCostUnknown: true,
        alwaysBills: true
      }
    ]);
    expect(summary.fixed).toEqual({ monthlyUsd: 0, incomplete: true, resources: [] });
  });

  test('MongoDB Atlas and Upstash are named with their vendor and no rate', async () => {
    const { summary } = await estimate(
      {
        resources: {
          mongo: { type: 'mongo-db-atlas-cluster', properties: { clusterTier: 'M10' } },
          kv: { type: 'upstash-redis', properties: {} }
        }
      },
      'eu-west-1'
    );
    expect(summary.fixed.monthlyUsd).toBe(0);
    expect(summary.thirdParty).toEqual([
      { resourceName: 'kv', vendor: 'Upstash', description: 'Redis commands and storage' },
      { resourceName: 'mongo', vendor: 'MongoDB Atlas', description: 'cluster tier M10' }
    ]);
  });

  test('CloudFront and Cognito are named as not priced', async () => {
    const { summary } = await estimate(
      {
        resources: {
          site: { type: 'hosting-bucket', properties: { uploadDirectoryPath: 'dist' } },
          users: { type: 'user-auth-pool', properties: {} }
        }
      },
      'eu-west-1'
    );
    expect(summary.unpriced.map(({ resourceName, reason }) => `${resourceName}: ${reason}`)).toEqual([
      'site: CloudFront requests and data transfer (the rates depend on where the viewers are)',
      'users: Cognito bills monthly active users at a rate that depends on the user pool feature plan.'
    ]);
  });

  test('a damaged resource is named; a configuration without a resource map is refused (review P0-1)', async () => {
    const { summary } = await estimate({ resources: { old: null, typeless: {} } }, 'eu-west-1');
    expect(summary.unpriced.map(({ resourceName }) => resourceName)).toEqual(['old', 'typeless']);
    await expect(estimate({ resources: 'resources' }, 'eu-west-1')).rejects.toThrow('no readable `resources` map');
  });
});

/** Each product of a resource, with ` stops` when it ends while sleep stops the resource. */
const stopping = (result: Awaited<ReturnType<typeof estimate>>['result'], resourceName: string) =>
  result.resourcesBreakdown[resourceName]!.priceInfo.costBreakdown.map(
    ({ name, stopsWithCompute }) => `${name}${stopsWithCompute ? ' stops' : ''}`
  );

describe('charges that end while compute is stopped (what sleep scales)', () => {
  test('tasks and their addresses stop; load balancers, storage and Elastic IPs keep billing', async () => {
    const { result } = await estimate(
      {
        stackConfig: { nat: 'ec2' },
        resources: {
          web: webService({ loadBalancing: { type: 'application-load-balancer' } }),
          api: webService(),
          private: webService({ usePrivateSubnetsWithNAT: true }),
          db: {
            type: 'relational-database',
            properties: {
              engine: { type: 'postgres', properties: { primaryInstance: { instanceSize: 'db.t4g.micro' } } }
            }
          },
          jump: { type: 'bastion' }
        }
      },
      'eu-west-1'
    );
    expect(stopping(result, 'web')).toEqual([
      'ECS-cpu-AMD64-Linux stops',
      'ECS-memory-AMD64-Linux stops',
      'EC2-public-ip stops',
      'CloudWatch-logs-ingestion',
      'CloudWatch-logs-storage',
      'EC2-load-balancer-application',
      'EC2-load-balancer-lcu-application',
      'EC2-public-ip'
    ]);
    expect(stopping(result, 'api')).toContain('CloudMap-registered-resource stops');
    expect(stopping(result, 'api')).toContain('CloudMap-api-calls');
    expect(stopping(result, 'db')).toEqual([
      'RDS-instance-db.t4g.micro-postgres stops',
      'EC2-public-ip',
      'RDS-gp3-storage-postgres'
    ]);
    expect(stopping(result, 'jump')).toEqual([
      'EC2-public-ip stops',
      'EC2-instance-t3.micro-Linux stops',
      'EC2-ebs-gp3-storage stops'
    ]);
    expect(stopping(result, 'vpc nat')).toEqual([
      'EC2-instance-t4g.nano-Linux stops',
      'EC2-public-ip',
      'EC2-ebs-gp3-storage stops'
    ]);
  });

  test('EC2 instances of a service and a NAT gateway are not marked', async () => {
    const { result } = await estimate(
      { resources: { web: webService({ usePrivateSubnetsWithNAT: true }, { instanceTypes: ['t3.small'] }) } },
      'eu-west-1'
    );
    // Its tasks' Cloud Map registrations would end with the tasks; the instances of its cluster run on.
    expect(stopping(result, 'web').filter((line) => line.endsWith('stops'))).toEqual([
      'CloudMap-registered-resource stops'
    ]);
    expect(stopping(result, 'vpc nat').filter((line) => line.endsWith('stops'))).toEqual([]);
  });
});
