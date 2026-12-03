import { DEFAULT_NAT_INSTANCE_SIZE } from '@stacktape/config/nat';
import type { MetricQuery } from '@stacktape/stack-info/metric-queries';

/**
 * What a cost scan reads about one deployed stage. Each caller has its own adapter that fills it: the CLI with the
 * user's credentials, the Console API with the assumed role. Both ask for the same facts, metrics and prices through
 * this module, so they reach the same findings.
 *
 * The flow:
 * 1. The adapter reads the stage's facts (`StageFacts`) from describe calls. It copies only the fields typed below.
 *    Describe responses carry environment variables, secrets and tags; none of those may reach a snapshot.
 * 2. `metricRequests(facts)` lists the CloudWatch queries. The adapter runs them with `GetMetricData` and keeps only
 *    series it read completely; the others are unknown, never zero.
 * 3. `priceProducts(facts)` lists the price products. The adapter reads them from its price source and keeps them
 *    with `resolvePrices`. A product without a price is unknown, never free.
 * 4. `buildSnapshot` puts the three together. Rules and repricing read only the snapshot.
 */

/** Days of history a scan reads. Rules state their own minimum within it. */
export const SCAN_WINDOW_DAYS = 14;

/**
 * Hours in the month every amount uses: 30 days, the month of `@stacktape/pricing`'s estimator. Savings and the stage
 * estimate they are subtracted from must use the same month.
 */
export const HOURS_PER_MONTH = 720;

/**
 * The stage type for changes allowed only outside production. Non-production must be positive. When a source that
 * could override the name cannot be read (the deployed config, or the Console for a signed-in user), the stage counts
 * as production: `unreadable`.
 */
export type StageTypeDecision = {
  type: 'production' | 'non-production';
  /** `marked`: the stage's runtime records it as production (`readProductionMark`), whatever the others say. */
  source: 'explicit' | 'console' | 'name' | 'unknown-name' | 'unreadable' | 'marked';
  /** For `unreadable`: what could not be read, in plain words. For `marked`: why it was marked. */
  detail?: string;
};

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
  /**
   * CPU units the task's containers reserve together (`cpu` of each container definition, 1,024 a vCPU). A smaller task
   * must still hold them, or ECS cannot register it. Null when the task definition could not be read.
   */
  containerCpuUnits: number | null;
  architecture: 'x86_64' | 'arm64';
  desiredCount: number;
  /** Scaling policies can change the task count. Without them the count is fixed at `desiredCount`. */
  autoscaling: boolean;
  /** The scaling minimum, when the service scales and it could be read; null otherwise. */
  minCount: number | null;
  /** Rolling updates (`ecs`) or gradual traffic shifting (`code-deploy`). */
  deploymentController: 'ecs' | 'code-deploy' | 'other';
  /** Each task gets a public IPv4 address, which bills per hour. */
  publicIp: boolean;
  /**
   * How other resources find the tasks: Cloud Map service discovery (each registered task bills), Service Connect (its
   * Cloud Map use is included), or neither. Both need the stack's namespace, a Route 53 hosted zone.
   */
  serviceDiscovery: 'cloud-map' | 'service-connect' | null;
  /** One task on each instance (`DAEMON`), which sleep does not stop. */
  daemon: boolean;
  createdAt: string;
  /**
   * Since when the service has run tasks of today's CPU and memory without a break, from its deployment history
   * (a redeploy of an older size breaks it). Null when the history could not be read.
   */
  sizeSince: string | null;
  /** EC2 capacity only: the instances running now, by type. */
  ec2?: { instances: Array<{ instanceType: string; count: number }> };
};

/** A smaller class of the same family a plain RDS instance could move to. */
export type SmallerClassFacts = {
  instanceClass: string;
  /** AWS offers it for the instance's engine, version, license, storage type and Multi-AZ setting in the region. */
  orderable: boolean;
  /**
   * The storage bandwidth the class sustains, from its EC2 equivalent's EBS-optimized baseline. Null when AWS lists no
   * EC2 equivalent for it or the read failed: the class's storage limits are then unknown.
   */
  ebsBaseline: { throughputMBps: number; iops: number } | null;
};

export type DatabaseInstanceFacts = {
  identifier: string;
  /** `db.serverless` for Aurora Serverless v2 instances. */
  instanceClass: string;
  role: 'standalone' | 'writer' | 'reader' | 'replica';
  multiAz: boolean;
  createdAt: string;
  /**
   * When the instance class last changed, from all RDS events of the last 14 days, or `createdAt`. Null when the
   * events could not be read completely.
   */
  classSince: string | null;
  /** RDS storage of this instance (replicas have their own); null for Aurora, whose storage grows with the data. */
  storage: { gib: number; type: string } | null;
  /**
   * Plain RDS without read replicas only: the next smaller classes of the same family, largest first, up to three.
   * Absent when they were not read.
   */
  smallerClasses?: SmallerClassFacts[];
};

