import type { SpendMeter, SpendSubject, SpendUnitPrices } from '../../../spendStop/contract';
import type { PhysicalIds } from '../../../spendStop/levers';

/**
 * The meters of the `spend` check: which CloudWatch metrics each reads, how a five-minute window of them becomes US
 * dollars, and what each does not count. Pure: no AWS calls.
 *
 * Only usage that maps to one resource is metered: functions, container task hours, Aurora capacity, DynamoDB
 * on-demand requests and HTTP API requests. NAT gateway traffic, CloudFront traffic and log ingestion are metered too,
 * but their totals rarely name one producer, so they raise an alert and never a stop.
 *
 * Every metric is read with the `Sum`, `Average` or `SampleCount` of one five-minute period. A metric that has no data
 * point for a window counts as 0 for it: Lambda, SQS-fed functions, ECS, DynamoDB, API Gateway, CloudWatch Logs, NAT
 * and CloudFront publish nothing when nothing happened, and a paused Aurora instance bills no capacity.
 */

export const WINDOW_SECONDS = 300;
const WINDOWS_PER_HOUR = 3600 / WINDOW_SECONDS;
const GIB = 1024 ** 3;

export type MetricQuery = {
  namespace: string;
  metricName: string;
  dimensions: { Name: string; Value: string }[];
  stat: 'Sum' | 'Average' | 'SampleCount';
  /** CloudFront publishes its metrics in us-east-1 only. */
  usEast1?: boolean;
};

/** A subject the check reads this tick, with its physical identities resolved. */
export type WatchedSubject = {
  key: string;
  resourceName: string;
  meter: SpendMeter;
  queries: MetricQuery[];
  /** USD for one five-minute window from the queries' values, in the same order. `null` when a price is unknown. */
  windowUsd: (values: number[]) => number | null;
};

/** What each meter does not count. The docs and the alert show these. */
export const NOT_COUNTED: Record<SpendMeter, string[]> = {
  lambda: [
    'rounding of each invocation up to the next millisecond',
    'ephemeral storage above 512 MB',
    'provisioned concurrency',
    'the initialization phase',
    'durable execution operations',
    'the free tier and volume discounts',
    'data transfer'
  ],
  fargate: [
    'ephemeral storage above 20 GB',
    'public IPv4 addresses',
    'load balancers and data transfer',
    'the Fargate Spot discount (Spot tasks are priced at the on-demand rate)',
    'a task in the minute before it reports its first metric'
  ],
  'aurora-acu': [
    'storage',
    'I/O requests',
    'the I/O-Optimized rate (priced at the Standard rate)',
    'backups',
    'RDS Proxy'
  ],
  'dynamodb-requests': [
    'global secondary indexes',
    'storage and backups',
    'stream reads',
    'replicated writes of global tables',
    'the Standard-Infrequent Access rate'
  ],
  'http-api-requests': [
    'requests larger than 512 KB, which AWS counts once per 512 KB',
    'the lower rate above 300 million requests a month',
    'data transfer'
  ],
  'log-ingestion': ['storage', 'Logs Insights queries', 'the Infrequent Access log class rate', 'subscription filters'],
  'nat-data': [
    'the hourly charge',
    'the free 100 GB of data transfer out each month',
    'traffic to AWS services in the same region, counted as internet traffic (an overestimate)'
  ],
  'cdn-data': [
    'requests',
    'edge locations outside North America and Europe, which cost more',
    'the free 1 TB each month',
    'CloudFront Functions and Lambda@Edge'
  ]
};

/** What people read as the meter's name. */
export const METER_TITLES: Record<SpendMeter, string> = {
  lambda: 'function compute and requests',
  fargate: 'container task hours',
  'aurora-acu': 'Aurora Serverless capacity',
  'dynamodb-requests': 'DynamoDB on-demand requests',
  'http-api-requests': 'HTTP API requests',
  'log-ingestion': 'log ingestion',
  'nat-data': 'NAT gateway traffic',
  'cdn-data': 'CDN traffic'
};

/** The number of metrics each subject reads every tick. The deploy prints the monitoring cost from it. */
export const metricsPerSubject = (subject: SpendSubject): number => {
  switch (subject.meter) {
    case 'lambda':
      return 2;
    case 'fargate':
      return 1;
    case 'aurora-acu':
      return subject.instanceLogicalIds.length;
    case 'dynamodb-requests':
      return 2;
    case 'http-api-requests':
      return 1;
    case 'log-ingestion':
      return subject.logGroupLogicalIds.length;
  }
};
export const METRICS_PER_NAT_GATEWAY = 2;
export const METRICS_PER_CDN = 1;

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const priced = (...prices: (number | null)[]) => prices.every((price) => price !== null);
const lastSegment = (arn: string) => arn.slice(arn.lastIndexOf('/') + 1);

/**
 * The subjects of this tick: the deploy's subjects whose resources exist in the stack now, plus the stack's NAT
 * gateways and CloudFront distributions. A subject whose resource is missing is left out.
 */
