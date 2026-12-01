import { DEFAULT_NAT_INSTANCE_SIZE } from '@stacktape/config/nat';
import type { MetricQuery } from '@stacktape/stack-info/metric-queries';
import type { StageTypeForAutomaticActions } from '@stacktape/console-api/stages';

/**
 * What a cost scan reads about one deployed stage. Each caller has its own adapter that fills it: the CLI with the
 * user's credentials, the Console API with the assumed role. Both ask for the same facts, metrics and prices through
 * this module, so they reach the same findings.
 *
 * The flow:
 * 1. The adapter reads the stage's facts (`StageFacts`) from describe calls. It copies only the fields typed below.
 *    Describe responses carry environment variables, secrets and tags; none of those may reach a snapshot.
 * 2. `metricRequests(facts)` lists the CloudWatch queries. The adapter runs them with `GetMetricData`.
 * 3. `priceProducts(facts)` lists the price products. The adapter reads them from its price source and keeps them
 *    with `resolvePrices`.
 * 4. `buildSnapshot` puts the three together. Rules and repricing read only the snapshot.
 */

/** Days of history a scan reads. Rules state their own minimum within it. */
export const SCAN_WINDOW_DAYS = 14;

/** Hours in the month every estimate uses (365 × 24 / 12). */
export const HOURS_PER_MONTH = 730;

export type ServiceCapacity = 'fargate' | 'fargate-spot' | 'ec2';

export type ContainerServiceFacts = {
  /** Stacktape resource name. */
  resourceName: string;
  /** `web-service`, `worker-service`, `private-service` or `multi-container-workload`. */
  resourceType: string;
  serviceArn: string;
  clusterName: string;
  serviceName: string;
  capacity: ServiceCapacity;
  /** Task size; null on EC2 capacity, where the instances are what bills. */
  cpuVcpu: number | null;
  memoryMiB: number | null;
  architecture: 'x86_64' | 'arm64';
  desiredCount: number;
  /** The stack scales the service. Without scaling the task count is fixed at `desiredCount`. */
  autoscaling: boolean;
  /** Rolling updates (`ecs`) or gradual traffic shifting (`code-deploy`). */
  deploymentController: 'ecs' | 'code-deploy' | 'other';
  /** Each task gets a public IPv4 address, which bills per hour. */
  publicIp: boolean;
  createdAt: string;
  /** When the task's CPU and memory last changed (the oldest task definition revision with today's size). */
  sizeSince: string;
  /** EC2 capacity only: the instance types and how many instances run now. */
  ec2?: { instanceTypes: string[]; instanceCount: number };
};

export type DatabaseInstanceFacts = {
  identifier: string;
  instanceClass: string;
  /** `db.serverless` for Aurora Serverless v2 instances. */
  role: 'standalone' | 'writer' | 'reader' | 'replica';
  multiAz: boolean;
  createdAt: string;
  /** When the instance class last changed (from RDS events of the last 14 days), or `createdAt`. */
  classSince: string;
};

export type DatabaseFacts = {
  resourceName: string;
  /** The Stacktape engine type, for example `postgres` or `aurora-postgresql-serverless-v2`. */
  engineType: string;
  kind: 'rds' | 'aurora' | 'aurora-serverless-v2';
  deletionProtection: boolean;
  /** Allocated storage of an RDS instance. Aurora storage grows with data and is not known from a describe call. */
  storageGib: number | null;
  /** The primary instance has read replicas or is one; such topologies are not resized by a rule. */
  hasReplicas: boolean;
  instances: DatabaseInstanceFacts[];
  serverlessV2?: { minAcu: number; maxAcu: number };
};

export type NatGatewayFacts = { natGatewayId: string; createdAt: string };

export type LoadBalancerFacts = {
  /** The Stacktape resource that owns it, when the stack info names one. */
  resourceName?: string;
  resourceType?: string;
  arn: string;
  /** `app/<name>/<id>`, the CloudWatch dimension. */
  metricDimension: string;
  kind: 'application' | 'network';
  createdAt: string;
};

export type HttpApiFacts = { resourceName: string; apiId: string };

export type FunctionFacts = {
  resourceName: string;
  resourceType: string;
  functionName: string;
  memoryMiB: number;
  architecture: 'x86_64' | 'arm64';
};

export type LogGroupFacts = {
  logGroupName: string;
  /** The resource whose logs these are, and where its retention is set in the config, when known. */
  resourceName?: string;
  retentionConfigPath?: Array<string | number>;
  /** Null means the logs never expire. */
  retentionDays: number | null;
  storedBytes: number;
  createdAt: string;
  logClass: 'standard' | 'infrequent-access';
};

