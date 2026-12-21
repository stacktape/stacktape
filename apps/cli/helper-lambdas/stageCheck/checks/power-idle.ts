import { CloudFormationClient, ListStackResourcesCommand } from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricDataCommand, type MetricDataQuery } from '@aws-sdk/client-cloudwatch';
import { GetQueueAttributesCommand, SQSClient } from '@aws-sdk/client-sqs';
import { STAGE_RUNTIME_ENV } from '../../stage-runtime/contracts';
import type { FeatureState } from '../../stage-runtime/stage-state';
import type { StagePowerSettings, WhenIdleSettings } from '../../stagePower/contract';
import {
  awakeHoursKeepAwake,
  decidePower,
  phaseOf,
  powerDataOf,
  sleepStopsDatabase,
  withRequest
} from '../../stagePower/decide';
import {
  type ActivityLayer,
  type QueueDepth,
  type RequestCounts,
  idleWindow,
  judgeIdle,
  queuesWithWork
} from '../../stagePower/idle';
import type { StageCheckContext } from '../types';

/**
 * `sleep.whenIdle` in the `power` check. Before the check decides, it looks whether anyone uses the stage:
 *
 * - An awake stage outside its awake hours, and not held awake by a wake or a deploy, that nobody used for
 *   `afterMinutes` gets an `idle` request to sleep (`stagePower/idle.ts` says what "used" means).
 * - A sleeping stage, or one going to sleep, whose workers' queues have messages gets a `work` request to wake. Every
 *   message wakes it, so no message waits until its queue's retention ends, and a sleep under way stops for it as it
 *   stops for a visit.
 *
 * The decision then follows the request as it follows any other. The reads, per check while they are needed: one
 * `ListStackResources`, one `GetMetricData` for the stack's entry points and queues (two when the stack has a CDN,
 * whose metrics are in `us-east-1`), and one `GetQueueAttributes` per queue. Nothing is read in production, inside the
 * awake hours or while a hold lasts.
 */

/** A resource of the stack: its physical ID and its CloudFormation type. */
export type StackResource = { physicalId: string; type: string };

/** Something whose requests or messages per minute say whether the stage is used. */
export type ActivitySource = {
  kind: keyof typeof METRICS;
  /** The logical ID, for the log. */
  resourceName: string;
  /** The value of the metric's dimension. */
  dimension: string;
};

export type IdleReads = {
  /** The stack's resources, by logical ID. */
  resources: () => Promise<Map<string, StackResource>>;
  requestCounts: (sources: ActivitySource[], window: { fromMs: number; toMs: number }) => Promise<RequestCounts[]>;
  queueDepths: (queues: { resourceName: string; url: string }[]) => Promise<QueueDepth[]>;
};

/** `app/<name>/<id>`: how CloudWatch names a load balancer, from its ARN. */
export const loadBalancerDimension = (arn: string) =>
  arn.slice(arn.indexOf(':loadbalancer/') + ':loadbalancer/'.length);

/** The function's name in a function ARN, qualified or not. */
const functionNameOf = (arn: string) => (arn.startsWith('arn:') ? (arn.split(':')[6] ?? arn) : arn);

/** A queue's name, the last part of its URL. */
const queueNameOf = (url: string) => url.slice(url.lastIndexOf('/') + 1);

type MetricSpec = {
  namespace: string;
  /** The metrics read per minute, with the statistic of each. */
  metrics: readonly { name: string; stat: 'Sum' | 'Average' }[];
  dimension: string;
  layer: ActivityLayer;
  /**
   * What counts as use in one minute, from that minute's values by metric name (0 where CloudWatch has none): requests
   * the app answered with a status other than 4xx, or messages a queue received or deleted.
   */
  use: (value: (name: string) => number) => number;
};

/** Requests minus those answered with a 4xx, never below 0. */
const withoutClientErrors = (total: number, clientErrors: number) => Math.max(0, total - clientErrors);

