import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import {
  DeleteFunctionConcurrencyCommand,
  GetEventSourceMappingCommand,
  GetFunctionConcurrencyCommand,
  GetPolicyCommand,
  LambdaClient,
  type LambdaClientConfig,
  ListEventSourceMappingsCommand,
  ListProvisionedConcurrencyConfigsCommand,
  PutFunctionConcurrencyCommand,
  UpdateEventSourceMappingCommand
} from '@aws-sdk/client-lambda';
import {
  CreateScheduleCommand,
  DeleteScheduleCommand,
  GetScheduleCommand,
  SchedulerClient
} from '@aws-sdk/client-scheduler';
import { GetQueueAttributesCommand, ListDeadLetterSourceQueuesCommand, SQSClient } from '@aws-sdk/client-sqs';
import {
  FUNCTION_ALIAS,
  MAX_STOP_HOURS,
  RETENTION_SAFETY_HOURS,
  RETENTION_SAFETY_SHARE,
  type SpendPlan,
  type SpendStopBefore,
  type SpendSubject
} from './contract';

/**
 * The two stop levers: what each reads before it acts, how it acts, and how it is undone exactly, item by item.
 *
 * The workflow uses these with its own role, and the CLI with the user's credentials when a deploy or a delete must
 * end a stop. Every change goes through `mutate` (the workflow's `writer.mutate`), one request each. Every restore
 * reads the live value first and writes a value back only where it is still the one the stop put there: a value that
 * someone or a deploy changed meanwhile is left as it is. A restore marks each item done separately, so a retry
 * finishes what the last attempt did not, also after a change whose outcome was unknown.
 */

/** The AWS SDK clients the levers send their commands with. Tests pass clients that answer locally. */
export type LeverClients = {
  lambda: Pick<LambdaClient, 'send'>;
  sqs: Pick<SQSClient, 'send'>;
  cloudWatch: Pick<CloudWatchClient, 'send'>;
  scheduler: Pick<SchedulerClient, 'send'>;
};

export const createLeverClients = (config: LambdaClientConfig): LeverClients => ({
  lambda: new LambdaClient(config),
  sqs: new SQSClient(config),
  cloudWatch: new CloudWatchClient(config),
  scheduler: new SchedulerClient(config)
});

/** The physical IDs of the stack's resources by logical ID, from `ListStackResources`. */
export type PhysicalIds = Record<string, { physicalId: string; type: string; updatedAt?: number }>;

export class LeverRefusedError extends Error {}

/** A value is changing (a mapping that is still disabling, for example): try again a little later. */
export class LeverBusyError extends Error {}

const isNotFound = (error: unknown) => {
  const { name, $metadata } = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return name === 'ResourceNotFoundException' || $metadata?.httpStatusCode === 404;
};

const TRANSITIONAL_MAPPING_STATES = ['Creating', 'Enabling', 'Disabling', 'Updating', 'Deleting'];

/** What became of a call that changes a resource: the foundation's `MutationResult` (`runtime-writer.ts`). */
export type ChangeResult<T> =
  | { outcome: 'succeeded'; value: T }
  | { outcome: 'refused'; code: string; error: unknown }
  | { outcome: 'unknown'; error: unknown };

/** Makes one call that changes a resource and says what became of it. A workflow passes `writer.mutate`. */
export type Mutate = <T>(description: string, call: (signal: AbortSignal) => Promise<T>) => Promise<ChangeResult<T>>;

/**
 * How the levers change and read. Every change goes through `mutate`; `signal` bounds the reads (the CLI passes its
 * reconcile's signal).
 */
export type ChangeGuard = { mutate: Mutate; signal?: () => AbortSignal | undefined };

/**
 * A change got no clear answer: AWS may still apply it. Whoever catches this records nothing more and reads nothing to
 * decide; the next writer reads the real resource before it finishes or undoes anything.
 */
export class LeverOutcomeUnknownError extends Error {
  constructor(readonly description: string) {
    super(`AWS did not answer clearly whether it applied this change: ${description}.`);
  }
}

/** AWS answered a change with a refusal. `name` is AWS's error code, so callers test it like an AWS error. */
export class LeverCallRefusedError extends Error {
  constructor(
    readonly code: string,
    readonly description: string
  ) {
    super(`AWS refused to ${description} (${code}).`);
    this.name = code;
  }
}

