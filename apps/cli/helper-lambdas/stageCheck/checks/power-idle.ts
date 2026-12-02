import { CloudFormationClient, ListStackResourcesCommand } from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricDataCommand, type MetricDataQuery } from '@aws-sdk/client-cloudwatch';
import { GetQueueAttributesCommand, SQSClient } from '@aws-sdk/client-sqs';
import { STAGE_RUNTIME_ENV } from '../../stage-runtime/contracts';
import type { FeatureState } from '../../stage-runtime/stage-state';
import type { IdleEntryPoint, StagePowerSettings, WhenIdleSettings } from '../../stagePower/contract';
import { decidePower, phaseOf, powerDataOf, withRequest } from '../../stagePower/decide';
import { type QueueDepth, type RequestCounts, idleWindow, judgeIdle, queuesWithWork } from '../../stagePower/idle';
import { scheduleAt } from '../../stagePower/schedule';
import type { StageCheckContext } from '../types';

/**
 * `sleep.whenIdle` in the `power` check. Before the check decides, it looks whether anyone uses the stage:
 *
 * - An awake stage outside its awake hours, and not held awake by a wake or a deploy, that nobody used for
 *   `afterMinutes` gets an `idle` request to sleep (`stagePower/idle.ts` says what "used" means).
 * - A sleeping stage whose workers' queues have messages gets a `work` request to wake. Every message wakes it, so no
 *   message waits until its queue's retention ends.
 *
 * The decision then follows the request as it follows any other. The reads, per check while they are needed: one
 * `ListStackResources`, one `GetMetricData` with one metric per HTTP API and load balancer, and one
 * `GetQueueAttributes` per queue. Nothing is read in production, during a run, inside the awake hours or while a hold
 * lasts.
 */

export type IdleReads = {
  /** Physical IDs of the stack's resources, by logical ID. */
  resources: () => Promise<Map<string, string>>;
  requestCounts: (
    entryPoints: (IdleEntryPoint & { physicalId: string })[],
    window: { fromMs: number; toMs: number }
  ) => Promise<RequestCounts[]>;
  queueDepths: (queues: { resourceName: string; url: string }[]) => Promise<QueueDepth[]>;
};

/** `app/<name>/<id>`: how CloudWatch names a load balancer, from its ARN. */
export const loadBalancerDimension = (arn: string) =>
  arn.slice(arn.indexOf(':loadbalancer/') + ':loadbalancer/'.length);

const METRICS = {
  'http-api': { namespace: 'AWS/ApiGateway', name: 'Count', dimension: 'ApiId' },
  'load-balancer': { namespace: 'AWS/ApplicationELB', name: 'RequestCount', dimension: 'LoadBalancer' }
} as const;

/** One resource list per release: the stack's resources change only with a deploy, which replaces this function. */
let resourceCache: { key: string; resources: Promise<Map<string, string>> } | undefined;