export const METRICS = {
  // HTTP APIs publish no 2xx count: every request minus the 4xx ones, including the 404 of a route that does not exist.
  'http-api': {
    namespace: 'AWS/ApiGateway',
    metrics: [
      { name: 'Count', stat: 'Sum' },
      { name: '4xx', stat: 'Sum' }
    ],
    dimension: 'ApiId',
    layer: 'origin',
    use: (value) => withoutClientErrors(value('Count'), value('4xx'))
  },
  // What the targets answered. Requests the load balancer answers itself (no rule matched, a redirect to HTTPS, no
  // healthy target) are not counted.
  'load-balancer': {
    namespace: 'AWS/ApplicationELB',
    metrics: [
      { name: 'HTTPCode_Target_2XX_Count', stat: 'Sum' },
      { name: 'HTTPCode_Target_3XX_Count', stat: 'Sum' },
      { name: 'HTTPCode_Target_5XX_Count', stat: 'Sum' }
    ],
    dimension: 'LoadBalancer',
    layer: 'origin',
    use: (value) =>
      value('HTTPCode_Target_2XX_Count') + value('HTTPCode_Target_3XX_Count') + value('HTTPCode_Target_5XX_Count')
  },
  'function-url': {
    namespace: 'AWS/Lambda',
    metrics: [
      { name: 'UrlRequestCount', stat: 'Sum' },
      { name: 'Url4xxCount', stat: 'Sum' }
    ],
    dimension: 'FunctionName',
    layer: 'origin',
    use: (value) => withoutClientErrors(value('UrlRequestCount'), value('Url4xxCount'))
  },
  // In `us-east-1`, with the dimension `Region: Global`, whatever the stack's region. CloudFront publishes the share of
  // 4xx answers, not their count.
  cdn: {
    namespace: 'AWS/CloudFront',
    metrics: [
      { name: 'Requests', stat: 'Sum' },
      { name: '4xxErrorRate', stat: 'Average' }
    ],
    dimension: 'DistributionId',
    layer: 'edge',
    use: (value) =>
      withoutClientErrors(value('Requests'), Math.round((value('Requests') * value('4xxErrorRate')) / 100))
  },
  queue: {
    namespace: 'AWS/SQS',
    metrics: [
      { name: 'NumberOfMessagesReceived', stat: 'Sum' },
      { name: 'NumberOfMessagesDeleted', stat: 'Sum' }
    ],
    dimension: 'QueueName',
    layer: 'queue',
    use: (value) => value('NumberOfMessagesReceived') + value('NumberOfMessagesDeleted')
  }
} as const satisfies Record<string, MetricSpec>;

/**
 * Where requests reach the stack, found among its resources: every HTTP API, application load balancer (internal
 * ones too), function URL and CloudFront distribution, whatever they lead to. A request to any of them is use.
 */
export const entryPointsOf = (resources: Map<string, StackResource>): ActivitySource[] =>
  [...resources].flatMap(([logicalId, { physicalId, type }]): ActivitySource[] => {
    if (type === 'AWS::ApiGatewayV2::Api')
      return [{ kind: 'http-api', resourceName: logicalId, dimension: physicalId }];
    if (type === 'AWS::ElasticLoadBalancingV2::LoadBalancer' && physicalId.includes(':loadbalancer/app/')) {
      return [{ kind: 'load-balancer', resourceName: logicalId, dimension: loadBalancerDimension(physicalId) }];
    }
    if (type === 'AWS::Lambda::Url') {
      return [{ kind: 'function-url', resourceName: logicalId, dimension: functionNameOf(physicalId) }];
    }
    if (type === 'AWS::CloudFront::Distribution')
      return [{ kind: 'cdn', resourceName: logicalId, dimension: physicalId }];
    return [];
  });

/** One resource list per release: the stack's resources change only with a deploy, which replaces this function. */
let resourceCache: { key: string; resources: Promise<Map<string, StackResource>> } | undefined;

