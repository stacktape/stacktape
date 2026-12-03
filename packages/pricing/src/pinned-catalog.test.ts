import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import type { PricingInfo } from './catalog';
import { getCumulatedPriceInfoForStack } from './estimator';
import { collectAllPrices, parsePricingCsvFile } from './internal/pricing';
import { createSnapshotPriceSource, type PriceSource } from './source';

// Rows copied verbatim from the AWS price list CSVs (publication dates are in each file's preamble). Only these offers
// have rows; every other offer contributes nothing, as for a region AWS does not list.
const PINNED_CATALOG_FILES: Record<string, string[]> = {
  AmazonEC2: [
    join(import.meta.dir, 'fixtures', 'AmazonEC2.csv'),
    join(import.meta.dir, '../src/fixtures/regional', 'AmazonEC2-nat.csv'),
    join(import.meta.dir, '../src/fixtures/regional', 'AmazonEC2-ebs.csv')
  ],
  AmazonECS: [join(import.meta.dir, 'fixtures', 'AmazonECS.csv')],
  AmazonEFS: [join(import.meta.dir, 'fixtures', 'AmazonEFS.csv')],
  AmazonApiGateway: [join(import.meta.dir, 'fixtures', 'AmazonApiGateway.csv')],
  AmazonCloudWatch: [join(import.meta.dir, '../src/fixtures/regional', 'AmazonCloudWatch.csv')],
  awswaf: [join(import.meta.dir, '../src/fixtures/regional', 'awswaf.csv')],
  AWSEvents: [join(import.meta.dir, '../src/fixtures/regional', 'AWSEvents.csv')]
};
const parsePinnedFiles = async (paths: string[]) =>
  Object.assign({}, ...(await Promise.all(paths.map((path) => parsePricingCsvFile(path))))) as PricingInfo;
let products: PricingInfo;
const putPrice = (productName: string, prices: PricingInfo[string]) => {
  products[productName] = prices;
};
const HOURS_PER_MONTH = 24 * 30;
/** A bastion's or NAT instance's 8 GB gp3 root volume, at the pinned gp3 rates. */
const ROOT_VOLUME = { 'us-east-1': 8 * 0.08, 'eu-west-1': 8 * 0.088 };

// Pinned rows cover a few offers only; the snapshot validation is tested in `snapshot.test.ts`.
const loadPinnedCatalog = () =>
  collectAllPrices({
    downloadPricing: async ({ awsServiceOfferCode }) =>
      PINNED_CATALOG_FILES[awsServiceOfferCode] ? parsePinnedFiles(PINNED_CATALOG_FILES[awsServiceOfferCode]) : {}
  });

const pricedStack = {
  resources: {
    adminBastion: { type: 'bastion', properties: { instanceSize: 't3.micro' } },
    api: {
      type: 'web-service',
      properties: {
        packaging: { type: 'stacktape-image-buildpack', properties: { entryfilePath: 'src/index.ts' } },
        resources: { cpu: 0.25, memory: 512 }
      }
    },
    elasticFiles: { type: 'efs-filesystem', properties: { throughputMode: 'elastic' } },
    sharedFiles: {
      type: 'efs-filesystem',
      properties: { throughputMode: 'provisioned', provisionedThroughputInMibps: 10 }
    }
  }
} as const;

const estimate = (
  stackConfig: object,
  region: string,
  priceSource: PriceSource = createSnapshotPriceSource({ products })
) => {
  const consoleError = spyOn(console, 'error').mockImplementation(() => undefined);
  return getCumulatedPriceInfoForStack({
    priceSource,
    region,
    stackConfig: stackConfig as Parameters<typeof getCumulatedPriceInfoForStack>[0]['stackConfig']
  }).finally(() => consoleError.mockRestore());
};

beforeAll(async () => {
  products = await loadPinnedCatalog();
});