export const createIdleReads = ({
  clientConfig,
  signal
}: Pick<StageCheckContext, 'clientConfig' | 'signal'>): IdleReads => {
  const options = { abortSignal: signal };
  return {
    resources: () => {
      const stackId = process.env[STAGE_RUNTIME_ENV.stackId] ?? '';
      const key = `${stackId}:${process.env[STAGE_RUNTIME_ENV.settingsRevision] ?? ''}`;
      if (resourceCache?.key !== key) {
        const cloudFormation = new CloudFormationClient(clientConfig);
        const resources = (async () => {
          const found = new Map<string, string>();
          let NextToken: string | undefined;
          do {
            const page = await cloudFormation.send(
              new ListStackResourcesCommand({ StackName: stackId, NextToken }),
              options
            );
            for (const { LogicalResourceId, PhysicalResourceId } of page.StackResourceSummaries ?? []) {
              if (LogicalResourceId && PhysicalResourceId) found.set(LogicalResourceId, PhysicalResourceId);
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
    requestCounts: async (entryPoints, { fromMs, toMs }) => {
      if (!entryPoints.length) return [];
      const cloudWatch = new CloudWatchClient(clientConfig);
      const queries: MetricDataQuery[] = entryPoints.map(({ kind, physicalId }, index) => {
        const metric = METRICS[kind];
        return {
          Id: `m${index}`,
          ReturnData: true,
          MetricStat: {
            Metric: {
              Namespace: metric.namespace,
              MetricName: metric.name,
              Dimensions: [
                {
                  Name: metric.dimension,
                  Value: kind === 'load-balancer' ? loadBalancerDimension(physicalId) : physicalId
                }
              ]
            },
            Period: 60,
            Stat: 'Sum'
          }
        };
      });
      const results = entryPoints.map(({ resourceName }) => ({
        resourceName,
        complete: true,
        perMinute: [] as { at: number; count: number }[]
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
          const result = results[Number(Id?.slice(1))];
          if (!result) continue;
          if (StatusCode !== 'Complete' && StatusCode !== 'PartialData') result.complete = false;
          // `PartialData` only means that more pages follow; the last page says `Complete`.
          if (StatusCode === 'PartialData' && !page.NextToken) result.complete = false;
          Timestamps.forEach((at, index) => result.perMinute.push({ at: at.getTime(), count: Values[index] ?? 0 }));
        }
        NextToken = page.NextToken;
      } while (NextToken);
      return results;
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

/** The physical IDs behind the settings' logical IDs. A missing one makes the whole answer unknown. */
const physicalOf = async (reads: IdleReads, whenIdle: WhenIdleSettings) => {
  const resources = await reads.resources();
  const entryPoints = whenIdle.entryPoints.map((entry) => ({ ...entry, physicalId: resources.get(entry.logicalId) }));
  const queues = whenIdle.queues.map(({ resourceName, logicalId }) => ({
    resourceName,
    url: resources.get(logicalId)
  }));
  const missing = [...entryPoints, ...queues].find((entry) => !('physicalId' in entry ? entry.physicalId : entry.url));
  if (missing) return { missing: missing.resourceName };
  return {
    entryPoints: entryPoints as (IdleEntryPoint & { physicalId: string })[],
    queues: queues as { resourceName: string; url: string }[]
  };
};

/**
 * Writes an `idle` or `work` request when the stage's use calls for one, and returns the state the decision should
 * use. Leaves everything alone when `whenIdle` is off, in production, and while a run works on the stage.
 */
export const observeIdle = async (
  context: Pick<StageCheckContext, 'time' | 'settings' | 'state' | 'updateState' | 'log'>,
  power: StagePowerSettings,
  reads: IdleReads
): Promise<FeatureState | undefined> => {
  const { time, settings, state, updateState, log } = context;
  const whenIdle = power.whenIdle;
  const positivelyNonProduction = settings.stageType.positivelyNonProduction;
  if (!whenIdle || !positivelyNonProduction || state?.operation) return state;
  const nowMs = time.getTime();
  const data = powerDataOf(state);
  const phase = phaseOf(state);
  const decision = decidePower({
    awakeHours: power.awakeHours,
    whenIdle: true,
    positivelyNonProduction,
    data,
    nowMs
  });
  const observedRequest = data.request?.id;
  /** Writes a request, unless someone wrote another one since this check read the state. */
  const request = async (target: 'awake' | 'asleep', source: 'idle' | 'work') => {
    let next: FeatureState | undefined = state;
    await updateState((current) => {
      if (powerDataOf(current).request?.id !== observedRequest || current?.operation) return undefined;
      next = withRequest(current, {
        target,
        source,
        hold: false,
        awakeHours: power.awakeHours,
        whenIdle: true,
        positivelyNonProduction,
        nowMs
      });
      return next;
    });
    return next;
  };

  if (phase === 'awake' && decision.desired === 'awake') {
    // A wake by hand or by a deploy holds the stage awake, and inside the awake hours it stays awake.
    if (timeOf(data.heldAwakeUntil) > nowMs) return state;
    if (power.awakeHours && scheduleAt(power.awakeHours, nowMs).awake) return state;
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
    const physical = await physicalOf(reads, whenIdle).catch(() => ({ missing: 'the stack' }));
    if ('missing' in physical) {
      log('power: whether the stage is used is unknown', { why: 'resource not found', resource: physical.missing });
      return state;
    }
    const [requests, queues] = await Promise.all([
      reads.requestCounts(physical.entryPoints, window).catch(() => 'unknown' as const),
      reads.queueDepths(physical.queues).catch(() => 'unknown' as const)
    ]);
    const verdict = judgeIdle({ requests, queues }, whenIdle.backgroundRequestsPerMinute);
    if ('why' in verdict) {
      log('power: the stage is used', { why: verdict.why, detail: verdict.detail });
      return state;
    }
    log('power: nobody used the stage', { afterMinutes: whenIdle.afterMinutes });
    return request('asleep', 'idle');
  }

  if (phase === 'asleep' && decision.desired === 'asleep' && whenIdle.queues.length) {
    const physical = await physicalOf(reads, { ...whenIdle, entryPoints: [] }).catch(() => ({ missing: 'the stack' }));
    if ('missing' in physical) {
      log('power: the queues could not be read', { resource: physical.missing });
      return state;
    }
    const queues = await reads.queueDepths(physical.queues).catch(() => undefined);
    if (!queues) {
      log('power: the queues could not be read', { resource: 'queues' });
      return state;
    }
    const withWork = queuesWithWork(queues);
    if (!withWork.length) return state;
    log('power: work arrived while the stage sleeps', { queues: withWork.join(', ') });
    return request('awake', 'work');
  }
  return state;
};