export const createIdleReads = ({
  clientConfig,
  signal,
  cloudWatchIn = (region) => new CloudWatchClient({ ...clientConfig, region })
}: Pick<StageCheckContext, 'clientConfig' | 'signal'> & {
  /** The CloudWatch client of a region. Tests pass a fake. */
  cloudWatchIn?: (region: string) => Pick<CloudWatchClient, 'send'>;
}): IdleReads => {
  const options = { abortSignal: signal };

  /** What counts as use per minute for each source (`METRICS[kind].use`), read in one region. */
  const readCounts = async (
    sources: ActivitySource[],
    { fromMs, toMs }: { fromMs: number; toMs: number },
    region: string
  ): Promise<RequestCounts[]> => {
    const cloudWatch = cloudWatchIn(region);
    const queries: MetricDataQuery[] = [];
    /** The source and metric of each query, by its index. */
    const owners: { source: number; name: string }[] = [];
    sources.forEach(({ kind, dimension }, index) => {
      const spec: MetricSpec = METRICS[kind];
      for (const { name, stat } of spec.metrics) {
        owners.push({ source: index, name });
        queries.push({
          Id: `m${queries.length}`,
          ReturnData: true,
          MetricStat: {
            Metric: {
              Namespace: spec.namespace,
              MetricName: name,
              Dimensions: [
                { Name: spec.dimension, Value: dimension },
                ...(kind === 'cdn' ? [{ Name: 'Region', Value: 'Global' }] : [])
              ]
            },
            Period: 60,
            Stat: stat
          }
        });
      }
    });
    const read = sources.map(({ kind, resourceName }) => ({
      resourceName,
      kind,
      complete: true,
      /** Per minute, the value of each metric. */
      minutes: new Map<number, Map<string, number>>()
    }));
    let NextToken: string | undefined;
    do {
      const page = await cloudWatch.send(
        new GetMetricDataCommand({
          MetricDataQueries: queries,
          StartTime: new Date(fromMs),
          EndTime: new Date(toMs),
          ScanBy: 'TimestampAscending',
          NextToken
        }),
        options
      );
      for (const { Id, StatusCode, Timestamps = [], Values = [] } of page.MetricDataResults ?? []) {
        const owner = owners[Number(Id?.slice(1))];
        const result = owner && read[owner.source];
        if (!owner || !result) continue;
        if (StatusCode !== 'Complete' && StatusCode !== 'PartialData') result.complete = false;
        // `PartialData` only means that more pages follow; the last page says `Complete`.
        if (StatusCode === 'PartialData' && !page.NextToken) result.complete = false;
        Timestamps.forEach((at, index) => {
          const minute = result.minutes.get(at.getTime()) ?? new Map<string, number>();
          minute.set(owner.name, Values[index] ?? 0);
          result.minutes.set(at.getTime(), minute);
        });
      }
      NextToken = page.NextToken;
    } while (NextToken);
    return read.map(({ resourceName, kind, complete, minutes }) => {
      const spec: MetricSpec = METRICS[kind];
      return {
        resourceName,
        layer: spec.layer,
        complete,
        perMinute: [...minutes]
          .toSorted(([a], [b]) => a - b)
          .map(([at, values]) => ({ at, count: spec.use((name) => values.get(name) ?? 0) }))
      };
    });
  };

  return {
    resources: () => {
      const stackId = process.env[STAGE_RUNTIME_ENV.stackId] ?? '';
      const key = `${stackId}:${process.env[STAGE_RUNTIME_ENV.settingsRevision] ?? ''}`;
      if (resourceCache?.key !== key) {
        const cloudFormation = new CloudFormationClient(clientConfig);
        const resources = (async () => {
          const found = new Map<string, StackResource>();
          let NextToken: string | undefined;
          do {
            const page = await cloudFormation.send(
              new ListStackResourcesCommand({ StackName: stackId, NextToken }),
              options
            );
            for (const { LogicalResourceId, PhysicalResourceId, ResourceType } of page.StackResourceSummaries ?? []) {
              if (LogicalResourceId && PhysicalResourceId) {
                found.set(LogicalResourceId, { physicalId: PhysicalResourceId, type: ResourceType ?? '' });
              }
            }
            NextToken = page.NextToken;
          } while (NextToken);
          return found;
        })();
        resourceCache = { key, resources };
        resources.catch(() => {
          resourceCache = undefined;
        });
      }
      return resourceCache.resources;
    },
    requestCounts: async (sources, window) => {
      const edge = sources.filter(({ kind }) => kind === 'cdn');
      const regional = sources.filter(({ kind }) => kind !== 'cdn');
      const counts = await Promise.all([
        regional.length ? readCounts(regional, window, clientConfig.region) : [],
        edge.length ? readCounts(edge, window, 'us-east-1') : []
      ]);
      return counts.flat();
    },
    queueDepths: async (queues) => {
      if (!queues.length) return [];
      const sqs = new SQSClient(clientConfig);
      return Promise.all(
        queues.map(async ({ resourceName, url }) => {
          const { Attributes = {} } = await sqs.send(
            new GetQueueAttributesCommand({
              QueueUrl: url,
              AttributeNames: [
                'ApproximateNumberOfMessages',
                'ApproximateNumberOfMessagesNotVisible',
                'ApproximateNumberOfMessagesDelayed'
              ]
            }),
            options
          );
          return {
            resourceName,
            visible: Number(Attributes.ApproximateNumberOfMessages ?? 0),
            inFlight: Number(Attributes.ApproximateNumberOfMessagesNotVisible ?? 0),
            delayed: Number(Attributes.ApproximateNumberOfMessagesDelayed ?? 0)
          };
        })
      );
    }
  };
};

