import {
  ApplicationAutoScalingClient,
  DescribeScalableTargetsCommand,
  RegisterScalableTargetCommand
} from '@aws-sdk/client-application-auto-scaling';
import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { DescribeServicesCommand, ECSClient, UpdateServiceCommand } from '@aws-sdk/client-ecs';
import {
  DeleteFunctionConcurrencyCommand,
  GetEventSourceMappingCommand,
  GetFunctionConcurrencyCommand,
  LambdaClient,
  ListProvisionedConcurrencyConfigsCommand,
  PutFunctionConcurrencyCommand,
  UpdateEventSourceMappingCommand
} from '@aws-sdk/client-lambda';
import { GetQueueAttributesCommand, SQSClient } from '@aws-sdk/client-sqs';
import {
  MAX_STOP_HOURS,
  RETENTION_SAFETY_HOURS,
  type SpendStopBefore,
  type SpendSubject,
  type SpendTrigger
} from './contract';

/**
 * The three stop levers: what each reads before it acts, how it acts, and how it is undone exactly.
 *
 * The workflow uses these with its own role, and the CLI with the user's credentials when a deploy or a delete must
 * end a stop. Every restore writes a value back only where the live value is still the one the stop put there: a value
 * that someone or a deploy changed meanwhile is left as it is.
 */

type Sender = { send: (command: any, options?: any) => Promise<any> };
export type LeverClients = {
  lambda: Sender;
  autoScaling: Sender;
  ecs: Sender;
  sqs: Sender;
  cloudWatch: Sender;
};

export const createLeverClients = (config: ConstructorParameters<typeof LambdaClient>[0]): LeverClients => ({
  lambda: new LambdaClient(config),
  autoScaling: new ApplicationAutoScalingClient(config as any),
  ecs: new ECSClient(config as any),
  sqs: new SQSClient(config as any),
  cloudWatch: new CloudWatchClient(config as any)
});

/** The physical IDs of the stack's resources by logical ID, from `ListStackResources`. */
export type PhysicalIds = Record<string, { physicalId: string; type: string }>;

export class LeverRefusedError extends Error {}

const isNotFound = (error: unknown) => {
  const { name, $metadata } = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    name === 'ResourceNotFoundException' || name === 'ServiceNotFoundException' || $metadata?.httpStatusCode === 404
  );
};

const ecsServiceDimension = 'ecs:service:DesiredCount';

/** `service/<cluster>/<service>|ecs:service:DesiredCount|ecs` → `service/<cluster>/<service>`. */
const scalableTargetResourceId = (physicalId: string) => physicalId.split('|')[0]!;

/**
 * Reads what a stop is about to change and returns it, so that undo can restore exactly that. Changes nothing.
 * Throws `LeverRefusedError` when the lever must not be used on what it found.
 */