describe('estimator', () => {
  test('prices a stack completely from the pinned catalog in a listed region', async () => {
    const result = await estimate(pricedStack, 'us-east-1');

    const bastion = 0.005 * HOURS_PER_MONTH + 0.0104 * HOURS_PER_MONTH + ROOT_VOLUME['us-east-1'];
    // Behind the HTTP API, the one task is registered in Cloud Map ($0.10 a month).
    const webService =
      0.04048 * HOURS_PER_MONTH * 0.25 + 0.004445 * HOURS_PER_MONTH * 0.5 + 0.005 * HOURS_PER_MONTH + 0.1;
    // The stack's private namespace for Cloud Map: one Route 53 hosted zone.
    const serviceDiscovery = 0.5;
    const fileSystem = 6 * 10;
    expect(result.incomplete).toBe(false);
    expect(result.unpricedResources).toEqual([]);
    expect(result.resourcesBreakdown.adminBastion.priceInfo.totalMonthlyFlat).toBeCloseTo(bastion, 10);
    expect(result.resourcesBreakdown.api.priceInfo.totalMonthlyFlat).toBeCloseTo(webService, 10);
    expect(result.resourcesBreakdown.sharedFiles.priceInfo.totalMonthlyFlat).toBeCloseTo(fileSystem, 10);
    expect(result.flatMonthlyCost).toBeCloseTo(bastion + webService + fileSystem + serviceDiscovery, 10);
    expect(result.resourcesBreakdown.elasticFiles.priceInfo.costBreakdown).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'EFS-storage', priceModel: 'pay-per-use', pricePerUnit: 0.3 }),
        expect.objectContaining({ name: 'EFS-elastic-reads', priceModel: 'pay-per-use', pricePerUnit: 0.03 }),
        expect.objectContaining({ name: 'EFS-elastic-writes', priceModel: 'pay-per-use', pricePerUnit: 0.06 })
      ])
    );

    const httpApiRequests = result.resourcesBreakdown.api.priceInfo.costBreakdown.find(
      ({ name }) => name === 'ApiGateway-http-api-requests'
    );
    expect(httpApiRequests).toMatchObject({ priceModel: 'pay-per-use', pricePerUnit: 0.000001 });
    expect(httpApiRequests?.unsupportedProduct).toBeUndefined();
  });

  test('load balancers pay for a public IP in each of three zones and scaled services for every minimum instance', async () => {
    putPrice('EC2-load-balancer-application', {
      'us-east-1': { currency: 'USD', pricePerUnit: '0.0225', unit: 'Hrs' }
    });
    putPrice('EC2-load-balancer-lcu-application', {
      'us-east-1': { currency: 'USD', pricePerUnit: '0.008', unit: 'LCU-Hrs' }
    });
    putPrice('EC2-load-balancer-network', {
      'us-east-1': { currency: 'USD', pricePerUnit: '0.0225', unit: 'Hrs' }
    });
    putPrice('EC2-load-balancer-lcu-network', {
      'us-east-1': { currency: 'USD', pricePerUnit: '0.006', unit: 'NLCU-Hrs' }
    });
    const result = await estimate(
      {
        resources: {
          balancer: { type: 'application-load-balancer' },
          networkBalancer: { type: 'network-load-balancer' },
          scaledWorker: {
            type: 'worker-service',
            properties: {
              packaging: { type: 'stacktape-image-buildpack', properties: { entryfilePath: 'src/worker.ts' } },
              resources: { cpu: 0.25, memory: 512 },
              scaling: { minInstances: 3, maxInstances: 5 }
            }
          },
          scaledApi: {
            type: 'web-service',
            properties: {
              packaging: { type: 'stacktape-image-buildpack', properties: { entryfilePath: 'src/index.ts' } },
              resources: { cpu: 0.25, memory: 512 },
              scaling: { minInstances: 3, maxInstances: 5 }
            }
          }
        }
      },
      'us-east-1'
    );
    expect(result.incomplete).toBe(false);
    expect(result.resourcesBreakdown.balancer.priceInfo.totalMonthlyFlat).toBeCloseTo(
      (0.0225 + 3 * 0.005) * HOURS_PER_MONTH,
      10
    );
    expect(result.resourcesBreakdown.networkBalancer.priceInfo.totalMonthlyFlat).toBeCloseTo(
      (0.0225 + 3 * 0.005) * HOURS_PER_MONTH,
      10
    );
    const threeTasks = 3 * (0.04048 * 0.25 + 0.004445 * 0.5 + 0.005) * HOURS_PER_MONTH;
    expect(result.resourcesBreakdown.scaledWorker.priceInfo.totalMonthlyFlat).toBeCloseTo(threeTasks, 10);
    // Behind the HTTP API, each of the three tasks is registered in Cloud Map ($0.10 a month each).
    expect(result.resourcesBreakdown.scaledApi.priceInfo.totalMonthlyFlat).toBeCloseTo(threeTasks + 3 * 0.1, 10);
  });

  test('missing pay-per-use rates cannot turn a function into a complete zero-cost estimate', async () => {
    const result = await estimate(
      {
        resources: {
          api: {
            type: 'function',
            properties: { memory: 128, packaging: { type: 'js-bundle', properties: { entryfilePath: 'index.ts' } } }
          }
        }
      },
      'us-east-1'
    );
    expect(result.flatMonthlyCost).toBe(0);
    expect(result.incomplete).toBe(true);
    expect(result.resourcesBreakdown.api.priceInfo.incomplete).toBe(true);
    expect(result.resourcesBreakdown.api.priceInfo.costBreakdown.length).toBeGreaterThan(0);
    // The Lambda rates are not in the pinned table; the CloudWatch Logs rates are.
    expect(
      result.resourcesBreakdown.api.priceInfo.costBreakdown
        .filter(({ name }) => name.startsWith('Lambda-'))
        .every(({ priceModel, unsupportedProduct }) => priceModel === 'pay-per-use' && unsupportedProduct)
    ).toBe(true);
  });

  test('uses the regional price, not another region or tenancy', async () => {
    const result = await estimate(
      { resources: { adminBastion: { type: 'bastion', properties: { instanceSize: 'm5.large' } } } },
      'eu-west-1'
    );
    expect(result.incomplete).toBe(false);
    expect(result.flatMonthlyCost).toBeCloseTo((0.005 + 0.107) * HOURS_PER_MONTH + ROOT_VOLUME['eu-west-1'], 10);
    const micro = await estimate(
      { resources: { adminBastion: { type: 'bastion', properties: { instanceSize: 't3.micro' } } } },
      'eu-west-1'
    );
    expect(micro.incomplete).toBe(false);
    expect(micro.flatMonthlyCost).toBeCloseTo((0.005 + 0.0114) * HOURS_PER_MONTH + ROOT_VOLUME['eu-west-1'], 10);
  });

  test('marks a stack incomplete when a region has no price for a fixed-cost product', async () => {
    const result = await estimate(pricedStack, 'eu-central-1');

    expect(result.incomplete).toBe(true);
    expect(result.unpricedResources).toEqual([]);
    const { adminBastion, api, sharedFiles } = result.resourcesBreakdown;
    expect(adminBastion.priceInfo.incomplete).toBe(true);
    expect(adminBastion.priceInfo.costBreakdown).toEqual([
      expect.objectContaining({ name: 'EC2-public-ip', pricePerMonth: 0.005 * HOURS_PER_MONTH }),
      {
        name: 'EC2-instance-t3.micro-Linux',
        description: 'EC2 instance',
        priceModel: 'flat',
        stopsWithCompute: true,
        unsupportedProduct: true
      },
      {
        name: 'EC2-ebs-gp3-storage',
        description: 'bastion root volume (gp3)',
        priceModel: 'flat',
        multiplier: 8,
        stopsWithCompute: true,
        unsupportedProduct: true
      }
    ]);
    expect(api.priceInfo.incomplete).toBe(true);
    expect(sharedFiles.priceInfo.incomplete).toBe(true);
    // The total holds only what could be priced: the public IPs and Cloud Map's registration and hosted zone, whose
    // prices apply in every region.
    expect(result.flatMonthlyCost).toBeCloseTo(2 * 0.005 * HOURS_PER_MONTH + 0.1 + 0.5, 10);
  });

  test('lists resources it cannot price and keeps the estimates it can', async () => {
    const result = await estimate(
      {
        resources: {
          adminBastion: { type: 'bastion', properties: { instanceSize: 't3.micro' } },
          notifications: { type: 'sns-topic' }
        }
      },
      'us-east-1'
    );

    expect(result.incomplete).toBe(true);
    expect(result.unpricedResources).toEqual(['notifications']);
    expect(Object.keys(result.resourcesBreakdown)).toEqual(['adminBastion']);
    expect(result.flatMonthlyCost).toBeCloseTo((0.005 + 0.0104) * HOURS_PER_MONTH + ROOT_VOLUME['us-east-1'], 10);
  });

  test('prices the stack-level NAT: gateways at the regional rate, instances from EC2, nothing without a consumer', async () => {
    const worker = {
      type: 'worker-service',
      properties: {
        packaging: { type: 'stacktape-image-buildpack', properties: { entryfilePath: 'src/worker.ts' } },
        resources: { cpu: 0.25, memory: 512 },
        usePrivateSubnetsWithNAT: true
      }
    };
    const vpcFunction = {
      type: 'function',
      properties: {
        packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },
        joinDefaultVpc: true
      }
    };

    // Two gateways at the region's hourly rate (from the EC2 offer) and two public IPs.
    const gateways = await estimate({ stackConfig: { nat: 'gateway' }, resources: { worker } }, 'us-east-1');
    expect(gateways.resourcesBreakdown['vpc nat'].priceInfo.totalMonthlyFlat).toBeCloseTo(
      (0.045 + 0.005) * 2 * HOURS_PER_MONTH,
      10
    );
    expect(gateways.resourcesBreakdown['vpc nat'].customComment).toContain('2 NAT Gateways');
    const ireland = await estimate({ stackConfig: { nat: 'gateway' }, resources: { worker } }, 'eu-west-1');
    expect(ireland.resourcesBreakdown['vpc nat'].priceInfo.totalMonthlyFlat).toBeCloseTo(
      (0.048 + 0.005) * 2 * HOURS_PER_MONTH,
      10
    );

    // One instance for `ec2`, priced like any EC2 instance once its size is in the catalog.
    putPrice('EC2-instance-t4g.nano-Linux', {
      'us-east-1': { currency: 'USD', pricePerUnit: '0.0042', unit: 'Hrs' }
    });
    const single = await estimate({ stackConfig: { nat: 'ec2' }, resources: { api: vpcFunction } }, 'us-east-1');
    // With its 8 GB gp3 root volume; `ec2` has no failover check.
    expect(single.resourcesBreakdown['vpc nat'].priceInfo.totalMonthlyFlat).toBeCloseTo(
      (0.0042 + 0.005) * HOURS_PER_MONTH + ROOT_VOLUME['us-east-1'],
      10
    );
    expect(single.resourcesBreakdown['vpc nat'].customComment).toContain('1 NAT instance');

    // A VPC function alone is not a consumer until `nat` is set, and a reused VPC brings its own NAT.
    const unset = await estimate({ resources: { api: vpcFunction } }, 'us-east-1');
    expect(unset.resourcesBreakdown['vpc nat']).toBeUndefined();
    const reused = await estimate(
      { stackConfig: { nat: 'ha-ec2', vpc: { reuseVpc: { vpcId: 'vpc-1' } } }, resources: { worker } },
      'us-east-1'
    );
    expect(reused.resourcesBreakdown['vpc nat']).toBeUndefined();
  });

  test('does not add a price in another currency to a USD total', async () => {
    putPrice('EC2-instance-t3.nano-Linux', {
      'us-east-1': { currency: 'CNY', pricePerUnit: '0.04', unit: 'Hrs' }
    });
    const result = await estimate(
      { resources: { adminBastion: { type: 'bastion', properties: { instanceSize: 't3.nano' } } } },
      'us-east-1'
    );
    expect(result.incomplete).toBe(true);
    expect(result.flatMonthlyCost).toBeCloseTo(0.005 * HOURS_PER_MONTH + ROOT_VOLUME['us-east-1'], 10);
  });

  test('invalid fixed rates remain unavailable while an explicit zero rate is valid', async () => {
    for (const [pricePerUnit, unit] of [
      ['', 'Hrs'],
      ['NaN', 'Hrs'],
      ['-1', 'Hrs'],
      ['1', 'Requests']
    ]) {
      putPrice('EC2-instance-t3.nano-Linux', {
        'us-east-1': { currency: 'USD', pricePerUnit, unit }
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- each case replaces the same catalog product before reading it
      const result = await estimate(
        { resources: { adminBastion: { type: 'bastion', properties: { instanceSize: 't3.nano' } } } },
        'us-east-1'
      );
      expect(result.incomplete).toBe(true);
      expect(result.flatMonthlyCost).toBeCloseTo(3.6 + ROOT_VOLUME['us-east-1'], 10);
    }
    putPrice('EC2-instance-t3.nano-Linux', {
      'us-east-1': { currency: 'USD', pricePerUnit: '0', unit: 'Hrs' }
    });
    const free = await estimate(
      { resources: { adminBastion: { type: 'bastion', properties: { instanceSize: 't3.nano' } } } },
      'us-east-1'
    );
    expect(free.incomplete).toBe(false);
    expect(free.flatMonthlyCost).toBeCloseTo(3.6 + ROOT_VOLUME['us-east-1'], 10);
  });

  test('reports a stack as unpriced, not free, when no price can be read', async () => {
    const result = await estimate(pricedStack, 'us-east-1', { getPrices: async () => ({}) });
    expect(result.incomplete).toBe(true);
    expect(result.flatMonthlyCost).toBe(0);
    for (const resource of Object.values(result.resourcesBreakdown)) {
      expect(resource.priceInfo.incomplete).toBe(true);
    }
  });
});