const timeOf = (value: string | null | undefined) => (value ? Date.parse(value) : Number.NaN);

/**
 * The stack's entry points and the settings' queues, with what the reads need. A queue the stack does not have makes
 * the whole answer unknown.
 */
type IdleSources = {
  entryPoints: ActivitySource[];
  queues: { resourceName: string; url: string }[];
  queueActivity: ActivitySource[];
};

const sourcesOf = async (
  reads: IdleReads,
  whenIdle: Pick<WhenIdleSettings, 'queues'>
): Promise<IdleSources | { missing: string }> => {
  const resources = await reads.resources();
  const queues = whenIdle.queues.map(({ resourceName, logicalId }) => ({
    resourceName,
    url: resources.get(logicalId)?.physicalId
  }));
  const missing = queues.find(({ url }) => !url);
  if (missing) return { missing: missing.resourceName };
  const found = queues as { resourceName: string; url: string }[];
  return {
    entryPoints: entryPointsOf(resources),
    queues: found,
    queueActivity: found.map(({ resourceName, url }): ActivitySource => ({
      kind: 'queue',
      resourceName,
      dimension: queueNameOf(url)
    }))
  };
};

/**
 * Writes an `idle` or `work` request when the stage's use calls for one, and returns the state the decision should
 * use. Leaves everything alone when `whenIdle` is off, in production, and while a wake runs.
 */