export const readBefore = async ({
  lever,
  subject,
  physicalIds,
  capTo,
  clients
}: {
  lever: SpendStopBefore['lever'];
  subject: SpendSubject;
  physicalIds: PhysicalIds;
  capTo?: number;
  clients: LeverClients;
}): Promise<SpendStopBefore> => {
  if (lever === 'disable-trigger') {
    if (subject.meter !== 'lambda' || !subject.triggers.length) {
      throw new LeverRefusedError('It has no queue or stream trigger to disable.');
    }
    const mappings: { uuid: string; logicalId: string; state: string }[] = [];
    for (const { mappingLogicalId } of subject.triggers) {
      const uuid = physicalIds[mappingLogicalId]?.physicalId;
      if (!uuid) continue;
      const mapping = await clients.lambda.send(new GetEventSourceMappingCommand({ UUID: uuid }));
      mappings.push({ uuid, logicalId: mappingLogicalId, state: mapping.State ?? 'Unknown' });
    }
    if (!mappings.some(({ state }) => state === 'Enabled')) {
      throw new LeverRefusedError('None of its queue or stream triggers is enabled.');
    }
    return { lever, mappings };
  }
  if (lever === 'zero-concurrency') {
    if (subject.meter !== 'lambda') throw new LeverRefusedError('It is not a function.');
    const functionName = physicalIds[subject.functionLogicalId]?.physicalId ?? subject.functionName;
    const { ProvisionedConcurrencyConfigs = [] } = await clients.lambda.send(
      new ListProvisionedConcurrencyConfigsCommand({ FunctionName: functionName })
    );
    if (subject.provisionedConcurrency || ProvisionedConcurrencyConfigs.length) {
      throw new LeverRefusedError('It has provisioned concurrency, so its concurrency is never set to 0.');
    }
    const { ReservedConcurrentExecutions } = await clients.lambda.send(
      new GetFunctionConcurrencyCommand({ FunctionName: functionName })
    );
    return { lever, functionName, reservedConcurrency: ReservedConcurrentExecutions ?? null };
  }
  if (subject.meter !== 'fargate' || !subject.scaling) {
    throw new LeverRefusedError('It is not a container service that scales.');
  }
  const targetPhysicalId = physicalIds[subject.scaling.scalableTargetLogicalId]?.physicalId;
  const serviceArn = physicalIds[subject.serviceLogicalId]?.physicalId;
  const clusterArn = physicalIds[subject.clusterLogicalId]?.physicalId;
  if (!targetPhysicalId || !serviceArn || !clusterArn) throw new LeverRefusedError('Its service was not found.');
  const resourceId = scalableTargetResourceId(targetPhysicalId);
  const { ScalableTargets = [] } = await clients.autoScaling.send(
    new DescribeScalableTargetsCommand({
      ServiceNamespace: 'ecs',
      ResourceIds: [resourceId],
      ScalableDimension: ecsServiceDimension
    })
  );
  const [target] = ScalableTargets;
  if (!target) throw new LeverRefusedError('Its scaling settings were not found.');
  const { services = [] } = await clients.ecs.send(
    new DescribeServicesCommand({ cluster: clusterArn, services: [serviceArn] })
  );
  const desiredCount = services[0]?.desiredCount ?? 0;
  // Never below the configured minimum, never 0: the service keeps running.
  const cappedAt = Math.max(
    1,
    subject.scaling.minInstances,
    Math.min(Math.round(capTo ?? subject.scaling.minInstances), subject.scaling.maxInstances)
  );
  if (cappedAt >= (target.MaxCapacity ?? 0)) {
    throw new LeverRefusedError('Its maximum number of tasks is already at its normal.');
  }
  return {
    lever,
    resourceId,
    minCapacity: target.MinCapacity ?? subject.scaling.minInstances,
    maxCapacity: target.MaxCapacity ?? subject.scaling.maxInstances,
    suspendedState: target.SuspendedState ?? {},
    desiredCount,
    serviceArn,
    clusterArn,
    cappedAt
  };
};

/** Makes the change. `before` must come from `readBefore` and be recorded first. */
/**
 * How a change is guarded. A workflow passes `beforeChange: writer.confirm` and `signal: writer.signal`, so each call
 * that changes a resource runs right after a confirm of the lease and is aborted when the lease's time is up. The CLI
 * passes the reconcile's signal.
 */
export type ChangeGuard = { beforeChange?: () => Promise<unknown>; signal?: () => AbortSignal | undefined };

/** Sends a command that changes a resource: confirm first, then bound the call. */
const change = async (sender: Sender, command: unknown, guard: ChangeGuard) => {
  await guard.beforeChange?.();
  return sender.send(command, { abortSignal: guard.signal?.() });
};

