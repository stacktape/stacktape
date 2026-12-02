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
  GetPolicyCommand,
  LambdaClient,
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
import type { FeatureState, StageStateRecord } from '../stage-runtime/stage-state';
import type { SleptService } from '../stagePower/contract';

/**
 * The three stop levers: what each reads before it acts, how it acts, and how it is undone exactly, item by item.
 *
 * The workflow uses these with its own role, and the CLI with the user's credentials when a deploy or a delete must
 * end a stop. Every change goes through `mutate` (the workflow's `writer.mutate`), one request each. Every restore
 * reads the live value first and writes a value back only where it is still the one the stop put there: a value that
 * someone or a deploy changed meanwhile is left as it is. A restore marks each item done separately, so a retry
 * finishes what the last attempt did not, also after a change whose outcome was unknown.
 */

type Sender = { send: (command: any, options?: any) => Promise<any> };
export type LeverClients = {
  lambda: Sender;
  autoScaling: Sender;
  ecs: Sender;
  sqs: Sender;
  cloudWatch: Sender;
  scheduler: Sender;
};

export const createLeverClients = (config: ConstructorParameters<typeof LambdaClient>[0]): LeverClients => ({
  lambda: new LambdaClient(config),
  autoScaling: new ApplicationAutoScalingClient(config as any),
  ecs: new ECSClient(config as any),
  sqs: new SQSClient(config as any),
  cloudWatch: new CloudWatchClient(config as any),
  scheduler: new SchedulerClient(config as any)
});

/** The physical IDs of the stack's resources by logical ID, from `ListStackResources`. */
export type PhysicalIds = Record<string, { physicalId: string; type: string; updatedAt?: number }>;

export class LeverRefusedError extends Error {}

/** A value is changing (a mapping that is still disabling, for example): try again a little later. */
export class LeverBusyError extends Error {}

const isNotFound = (error: unknown) => {
  const { name, $metadata } = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    name === 'ResourceNotFoundException' ||
    name === 'ServiceNotFoundException' ||
    name === 'ObjectNotFoundException' ||
    $metadata?.httpStatusCode === 404
  );
};

const TRANSITIONAL_MAPPING_STATES = ['Creating', 'Enabling', 'Disabling', 'Updating', 'Deleting'];

const ecsServiceDimension = 'ecs:service:DesiredCount';

/** `service/<cluster>/<service>|ecs:service:DesiredCount|ecs` → `service/<cluster>/<service>`. */
const scalableTargetResourceId = (physicalId: string) => physicalId.split('|')[0]!;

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
const change = async (sender: Sender, command: unknown, guard: ChangeGuard, description: string) => {
  const result = await guard.mutate(description, (signal) => sender.send(command, { abortSignal: signal }));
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
        for (const { UUID, EventSourceArn } of page.EventSourceMappings ?? []) {
          if (!mappingUuids.includes(UUID)) found.add(`another trigger (${EventSourceArn ?? UUID})`);
        }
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
  foreignFunctionName,
  sleeping
}: {
  plan: SpendPlan;
  subject: SpendSubject;
  clients: LeverClients;
  /** Test only: act on this function instead, to prove that the role is refused. */
  foreignFunctionName?: string;
  /** The services the stage's sleep holds: for one of them, the count its wake brings back is the one capped. */
  sleeping?: SleepingServices;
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
  if (lever === 'zero-concurrency') {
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
  }
  if (subject.meter !== 'fargate' || !subject.scaling) {
    throw new LeverRefusedError('It is not a container service that scales.');
  }
  const targetPhysicalId = targetOf(plan, subject.scaling.scalableTargetLogicalId);
  const serviceArn = targetOf(plan, subject.serviceLogicalId);
  const clusterArn = targetOf(plan, subject.clusterLogicalId);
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
  const service = services[0];
  const deployments = (service?.deployments ?? []) as { status?: string; rolloutState?: string }[];
  if (
    !service ||
    deployments.length > 1 ||
    deployments.some(({ rolloutState }) => rolloutState && rolloutState !== 'COMPLETED')
  ) {
    throw new LeverRefusedError('A deployment of the service is in progress.');
  }
  const liveMin = target.MinCapacity ?? subject.scaling.minInstances;
  const liveMax = target.MaxCapacity ?? subject.scaling.maxInstances;
  // Never below the live minimum (which the stop does not touch), never 0: the service keeps running.
  const cappedAt = Math.max(1, liveMin, Math.min(Math.round(plan.capTo ?? liveMin), subject.scaling.maxInstances));
  if (cappedAt >= liveMax) throw new LeverRefusedError('Its maximum number of tasks is already at its normal.');
  // A service the stage's sleep stopped runs no task now. What it runs once the stage wakes is the count sleep saved.
  const desiredCount = sleeping?.savedCount(serviceArn) ?? service.desiredCount ?? 0;
  return {
    lever,
    resourceId,
    maxCapacity: liveMax,
    desiredCount,
    serviceArn,
    clusterArn,
    cappedAt,
    restored: { maxCapacity: false, desiredCount: desiredCount <= cappedAt }
  };
};