export type StageFacts = {
  awsAccountId: string;
  region: string;
  stackName: string;
  /** CloudFormation's `StackId`, the stack's ARN. */
  stackId: string;
  projectName: string;
  stage: string;
  deploymentVersion: string | null;
  stackCreatedAt: string;
  /** CloudFormation's last update, or the creation time. Code-only deploys do not change it. */
  lastInfrastructureChangeAt: string;
  /** Decided with `stageTypeForAutomaticActions`. */
  stageType: StageTypeForAutomaticActions;
  /** The stage already uses `sleep` (a Stacktape-owned `stage-power` workflow is deployed). */
  sleepConfigured: boolean;
  /** NAT gateways the stack owns. A stage in the shared network has none of its own. */
  natGateways: NatGatewayFacts[];
  /** NAT instances the stack owns (`stackConfig.nat: 'ec2' | 'ha-ec2'`). */
  natInstances: Array<{ instanceType: string }>;
  containerServices: ContainerServiceFacts[];
  databases: DatabaseFacts[];
  loadBalancers: LoadBalancerFacts[];
  httpApis: HttpApiFacts[];
  functions: FunctionFacts[];
  logGroups: LogGroupFacts[];
  /** Stacktape resources the scan does not price, by name and type. */
  notScanned: Array<{ resourceName: string; resourceType: string }>;
  /** What could not be read, in plain words, for example "metrics of api: access denied". */
  unreadable: string[];
};

/** Values per period, oldest first. `null` where CloudWatch had no datapoint. */
export type MetricSeries = { periodSeconds: number; start: string; values: Array<number | null> };

export type ResolvedPrice = {
  unitPriceUsd: number;
  unit: string;
  /** Instance products carry their size. */
  vcpu?: number;
  memoryGib?: number;
};

export type StageSnapshot = StageFacts & {
  takenAt: string;
  windowDays: number;
  /** Metric series by subject and metric name (see `metricRequests`). A missing entry was not readable. */
  metrics: Record<string, MetricSeries>;
  /** Regional list prices by product name. A missing product could not be priced. */
  prices: Record<string, ResolvedPrice>;
};

// ---------------------------------------------------------------------------------------------------------------
// Metric requests

/** What a series measures, and how a rule must read a missing datapoint. */
export type MetricName =
  | 'cpuMaxPercent'
  | 'memoryMaxPercent'
  | 'freeableMemoryMinBytes'
  | 'connectionsMax'
  | 'requests'
  | 'bytesFromVpc'
  | 'bytesFromInternet'
  | 'invocations'
  | 'durationMs'
  | 'incomingBytes';

/**
 * Metrics CloudWatch only publishes when something happened (requests, bytes, invocations). A missing datapoint
 * means zero for them; for utilization it means no data.
 */
export const COUNTED_METRICS: ReadonlySet<MetricName> = new Set([
  'requests',
  'bytesFromVpc',
  'bytesFromInternet',
  'invocations',
  'durationMs',
  'incomingBytes'
]);

export type MetricRequest = { key: string; subject: string; metric: MetricName; query: MetricQuery };

/** The snapshot key of one series. */
export const metricKey = (subject: string, metric: MetricName) => `${subject}|${metric}`;

/** Subjects name what a series is about; they are stable within one snapshot. */
export const metricSubjects = {
  service: (resourceName: string) => `service:${resourceName}`,
  ec2Cluster: (resourceName: string) => `ec2-cluster:${resourceName}`,
  databaseInstance: (identifier: string) => `db:${identifier}`,
  natGateway: (natGatewayId: string) => `nat:${natGatewayId}`,
  loadBalancer: (metricDimension: string) => `lb:${metricDimension}`,
  httpApi: (apiId: string) => `api:${apiId}`,
  function: (functionName: string) => `fn:${functionName}`,
  logGroup: (logGroupName: string) => `log:${logGroupName}`
};

const HOUR = 3600;

const query = ({
  index,
  namespace,
  name,
  dimensions,
  stat
}: {
  index: number;
  namespace: string;
  name: string;
  dimensions: Record<string, string>;
  stat: string;
}): MetricQuery => ({
  Id: `m${index}`,
  MetricStat: {
    Metric: {
      Namespace: namespace,
      MetricName: name,
      Dimensions: Object.entries(dimensions).map(([Name, Value]) => ({ Name, Value }))
    },
    Period: HOUR,
    Stat: stat
  }
});

