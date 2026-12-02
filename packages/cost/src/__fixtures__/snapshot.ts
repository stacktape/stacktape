import {
  metricKey,
  SCAN_WINDOW_DAYS,
  type ContainerServiceFacts,
  type DatabaseFacts,
  type MetricName,
  type MetricSeries,
  type ResolvedPrice,
  type StageSnapshot
} from '../snapshot';

export const TAKEN_AT = '2026-12-01T12:00:00.000Z';
export const WINDOW_START = '2026-11-17T12:00:00.000Z';
const HOURS = SCAN_WINDOW_DAYS * 24;
export const LONG_AGO = '2026-06-01T00:00:00.000Z';

/** eu-west-1 list prices from the price snapshot of 1 Dec 2026 (AWS's price files), as AWS publishes them. */
export const PRICES: Record<string, ResolvedPrice> = {
  'ECS-cpu-AMD64-Linux': { unitPriceUsd: 0.04048, unit: 'hours' },
  'ECS-memory-AMD64-Linux': { unitPriceUsd: 0.004445, unit: 'hours' },
  'ECS-cpu-ARM-Linux': { unitPriceUsd: 0.03238, unit: 'hours' },
  'ECS-memory-ARM-Linux': { unitPriceUsd: 0.00356, unit: 'hours' },
  'EC2-public-ip': { unitPriceUsd: 0.005, unit: 'Hrs' },
  'CloudMap-registered-resource': { unitPriceUsd: 0.1, unit: 'Resources' },
  'Route53-hosted-zone': { unitPriceUsd: 0.5, unit: 'HostedZone' },
  'EC2-instance-t4g.nano-Linux': { unitPriceUsd: 0.0046, unit: 'Hrs', vcpu: 2, memoryGib: 0.5 },
  'EC2-instance-m5.large-Linux': { unitPriceUsd: 0.107, unit: 'Hrs', vcpu: 2, memoryGib: 8 },
  'EC2-instance-c5.xlarge-Linux': { unitPriceUsd: 0.192, unit: 'Hrs', vcpu: 4, memoryGib: 8 },
  'VPC-nat-gateway': { unitPriceUsd: 0.048, unit: 'Hrs' },
  'VPC-nat-gateway-data': { unitPriceUsd: 0.048, unit: 'GB' },
  'EC2-load-balancer-application': { unitPriceUsd: 0.0252, unit: 'Hrs' },
  'CloudWatch-logs-storage': { unitPriceUsd: 0.03, unit: 'GB-Mo' },
  'CloudWatch-logs-ingestion': { unitPriceUsd: 0.57, unit: 'GB' },
  'Lambda-execution-time': { unitPriceUsd: 0.0000166667, unit: 'Lambda-GB-Second' },
  'Lambda-execution-time-arm': { unitPriceUsd: 0.0000133334, unit: 'Lambda-GB-Second' },
  'Lambda-price-per-request': { unitPriceUsd: 0.0000002, unit: 'Requests' },
  'RDS-instance-db.t4g.micro-postgres': { unitPriceUsd: 0.017, unit: 'Hrs', vcpu: 2, memoryGib: 1 },
  'RDS-instance-multi-az-db.t4g.micro-postgres': { unitPriceUsd: 0.034, unit: 'Hrs', vcpu: 2, memoryGib: 1 },
  'RDS-instance-db.m6g.large-postgres': { unitPriceUsd: 0.17, unit: 'Hrs', vcpu: 2, memoryGib: 8 },
  'RDS-instance-db.m6g.xlarge-postgres': { unitPriceUsd: 0.34, unit: 'Hrs', vcpu: 4, memoryGib: 16 },
  'RDS-gp3-storage-postgres': { unitPriceUsd: 0.127, unit: 'GB-Mo' },
  'RDS-gp3-storage-multi-az-postgres': { unitPriceUsd: 0.254, unit: 'GB-Mo' },
  'RDS-instance-db.r6g.large-aurora-postgresql': { unitPriceUsd: 0.32, unit: 'Hrs', vcpu: 2, memoryGib: 16 },
  'RDS-serverless-V2-aurora-postgresql': { unitPriceUsd: 0.14, unit: 'ACU-Hr' },
  'RDS-instance-db.m6g.2xlarge-postgres': { unitPriceUsd: 0.704, unit: 'Hrs', vcpu: 8, memoryGib: 32 },
  'RDS-instance-db.t4g.small-postgres': { unitPriceUsd: 0.035, unit: 'Hrs', vcpu: 2, memoryGib: 2 },
  'RDS-instance-db.t4g.medium-postgres': { unitPriceUsd: 0.069, unit: 'Hrs', vcpu: 2, memoryGib: 4 },
  'RDS-instance-io-optimized-db.r6g.large-aurora-postgresql': {
    unitPriceUsd: 0.372,
    unit: 'Hrs',
    vcpu: 2,
    memoryGib: 16
  },
  'EC2-instance-t3.micro-Linux': { unitPriceUsd: 0.0114, unit: 'Hrs', vcpu: 2, memoryGib: 1 },
  'EC2-ebs-gp3-storage': { unitPriceUsd: 0.088, unit: 'GB-Mo' },
  'CloudWatch-custom-metric': { unitPriceUsd: 0.3, unit: 'Metrics' }
};