export const applyStop = async (before: SpendStopBefore, clients: LeverClients, guard: ChangeGuard = {}) => {
  if (before.lever === 'disable-trigger') {
    for (const { uuid, state } of before.mappings) {
      if (state !== 'Enabled') continue;
      await change(clients.lambda, new UpdateEventSourceMappingCommand({ UUID: uuid, Enabled: false }), guard);
    }
    return;
  }
  if (before.lever === 'zero-concurrency') {
    await change(
      clients.lambda,
      new PutFunctionConcurrencyCommand({ FunctionName: before.functionName, ReservedConcurrentExecutions: 0 }),
      guard
    );
    return;
  }
  // Lowering the maximum makes Application Auto Scaling lower the desired count to it.
  await change(
    clients.autoScaling,
    new RegisterScalableTargetCommand({
      ServiceNamespace: 'ecs',
      ResourceId: before.resourceId,
      ScalableDimension: ecsServiceDimension,
      MinCapacity: Math.min(before.minCapacity, before.cappedAt),
      MaxCapacity: before.cappedAt
    }),
    guard
  );
  if (before.desiredCount > before.cappedAt) {
    await change(
      clients.ecs,
      new UpdateServiceCommand({
        cluster: before.clusterArn,
        service: before.serviceArn,
        desiredCount: before.cappedAt
      }),
      guard
    );
  }
};

/** Whether the stop is still in effect: `changed` when a deploy or a person changed the value, `missing` when the resource is gone or replaced. */
export const stopStatus = async (
  before: SpendStopBefore,
  clients: LeverClients
): Promise<'in-effect' | 'changed' | 'missing'> => {
  try {
    if (before.lever === 'disable-trigger') {
      let anyFound = false;
      for (const { uuid, state } of before.mappings) {
        if (state !== 'Enabled') continue;
        try {
          const mapping = await clients.lambda.send(new GetEventSourceMappingCommand({ UUID: uuid }));
          anyFound = true;
          if (mapping.State === 'Enabled' || mapping.State === 'Enabling') return 'changed';
        } catch (error) {
          if (!isNotFound(error)) throw error;
        }
      }
      return anyFound ? 'in-effect' : 'missing';
    }
    if (before.lever === 'zero-concurrency') {
      const { ReservedConcurrentExecutions } = await clients.lambda.send(
        new GetFunctionConcurrencyCommand({ FunctionName: before.functionName })
      );
      return ReservedConcurrentExecutions === 0 ? 'in-effect' : 'changed';
    }
    const { ScalableTargets = [] } = await clients.autoScaling.send(
      new DescribeScalableTargetsCommand({
        ServiceNamespace: 'ecs',
        ResourceIds: [before.resourceId],
        ScalableDimension: ecsServiceDimension
      })
    );
    if (!ScalableTargets[0]) return 'missing';
    return ScalableTargets[0].MaxCapacity === before.cappedAt ? 'in-effect' : 'changed';
  } catch (error) {
    if (isNotFound(error)) return 'missing';
    throw error;
  }
};

/**
 * Restores exactly what `before` recorded, and only where the live value is still the one the stop put there.
 * Returns what it restored and what it left alone.
 */