export const observeIdle = async (
  context: Pick<StageCheckContext, 'time' | 'settings' | 'state' | 'updateState' | 'log'>,
  power: StagePowerSettings,
  reads: IdleReads
): Promise<FeatureState | undefined> => {
  const { time, settings, state, updateState, log } = context;
  const whenIdle = power.whenIdle;
  const positivelyNonProduction = settings.stageType.positivelyNonProduction;
  if (!whenIdle || !positivelyNonProduction) return state;
  const nowMs = time.getTime();
  const data = powerDataOf(state);
  const phase = phaseOf(state);
  const stopsDatabase = sleepStopsDatabase(power);
  const decision = decidePower({
    awakeHours: power.awakeHours,
    whenIdle: true,
    stopsDatabase,
    positivelyNonProduction,
    phase,
    data,
    nowMs
  });
  const observedRequest = data.request?.id;
  /** A sleep under way: queued work stops it, as a visit does. */
  const sleeping = state?.operation?.kind === 'sleep';
  if (state?.operation && !sleeping) return state;
  /**
   * Writes a request, unless someone wrote another one since this check read the state, or a run other than a sleep
   * started meanwhile. A sleep's run sees the newer request at its next round and stops; the wake takes over.
   */
  const request = async (target: 'awake' | 'asleep', source: 'idle' | 'work') => {
    let next: FeatureState | undefined = state;
    await updateState((current) => {
      if (powerDataOf(current).request?.id !== observedRequest) return undefined;
      if (current?.operation && (source !== 'work' || current.operation.kind !== 'sleep')) return undefined;
      next = withRequest(current, {
        target,
        source,
        hold: false,
        awakeHours: power.awakeHours,
        whenIdle: true,
        stopsDatabase,
        positivelyNonProduction,
        nowMs
      });
      return next;
    });
    return next;
  };

  if (phase === 'awake' && decision.desired === 'awake' && !state?.operation) {
    // A wake by hand or by a deploy holds the stage awake, and inside the awake hours it stays awake. So it does
    // shortly before them: a sleep then would end before it saved anything, and the stage could be late.
    if (timeOf(data.heldAwakeUntil) > nowMs) return state;
    if (awakeHoursKeepAwake({ awakeHours: power.awakeHours, stopsDatabase, data, nowMs })) return state;
    const window = idleWindow({ whenIdle, state, nowMs });
    if ('why' in window) {
      if (window.why === 'not-watching') {
        let next = state;
        await updateState((current) => {
          if (powerDataOf(current).idleWatchSince) return undefined;
          next = {
            ...current,
            phase: phaseOf(current),
            data: { ...powerDataOf(current), idleWatchSince: time.toISOString() }
          };
          return next;
        });
        return next;
      }
      return state;
    }
    const sources = await sourcesOf(reads, whenIdle).catch(() => ({ missing: 'the stack' }));
    if ('missing' in sources) {
      log('power: whether the stage is used is unknown', { why: 'resource not found', resource: sources.missing });
      return state;
    }
    const [requests, queues] = await Promise.all([
      reads.requestCounts([...sources.entryPoints, ...sources.queueActivity], window).catch(() => 'unknown' as const),
      reads.queueDepths(sources.queues).catch(() => 'unknown' as const)
    ]);
    const verdict = judgeIdle({ requests, queues }, whenIdle.backgroundRequestsPerMinute);
    if ('why' in verdict) {
      log('power: the stage is used', { why: verdict.why, detail: verdict.detail });
      return state;
    }
    log('power: nobody used the stage', {
      afterMinutes: whenIdle.afterMinutes,
      entryPoints: sources.entryPoints.length,
      queues: sources.queues.length
    });
    return request('asleep', 'idle');
  }

  const goingOrAsleep = phase === 'asleep' || sleeping;
  if (goingOrAsleep && decision.desired === 'asleep' && whenIdle.queues.length) {
    const sources = await sourcesOf(reads, whenIdle).catch(() => ({ missing: 'the stack' }));
    if ('missing' in sources) {
      log('power: the queues could not be read', { resource: sources.missing });
      return state;
    }
    const queues = await reads.queueDepths(sources.queues).catch(() => undefined);
    if (!queues) {
      log('power: the queues could not be read', { resource: 'queues' });
      return state;
    }
    const withWork = queuesWithWork(queues);
    if (!withWork.length) return state;
    log(sleeping ? 'power: work arrived while the stage goes to sleep' : 'power: work arrived while the stage sleeps', {
      queues: withWork.join(', ')
    });
    return request('awake', 'work');
  }
  return state;
};
