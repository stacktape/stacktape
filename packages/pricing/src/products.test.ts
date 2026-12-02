import { beforeAll, describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StacktapeConfig } from '@stacktape/config';
import type { PricingInfo } from './catalog';
import { getCumulatedPriceInfoForStack } from './estimator';
import { collectAllPrices, parsePricingCsvFile } from './internal/pricing';
import { ALL_REGIONS_MACRO } from './internal/products';
import { PRICE_SNAPSHOT_REQUIRED_PRODUCTS } from './snapshot';
import type { PriceSource } from './source';

/**
 * Every rate the estimator can show, checked by hand against AWS's public price pages (December 2026) in N. Virginia
 * and Ireland. The fixtures hold AWS's own offer rows for both regions, including rows of the same family that must not
 * be picked (Extended Support nodes, Classic Load Balancers, Infrequent Access tables, backup storage). A product the
 * estimator asks for that is not in this table fails the inventory test below: it must be checked first, or not priced.
 */
const CHECKED_RATES: Record<string, { unit: string; 'us-east-1': number; 'eu-west-1': number; page: string }> = {
  'ApiGateway-http-api-requests': {
    unit: 'Requests',
    'us-east-1': 0.000001,
    'eu-west-1': 0.00000111,
    page: 'https://aws.amazon.com/api-gateway/pricing/'
  },
  'CloudWatch-alarm': {
    unit: 'Alarms',
    'us-east-1': 0.1,
    'eu-west-1': 0.1,
    page: 'https://aws.amazon.com/cloudwatch/pricing/'
  },
  'CloudWatch-logs-ingestion': {
    unit: 'GB',
    'us-east-1': 0.5,
    'eu-west-1': 0.57,
    page: 'https://aws.amazon.com/cloudwatch/pricing/'
  },
  'CloudWatch-logs-storage': {
    unit: 'GB-Mo',
    'us-east-1': 0.03,
    'eu-west-1': 0.03,
    page: 'https://aws.amazon.com/cloudwatch/pricing/'
  },
  'DynamoDB-onDemand-read': {
    unit: 'ReadRequestUnits',
    'us-east-1': 0.000000125,
    'eu-west-1': 0.0000001415,
    page: 'https://aws.amazon.com/dynamodb/pricing/on-demand/'
  },
  'DynamoDB-onDemand-write': {
    unit: 'WriteRequestUnits',
    'us-east-1': 0.000000625,
    'eu-west-1': 0.000000705,
    page: 'https://aws.amazon.com/dynamodb/pricing/on-demand/'
  },
  'DynamoDB-storage': {
    unit: 'GB-Mo',
    'us-east-1': 0.25,
    'eu-west-1': 0.283,
    page: 'https://aws.amazon.com/dynamodb/pricing/on-demand/'
  },
  'DynamoDB-pitr-storage': {
    unit: 'GB-Mo',
    'us-east-1': 0.2,
    'eu-west-1': 0.22,
    page: 'https://aws.amazon.com/dynamodb/pricing/on-demand/'
  },
  'DynamoDB-provisioned-read': {
    unit: 'ReadCapacityUnit-Hrs',
    'us-east-1': 0.00013,
    'eu-west-1': 0.000147,
    page: 'https://aws.amazon.com/dynamodb/pricing/provisioned/'
  },
  'DynamoDB-provisioned-write': {
    unit: 'WriteCapacityUnit-Hrs',
    'us-east-1': 0.00065,
    'eu-west-1': 0.000735,
    page: 'https://aws.amazon.com/dynamodb/pricing/provisioned/'
  },
  'EC2-instance-t3.micro-Linux': {
    unit: 'Hrs',
    'us-east-1': 0.0104,
    'eu-west-1': 0.0114,
    page: 'https://aws.amazon.com/ec2/pricing/on-demand/'
  },
  'EC2-instance-m5.large-Linux': {
    unit: 'Hrs',
    'us-east-1': 0.096,
    'eu-west-1': 0.107,
    page: 'https://aws.amazon.com/ec2/pricing/on-demand/'
  },
  'EC2-instance-t4g.nano-Linux': {
    unit: 'Hrs',
    'us-east-1': 0.0042,
    'eu-west-1': 0.0046,
    page: 'https://aws.amazon.com/ec2/pricing/on-demand/'
  },
  'EC2-load-balancer-application': {
    unit: 'Hrs',
    'us-east-1': 0.0225,
    'eu-west-1': 0.0252,
    page: 'https://aws.amazon.com/elasticloadbalancing/pricing/'
  },
  'EC2-load-balancer-lcu-application': {
    unit: 'LCU-Hrs',
    'us-east-1': 0.008,
    'eu-west-1': 0.008,
    page: 'https://aws.amazon.com/elasticloadbalancing/pricing/'
  },
  'EC2-load-balancer-network': {
    unit: 'Hrs',
    'us-east-1': 0.0225,
    'eu-west-1': 0.0252,
    page: 'https://aws.amazon.com/elasticloadbalancing/pricing/'
  },
  'EC2-load-balancer-lcu-network': {
    unit: 'LCU-Hrs',
    'us-east-1': 0.006,
    'eu-west-1': 0.006,
    page: 'https://aws.amazon.com/elasticloadbalancing/pricing/'
  },
  // Static (the same in every region); compared with the VPC offer rows below.
  'EC2-public-ip': { unit: 'hr', 'us-east-1': 0.005, 'eu-west-1': 0.005, page: 'https://aws.amazon.com/vpc/pricing/' },
  'EC2-ebs-gp3-storage': {
    unit: 'GB-Mo',
    'us-east-1': 0.08,
    'eu-west-1': 0.088,
    page: 'https://aws.amazon.com/ebs/pricing/'
  },
  'CloudWatch-custom-metric': {
    unit: 'Metrics',
    'us-east-1': 0.3,
    'eu-west-1': 0.3,
    page: 'https://aws.amazon.com/cloudwatch/pricing/'
  },
  'CloudMap-registered-resource': {
    unit: 'resource-month',
    'us-east-1': 0.1,
    'eu-west-1': 0.1,
    page: 'https://aws.amazon.com/cloud-map/pricing/'
  },
  'CloudMap-api-calls': {
    unit: 'API call',
    'us-east-1': 0.000001,
    'eu-west-1': 0.000001,
    page: 'https://aws.amazon.com/cloud-map/pricing/'
  },
  'Route53-hosted-zone': {
    unit: 'hosted zone-month',
    'us-east-1': 0.5,
    'eu-west-1': 0.5,
    page: 'https://aws.amazon.com/route53/pricing/'
  },
  'RDS-instance-io-optimized-db.r6g.large-aurora-postgresql': {
    unit: 'Hrs',
    'us-east-1': 0.338,
    'eu-west-1': 0.372,
    page: 'https://aws.amazon.com/rds/aurora/pricing/'
  },
  'RDS-instance-io-optimized-db.r6g.large-aurora-mysql': {
    unit: 'Hrs',
    'us-east-1': 0.338,
    'eu-west-1': 0.372,
    page: 'https://aws.amazon.com/rds/aurora/pricing/'
  },
  'RDS-serverless-V2-io-optimized-aurora-postgresql': {
    unit: 'ACU-Hr',
    'us-east-1': 0.16,
    'eu-west-1': 0.19,
    page: 'https://aws.amazon.com/rds/aurora/pricing/'
  },
  'RDS-serverless-V2-io-optimized-aurora-mysql': {
    unit: 'ACU-Hr',
    'us-east-1': 0.16,
    'eu-west-1': 0.19,
    page: 'https://aws.amazon.com/rds/aurora/pricing/'
  },
  'RDS-aurora-io-optimized-storage': {
    unit: 'GB-Mo',
    'us-east-1': 0.225,
    'eu-west-1': 0.248,
    page: 'https://aws.amazon.com/rds/aurora/pricing/'
  },
  'ECS-cpu-AMD64-Linux': {
    unit: 'hours',
    'us-east-1': 0.04048,
    'eu-west-1': 0.04048,
    page: 'https://aws.amazon.com/fargate/pricing/'
  },
  'ECS-memory-AMD64-Linux': {
    unit: 'hours',
    'us-east-1': 0.004445,
    'eu-west-1': 0.004445,
    page: 'https://aws.amazon.com/fargate/pricing/'
  },
  'ECS-cpu-ARM-Linux': {
    unit: 'hours',
    'us-east-1': 0.03238,
    'eu-west-1': 0.03238,
    page: 'https://aws.amazon.com/fargate/pricing/'
  },
  'ECS-memory-ARM-Linux': {
    unit: 'hours',
    'us-east-1': 0.00356,
    'eu-west-1': 0.00356,
    page: 'https://aws.amazon.com/fargate/pricing/'
  },
  'EFS-storage': { unit: 'GB-Mo', 'us-east-1': 0.3, 'eu-west-1': 0.33, page: 'https://aws.amazon.com/efs/pricing/' },
  'EFS-elastic-reads': {
    unit: 'GB',
    'us-east-1': 0.03,
    'eu-west-1': 0.03,
    page: 'https://aws.amazon.com/efs/pricing/'
  },
  'EFS-elastic-writes': {
    unit: 'GB',
    'us-east-1': 0.06,
    'eu-west-1': 0.07,
    page: 'https://aws.amazon.com/efs/pricing/'
  },
  'EFS-provisioned-throughput': {
    unit: 'MiBps-Mo',
    'us-east-1': 6,
    'eu-west-1': 6.6,
    page: 'https://aws.amazon.com/efs/pricing/'
  },
  'ElastiCache-instance-cache.t4g.micro': {
    unit: 'Hrs',
    'us-east-1': 0.016,
    'eu-west-1': 0.017,
    page: 'https://aws.amazon.com/elasticache/pricing/'
  },
  'ElastiCache-instance-valkey-cache.t4g.micro': {
    unit: 'Hrs',
    'us-east-1': 0.0128,
    'eu-west-1': 0.0136,
    page: 'https://aws.amazon.com/elasticache/pricing/'
  },
  'ElastiCache-serverless-storage-valkey': {
    unit: 'GB-Hours',
    'us-east-1': 0.084,
    'eu-west-1': 0.094,
    page: 'https://aws.amazon.com/elasticache/pricing/'
  },
  'ElastiCache-serverless-ecpu-valkey': {
    unit: 'ElastiCacheProcessingUnit',
    'us-east-1': 0.0000000023,
    'eu-west-1': 0.0000000025,
    page: 'https://aws.amazon.com/elasticache/pricing/'
  },
  'Events-published-messages': {
    unit: '64K-Chunks',
    'us-east-1': 0.000001,
    'eu-west-1': 0.000001,
    page: 'https://aws.amazon.com/eventbridge/pricing/'
  },
  'Lambda-price-per-request': {
    unit: 'Requests',
    'us-east-1': 0.0000002,
    'eu-west-1': 0.0000002,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'Lambda-execution-time': {
    unit: 'Lambda-GB-Second',
    'us-east-1': 0.0000166667,
    'eu-west-1': 0.0000166667,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'Lambda-execution-time-arm': {
    unit: 'Lambda-GB-Second',
    'us-east-1': 0.0000133334,
    'eu-west-1': 0.0000133334,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'Lambda-execution-time-provisioned': {
    unit: 'Lambda-GB-Second',
    'us-east-1': 0.0000097222,
    'eu-west-1': 0.0000108407,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'Lambda-execution-time-provisioned-arm': {
    unit: 'Lambda-GB-Second',
    'us-east-1': 0.0000077778,
    'eu-west-1': 0.0000086726,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'Lambda-provisioned-concurrency': {
    unit: 'Lambda-GB-Second',
    'us-east-1': 0.0000041667,
    'eu-west-1': 0.000004646,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'Lambda-provisioned-concurrency-arm': {
    unit: 'Lambda-GB-Second',
    'us-east-1': 0.0000033334,
    'eu-west-1': 0.0000037168,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'Lambda-price-for-storage': {
    unit: 'GB-Seconds',
    'us-east-1': 0.0000000309,
    'eu-west-1': 0.000000034,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'Lambda-edge-execution-time': {
    unit: 'Lambda-GB-Second',
    'us-east-1': 0.00005001,
    'eu-west-1': 0.00005001,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'Lambda-edge-price-per-request': {
    unit: 'Request',
    'us-east-1': 0.0000006,
    'eu-west-1': 0.0000006,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'Lambda-durable-operations': {
    unit: 'DurableOperations',
    'us-east-1': 0.000008,
    'eu-west-1': 0.0000086,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'Lambda-durable-data-written': {
    unit: 'GigaBytes',
    'us-east-1': 0.25,
    'eu-west-1': 0.26,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'Lambda-durable-data-retained': {
    unit: 'GigaBytesMonth',
    'us-east-1': 0.15,
    'eu-west-1': 0.16,
    page: 'https://aws.amazon.com/lambda/pricing/'
  },
  'OpenSearch-instance-t3.small.search': {
    unit: 'Hrs',
    'us-east-1': 0.036,
    'eu-west-1': 0.039,
    page: 'https://aws.amazon.com/opensearch-service/pricing/'
  },
  'OpenSearch-instance-m5.large.search': {
    unit: 'Hrs',
    'us-east-1': 0.142,
    'eu-west-1': 0.158,
    page: 'https://aws.amazon.com/opensearch-service/pricing/'
  },
  'OpenSearch-storage-GP3': {
    unit: 'GB-Mo',
    'us-east-1': 0.122,
    'eu-west-1': 0.1342,
    page: 'https://aws.amazon.com/opensearch-service/pricing/'
  },
  'OpenSearch-storage-iops': {
    unit: 'PIOPS-Mo',
    'us-east-1': 0.008,
    'eu-west-1': 0.0088,
    page: 'https://aws.amazon.com/opensearch-service/pricing/'
  },
  'OpenSearch-storage-throughput': {
    unit: 'MiBps-Mo',
    'us-east-1': 0.064,
    'eu-west-1': 0.0704,
    page: 'https://aws.amazon.com/opensearch-service/pricing/'
  },
  'RDS-instance-db.t4g.micro-postgres': {
    unit: 'Hrs',
    'us-east-1': 0.016,
    'eu-west-1': 0.017,
    page: 'https://aws.amazon.com/rds/postgresql/pricing/'
  },
  'RDS-instance-multi-az-db.t4g.micro-postgres': {
    unit: 'Hrs',
    'us-east-1': 0.032,
    'eu-west-1': 0.035,
    page: 'https://aws.amazon.com/rds/postgresql/pricing/'
  },
  'RDS-instance-db.r6g.large-postgres': {
    unit: 'Hrs',
    'us-east-1': 0.225,
    'eu-west-1': 0.252,
    page: 'https://aws.amazon.com/rds/postgresql/pricing/'
  },
  'RDS-instance-multi-az-db.r6g.large-postgres': {
    unit: 'Hrs',
    'us-east-1': 0.45,
    'eu-west-1': 0.504,
    page: 'https://aws.amazon.com/rds/postgresql/pricing/'
  },
  'RDS-gp3-storage-postgres': {
    unit: 'GB-Mo',
    'us-east-1': 0.115,
    'eu-west-1': 0.127,
    page: 'https://aws.amazon.com/rds/postgresql/pricing/'
  },
  'RDS-gp3-storage-multi-az-postgres': {
    unit: 'GB-Mo',
    'us-east-1': 0.23,
    'eu-west-1': 0.254,
    page: 'https://aws.amazon.com/rds/postgresql/pricing/'
  },
  'RDS-instance-db.r6g.large-aurora-postgresql': {
    unit: 'Hrs',
    'us-east-1': 0.26,
    'eu-west-1': 0.286,
    page: 'https://aws.amazon.com/rds/aurora/pricing/'
  },
  // Aurora Standard storage (the historical name says gp2).
  'RDS-gp2-storage-aurora-postgresql': {
    unit: 'GB-Mo',
    'us-east-1': 0.1,
    'eu-west-1': 0.11,
    page: 'https://aws.amazon.com/rds/aurora/pricing/'
  },
  'RDS-aurora-io-requests': {
    unit: 'IOs',
    'us-east-1': 0.0000002,
    'eu-west-1': 0.00000022,
    page: 'https://aws.amazon.com/rds/aurora/pricing/'
  },
  'RDS-serverless-V2-aurora-postgresql': {
    unit: 'ACU-Hr',
    'us-east-1': 0.12,
    'eu-west-1': 0.14,
    page: 'https://aws.amazon.com/rds/aurora/pricing/'
  },
  'S3-storage': { unit: 'GB-Mo', 'us-east-1': 0.023, 'eu-west-1': 0.023, page: 'https://aws.amazon.com/s3/pricing/' },
  'S3-get-requests': {
    unit: 'Requests',
    'us-east-1': 0.0000004,
    'eu-west-1': 0.0000004,
    page: 'https://aws.amazon.com/s3/pricing/'
  },
  'S3-put-requests': {
    unit: 'Requests',
    'us-east-1': 0.000005,
    'eu-west-1': 0.000005,
    page: 'https://aws.amazon.com/s3/pricing/'
  },
  'VPC-nat-gateway': {
    unit: 'Hrs',
    'us-east-1': 0.045,
    'eu-west-1': 0.048,
    page: 'https://aws.amazon.com/vpc/pricing/'
  },
  'VPC-nat-gateway-data': {
    unit: 'GB',
    'us-east-1': 0.045,
    'eu-west-1': 0.048,
    page: 'https://aws.amazon.com/vpc/pricing/'
  },
  'WAF-firewall': { unit: 'Month', 'us-east-1': 5, 'eu-west-1': 5, page: 'https://aws.amazon.com/waf/pricing/' },
  'WAF-firewall-rule': { unit: 'Month', 'us-east-1': 1, 'eu-west-1': 1, page: 'https://aws.amazon.com/waf/pricing/' },
  'WAF-firewall-requests': {
    unit: 'Request',
    'us-east-1': 0.0000006,
    'eu-west-1': 0.0000006,
    page: 'https://aws.amazon.com/waf/pricing/'
  }
};

const REGIONS = ['us-east-1', 'eu-west-1'] as const;
const FIXTURES = join(import.meta.dir, 'fixtures', 'regional');

let products: PricingInfo;

beforeAll(async () => {
  // The refresh itself: every offer through its builder, then the static prices, as the snapshot is built.
  const parsed: PricingInfo = {};
  for (const file of readdirSync(FIXTURES)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- a handful of small fixture files
    Object.assign(parsed, await parsePricingCsvFile(join(FIXTURES, file)));
  }
  products = await collectAllPrices({ downloadDirectory: 'unused', downloadPricing: async () => ({}) });
  Object.assign(products, parsed);
});

/** AWS writes the same unit as `Request` in one region and `Requests` in another. */
const sameUnit = (unit: string) => unit.toLowerCase().replace(/s$/, '');

const rateOf = (productName: string, region: string) => {
  const regional = products[productName]?.[region] ?? products[productName]?.[ALL_REGIONS_MACRO];
  return regional && { unit: sameUnit(regional.unit), pricePerUnit: Number(regional.pricePerUnit) };
};

describe('every priced product matches the rate AWS publishes, in two regions', () => {
  for (const [productName, expected] of Object.entries(CHECKED_RATES)) {
    test(productName, () => {
      for (const region of REGIONS) {
        expect({ region, ...rateOf(productName, region) }).toEqual({
          region,
          unit: sameUnit(expected.unit),
          pricePerUnit: expected[region]
        });
      }
    });
  }

  test('a snapshot must contain every checked product (re-check P1-12)', () => {
    expect([...PRICE_SNAPSHOT_REQUIRED_PRODUCTS].toSorted() as string[]).toEqual(Object.keys(CHECKED_RATES).toSorted());
  });

  test('the static public IPv4 rate is the in-use address rate of the VPC offer in both regions', () => {
    const [header, ...rows] = readFileSync(join(FIXTURES, 'AmazonVPC-ipv4.csv'), 'utf8')
      .split('\n')
      .slice(5)
      .filter(Boolean)
      .map((line) => line.slice(1, -1).split('","'));
    const column = (name: string) => header.indexOf(name);
    for (const region of REGIONS) {
      const inUse = rows.find(
        (row) => row[column('Region Code')] === region && row[column('usageType')].endsWith('PublicIPv4:InUseAddress')
      );
      expect(Number(inUse?.[column('PricePerUnit')])).toBe(rateOf('EC2-public-ip', region)!.pricePerUnit);
    }
  });
});

/** Every resource type and option the estimator prices, so it asks for every product it can show. */
const everyPricedResource = {
  stackConfig: { nat: { type: 'gateway' } },
  resources: {
    alb: { type: 'application-load-balancer', properties: {} },
    nlb: { type: 'network-load-balancer', properties: { listeners: [] } },
    bastion: { type: 'bastion', properties: { instanceSize: 't3.micro' } },
    files: { type: 'bucket', properties: {} },
    site: { type: 'hosting-bucket', properties: { uploadDirectoryPath: 'dist' } },
    script: { type: 'deployment-script', properties: {} },
    table: { type: 'dynamo-db-table', properties: { enablePointInTimeRecovery: true } },
    provisionedTable: {
      type: 'dynamo-db-table',
      properties: { provisionedThroughput: { readUnits: 5, writeUnits: 5 } }
    },
    edge: { type: 'edge-lambda-function', properties: { memory: 128 } },
    bus: { type: 'event-bus', properties: {} },
    workflow: { type: 'durable-workflow', properties: {} },
    fn: { type: 'function', properties: { memory: 1024, storage: 1024, provisionedConcurrency: 1 } },
    fnArm: { type: 'function', properties: { architecture: 'arm64', provisionedConcurrency: 1 } },
    api: { type: 'http-api-gateway', properties: {} },
    worker: {
      type: 'worker-service',
      properties: { resources: { cpu: 0.25, memory: 512 }, usePrivateSubnetsWithNAT: true }
    },
    workerArm: { type: 'worker-service', properties: { resources: { cpu: 0.25, memory: 512, architecture: 'arm64' } } },
    onInstances: {
      type: 'multi-container-workload',
      properties: { containers: [], resources: { instanceTypes: ['m5.large'] } }
    },
    onArmInstances: {
      type: 'multi-container-workload',
      properties: { containers: [], resources: { instanceTypes: ['t4g.nano'] } }
    },
    internal: {
      type: 'private-service',
      properties: { resources: { cpu: 0.25, memory: 512 }, loadBalancing: { type: 'application-load-balancer' } }
    },
    web: { type: 'web-service', properties: { resources: { cpu: 0.25, memory: 512 } } },
    webNlb: {
      type: 'web-service',
      properties: { resources: { cpu: 0.25, memory: 512 }, loadBalancing: { type: 'network-load-balancer' } }
    },
    next: { type: 'nextjs-web', properties: {} },
    nextEdge: { type: 'nextjs-web', properties: { useEdgeLambda: true } },
    search: {
      type: 'open-search-domain',
      properties: {
        clusterConfig: { instanceType: 't3.small.search', instanceCount: 1 },
        storage: { size: 10, iops: 4000, throughput: 200 }
      }
    },
    bigSearch: { type: 'open-search-domain', properties: { clusterConfig: { instanceType: 'm5.large.search' } } },
    redis: {
      type: 'redis',
      properties: { engine: { type: 'redis', properties: { instanceSize: 'cache.t4g.micro' } } }
    },
    valkey: {
      type: 'redis',
      properties: { engine: { type: 'valkey', properties: { instanceSize: 'cache.t4g.micro' } } }
    },
    valkeyServerless: { type: 'redis', properties: { engine: { type: 'valkey-serverless' } } },
    pg: {
      type: 'relational-database',
      properties: { engine: { type: 'postgres', properties: { primaryInstance: { instanceSize: 'db.t4g.micro' } } } }
    },
    pgMultiAz: {
      type: 'relational-database',
      properties: {
        engine: { type: 'postgres', properties: { primaryInstance: { instanceSize: 'db.r6g.large', multiAz: true } } }
      }
    },
    pgReplica: {
      type: 'relational-database',
      properties: {
        engine: {
          type: 'postgres',
          properties: {
            primaryInstance: { instanceSize: 'db.t4g.micro', multiAz: true },
            readReplicas: [{ instanceSize: 'db.r6g.large' }]
          }
        }
      }
    },
    aurora: {
      type: 'relational-database',
      properties: {
        engine: { type: 'aurora-postgresql', properties: { instances: [{ instanceSize: 'db.r6g.large' }] } }
      }
    },
    auroraServerless: {
      type: 'relational-database',
      properties: { engine: { type: 'aurora-postgresql-serverless-v2', properties: { minCapacity: 0.5 } } }
    },
    firewall: { type: 'web-app-firewall', properties: { scope: 'regional', rules: [] } },
    efs: { type: 'efs-filesystem', properties: {} },
    efsProvisioned: { type: 'efs-filesystem', properties: { throughputMode: 'provisioned' } },
    alarmed: {
      type: 'function',
      properties: { alarms: [{ trigger: { type: 'lambda-error-rate', properties: { thresholdPercent: 1 } } }] }
    }
  }
};

/**
 * Products only `@stacktape/cost`'s scan prices, for what Stacktape cannot configure (Aurora I/O-Optimized) or what a
 * cost finding adds (a NAT instance's disk, the custom metrics of sleep). The estimator never asks for them.
 */
const SCAN_ONLY = new Set([
  'EC2-ebs-gp3-storage',
  'CloudWatch-custom-metric',
  'RDS-instance-io-optimized-db.r6g.large-aurora-postgresql',
  'RDS-instance-io-optimized-db.r6g.large-aurora-mysql',
  'RDS-serverless-V2-io-optimized-aurora-postgresql',
  'RDS-serverless-V2-io-optimized-aurora-mysql',
  'RDS-aurora-io-optimized-storage'
]);

describe('the estimator asks only for checked products', () => {
  for (const region of REGIONS) {
    test(`every product a configuration can be priced with is in the checked table, and priced (${region})`, async () => {
      const requested = new Set<string>();
      const recording: PriceSource = {
        getPrices: async (productNames) => {
          for (const productName of productNames) requested.add(productName);
          return Object.fromEntries(productNames.flatMap((name) => (products[name] ? [[name, products[name]]] : [])));
        }
      };
      const estimate = await getCumulatedPriceInfoForStack({
        stackConfig: everyPricedResource as unknown as StacktapeConfig,
        region,
        priceSource: recording
      });
      expect([...requested].filter((productName) => !CHECKED_RATES[productName]).toSorted()).toEqual([]);
      expect(
        Object.keys(CHECKED_RATES).filter((productName) => !requested.has(productName) && !SCAN_ONLY.has(productName))
      ).toEqual([]);
      expect(estimate.unpricedResources).toEqual([]);
      const unpricedProducts = Object.entries(estimate.resourcesBreakdown).flatMap(([resourceName, resource]) =>
        resource.priceInfo.costBreakdown
          .filter(({ unsupportedProduct }) => unsupportedProduct)
          .map(({ name }) => `${resourceName}: ${name}`)
      );
      expect(unpricedProducts).toEqual([]);
    });
  }
});