type CappedService = Extract<SpendStopBefore, { lever: 'cap-tasks' }>;

const desiredCountOf = async (before: CappedService, clients: LeverClients, guard: ChangeGuard) => {
  const { services = [] } = await clients.ecs.send(
    new DescribeServicesCommand({ cluster: before.clusterArn, services: [before.serviceArn] }),
    { abortSignal: guard.signal?.() }
  );
  return services[0]?.desiredCount;
};

const minimumOf = async (before: CappedService, clients: LeverClients, guard: ChangeGuard) => {
  const { ScalableTargets = [] } = await clients.autoScaling.send(
    new DescribeScalableTargetsCommand({
      ServiceNamespace: 'ecs',
      ResourceIds: [before.resourceId],
      ScalableDimension: ecsServiceDimension
    }),
    { abortSignal: guard.signal?.() }
  );
  return ScalableTargets[0]?.MinCapacity;
};

/**
 * How long a count below the minimum is watched after registering. Registering moves it up to the minimum, but not
 * within the call: on AWS (December 2026) the count rose 0.5 to 0.75 seconds after the call returned, and a read right
 * after the call still showed the old count every time.
 */
const RAISE_WAIT_MS = 10_000;
const RAISE_POLL_MS = 250;

/**
 * Registers the service's scaling target with a new maximum. Registering moves a desired count below the minimum up to
 * it, so a service the stage's sleep stopped at 0 would start tasks while its databases and NAT instances sleep. A new
 * maximum never calls for more tasks: a count that went up goes back to what it was.
 */
const registerMaximum = async ({
  before,
  maxCapacity,
  clients,
  guard,
  description
}: {
  before: CappedService;
  maxCapacity: number;
  clients: LeverClients;
  guard: ChangeGuard;
  description: string;
}) => {
  const countBefore = await desiredCountOf(before, clients, guard);
  const minimum = await minimumOf(before, clients, guard);
  await change(
    clients.autoScaling,
    new RegisterScalableTargetCommand({
      ServiceNamespace: 'ecs',
      ResourceId: before.resourceId,
      ScalableDimension: ecsServiceDimension,
      MaxCapacity: maxCapacity
    }),
    guard,
    description
  );
  // Only a count below the minimum goes up, and it does so a moment after the call: watch for it.
  if (countBefore === undefined || minimum === undefined || countBefore >= minimum) return;
  const deadline = Date.now() + RAISE_WAIT_MS;
  let countAfter = await desiredCountOf(before, clients, guard);
  while (countAfter !== undefined && countAfter <= countBefore && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, RAISE_POLL_MS));
    countAfter = await desiredCountOf(before, clients, guard);
  }
  if (countAfter !== undefined && countAfter > countBefore) {
    await change(
      clients.ecs,
      new UpdateServiceCommand({ cluster: before.clusterArn, service: before.serviceArn, desiredCount: countBefore }),
      guard,
      `set the desired task count of ${before.resourceId} back to ${countBefore}`
    );
  }
};

/**
 * Makes the change. `before` must come from `readBefore` and be recorded first.
 *
 * `sleeping`: a container service the stage's sleep stopped keeps running no task; the cap goes into the count its
 * wake brings back.
 */