/**
 * For the CLI, which has no runtime writer: makes the call once and sorts its outcome the way `writer.mutate` does. Give
 * its clients `maxAttempts: 1`.
 */
export const directMutate =
  (signal?: AbortSignal): Mutate =>
  async (_description, call) => {
    try {
      return { outcome: 'succeeded', value: await call(signal ?? new AbortController().signal) };
    } catch (error) {
      const { name, $metadata } = (error ?? {}) as {
        name?: unknown;
        $metadata?: { httpStatusCode?: unknown; attempts?: unknown };
      };
      const status = $metadata?.httpStatusCode;
      const refused =
        typeof status === 'number' &&
        status >= 400 &&
        status <= 499 &&
        status !== 408 &&
        (typeof $metadata?.attempts !== 'number' || $metadata.attempts <= 1) &&
        typeof name === 'string' &&
        !/timeout/iu.test(name);
      return refused ? { outcome: 'refused', code: name as string, error } : { outcome: 'unknown', error };
    }
  };

/** Sends a command that changes a resource through `mutate`. Throws on a refusal or an unknown outcome. */
const change = async <T>(send: (abortSignal: AbortSignal) => Promise<T>, guard: ChangeGuard, description: string) => {
  const result = await guard.mutate(description, send);
  if (result.outcome === 'unknown') throw new LeverOutcomeUnknownError(description);
  if (result.outcome === 'refused') throw new LeverCallRefusedError(result.code, description);
  return result.value;
};

const targetOf = (plan: SpendPlan, logicalId: string) =>
  plan.targets.find((target) => target.logicalId === logicalId)?.physicalId;

/**
 * What else invokes a function, as AWS sees it right now: event source mappings other than the ones named, and every
 * statement of its resource policy (an HTTP route, a function URL, a schedule, a topic or a bucket notification each add
 * one). The deploy already keeps lever 1 to functions whose config shows nothing else; this catches what the config
 * does not show. Empty means nothing else was found. Changes nothing.
 */