export const watchedSubjects = ({
  subjects,
  discover,
  physicalIds,
  prices
}: {
  subjects: SpendSubject[];
  discover: ('nat-data' | 'cdn-data')[];
  physicalIds: PhysicalIds;
  prices: SpendUnitPrices;
}): WatchedSubject[] => {
  const physical = (logicalId: string) => physicalIds[logicalId]?.physicalId;
  const watched: WatchedSubject[] = [];
  const add = (subject: Omit<WatchedSubject, 'key'>) =>
    watched.push({ ...subject, key: `${subject.resourceName}:${subject.meter}` });

  for (const subject of subjects) {
    const { resourceName, meter } = subject;
    if (subject.meter === 'lambda') {
      const functionName = physical(subject.functionLogicalId);
      if (!functionName) continue;
      const dimensions = [{ Name: 'FunctionName', Value: functionName }];
      const gbSecond = subject.arm ? prices.lambdaGbSecond.arm : prices.lambdaGbSecond.x86;
      const gb = subject.memoryMb / 1024;
      add({
        resourceName,
        meter,
        // Duration is summed over every invocation of the window, so it already counts each invocation once.
        queries: [
          { namespace: 'AWS/Lambda', metricName: 'Duration', dimensions, stat: 'Sum' },
          { namespace: 'AWS/Lambda', metricName: 'Invocations', dimensions, stat: 'Sum' }
        ],
        windowUsd: ([durationMs = 0, invocations = 0]) =>
          priced(gbSecond, prices.lambdaRequest)
            ? (durationMs / 1000) * gb * gbSecond! + invocations * prices.lambdaRequest!
            : null
      });
    } else if (subject.meter === 'fargate') {
      const cluster = physical(subject.clusterLogicalId);
      const service = physical(subject.serviceLogicalId);
      if (!cluster || !service) continue;
      const vcpuHour = subject.arm ? prices.fargateVcpuHour.arm : prices.fargateVcpuHour.x86;
      const gbHour = subject.arm ? prices.fargateGbHour.arm : prices.fargateGbHour.x86;
      add({
        resourceName,
        meter,
        // Each running task reports CPU once a minute, so the samples of a window are task-minutes. This integrates the
        // number of tasks over time and counts a short task for the minutes it ran.
        queries: [
          {
            namespace: 'AWS/ECS',
            metricName: 'CPUUtilization',
            dimensions: [
              { Name: 'ClusterName', Value: lastSegment(cluster) },
              { Name: 'ServiceName', Value: lastSegment(service) }
            ],
            stat: 'SampleCount'
          }
        ],
        windowUsd: ([taskMinutes = 0]) =>
          priced(vcpuHour, gbHour) ? (taskMinutes / 60) * (subject.vcpu * vcpuHour! + subject.memoryGb * gbHour!) : null
      });
    } else if (subject.meter === 'aurora-acu') {
      const instances = subject.instanceLogicalIds.map(physical).filter((id): id is string => Boolean(id));
      if (!instances.length) continue;
      add({
        resourceName,
        meter,
        queries: instances.map((instance) => ({
          namespace: 'AWS/RDS',
          metricName: 'ServerlessDatabaseCapacity',
          dimensions: [{ Name: 'DBInstanceIdentifier', Value: instance }],
          stat: 'Average'
        })),
        // Average capacity units of each instance over the window, times the window's share of an hour.
        windowUsd: (values) =>
          prices.auroraAcuHour === null ? null : (sum(values) / WINDOWS_PER_HOUR) * prices.auroraAcuHour
      });
    } else if (subject.meter === 'dynamodb-requests') {
      const table = physical(subject.tableLogicalId);
      if (!table) continue;
      const dimensions = [{ Name: 'TableName', Value: table }];
      add({
        resourceName,
        meter,
        queries: [
          { namespace: 'AWS/DynamoDB', metricName: 'ConsumedWriteCapacityUnits', dimensions, stat: 'Sum' },
          { namespace: 'AWS/DynamoDB', metricName: 'ConsumedReadCapacityUnits', dimensions, stat: 'Sum' }
        ],
        windowUsd: ([writes = 0, reads = 0]) =>
          priced(prices.dynamoDbWriteRequestUnit, prices.dynamoDbReadRequestUnit)
            ? writes * prices.dynamoDbWriteRequestUnit! + reads * prices.dynamoDbReadRequestUnit!
            : null
      });
    } else if (subject.meter === 'http-api-requests') {
      const apiId = physical(subject.apiLogicalId);
      if (!apiId) continue;
      add({
        resourceName,
        meter,
        queries: [
          {
            namespace: 'AWS/ApiGateway',
            metricName: 'Count',
            dimensions: [{ Name: 'ApiId', Value: apiId }],
            stat: 'Sum'
          }
        ],
        windowUsd: ([requests = 0]) => (prices.httpApiRequest === null ? null : requests * prices.httpApiRequest)
      });
    } else if (subject.meter === 'log-ingestion') {
      const logGroups = subject.logGroupLogicalIds.map(physical).filter((id): id is string => Boolean(id));
      if (!logGroups.length) continue;
      add({
        resourceName,
        meter,
        queries: logGroups.map((logGroup) => ({
          namespace: 'AWS/Logs',
          metricName: 'IncomingBytes',
          dimensions: [{ Name: 'LogGroupName', Value: logGroup }],
          stat: 'Sum'
        })),
        windowUsd: (values) => (prices.logIngestionGb === null ? null : (sum(values) / GIB) * prices.logIngestionGb)
      });
    }
  }

  for (const [logicalId, { physicalId, type }] of Object.entries(physicalIds)) {
    if (type === 'AWS::EC2::NatGateway' && discover.includes('nat-data')) {
      const dimensions = [{ Name: 'NatGatewayId', Value: physicalId }];
      add({
        resourceName: logicalId,
        meter: 'nat-data',
        // Every byte leaves the gateway once, towards the internet or back towards the VPC: the two together are the
        // processed bytes. Bytes towards the internet are also billed as data transfer out.
        queries: [
          { namespace: 'AWS/NATGateway', metricName: 'BytesOutToDestination', dimensions, stat: 'Sum' },
          { namespace: 'AWS/NATGateway', metricName: 'BytesOutToSource', dimensions, stat: 'Sum' }
        ],
        windowUsd: ([toInternet = 0, toVpc = 0]) =>
          priced(prices.natGatewayGb, prices.internetEgressGb)
            ? ((toInternet + toVpc) / GIB) * prices.natGatewayGb! + (toInternet / GIB) * prices.internetEgressGb!
            : null
      });
    }
    if (type === 'AWS::CloudFront::Distribution' && discover.includes('cdn-data')) {
      add({
        resourceName: logicalId,
        meter: 'cdn-data',
        queries: [
          {
            namespace: 'AWS/CloudFront',
            metricName: 'BytesDownloaded',
            dimensions: [
              { Name: 'DistributionId', Value: physicalId },
              { Name: 'Region', Value: 'Global' }
            ],
            stat: 'Sum',
            usEast1: true
          }
        ],
        windowUsd: ([bytes = 0]) => (prices.cdnGb === null ? null : (bytes / GIB) * prices.cdnGb)
      });
    }
  }
  return watched;
};