// Independently named and rated offers, so a refresh entry that is removed shows up as a missing product.
test('a refresh keeps every dynamic offer and every static product as a usable USD price', async () => {
  const refreshed = await collectAllPrices({
    downloadPricing: ({ awsServiceOfferCode }) =>
      parsePinnedFiles(
        PINNED_CATALOG_FILES[awsServiceOfferCode] ?? [
          join(import.meta.dir, 'fixtures', `${awsServiceOfferCode}-refresh.csv`)
        ]
      )
  });
  const stored = Object.entries(refreshed).map(([productName, prices]) => ({ productName, prices }));
  const dynamic: Record<string, [string, string]> = {
    'EC2-instance-t3.micro-Linux': ['0.0104000000', 'Hrs'],
    'ECS-cpu-AMD64-Linux': ['0.0404800000', 'hours'],
    'EFS-storage': ['0.3000000000', 'GB-Mo'],
    'ApiGateway-http-api-requests': ['0.0000010000', 'Requests'],
    'ElastiCache-instance-cache.t4g.micro': ['0.02', 'Hrs'],
    'RDS-instance-db.t4g.micro-postgres': ['0.03', 'Hrs'],
    'OpenSearch-instance-t3.small.search': ['0.04', 'Hrs'],
    'S3-storage': ['0.023', 'GB-Mo'],
    'DynamoDB-storage': ['0.25', 'GB-Mo'],
    'Lambda-price-per-request': ['0.0000002', 'Requests'],
    'VPC-nat-gateway': ['0.0450000000', 'Hrs'],
    'CloudWatch-alarm': ['0.1000000000', 'Alarms'],
    'WAF-firewall': ['5.0000000000', 'Month'],
    'Events-published-messages': ['0.0000010000', '64K-Chunks']
  };
  const staticPrices: Record<string, [string, string]> = {
    'Atlas-MongoDB-M2': ['0.0125', 'hr'],
    'Atlas-MongoDB-M5': ['0.034', 'hr'],
    'Atlas-MongoDB-M10': ['0.08', 'hr'],
    'Atlas-MongoDB-M20': ['0.20', 'hr'],
    'Atlas-MongoDB-M30': ['0.54', 'hr'],
    'Atlas-MongoDB-M40': ['1.04', 'hr'],
    'Atlas-MongoDB-M50': ['2.00', 'hr'],
    'Atlas-MongoDB-M60': ['3.95', 'hr'],
    'Atlas-MongoDB-M80': ['7.30', 'hr'],
    'Atlas-MongoDB-M140': ['10.99', 'hr'],
    'Atlas-MongoDB-M200': ['14.59', 'hr'],
    'Atlas-MongoDB-M300': ['21.85', 'hr'],
    'Atlas-MongoDB-M400': ['22.40', 'hr'],
    'Atlas-MongoDB-M700': ['33.26', 'hr'],
    'CloudFront-price-per-10000-req': ['0.009', '10,000 requests'],
    'UpstashRedis-price-per-100k-commands': ['0.2', '100,000 commands'],
    'Cognito-mau': ['0.0055', '1 mau'],
    'EC2-public-ip': ['0.005', 'hr']
  };
  for (const [region, prices] of [
    ['us-east-1', dynamic],
    ['ALL_REGIONS', staticPrices]
  ] as const)
    for (const [productName, [pricePerUnit, unit]] of Object.entries(prices))
      expect(stored).toContainEqual(
        expect.objectContaining({
          productName,
          prices: expect.objectContaining({
            [region]: expect.objectContaining({ currency: 'USD', pricePerUnit, unit })
          })
        })
      );
});