export const otherWaysIn = async ({
  functionName,
  mappingUuids,
  clients
}: {
  functionName: string;
  mappingUuids: string[];
  clients: LeverClients;
}): Promise<string[]> => {
  const found = new Set<string>();
  for (const name of [functionName, `${functionName}:${FUNCTION_ALIAS}`]) {
    let Marker: string | undefined;
    try {
      do {
        const page = await clients.lambda.send(new ListEventSourceMappingsCommand({ FunctionName: name, Marker }));
        const otherMappings = (page.EventSourceMappings ?? []).filter(
          ({ UUID }) => UUID === undefined || !mappingUuids.includes(UUID)
        );
        for (const { UUID, EventSourceArn } of otherMappings) found.add(`another trigger (${EventSourceArn ?? UUID})`);
        Marker = page.NextMarker;
      } while (Marker);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    try {
      const { Policy } = await clients.lambda.send(
        new GetPolicyCommand(
          name === functionName ? { FunctionName: name } : { FunctionName: functionName, Qualifier: FUNCTION_ALIAS }
        )
      );
      const statements = ((JSON.parse(Policy ?? '{}') as { Statement?: unknown[] }).Statement ?? []) as {
        Principal?: unknown;
      }[];
      for (const { Principal } of statements) {
        const principal =
          typeof Principal === 'string'
            ? Principal
            : Object.values((Principal ?? {}) as Record<string, unknown>)
                .flat()
                .join(', ');
        found.add(`a permission for ${principal || 'another caller'}`);
      }
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
  return [...found];
};

/**
 * Reads what a stop is about to change and returns it, so that undo can restore exactly that. Changes nothing. Acts
 * only on the targets the plan names. Throws `LeverRefusedError` when the lever must not be used on what it found.
 */
export const readBefore = async ({
  plan,
  subject,
  clients,
  foreignFunctionName
}: {
  plan: SpendPlan;
  subject: SpendSubject;
  clients: LeverClients;
  /** Test only: act on this function instead, to prove that the role is refused. */
  foreignFunctionName?: string;
}): Promise<SpendStopBefore> => {
  const { lever } = plan;
  if (lever === 'disable-trigger') {
    if (subject.meter !== 'lambda' || subject.triggers.length !== 1) {
      throw new LeverRefusedError('It is not a function with exactly one queue trigger.');
    }
    const uuid = targetOf(plan, subject.triggers[0]!.mappingLogicalId);
    if (!uuid) throw new LeverRefusedError('Its queue trigger was not found.');
    const mapping = await clients.lambda.send(new GetEventSourceMappingCommand({ UUID: uuid }));
    if (mapping.State !== 'Enabled') throw new LeverRefusedError(`Its queue trigger is ${mapping.State}, not enabled.`);
    return {
      lever,
      mappings: [{ uuid, logicalId: subject.triggers[0]!.mappingLogicalId, state: 'Enabled', restored: false }]
    };
  }
  if (subject.meter !== 'lambda') throw new LeverRefusedError('It is not a function.');
  const functionName = foreignFunctionName ?? targetOf(plan, subject.functionLogicalId);
  if (!functionName) throw new LeverRefusedError('The function was not found.');
  const { ProvisionedConcurrencyConfigs = [] } = await clients.lambda.send(
    new ListProvisionedConcurrencyConfigsCommand({ FunctionName: functionName })
  );
  if (subject.provisionedConcurrency || ProvisionedConcurrencyConfigs.length) {
    throw new LeverRefusedError('It has provisioned concurrency, so its concurrency is never set to 0.');
  }
  const { ReservedConcurrentExecutions } = await clients.lambda.send(
    new GetFunctionConcurrencyCommand({ FunctionName: functionName })
  );
  if (ReservedConcurrentExecutions === 0) throw new LeverRefusedError('Its reserved concurrency is already 0.');
  return { lever, functionName, reservedConcurrency: ReservedConcurrentExecutions ?? null, restored: false };
};

/** Makes the change. `before` must come from `readBefore` and be recorded first. */
export const applyStop = async (before: SpendStopBefore, clients: LeverClients, guard: ChangeGuard) => {
  if (before.lever === 'disable-trigger') {
    for (const { uuid } of before.mappings) {
      await change(
        (abortSignal) =>
          clients.lambda.send(new UpdateEventSourceMappingCommand({ UUID: uuid, Enabled: false }), { abortSignal }),
        guard,
        `disable the queue trigger ${uuid}`
      );
    }
    return;
  }
  await change(
    (abortSignal) =>
      clients.lambda.send(
        new PutFunctionConcurrencyCommand({ FunctionName: before.functionName, ReservedConcurrentExecutions: 0 }),
        { abortSignal }
      ),
    guard,
    `set the reserved concurrency of ${before.functionName} to 0`
  );
};

/**
 * Whether each item of the stop is still in effect: `changed` when a deploy, a person or the stop's end schedule wrote
 * another value, `missing` when the resource is gone or replaced.
 */
export const stopStatus = async (
  before: SpendStopBefore,
  clients: Pick<LeverClients, 'lambda'>
): Promise<('in-effect' | 'changed' | 'missing')[]> => {
  if (before.lever === 'disable-trigger') {
    return Promise.all(
      before.mappings.map(async ({ uuid, restored }) => {
        if (restored) return 'changed' as const;
        try {
          const mapping = await clients.lambda.send(new GetEventSourceMappingCommand({ UUID: uuid }));
          return mapping.State === 'Enabled' || mapping.State === 'Enabling'
            ? ('changed' as const)
            : ('in-effect' as const);
        } catch (error) {
          if (isNotFound(error)) return 'missing' as const;
          throw error;
        }
      })
    );
  }
  try {
    const { ReservedConcurrentExecutions } = await clients.lambda.send(
      new GetFunctionConcurrencyCommand({ FunctionName: before.functionName })
    );
    return [ReservedConcurrentExecutions === 0 ? 'in-effect' : 'changed'];
  } catch (error) {
    if (isNotFound(error)) return ['missing'];
    throw error;
  }
};

/**
 * Sets a function's reserved concurrency back. AWS keeps a minimum of unreserved concurrency in the account, so the old
 * value can be refused for good: the function is then left unreserved rather than at 0, and the returned note says so.
 */
const restoreReservedConcurrency = async ({
  clients,
  guard,
  functionName,
  reservedConcurrency,
  unreserve
}: {
  clients: LeverClients;
  guard: ChangeGuard;
  functionName: string;
  reservedConcurrency: number;
  unreserve: () => Promise<unknown>;
}) => {
  const restore = new PutFunctionConcurrencyCommand({
    FunctionName: functionName,
    ReservedConcurrentExecutions: reservedConcurrency
  });
  try {
    await change(
      (abortSignal) => clients.lambda.send(restore, { abortSignal }),
      guard,
      `restore the reserved concurrency of ${functionName}`
    );
    return undefined;
  } catch (error) {
    if (!(error instanceof LeverCallRefusedError) || error.code === 'AccessDeniedException') throw error;
    await unreserve();
    return `AWS refused to set the reserved concurrency of ${functionName} back to ${reservedConcurrency} (${error.code}), so it was removed: the function is unreserved now.`;
  }
};

/**
 * Restores exactly what `before` recorded, item by item, and only where the live value is still the one the stop put
 * there. Returns the updated record and whether every item is done (restored, or no longer the stop's to restore).
 * Throws `LeverBusyError` when an item is changing and must be tried again.
 */
export const restoreStop = async (
  before: SpendStopBefore,
  clients: LeverClients,
  guard: ChangeGuard
): Promise<{ before: SpendStopBefore; done: boolean }> => {
  const options = { abortSignal: guard.signal?.() };
  if (before.lever === 'disable-trigger') {
    const mappings = structuredClone(before.mappings);
    let busy = false;
    for (const mapping of mappings) {
      if (mapping.restored) continue;
      try {
        const live = await clients.lambda.send(new GetEventSourceMappingCommand({ UUID: mapping.uuid }), options);
        if (live.State !== undefined && TRANSITIONAL_MAPPING_STATES.includes(live.State)) {
          busy = true;
          continue;
        }
        if (live.State === 'Disabled') {
          await change(
            (abortSignal) =>
              clients.lambda.send(new UpdateEventSourceMappingCommand({ UUID: mapping.uuid, Enabled: true }), {
                abortSignal
              }),
            guard,
            `enable the queue trigger ${mapping.uuid} again`
          );
        }
        mapping.restored = true;
      } catch (error) {
        // A mapping that a deploy replaced or removed ended the stop by itself.
        if (!isNotFound(error)) throw error;
        mapping.restored = true;
      }
    }
    const next = { ...before, mappings };
    if (busy) throw Object.assign(new LeverBusyError('A queue trigger is still changing its state.'), { before: next });
    return { before: next, done: mappings.every(({ restored }) => restored) };
  }
  if (before.restored) return { before, done: true };
  let fallback: string | undefined;
  try {
    const { ReservedConcurrentExecutions } = await clients.lambda.send(
      new GetFunctionConcurrencyCommand({ FunctionName: before.functionName }),
      options
    );
    if (ReservedConcurrentExecutions === 0) {
      const unreserve = () =>
        change(
          (abortSignal) =>
            clients.lambda.send(new DeleteFunctionConcurrencyCommand({ FunctionName: before.functionName }), {
              abortSignal
            }),
          guard,
          `remove the reserved concurrency of ${before.functionName}`
        );
      if (before.reservedConcurrency === null) {
        await unreserve();
      } else {
        fallback = await restoreReservedConcurrency({
          clients,
          guard,
          functionName: before.functionName,
          reservedConcurrency: before.reservedConcurrency,
          unreserve
        });
      }
    }
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  return { before: { ...before, restored: true, ...(fallback ? { fallback } : {}) }, done: true };
};

/** The URL of a queue from its ARN: `arn:aws:sqs:<region>:<account>:<name>`. */
export const queueUrlFromArn = (arn: string) => {
  const [, partition, , region, account, name] = arn.split(':');
  const domain = partition === 'aws-cn' ? 'amazonaws.com.cn' : 'amazonaws.com';
  return `https://sqs.${region}.${domain}/${account}/${name}`;
};

const queueNameFromUrl = (url: string) => url.slice(url.lastIndexOf('/') + 1);

/** The URL of a function's only queue trigger, when the queue belongs to this stack. */
export const ownQueueUrl = (subject: SpendSubject, physicalIds: PhysicalIds) => {
  if (subject.meter !== 'lambda' || subject.triggers.length !== 1) return undefined;
  const [trigger] = subject.triggers;
  return trigger!.source === 'sqs' && trigger!.sourceLogicalId
    ? physicalIds[trigger!.sourceLogicalId]?.physicalId
    : undefined;
};

/** Age data older than this does not count: without fresh evidence, the trigger is not disabled. */
const FRESH_AGE_MS = 5 * 60_000;
/** How far before the event the oldest message's age is read. */
const BEFORE_EVENT_MS = 60 * 60_000;

/**
 * How long the stop may last, in hours, so that it ends well before the oldest waiting message would expire: the
 * queue's retention minus the oldest message's age, minus a margin of `RETENTION_SAFETY_HOURS` or a quarter of the
 * retention, whichever is larger.
 *
 * `ApproximateAgeOfOldestMessage` alone is not the age of the oldest message: SQS leaves out a message received three
 * times or more, which is what a runaway of failures and timeouts produces. So the oldest message is taken to be at
 * least as old as the metric says now, and at least as old as the time since the event started plus the largest age
 * the metric showed in the hour before it. With messages waiting, the metric must have a data point from the last five
 * minutes, or the stop is refused.
 *
 * A queue that is another queue's dead-letter queue is not paused: its messages expire by the time they were first sent
 * to the other queue, which nothing here can read.
 */
export const retentionHeadroomHours = async ({
  queueUrl,
  clients,
  now,
  eventSince,
  maxStopHours = MAX_STOP_HOURS
}: {
  queueUrl: string;
  clients: Pick<LeverClients, 'sqs' | 'cloudWatch'>;
  now: number;
  /** When the spending this stop is for started (`SpendEvent.since`). */
  eventSince: number;
  maxStopHours?: number;
}): Promise<{ hours: number; messagesWaiting: number; oldestAgeSeconds: number }> => {
  const { Attributes = {} } = await clients.sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: queueUrl,
      AttributeNames: [
        'MessageRetentionPeriod',
        'ApproximateNumberOfMessages',
        'ApproximateNumberOfMessagesDelayed',
        'ApproximateNumberOfMessagesNotVisible'
      ]
    })
  );
  const retentionSeconds = Number(Attributes.MessageRetentionPeriod);
  if (!Number.isFinite(retentionSeconds) || retentionSeconds <= 0) {
    throw new LeverRefusedError("The queue's retention period could not be read.");
  }
  const { queueUrls = [] } = await clients.sqs.send(
    new ListDeadLetterSourceQueuesCommand({ QueueUrl: queueUrl, MaxResults: 1 })
  );
  if (queueUrls.length) {
    throw new LeverRefusedError(
      'Its queue is the dead-letter queue of another queue. Its messages expire counted from when they were first sent to the other queue, which spend protection cannot read, so it is not paused.'
    );
  }
  const messagesWaiting =
    Number(Attributes.ApproximateNumberOfMessages ?? 0) +
    Number(Attributes.ApproximateNumberOfMessagesDelayed ?? 0) +
    Number(Attributes.ApproximateNumberOfMessagesNotVisible ?? 0);
  let oldestAgeSeconds = 0;
  if (messagesWaiting > 0) {
    const end = Math.floor(now / 60_000) * 60_000 + 60_000;
    const start = Math.min(eventSince - BEFORE_EVENT_MS, end - 15 * 60_000);
    const { MetricDataResults = [] } = await clients.cloudWatch.send(
      new GetMetricDataCommand({
        StartTime: new Date(start),
        EndTime: new Date(end),
        MetricDataQueries: [
          {
            Id: 'age',
            MetricStat: {
              Metric: {
                Namespace: 'AWS/SQS',
                MetricName: 'ApproximateAgeOfOldestMessage',
                Dimensions: [{ Name: 'QueueName', Value: queueNameFromUrl(queueUrl) }]
              },
              Period: 60,
              Stat: 'Maximum'
            }
          }
        ]
      })
    );
    const result = MetricDataResults[0];
    const points: { at: number; value: number }[] = (result?.Timestamps ?? [])
      .map((timestamp, index) => ({ at: new Date(timestamp).getTime(), value: result?.Values?.[index] }))
      .filter((point): point is { at: number; value: number } => typeof point.value === 'number');
    const latest = points.reduce<{ at: number; value: number } | undefined>(
      (newest, point) => (!newest || point.at > newest.at ? point : newest),
      undefined
    );
    if (!latest || now - latest.at > FRESH_AGE_MS) {
      throw new LeverRefusedError(
        'Messages wait in its queue, and CloudWatch has no recent age of the oldest one, so it is not known how long they can wait.'
      );
    }
    const ageNow = Math.max(0, ...points.filter(({ at }) => at >= end - 15 * 60_000).map(({ value }) => value));
    const ageBeforeEvent = Math.max(0, ...points.filter(({ at }) => at <= eventSince).map(({ value }) => value));
    // A message hidden from the metric since the event started is at least as old as the event plus its age then.
    oldestAgeSeconds = Math.max(ageNow, Math.max(0, now - eventSince) / 1000 + ageBeforeEvent);
  }
  const marginSeconds = Math.max(RETENTION_SAFETY_HOURS * 3600, RETENTION_SAFETY_SHARE * retentionSeconds);
  return {
    hours: Math.min(maxStopHours, (retentionSeconds - oldestAgeSeconds - marginSeconds) / 3600),
    messagesWaiting,
    oldestAgeSeconds
  };
};

/** How many messages wait in a queue now. */
export const messagesWaiting = async ({
  queueUrl,
  clients
}: {
  queueUrl: string;
  clients: Pick<LeverClients, 'sqs'>;
}) => {
  const { Attributes = {} } = await clients.sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: queueUrl,
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesDelayed']
    })
  );
  return (
    Number(Attributes.ApproximateNumberOfMessages ?? 0) + Number(Attributes.ApproximateNumberOfMessagesDelayed ?? 0)
  );
};