/**
 * Every CloudWatch query a scan of these facts needs: hourly series over `SCAN_WINDOW_DAYS`, 336 values each.
 * Utilization reads the hourly maximum, so a peak inside an hour is not averaged away.
 */
export const metricRequests = (facts: StageFacts): MetricRequest[] => {
  const requests: MetricRequest[] = [];
  const add = (
    subject: string,
    metric: MetricName,
    spec: { namespace: string; name: string; dimensions: Record<string, string>; stat: string }
  ) => {
    requests.push({
      key: metricKey(subject, metric),
      subject,
      metric,
      query: query({ index: requests.length, ...spec })
    });
  };

  for (const service of facts.containerServices) {
    const dimensions = { ClusterName: service.clusterName, ServiceName: service.serviceName };
    if (service.capacity === 'ec2') {
      // Service metrics cannot say how full the hosts are; the cluster's own utilization can hint at it.
      const subject = metricSubjects.ec2Cluster(service.resourceName);
      const cluster = { ClusterName: service.clusterName };
      add(subject, 'cpuMaxPercent', {
        namespace: 'AWS/ECS',
        name: 'CPUUtilization',
        dimensions: cluster,
        stat: 'Maximum'
      });
      add(subject, 'memoryMaxPercent', {
        namespace: 'AWS/ECS',
        name: 'MemoryUtilization',
        dimensions: cluster,
        stat: 'Maximum'
      });
      continue;
    }
    const subject = metricSubjects.service(service.resourceName);
    add(subject, 'cpuMaxPercent', { namespace: 'AWS/ECS', name: 'CPUUtilization', dimensions, stat: 'Maximum' });
    add(subject, 'memoryMaxPercent', { namespace: 'AWS/ECS', name: 'MemoryUtilization', dimensions, stat: 'Maximum' });
  }

  for (const database of facts.databases) {
    for (const instance of database.instances) {
      if (instance.instanceClass === 'db.serverless') continue;
      const subject = metricSubjects.databaseInstance(instance.identifier);
      const dimensions = { DBInstanceIdentifier: instance.identifier };
      add(subject, 'cpuMaxPercent', { namespace: 'AWS/RDS', name: 'CPUUtilization', dimensions, stat: 'Maximum' });
      add(subject, 'freeableMemoryMinBytes', {
        namespace: 'AWS/RDS',
        name: 'FreeableMemory',
        dimensions,
        stat: 'Minimum'
      });
      add(subject, 'connectionsMax', {
        namespace: 'AWS/RDS',
        name: 'DatabaseConnections',
        dimensions,
        stat: 'Maximum'
      });
    }
  }

  for (const gateway of facts.natGateways) {
    const subject = metricSubjects.natGateway(gateway.natGatewayId);
    // Data processing bills every byte through the gateway: from the VPC out, and the replies back in.
    const dimensions = { NatGatewayId: gateway.natGatewayId };
    add(subject, 'bytesFromVpc', {
      namespace: 'AWS/NATGateway',
      name: 'BytesInFromSource',
      dimensions,
      stat: 'Sum'
    });
    add(subject, 'bytesFromInternet', {
      namespace: 'AWS/NATGateway',
      name: 'BytesInFromDestination',
      dimensions,
      stat: 'Sum'
    });
  }

  for (const loadBalancer of facts.loadBalancers) {
    if (loadBalancer.kind !== 'application') continue;
    add(metricSubjects.loadBalancer(loadBalancer.metricDimension), 'requests', {
      namespace: 'AWS/ApplicationELB',
      name: 'RequestCount',
      dimensions: { LoadBalancer: loadBalancer.metricDimension },
      stat: 'Sum'
    });
  }

  for (const api of facts.httpApis) {
    add(metricSubjects.httpApi(api.apiId), 'requests', {
      namespace: 'AWS/ApiGateway',
      name: 'Count',
      dimensions: { ApiId: api.apiId },
      stat: 'Sum'
    });
  }

  for (const fn of facts.functions) {
    const subject = metricSubjects.function(fn.functionName);
    const dimensions = { FunctionName: fn.functionName };
    add(subject, 'invocations', { namespace: 'AWS/Lambda', name: 'Invocations', dimensions, stat: 'Sum' });
    add(subject, 'durationMs', { namespace: 'AWS/Lambda', name: 'Duration', dimensions, stat: 'Sum' });
  }

  for (const logGroup of facts.logGroups) {
    add(metricSubjects.logGroup(logGroup.logGroupName), 'incomingBytes', {
      namespace: 'AWS/Logs',
      name: 'IncomingBytes',
      dimensions: { LogGroupName: logGroup.logGroupName },
      stat: 'Sum'
    });
  }

  return requests;
};