export type DatabaseFacts = {
  resourceName: string;
  /** The Stacktape engine type, for example `postgres` or `aurora-postgresql-serverless-v2`. */
  engineType: string;
  kind: 'rds' | 'aurora' | 'aurora-serverless-v2';
  deletionProtection: boolean;
  /** Aurora's storage configuration; I/O-Optimized clusters bill other instance and capacity rates. */
  auroraStorage: 'standard' | 'io-optimized' | null;
  /**
   * Why AWS cannot stop it, from what AWS says now (`sleep-plan`'s checks, which the sleep workflow runs too): a read
   * replica, also one in another stack, for example. Null when it can be stopped.
   */
  cannotStop: string | null;
  /** Every instance, read replicas included. */
  instances: DatabaseInstanceFacts[];
  serverlessV2?: { minAcu: number; maxAcu: number };
  /**
   * The deployed config sets `autoResize`, so Stacktape already moves the database between sizes. Null when the
   * deployed config was not read.
   */
  autoResize: boolean | null;
};

export type NatGatewayFacts = {
  natGatewayId: string;
  createdAt: string;
  /**
   * Created by Stacktape for the stage's own VPC (`stackConfig.nat`), so the config can change it. A gateway declared
   * by hand in the template keeps running whatever `stackConfig.nat` says.
   */
  managedByStacktape: boolean;
};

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

export type HttpApiFacts = { resourceName: string; apiId: string; createdAt: string | null };

export type FunctionFacts = {
  resourceName: string;
  resourceType: string;
  functionName: string;
  memoryMiB: number;
  architecture: 'x86_64' | 'arm64';
  /** One of Stacktape's own functions: a workflow of one of its features, not a function of the config. */
  stacktapeOwn?: true;
};

export type LogGroupFacts = {
  logGroupName: string;
  /** The logs of one of Stacktape's own functions (its helper functions and feature workflows). */
  stacktapeOwn?: true;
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
  stageType: StageTypeDecision;
  /**
   * A trusted source (the Console's Git deployment, or a CI flag the deploy recorded) says this stage is a pull-request
   * preview. A stage name never does.
   */
  preview: boolean;
  /** The stage already uses `sleep` (a Stacktape-owned `stage-power` workflow is deployed). */
  sleepConfigured: boolean;
  /**
   * Resources that do work without a request reaching the stage: workers, queue, stream and scheduled triggers, batch
   * jobs, state machines. Request metrics cannot show when they are busy.
   */
  backgroundWork: string[];
  /**
   * Why the scan may have missed an entry point of the stage, in plain words: resources or load balancers it could not
   * read, entry points whose requests it does not count (CloudFront, REST and WebSocket APIs, AppSync, function URLs,
   * network load balancers). Empty when every entry point was found and is counted.
   */
  entryPointGaps: string[];
  /** NAT gateways of the stack, whoever declared them. A stage in the shared network has none of its own. */
  natGateways: NatGatewayFacts[];
  /** NAT instances the stack owns (`stackConfig.nat: 'ec2' | 'ha-ec2'`). */
  natInstances: Array<{ instanceType: string }>;
  /**
   * The stack's NAT instance groups that run no instance, as a sleep leaves them. Their instance type is not in AWS
   * then; a scan of a sleeping stage takes it from the deployed config (`asleepAtScan`).
   */
  emptyNatInstanceGroups?: number;
  /** Bastion hosts and the instances they run now, by type. Each instance has a public IPv4 address. */
  bastions: Array<{ resourceName: string; instanceTypes: string[] }>;
  /**
   * From the deployed config: every resource with its `connectTo` names, and `sleep.keepAwake`. A sleep keeps awake
   * what an awake resource connects to. Null when the deployed config was not read.
   */
  connections: { connectTo: Record<string, string[]>; keepAwake: string[] } | null;
  /**
   * The stage's own `sleep`, from the deployed config, when it already sleeps (`sleepConfigured`). `awakeShare`: the
   * share of the month its `awakeHours` keep it awake, waking and stopping included (`sleepAwakeShare`); null without
   * `awakeHours`, when only a person or `whenIdle` puts it to sleep and how long it sleeps cannot be told. With
   * `whenIdle` as well, the share counts `afterMinutes` after each awake period, and the stage is awake at least that
   * share. Absent when the stage does not sleep or its deployed config was not read.
   */
  existingSleep?: { awakeShare: number | null; whenIdle: boolean };
  /**
   * What the stage's sleep had stopped when the scan read AWS: services with no task, bastions and NAT instances with
   * no instance (`'NAT instance'`). Their task count and instance types are the ones the deployed config runs awake,
   * not the 0 AWS showed. Absent when nothing was asleep.
   */
  asleepAtScan?: string[];
  containerServices: ContainerServiceFacts[];
  databases: DatabaseFacts[];
  loadBalancers: LoadBalancerFacts[];
  httpApis: HttpApiFacts[];
  functions: FunctionFacts[];
  logGroups: LogGroupFacts[];
  /** Stacktape resources the scan does not price, by name and type. */
  notScanned: Array<{ resourceName: string; resourceType: string }>;
  /** What could not be read, in plain words, for example "metrics of api: AccessDenied". */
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
  /**
   * Metric series read completely, by `metricKey`. A request missing here was refused, partial or failed: unknown,
   * which a rule must never read as zero or as full coverage.
   */
  metrics: Record<string, MetricSeries>;
  /** Regional list prices by product name. A missing product could not be priced. */
  prices: Record<string, ResolvedPrice>;
};