/**
 * Creates the one-time EventBridge Scheduler entry that enables the mapping again at the stop's end. It fires in the
 * customer's account by itself: a killed deploy, a held lease or a broken stage check cannot keep the trigger disabled
 * until messages expire. It deletes itself after it ran.
 */
export const createExpirySchedule = async ({
  clients,
  groupName,
  name,
  at,
  mappingUuid,
  roleArn,
  guard
}: {
  clients: Pick<LeverClients, 'scheduler'>;
  groupName: string;
  name: string;
  at: number;
  mappingUuid: string;
  roleArn: string;
  guard: ChangeGuard;
}) => {
  const partition = roleArn.split(':')[1] ?? 'aws';
  const create = () =>
    change(
      (abortSignal) =>
        clients.scheduler.send(
          new CreateScheduleCommand({
            Name: name,
            GroupName: groupName,
            ScheduleExpression: `at(${new Date(at).toISOString().slice(0, 19)})`,
            ScheduleExpressionTimezone: 'UTC',
            FlexibleTimeWindow: { Mode: 'OFF' },
            ActionAfterCompletion: 'DELETE',
            Description: 'Spend protection: enables a queue trigger again at the end of its stop.',
            Target: {
              Arn: `arn:${partition}:scheduler:::aws-sdk:lambda:updateEventSourceMapping`,
              RoleArn: roleArn,
              // The universal target takes the API's fields under the SDK's member names: `Uuid`, not `UUID`. With
              // `UUID`, CreateSchedule answers "Request payload is missing the following field(s): Uuid" (seen on AWS).
              Input: JSON.stringify({ Uuid: mappingUuid, Enabled: true }),
              RetryPolicy: { MaximumEventAgeInSeconds: 86_400, MaximumRetryAttempts: 185 }
            }
          }),
          { abortSignal }
        ),
      guard,
      `create the schedule ${name} that ends the stop`
    );
  try {
    await create();
  } catch (error) {
    // One left behind by a stop of this resource whose end was not recorded: one stop per resource at a time.
    if ((error as { name?: string }).name !== 'ConflictException') throw error;
    await deleteExpirySchedule({ clients, groupName, name, guard });
    await create();
  }
};

/** The trigger a stop's end schedule turns back on, or `undefined` when there is no such schedule. Changes nothing. */
export const scheduledMapping = async ({
  clients,
  groupName,
  name
}: {
  clients: Pick<LeverClients, 'scheduler'>;
  groupName: string;
  name: string;
}): Promise<string | undefined> => {
  try {
    const { Target } = await clients.scheduler.send(new GetScheduleCommand({ Name: name, GroupName: groupName }));
    const uuid = (JSON.parse(Target?.Input ?? '{}') as { Uuid?: unknown }).Uuid;
    return typeof uuid === 'string' ? uuid : undefined;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
};

/** Deletes the end schedule of a stop. One that already ran deleted itself. */
export const deleteExpirySchedule = async ({
  clients,
  groupName,
  name,
  guard
}: {
  clients: Pick<LeverClients, 'scheduler'>;
  groupName: string;
  name: string;
  guard: ChangeGuard;
}) => {
  try {
    await change(
      (abortSignal) =>
        clients.scheduler.send(new DeleteScheduleCommand({ Name: name, GroupName: groupName }), { abortSignal }),
      guard,
      `delete the schedule ${name}`
    );
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
};