/** CloudWatch's list price for `GetMetricData`, per 1,000 metrics requested. The same in every commercial region. */
export const GET_METRIC_DATA_USD_PER_THOUSAND_METRICS = 0.01;

/** What reading these metrics costs the account, at list price. */
export const metricReadCostUsd = (requests: MetricRequest[]) =>
  (requests.length / 1000) * GET_METRIC_DATA_USD_PER_THOUSAND_METRICS;

/** Turns CloudWatch's sparse timestamps and values into one value per hour of the window, oldest first. */
export const toHourlySeries = ({
  windowEnd,
  windowDays,
  timestamps,
  values
}: {
  windowEnd: Date;
  windowDays: number;
  timestamps: Date[];
  values: number[];
}): MetricSeries => {
  const hours = windowDays * 24;
  const start = windowStart(windowEnd, windowDays);
  const series: Array<number | null> = Array.from({ length: hours }, () => null);
  timestamps.forEach((timestamp, index) => {
    const slot = Math.floor((timestamp.getTime() - start.getTime()) / (HOUR * 1000));
    if (slot >= 0 && slot < hours && values[index] !== undefined) series[slot] = values[index]!;
  });
  return { periodSeconds: HOUR, start: start.toISOString(), values: series };
};

/** The window ends at the last full hour before the scan, so every hour in it is complete. */
export const windowEndFor = (takenAt: Date) => {
  const end = new Date(takenAt);
  end.setUTCMinutes(0, 0, 0);
  return end;
};

export const windowStart = (windowEnd: Date, windowDays: number) =>
  new Date(windowEnd.getTime() - windowDays * 24 * HOUR * 1000);

// ---------------------------------------------------------------------------------------------------------------
// Price products

const RDS_SIZE_ORDER = [
  'micro',
  'small',
  'medium',
  'large',
  'xlarge',
  '2xlarge',
  '4xlarge',
  '8xlarge',
  '12xlarge',
  '16xlarge',
  '24xlarge',
  '32xlarge',
  '48xlarge'
];

/** The next smaller class in the same family, for example `db.t4g.large` → `db.t4g.medium`. */
export const smallerDatabaseClass = (instanceClass: string): string | null => {
  const [prefix, family, size] = instanceClass.split('.');
  const index = RDS_SIZE_ORDER.indexOf(size ?? '');
  if (prefix !== 'db' || !family || index <= 0) return null;
  return `db.${family}.${RDS_SIZE_ORDER[index - 1]}`;
};

/** The engine name the price catalog uses: Serverless v2 engines share their Aurora engine's prices. */
export const priceEngine = (engineType: string) =>
  engineType.startsWith('aurora-postgresql')
    ? 'aurora-postgresql'
    : engineType.startsWith('aurora-mysql')
      ? 'aurora-mysql'
      : engineType;

const architectureKey = (architecture: 'x86_64' | 'arm64') => (architecture === 'arm64' ? 'ARM' : 'AMD64');

/** Product names in the pricing catalog (`@stacktape/pricing`). */
export const products = {
  fargateCpu: (architecture: 'x86_64' | 'arm64') => `ECS-cpu-${architectureKey(architecture)}-Linux`,
  fargateMemory: (architecture: 'x86_64' | 'arm64') => `ECS-memory-${architectureKey(architecture)}-Linux`,
  ec2Instance: (instanceType: string) => `EC2-instance-${instanceType}-Linux`,
  publicIpv4: () => 'EC2-public-ip',
  natGatewayHour: () => 'VPC-nat-gateway',
  natGatewayData: () => 'VPC-nat-gateway-data',
  databaseInstance: (instanceClass: string, engineType: string) =>
    `RDS-instance-${instanceClass}-${priceEngine(engineType)}`,
  databaseStorage: (engineType: string) => `RDS-gp2-storage-${priceEngine(engineType)}`,
  serverlessV2Acu: (engineType: string) => `RDS-serverless-V2-${priceEngine(engineType)}`,
  loadBalancerHour: (kind: 'application' | 'network') => `EC2-load-balancer-${kind}`,
  lambdaCompute: (architecture: 'x86_64' | 'arm64') =>
    architecture === 'arm64' ? 'Lambda-execution-time-arm' : 'Lambda-execution-time',
  logsStorage: () => 'CloudWatch-logs-storage',
  logsIngestion: () => 'CloudWatch-logs-ingestion'
};