export const restoreStop = async (
  before: SpendStopBefore,
  clients: LeverClients,
  guard: ChangeGuard = {}
): Promise<{ restored: number; leftAlone: number }> => {
  const options = { abortSignal: guard.signal?.() };
  let restored = 0;
  let leftAlone = 0;
  if (before.lever === 'disable-trigger') {
    for (const { uuid, state } of before.mappings) {
      if (state !== 'Enabled') continue;
      try {
        const mapping = await clients.lambda.send(new GetEventSourceMappingCommand({ UUID: uuid }), options);
        if (mapping.State !== 'Disabled' && mapping.State !== 'Disabling') {
          leftAlone++;
          continue;
        }
        await change(clients.lambda, new UpdateEventSourceMappingCommand({ UUID: uuid, Enabled: true }), guard);
        restored++;
      } catch (error) {
        // A mapping that a deploy replaced or removed ended the stop by itself.
        if (!isNotFound(error)) throw error;
        leftAlone++;
      }
    }
    return { restored, leftAlone };
  }
  if (before.lever === 'zero-concurrency') {
    try {
      const { ReservedConcurrentExecutions } = await clients.lambda.send(
        new GetFunctionConcurrencyCommand({ FunctionName: before.functionName }),
        options
      );
      if (ReservedConcurrentExecutions !== 0) return { restored, leftAlone: 1 };
    } catch (error) {
      if (isNotFound(error)) return { restored, leftAlone: 1 };
      throw error;
    }
    await change(
      clients.lambda,
      before.reservedConcurrency === null
        ? new DeleteFunctionConcurrencyCommand({ FunctionName: before.functionName })
        : new PutFunctionConcurrencyCommand({
            FunctionName: before.functionName,
            ReservedConcurrentExecutions: before.reservedConcurrency
          }),
      guard
    );
    return { restored: 1, leftAlone };
  }
  const { ScalableTargets = [] } = await clients.autoScaling.send(
    new DescribeScalableTargetsCommand({
      ServiceNamespace: 'ecs',
      ResourceIds: [before.resourceId],
      ScalableDimension: ecsServiceDimension
    }),
    options
  );
  if (!ScalableTargets[0] || ScalableTargets[0].MaxCapacity !== before.cappedAt) return { restored, leftAlone: 1 };
  await change(
    clients.autoScaling,
    new RegisterScalableTargetCommand({
      ServiceNamespace: 'ecs',
      ResourceId: before.resourceId,
      ScalableDimension: ecsServiceDimension,
      MinCapacity: before.minCapacity,
      MaxCapacity: before.maxCapacity,
      SuspendedState: {
        DynamicScalingInSuspended: before.suspendedState.DynamicScalingInSuspended ?? false,
        DynamicScalingOutSuspended: before.suspendedState.DynamicScalingOutSuspended ?? false,
        ScheduledScalingSuspended: before.suspendedState.ScheduledScalingSuspended ?? false
      }
    }),
    guard
  );
  const desiredCount = Math.min(Math.max(before.desiredCount, before.minCapacity), before.maxCapacity);
  await change(
    clients.ecs,
    new UpdateServiceCommand({ cluster: before.clusterArn, service: before.serviceArn, desiredCount }),
    guard
  );
  return { restored: 1, leftAlone };
};

/** The URL of a queue from its ARN: `arn:aws:sqs:<region>:<account>:<name>`. */
export const queueUrlFromArn = (arn: string) => {
  const [, partition, , region, account, name] = arn.split(':');
  const domain = partition === 'aws-cn' ? 'amazonaws.com.cn' : 'amazonaws.com';
  return `https://sqs.${region}.${domain}/${account}/${name}`;
};

const queueNameFromUrl = (url: string) => url.slice(url.lastIndexOf('/') + 1);

/** The queue URL of an SQS trigger: from the stack when the queue is the stack's, from its ARN otherwise. */
export const triggerQueueUrl = (trigger: SpendTrigger, physicalIds: PhysicalIds) =>
  trigger.source !== 'sqs'
    ? undefined
    : trigger.sourceLogicalId
      ? physicalIds[trigger.sourceLogicalId]?.physicalId
      : trigger.sourceArn
        ? queueUrlFromArn(trigger.sourceArn)
        : undefined;

/** AWS keeps stream records 24 hours by default (DynamoDB streams always). A longer Kinesis retention is not read. */
const STREAM_RETENTION_SECONDS = 24 * 3600;

/**
 * How long the triggers' sources can hold their messages from now, in hours: the shortest over all triggers of the
 * retention period minus the age of the oldest waiting message, minus a safety margin. A stop ends by itself before
 * that, because the retention clock keeps running while a trigger is disabled.
 */