export const applyStop = async (
  before: SpendStopBefore,
  clients: LeverClients,
  guard: ChangeGuard,
  sleeping?: SleepingServices
) => {
  if (before.lever === 'disable-trigger') {
    for (const { uuid } of before.mappings) {
      await change(
        clients.lambda,
        new UpdateEventSourceMappingCommand({ UUID: uuid, Enabled: false }),
        guard,
        `disable the queue trigger ${uuid}`
      );
    }
    return;
  }
  if (before.lever === 'zero-concurrency') {
    await change(
      clients.lambda,
      new PutFunctionConcurrencyCommand({ FunctionName: before.functionName, ReservedConcurrentExecutions: 0 }),
      guard,
      `set the reserved concurrency of ${before.functionName} to 0`
    );
    return;
  }
  // Only the maximum: the minimum and the suspension flags stay as they are. Lowering the maximum makes Application
  // Auto Scaling lower the desired count to it.
  await registerMaximum({
    before,
    maxCapacity: before.cappedAt,
    clients,
    guard,
    description: `lower the maximum number of tasks of ${before.resourceId} to ${before.cappedAt}`
  });
  if (before.desiredCount <= before.cappedAt) return;
  const saved = sleeping?.savedCount(before.serviceArn);
  if (saved !== undefined) {
    // The stage sleeps: its wake starts the service with the count sleep saved, so the cap goes there.
    if (saved > before.cappedAt) await sleeping!.setSavedCount(before.serviceArn, before.cappedAt);
  } else {
    await change(
      clients.ecs,
      new UpdateServiceCommand({
        cluster: before.clusterArn,
        service: before.serviceArn,
        desiredCount: before.cappedAt
      }),
      guard,
      `set the desired task count of ${before.resourceId} to ${before.cappedAt}`
    );
  }
};

/**
 * Whether each item of the stop is still in effect: `changed` when a deploy, a person or the stop's end schedule wrote
 * another value, `missing` when the resource is gone or replaced.
 */
export const stopStatus = async (
  before: SpendStopBefore,
  clients: Pick<LeverClients, 'lambda' | 'autoScaling'>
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
    if (before.lever === 'zero-concurrency') {
      const { ReservedConcurrentExecutions } = await clients.lambda.send(
        new GetFunctionConcurrencyCommand({ FunctionName: before.functionName })
      );
      return [ReservedConcurrentExecutions === 0 ? 'in-effect' : 'changed'];
    }
    const { ScalableTargets = [] } = await clients.autoScaling.send(
      new DescribeScalableTargetsCommand({
        ServiceNamespace: 'ecs',
        ResourceIds: [before.resourceId],
        ScalableDimension: ecsServiceDimension
      })
    );
    if (!ScalableTargets[0]) return ['missing'];
    return [ScalableTargets[0].MaxCapacity === before.cappedAt ? 'in-effect' : 'changed'];
  } catch (error) {
    if (isNotFound(error)) return ['missing'];
    throw error;
  }
};

/**
 * The services a sleep stopped, as sleep recorded them (`before.services` of `stage-power`). A service listed there
 * is not back yet: the wake sets the task count saved there. Undoing a cap on such a service writes the count there
 * instead of starting tasks while the stage's databases and NAT instances sleep.
 */
export type SleepingServices = {
  /** The task count the wake brings back, or `undefined` when sleep holds no record of this service. */
  savedCount: (serviceArn: string) => number | undefined;
  /** Replaces that count. Under the stack's lease, which the caller holds. */
  setSavedCount: (serviceArn: string, desiredCount: number) => Promise<void>;
};

const sleptServicesOf = (state: FeatureState | undefined) =>
  (state?.before as { services?: SleptService[] } | undefined)?.services;

/** `SleepingServices` over the state record: `read` returns it as last read, `write` updates sleep's entry. */
export const sleepingServices = ({
  read,
  write
}: {
  read: () => Pick<StageStateRecord, 'features'> | undefined;
  write: (update: (state: FeatureState | undefined) => FeatureState | undefined) => Promise<unknown>;
}): SleepingServices => ({
  savedCount: (serviceArn) =>
    sleptServicesOf(read()?.features['stage-power'])?.find(({ service }) => service === serviceArn)?.desiredCount,
  setSavedCount: async (serviceArn, desiredCount) => {
    await write((state) => {
      const services = sleptServicesOf(state);
      if (!state || !services?.some(({ service }) => service === serviceArn)) return undefined;
      return {
        ...state,
        before: {
          ...state.before,
          services: services.map((entry) => (entry.service === serviceArn ? { ...entry, desiredCount } : entry))
        }
      };
    });
  }
});

/**
 * Restores exactly what `before` recorded, item by item, and only where the live value is still the one the stop put
 * there. Returns the updated record and whether every item is done (restored, or no longer the stop's to restore).
 * Throws `LeverBusyError` when an item is changing and must be tried again.
 *
 * `sleeping`: a container service the stage's sleep stopped gets its task count back through sleep's record, so the
 * undo starts no task while the stage sleeps.
 */