/** Every price product the cost lines and the rules of these facts can use. */
export const priceProducts = (facts: StageFacts): string[] => {
  const names = new Set<string>();
  for (const service of facts.containerServices) {
    if (service.capacity === 'ec2') {
      service.ec2?.instanceTypes.forEach((type) => names.add(products.ec2Instance(type)));
      continue;
    }
    // Both architectures, so a rule can price a move to arm64.
    for (const architecture of ['x86_64', 'arm64'] as const) {
      names.add(products.fargateCpu(architecture));
      names.add(products.fargateMemory(architecture));
    }
    if (service.publicIp) names.add(products.publicIpv4());
  }
  for (const database of facts.databases) {
    // A provisioned Aurora cluster needs the ACU price too, for the Serverless v2 break-even.
    if (database.kind !== 'rds') names.add(products.serverlessV2Acu(database.engineType));
    if (database.storageGib !== null) names.add(products.databaseStorage(database.engineType));
    for (const instance of database.instances) {
      if (instance.instanceClass === 'db.serverless') continue;
      names.add(products.databaseInstance(instance.instanceClass, database.engineType));
      // Two sizes down, so a rule can check the next smaller class and the one below it.
      const smaller = smallerDatabaseClass(instance.instanceClass);
      if (smaller) {
        names.add(products.databaseInstance(smaller, database.engineType));
        const smallest = smallerDatabaseClass(smaller);
        if (smallest) names.add(products.databaseInstance(smallest, database.engineType));
      }
    }
  }
  if (facts.natGateways.length) {
    names.add(products.natGatewayHour());
    names.add(products.natGatewayData());
    names.add(products.ec2Instance(DEFAULT_NAT_INSTANCE_SIZE));
    names.add(products.publicIpv4());
  }
  for (const instance of facts.natInstances) names.add(products.ec2Instance(instance.instanceType));
  if (facts.natInstances.length) names.add(products.publicIpv4());
  for (const loadBalancer of facts.loadBalancers) names.add(products.loadBalancerHour(loadBalancer.kind));
  if (facts.functions.length) {
    names.add(products.lambdaCompute('x86_64'));
    names.add(products.lambdaCompute('arm64'));
  }
  if (facts.logGroups.length) {
    names.add(products.logsStorage());
    names.add(products.logsIngestion());
  }
  return [...names].toSorted();
};

/** One product's price in the shape of `@stacktape/pricing`'s `PricingInfo` entries. */
export type CatalogPrice = {
  unit: string;
  pricePerUnit: string;
  currency: string;
  ADDITIONAL_METADATA?: { vCpu?: string; memory?: string };
};

/** `PricingInfo` from `@stacktape/pricing/catalog`: product → region → price. */
export type PriceCatalog = Record<string, Record<string, CatalogPrice>>;

/** The catalog's entry for products with one price everywhere. */
const ALL_REGIONS = 'ALL_REGIONS';

/** Keeps the region's USD prices, or the catalog's all-regions price, for every product the catalog has. */
export const resolvePrices = (catalog: PriceCatalog, region: string): Record<string, ResolvedPrice> => {
  const resolved: Record<string, ResolvedPrice> = {};
  for (const [productName, regional] of Object.entries(catalog)) {
    const price = regional[region] ?? regional[ALL_REGIONS];
    const unitPriceUsd = Number(price?.pricePerUnit);
    if (!price || price.currency !== 'USD' || !Number.isFinite(unitPriceUsd)) continue;
    const vcpu = Number(price.ADDITIONAL_METADATA?.vCpu);
    const memoryGib = Number.parseFloat(price.ADDITIONAL_METADATA?.memory ?? '');
    resolved[productName] = {
      unitPriceUsd,
      unit: price.unit,
      ...(Number.isFinite(vcpu) ? { vcpu } : {}),
      ...(Number.isFinite(memoryGib) ? { memoryGib } : {})
    };
  }
  return resolved;
};

export const buildSnapshot = ({
  facts,
  takenAt,
  metrics,
  prices
}: {
  facts: StageFacts;
  takenAt: Date;
  metrics: Record<string, MetricSeries>;
  prices: Record<string, ResolvedPrice>;
}): StageSnapshot => ({
  ...facts,
  takenAt: takenAt.toISOString(),
  windowDays: SCAN_WINDOW_DAYS,
  metrics,
  prices
});