export const retentionHeadroomHours = async ({
  subject,
  physicalIds,
  clients,
  now
}: {
  subject: Extract<SpendSubject, { meter: 'lambda' }>;
  physicalIds: PhysicalIds;
  clients: LeverClients;
  now: number;
}): Promise<{ hours: number; messagesWaiting: number | null }> => {
  let hours = MAX_STOP_HOURS;
  let messagesWaiting: number | null = null;
  const end = new Date(Math.floor(now / 60_000) * 60_000);
  const start = new Date(end.getTime() - 15 * 60_000);
  for (const trigger of subject.triggers) {
    let retentionSeconds = STREAM_RETENTION_SECONDS;
    let oldestAgeSeconds = 0;
    const queueUrl = triggerQueueUrl(trigger, physicalIds);
    if (queueUrl) {
      const { Attributes = {} } = await clients.sqs.send(
        new GetQueueAttributesCommand({
          QueueUrl: queueUrl,
          AttributeNames: [
            'MessageRetentionPeriod',
            'ApproximateNumberOfMessages',
            'ApproximateNumberOfMessagesDelayed'
          ]
        })
      );
      retentionSeconds = Number(Attributes.MessageRetentionPeriod ?? 345_600);
      messagesWaiting =
        (messagesWaiting ?? 0) +
        Number(Attributes.ApproximateNumberOfMessages ?? 0) +
        Number(Attributes.ApproximateNumberOfMessagesDelayed ?? 0);
      oldestAgeSeconds = await latestMaximum(clients, {
        Namespace: 'AWS/SQS',
        MetricName: 'ApproximateAgeOfOldestMessage',
        Dimensions: [{ Name: 'QueueName', Value: queueNameFromUrl(queueUrl) }],
        start,
        end
      });
    } else if (trigger.source !== 'sqs') {
      // Records of a stream: how far behind the function already is.
      oldestAgeSeconds =
        (await latestMaximum(clients, {
          Namespace: 'AWS/Lambda',
          MetricName: 'IteratorAge',
          Dimensions: [{ Name: 'FunctionName', Value: subject.functionName }],
          start,
          end
        })) / 1000;
    }
    hours = Math.min(hours, (retentionSeconds - oldestAgeSeconds) / 3600 - RETENTION_SAFETY_HOURS);
  }
  return { hours, messagesWaiting };
};

const latestMaximum = async (
  clients: LeverClients,
  {
    Namespace,
    MetricName,
    Dimensions,
    start,
    end
  }: { Namespace: string; MetricName: string; Dimensions: { Name: string; Value: string }[]; start: Date; end: Date }
) => {
  const { MetricDataResults = [] } = await clients.cloudWatch.send(
    new GetMetricDataCommand({
      StartTime: start,
      EndTime: end,
      MetricDataQueries: [
        { Id: 'm0', MetricStat: { Metric: { Namespace, MetricName, Dimensions }, Period: 60, Stat: 'Maximum' } }
      ]
    })
  );
  return Math.max(0, ...(MetricDataResults[0]?.Values ?? []));
};

/** How many messages wait in the triggers' queues now. `null` when no trigger is a queue. */
export const messagesWaiting = async ({
  subject,
  physicalIds,
  clients
}: {
  subject: Extract<SpendSubject, { meter: 'lambda' }>;
  physicalIds: PhysicalIds;
  clients: Pick<LeverClients, 'sqs'>;
}) => {
  let total: number | null = null;
  for (const trigger of subject.triggers) {
    const queueUrl = triggerQueueUrl(trigger, physicalIds);
    if (!queueUrl) continue;
    const { Attributes = {} } = await clients.sqs.send(
      new GetQueueAttributesCommand({
        QueueUrl: queueUrl,
        AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesDelayed']
      })
    );
    total =
      (total ?? 0) +
      Number(Attributes.ApproximateNumberOfMessages ?? 0) +
      Number(Attributes.ApproximateNumberOfMessagesDelayed ?? 0);
  }
  return total;
};