// ---------------------------------------------------------------------------------------------------------------
// Metric requests

/** What a series measures. */
export type MetricName =
  | 'cpuMaxPercent'
  /** The hourly average, for burstable classes, whose CPU credits follow the average. */
  | 'cpuAvgPercent'
  | 'memoryMaxPercent'
  | 'freeableMemoryMinBytes'
  | 'connectionsMax'
  /** The highest per-minute storage rates in each hour (AWS/RDS), bytes per second and operations per second. */
  | 'readThroughputMaxBytes'
  | 'writeThroughputMaxBytes'
  | 'readIopsMax'
  | 'writeIopsMax'
  | 'requests'
  | 'redirects'
  | 'fixedResponses'
  | 'loadBalancer4xx'
  | 'loadBalancer5xx'
  | 'bytesFromVpc'
  | 'bytesFromInternet'
  | 'peakBytesPerSecond'
  | 'activeConnectionsMax'
  | 'invocations'
  | 'durationMs'
  | 'incomingBytes';

/**
 * Metrics CloudWatch publishes only when something happened (requests, bytes, invocations). Within a series that was
 * read completely, a missing datapoint means zero for them; for utilization it means no data.
 */
export const COUNTED_METRICS: ReadonlySet<MetricName> = new Set([
  'requests',
  'redirects',
  'fixedResponses',
  'loadBalancer4xx',
  'loadBalancer5xx',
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
    if (service.capacity === 'ec2') {
      // Service metrics cannot say how full the hosts are; the cluster's own utilization can hint at it.
      const subject = metricSubjects.ec2Cluster(service.resourceName);
      const dimensions = { ClusterName: service.clusterName };
      add(subject, 'cpuMaxPercent', { namespace: 'AWS/ECS', name: 'CPUUtilization', dimensions, stat: 'Maximum' });
      add(subject, 'memoryMaxPercent', {
        namespace: 'AWS/ECS',
        name: 'MemoryUtilization',
        dimensions,
        stat: 'Maximum'
      });
      continue;
    }
    const subject = metricSubjects.service(service.resourceName);
    const dimensions = { ClusterName: service.clusterName, ServiceName: service.serviceName };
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
      // What a smaller class must sustain: only where one could be offered.
      if (!instance.smallerClasses?.length) continue;
      add(subject, 'cpuAvgPercent', { namespace: 'AWS/RDS', name: 'CPUUtilization', dimensions, stat: 'Average' });
      for (const [metric, name] of [
        ['readThroughputMaxBytes', 'ReadThroughput'],
        ['writeThroughputMaxBytes', 'WriteThroughput'],
        ['readIopsMax', 'ReadIOPS'],
        ['writeIopsMax', 'WriteIOPS']
      ] as const)
        add(subject, metric, { namespace: 'AWS/RDS', name, dimensions, stat: 'Maximum' });
    }
  }

  for (const gateway of facts.natGateways) {
    const subject = metricSubjects.natGateway(gateway.natGatewayId);
    // Data processing bills every byte through the gateway: from the VPC out, and the replies back in.
    const dimensions = { NatGatewayId: gateway.natGatewayId };
    add(subject, 'bytesFromVpc', { namespace: 'AWS/NATGateway', name: 'BytesInFromSource', dimensions, stat: 'Sum' });
    add(subject, 'bytesFromInternet', {
      namespace: 'AWS/NATGateway',
      name: 'BytesInFromDestination',
      dimensions,
      stat: 'Sum'
    });
    // The highest rate within each hour, which an hourly sum would average away.
    add(subject, 'peakBytesPerSecond', {
      namespace: 'AWS/NATGateway',
      name: 'PeakBytesPerSecond',
      dimensions,
      stat: 'Maximum'
    });
    add(subject, 'activeConnectionsMax', {
      namespace: 'AWS/NATGateway',
      name: 'ActiveConnectionCount',
      dimensions,
      stat: 'Maximum'
    });
  }

  for (const loadBalancer of facts.loadBalancers) {
    if (loadBalancer.kind !== 'application') continue;
    const subject = metricSubjects.loadBalancer(loadBalancer.metricDimension);
    const dimensions = { LoadBalancer: loadBalancer.metricDimension };
    // RequestCount counts only requests sent to a target; redirects and fixed responses are counted separately.
    add(subject, 'requests', { namespace: 'AWS/ApplicationELB', name: 'RequestCount', dimensions, stat: 'Sum' });
    add(subject, 'redirects', {
      namespace: 'AWS/ApplicationELB',
      name: 'HTTP_Redirect_Count',
      dimensions,
      stat: 'Sum'
    });
    add(subject, 'fixedResponses', {
      namespace: 'AWS/ApplicationELB',
      name: 'HTTP_Fixed_Response_Count',
      dimensions,
      stat: 'Sum'
    });
    // Responses the load balancer gives itself, such as a 401 from its authentication or a 503 without targets.
    add(subject, 'loadBalancer4xx', {
      namespace: 'AWS/ApplicationELB',
      name: 'HTTPCode_ELB_4XX_Count',
      dimensions,
      stat: 'Sum'
    });
    add(subject, 'loadBalancer5xx', {
      namespace: 'AWS/ApplicationELB',
      name: 'HTTPCode_ELB_5XX_Count',
      dimensions,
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

/** What reading this many metrics costs the account, at list price. */
export const metricReadCostUsd = (metricCount: number) =>
  (metricCount / 1000) * GET_METRIC_DATA_USD_PER_THOUSAND_METRICS;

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

/** Smaller classes of the same family, largest first, up to `count`. Whether AWS offers each is read separately. */
export const smallerDatabaseClasses = (instanceClass: string, count = 3): string[] => {
  const classes: string[] = [];
  for (
    let next = smallerDatabaseClass(instanceClass);
    next && classes.length < count;
    next = smallerDatabaseClass(next)
  )
    classes.push(next);
  return classes;
};

/** The engine name the price catalog uses: Serverless v2 engines share their Aurora engine's prices. */
export const priceEngine = (engineType: string) =>
  engineType.startsWith('aurora-postgresql')
    ? 'aurora-postgresql'
    : engineType.startsWith('aurora-mysql')
      ? 'aurora-mysql'
      : engineType;

const architectureKey = (architecture: 'x86_64' | 'arm64') => (architecture === 'arm64' ? 'ARM' : 'AMD64');

/** Product names in the price snapshot of `@stacktape/pricing` (`internal/products.ts`). */
export const products = {
  fargateCpu: (architecture: 'x86_64' | 'arm64') => `ECS-cpu-${architectureKey(architecture)}-Linux`,
  fargateMemory: (architecture: 'x86_64' | 'arm64') => `ECS-memory-${architectureKey(architecture)}-Linux`,
  ec2Instance: (instanceType: string) => `EC2-instance-${instanceType}-Linux`,
  publicIpv4: () => 'EC2-public-ip',
  natGatewayHour: () => 'VPC-nat-gateway',
  natGatewayData: () => 'VPC-nat-gateway-data',
  databaseInstance: (instanceClass: string, engineType: string, multiAz = false) =>
    multiAz
      ? `RDS-instance-multi-az-${instanceClass}-${priceEngine(engineType)}`
      : `RDS-instance-${instanceClass}-${priceEngine(engineType)}`,
  /** gp3 has its own Multi-AZ rate; gp2 is priced Single-AZ only. Other storage types are not in the snapshot. */
  databaseStorage: (storageType: string, engineType: string, multiAz = false): string | null =>
    storageType === 'gp3'
      ? multiAz
        ? `RDS-gp3-storage-multi-az-${priceEngine(engineType)}`
        : `RDS-gp3-storage-${priceEngine(engineType)}`
      : storageType === 'gp2' && !multiAz
        ? `RDS-gp2-storage-${priceEngine(engineType)}`
        : null,
  /** Aurora I/O-Optimized clusters bill their own instance rates. */
  databaseInstanceIoOptimized: (instanceClass: string, engineType: string) =>
    `RDS-instance-io-optimized-${instanceClass}-${priceEngine(engineType)}`,
  serverlessV2Acu: (engineType: string) => `RDS-serverless-V2-${priceEngine(engineType)}`,
  serverlessV2AcuIoOptimized: (engineType: string) => `RDS-serverless-V2-io-optimized-${priceEngine(engineType)}`,
  ebsGp3Storage: () => 'EC2-ebs-gp3-storage',
  cloudMapRegistration: () => 'CloudMap-registered-resource',
  hostedZone: () => 'Route53-hosted-zone',
  customMetric: () => 'CloudWatch-custom-metric',
  loadBalancerHour: (kind: 'application' | 'network') => `EC2-load-balancer-${kind}`,
  lambdaCompute: (architecture: 'x86_64' | 'arm64') =>
    architecture === 'arm64' ? 'Lambda-execution-time-arm' : 'Lambda-execution-time',
  lambdaRequests: () => 'Lambda-price-per-request',
  logsStorage: () => 'CloudWatch-logs-storage',
  logsIngestion: () => 'CloudWatch-logs-ingestion'
};

/** Every price product the cost lines and the rules of these facts can use. */
export const priceProducts = (facts: StageFacts): string[] => {
  const names = new Set<string>();
  for (const service of facts.containerServices) {
    if (service.capacity === 'ec2') {
      service.ec2?.instances.forEach(({ instanceType }) => names.add(products.ec2Instance(instanceType)));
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
    const ioOptimized = database.auroraStorage === 'io-optimized';
    // A provisioned Aurora cluster needs the capacity price too, for the Serverless v2 break-even.
    if (database.kind !== 'rds')
      names.add(
        ioOptimized
          ? products.serverlessV2AcuIoOptimized(database.engineType)
          : products.serverlessV2Acu(database.engineType)
      );
    for (const instance of database.instances) {
      if (instance.instanceClass === 'db.serverless') continue;
      if (ioOptimized) {
        names.add(products.databaseInstanceIoOptimized(instance.instanceClass, database.engineType));
        continue;
      }
      // Both deployment options, so a rule can price removing a standby.
      names.add(products.databaseInstance(instance.instanceClass, database.engineType, false));
      names.add(products.databaseInstance(instance.instanceClass, database.engineType, true));
      for (const multiAz of [false, true]) {
        const storage =
          instance.storage && products.databaseStorage(instance.storage.type, database.engineType, multiAz);
        if (storage) names.add(storage);
      }
      const smaller = instance.smallerClasses?.map((candidate) => candidate.instanceClass) ?? [
        smallerDatabaseClass(instance.instanceClass)
      ];
      for (const instanceClass of smaller)
        if (instanceClass) names.add(products.databaseInstance(instanceClass, database.engineType, instance.multiAz));
    }
  }
  if (facts.natGateways.length) {
    names.add(products.natGatewayHour());
    names.add(products.natGatewayData());
    // A NAT instance in their place: the instance, its address and its root volume.
    names.add(products.ec2Instance(DEFAULT_NAT_INSTANCE_SIZE));
    names.add(products.publicIpv4());
    names.add(products.ebsGp3Storage());
  }
  for (const instance of facts.natInstances) names.add(products.ec2Instance(instance.instanceType));
  if (facts.natInstances.length) {
    names.add(products.publicIpv4());
    names.add(products.ebsGp3Storage());
  }
  for (const bastion of facts.bastions) {
    bastion.instanceTypes.forEach((instanceType) => names.add(products.ec2Instance(instanceType)));
    if (bastion.instanceTypes.length) {
      names.add(products.publicIpv4());
      names.add(products.ebsGp3Storage());
    }
  }
  if (facts.containerServices.some((service) => service.serviceDiscovery === 'cloud-map'))
    names.add(products.cloudMapRegistration());
  if (facts.containerServices.some((service) => service.serviceDiscovery)) names.add(products.hostedZone());
  // Sleep writes a custom metric of its own.
  names.add(products.customMetric());
  for (const loadBalancer of facts.loadBalancers) names.add(products.loadBalancerHour(loadBalancer.kind));
  // Functions, and the stage check that `sleep` adds, run on Lambda.
  names.add(products.lambdaCompute('x86_64'));
  names.add(products.lambdaRequests());
  if (facts.functions.length) names.add(products.lambdaCompute('arm64'));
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