export const series = (value: number | null | ((hour: number, at: Date) => number | null)): MetricSeries => ({
  periodSeconds: 3600,
  start: WINDOW_START,
  values: Array.from({ length: HOURS }, (_, hour) =>
    typeof value === 'function' ? value(hour, new Date(Date.parse(WINDOW_START) + hour * 3_600_000)) : value
  )
});

export const withMetric = (
  metrics: Record<string, MetricSeries>,
  subject: string,
  metric: MetricName,
  value: MetricSeries
) => ({ ...metrics, [metricKey(subject, metric)]: value });

export const service = (overrides: Partial<ContainerServiceFacts> = {}): ContainerServiceFacts => ({
  resourceName: 'api',
  resourceType: 'web-service',
  serviceArn: 'arn:aws:ecs:eu-west-1:111111111111:service/shop-dev-cluster/api',
  clusterName: 'shop-dev-cluster',
  serviceName: 'api',
  capacity: 'fargate',
  cpuVcpu: 1,
  memoryMiB: 2048,
  containerCpuUnits: 0,
  architecture: 'x86_64',
  desiredCount: 1,
  autoscaling: false,
  minCount: null,
  deploymentController: 'ecs',
  publicIp: false,
  serviceDiscovery: null,
  daemon: false,
  createdAt: LONG_AGO,
  sizeSince: LONG_AGO,
  ...overrides
});

export const postgres = (overrides: Partial<DatabaseFacts> = {}, instanceClass = 'db.m6g.xlarge'): DatabaseFacts => ({
  resourceName: 'db',
  engineType: 'postgres',
  kind: 'rds',
  deletionProtection: false,
  auroraStorage: null,
  cannotStop: null,
  instances: [
    {
      identifier: 'shop-dev-db',
      instanceClass,
      role: 'standalone',
      multiAz: false,
      createdAt: LONG_AGO,
      classSince: LONG_AGO,
      storage: { gib: 20, type: 'gp3' }
    }
  ],
  autoResize: false,
  ...overrides
});

export const snapshot = (overrides: Partial<StageSnapshot> = {}): StageSnapshot => ({
  awsAccountId: '111111111111',
  region: 'eu-west-1',
  stackName: 'shop-dev',
  stackId: 'arn:aws:cloudformation:eu-west-1:111111111111:stack/shop-dev/00000000-0000-4000-8000-000000000001',
  projectName: 'shop',
  stage: 'dev',
  deploymentVersion: '12',
  stackCreatedAt: LONG_AGO,
  lastInfrastructureChangeAt: '2026-11-28T10:00:00.000Z',
  stageType: { type: 'non-production', source: 'name' },
  preview: false,
  sleepConfigured: false,
  backgroundWork: [],
  entryPointGaps: [],
  natGateways: [],
  natInstances: [],
  bastions: [],
  connections: { connectTo: {}, keepAwake: [] },
  containerServices: [],
  databases: [],
  loadBalancers: [],
  httpApis: [],
  functions: [],
  logGroups: [],
  notScanned: [],
  unreadable: [],
  takenAt: TAKEN_AT,
  windowDays: SCAN_WINDOW_DAYS,
  metrics: {},
  prices: PRICES,
  ...overrides
});

export const productionMain = { stage: 'main', stageType: { type: 'production', source: 'unknown-name' } } as const;

/** Every config option counts as accepted, as with a CLI whose schema has them all. */
export const allOptions = { supportsEdit: () => true };