/** USD an hour from the USD of one five-minute window. */
export const hourlyRate = (windowUsd: number) => windowUsd * WINDOWS_PER_HOUR;

/**
 * A subject's physical identity and shape, as one string. When it changes (a replaced resource, another memory size or
 * task shape), the subject's history starts again: older data was produced by something else.
 */
export const subjectIdentity = (subject: SpendSubject, physicalIds: PhysicalIds): string | undefined => {
  const physical = (logicalId: string) => physicalIds[logicalId]?.physicalId;
  switch (subject.meter) {
    case 'lambda': {
      const functionName = physical(subject.functionLogicalId);
      return functionName && `${functionName}|${subject.memoryMb}|${subject.arm ? 'arm' : 'x86'}`;
    }
    case 'fargate': {
      const service = physical(subject.serviceLogicalId);
      return service && `${service}|${subject.vcpu}|${subject.memoryGb}|${subject.arm ? 'arm' : 'x86'}`;
    }
    case 'aurora-acu':
      return subject.instanceLogicalIds.map(physical).join(',') || undefined;
    case 'dynamodb-requests':
      return physical(subject.tableLogicalId);
    case 'http-api-requests':
      return physical(subject.apiLogicalId);
    case 'log-ingestion':
      return subject.logGroupLogicalIds.map(physical).join(',') || undefined;
  }
};

/**
 * What a lever acts on, as the stack names it now: the queue mapping (lever 1), the function (lever 3), or the scalable
 * target and the service (lever 2). A stop is bound to these when it is proposed, and refused when they changed.
 */
export const leverTargets = (
  subject: SpendSubject,
  lever: 'disable-trigger' | 'cap-tasks' | 'zero-concurrency',
  physicalIds: PhysicalIds
): { logicalId: string; physicalId: string }[] | undefined => {
  const logicalIds =
    subject.meter === 'lambda'
      ? lever === 'disable-trigger'
        ? subject.triggers.map(({ mappingLogicalId }) => mappingLogicalId)
        : [subject.functionLogicalId]
      : subject.meter === 'fargate' && subject.scaling
        ? [subject.scaling.scalableTargetLogicalId, subject.serviceLogicalId, subject.clusterLogicalId]
        : [];
  const targets = logicalIds.map((logicalId) => ({ logicalId, physicalId: physicalIds[logicalId]?.physicalId }));
  return targets.length && targets.every(({ physicalId }) => physicalId)
    ? (targets as { logicalId: string; physicalId: string }[])
    : undefined;
};