export const restoreStop = async (
  before: SpendStopBefore,
  clients: LeverClients,
  guard: ChangeGuard,
  sleeping?: SleepingServices
): Promise<{ before: SpendStopBefore; done: boolean }> => {
  const options = { abortSignal: guard.signal?.() };
  if (before.lever === 'disable-trigger') {
    const mappings = structuredClone(before.mappings);
    let busy = false;
    for (const mapping of mappings) {
      if (mapping.restored) continue;
      try {
        const live = await clients.lambda.send(new GetEventSourceMappingCommand({ UUID: mapping.uuid }), options);
        if (TRANSITIONAL_MAPPING_STATES.includes(live.State)) {
          busy = true;
          continue;
        }
        if (live.State === 'Disabled') {
          await change(
            clients.lambda,
            new UpdateEventSourceMappingCommand({ UUID: mapping.uuid, Enabled: true }),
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
  if (before.lever === 'zero-concurrency') {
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
            clients.lambda,
            new DeleteFunctionConcurrencyCommand({ FunctionName: before.functionName }),
            guard,
            `remove the reserved concurrency of ${before.functionName}`
          );
        if (before.reservedConcurrency === null) {
          await unreserve();
        } else {
          try {
            await change(
              clients.lambda,
              new PutFunctionConcurrencyCommand({
                FunctionName: before.functionName,
                ReservedConcurrentExecutions: before.reservedConcurrency
              }),
              guard,
              `restore the reserved concurrency of ${before.functionName}`
            );
          } catch (error) {
            // AWS keeps a minimum of unreserved concurrency in the account, so the old value can be refused for good.
            // The function is then left unreserved rather than at 0.
            if (!(error instanceof LeverCallRefusedError) || error.code === 'AccessDeniedException') throw error;
            await unreserve();
            fallback = `AWS refused to set the reserved concurrency of ${before.functionName} back to ${before.reservedConcurrency} (${error.code}), so it was removed: the function is unreserved now.`;
          }
        }
      }
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    return { before: { ...before, restored: true, ...(fallback ? { fallback } : {}) }, done: true };
  }
  const restored = { ...before.restored };
  const { ScalableTargets = [] } = await clients.autoScaling.send(
    new DescribeScalableTargetsCommand({
      ServiceNamespace: 'ecs',
      ResourceIds: [before.resourceId],
      ScalableDimension: ecsServiceDimension
    }),
    options
  );
  const target = ScalableTargets[0];
  if (!target) return { before: { ...before, restored: { maxCapacity: true, desiredCount: true } }, done: true };
  const desiredCountNow = () => desiredCountOf(before, clients, guard);
  const setDesiredCount = (desiredCount: number, description: string) =>
    change(
      clients.ecs,
      new UpdateServiceCommand({ cluster: before.clusterArn, service: before.serviceArn, desiredCount }),
      guard,
      description
    );
  try {
    if (!restored.maxCapacity) {
      // Only if the maximum is still the one the stop set: a newer choice of an operator or a deploy stays.
      if (target.MaxCapacity === before.cappedAt) {
        // A count that registering raised goes back; the step below decides what it should be.
        await registerMaximum({
          before,
          maxCapacity: before.maxCapacity,
          clients,
          guard,
          description: `restore the maximum number of tasks of ${before.resourceId} to ${before.maxCapacity}`
        });
      }
      restored.maxCapacity = true;
    }
    if (!restored.desiredCount) {
      const ceiling =
        target.MaxCapacity === before.cappedAt ? before.maxCapacity : (target.MaxCapacity ?? before.maxCapacity);
      const wanted = Math.min(before.desiredCount, ceiling);
      const saved = sleeping?.savedCount(before.serviceArn);
      if (saved !== undefined) {
        // The stage sleeps: its wake starts the tasks, with the count sleep saved. Only the count the stop left is
        // replaced, as below.
        if (saved === before.cappedAt) await sleeping!.setSavedCount(before.serviceArn, wanted);
        // Only if the desired count is still the one the stop left: the scaler or an operator may have set another.
      } else if ((await desiredCountNow()) === before.cappedAt) {
        await setDesiredCount(wanted, `restore the desired task count of ${before.resourceId}`);
      }
      restored.desiredCount = true;
    }
  } catch (error) {
    // What is done so far stays recorded, so a retry finishes only the rest.
    throw Object.assign(error as Error, { before: { ...before, restored } });
  }
  return { before: { ...before, restored }, done: restored.maxCapacity && restored.desiredCount };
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
      .map((timestamp: Date, index: number) => ({ at: new Date(timestamp).getTime(), value: result.Values?.[index] }))
      .filter(({ value }: { value?: number }) => typeof value === 'number');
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
      clients.scheduler,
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
      clients.scheduler,
      new DeleteScheduleCommand({ Name: name, GroupName: groupName }),
      guard,
      `delete the schedule ${name}`
    );
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
};
