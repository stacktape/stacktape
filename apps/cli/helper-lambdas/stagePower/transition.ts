import { type MutationResult, isBackOffError } from '../stage-runtime/runtime-writer';
import {
  type FeatureState,
  type StageOperation,
  withOperationFailed,
  withOperationFinished,
  withOperationStarted
} from '../stage-runtime/stage-state';
import { type PowerAws, type ScalingSuspension, clusterOfServiceArn, scalingResourceId } from './aws';
import {
  type PowerBefore,
  type PowerData,
  type PowerPhase,
  type SleptGroup,
  type SleptService,
  type StagePowerSettings,
  type StillBilling,
  POWER_METRICS
} from './contract';
import { asleepHoursLast7Days, decidePower, powerDataOf, withSleepInterval } from './decide';

/**
 * Putting a stage to sleep and waking it, as steps that can stop anywhere and be continued by anyone.
 *
 * `advanceSleep` and `advanceWake` each make as much progress as AWS allows right now and say whether more is left.
 * The caller repeats them: the workflow in separate steps with a wait in between, the CLI in a loop before a deploy.
 * Nothing is remembered between calls except the state record:
 *
 * - `before` lists every resource the sleep changed, with what was there. An entry is written before its resource is
 *   touched and removed once a wake has put the resource back and seen it healthy.
 * - A call always reads the real state of a resource first and acts on that, never on what an earlier call meant to do.
 * - A value is put back only where the live value is still the one the sleep put there. A service that someone scaled
 *   by hand in the meantime keeps its count.
 *
 * So a run that is killed half-way leaves a state from which the next call, by any run or by the CLI, continues.
 *
 * A call that changes a resource can end without a clear answer: a timeout, a lost connection, an error of AWS's own.
 * AWS may still apply it. The round then stops at once with `OutcomeUnknownError` and records nothing more. Whoever
 * continues, after the caller's lease has ended, reads the resource first, as every call here does.
 */

/**
 * Reads and writes this feature's state, and makes the changes. In the workflow this is the run-time writer, whose
 * `mutate` checks the lease right before each change and tells what became of the call.
 */
export type PowerStateAccess = {
  /** The state as this caller last read it. */
  state: () => FeatureState | undefined;
  /** One request that changes a resource. `description` says what it changes, in plain words. */
  mutate: <T>(description: string, call: (signal: AbortSignal) => Promise<T>) => Promise<MutationResult<T>>;
  update: (update: (state: FeatureState | undefined) => FeatureState) => Promise<FeatureState>;
};

/** A change got no clear answer. The caller stops: it reads nothing to decide and records nothing. */
export class OutcomeUnknownError extends Error {
  constructor(what: string) {
    super(`Nobody knows whether AWS applied the request to ${what}.`);
  }
}

/**
 * `mutate` for a caller without a run-time writer: the CLI, which holds the stack's lease for its whole command. It
 * tells the outcomes apart as the writer does: an answer of the 4xx kind is a refusal, everything else leaves open
 * whether AWS applied the call.
 */
export const mutateDirectly =
  (signal: AbortSignal): PowerStateAccess['mutate'] =>
  async (_description, call) => {
    try {
      return { outcome: 'succeeded', value: await call(signal) };
    } catch (error) {
      const { name, $metadata } = (error ?? {}) as { name?: string; $metadata?: { httpStatusCode?: number } };
      const status = $metadata?.httpStatusCode;
      return status !== undefined && status >= 400 && status <= 499 && status !== 408
        ? { outcome: 'refused', code: name || `HTTP ${status}`, error }
        : { outcome: 'unknown', error };
    }
  };

export type TransitionContext = {
  aws: PowerAws;
  settings: StagePowerSettings;
  positivelyNonProduction: boolean;
  access: PowerStateAccess;
  /** The operation this caller carries. A different one in the state record is taken over. */
  operation: StageOperation;
  /** The request this call serves. When the state record names another one, the call stops without changing anything. */
  requestId?: string;
  now: () => number;
};

export type TransitionOutcome =
  | { status: 'done'; phase: PowerPhase }
  | { status: 'waiting'; waitSeconds: number; waitingFor: string }
  /** A newer request replaced the one this call serves. */
  | { status: 'superseded' }
  | { status: 'failed'; message: string };

const ALL_SUSPENDED: ScalingSuspension = { dynamicScalingIn: true, dynamicScalingOut: true, scheduledScaling: true };
const allSuspended = ({ dynamicScalingIn, dynamicScalingOut, scheduledScaling }: ScalingSuspension) =>
  dynamicScalingIn && dynamicScalingOut && scheduledScaling;

const WAIT_SECONDS = 20;
const EMPTY_BEFORE: PowerBefore = { services: [], clusters: [], instances: [], groups: [] };
export const beforeOf = (state: FeatureState | undefined): PowerBefore => ({
  ...EMPTY_BEFORE,
  ...(state?.before as Partial<PowerBefore> | undefined)
});
export const isEmptyBefore = ({ services, clusters, instances, groups }: PowerBefore) =>
  !services.length && !clusters.length && !instances.length && !groups.length;

const iso = (ms: number) => new Date(ms).toISOString();
const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name ?? 'Error';

/** Database states in which the database does not run. */
const DATABASE_DOWN = ['stopped', 'stopping', 'starting'];

/** Refusals that pass by themselves: AWS had too many requests. The next round tries again. */
const isThrottle = (code: string) => /Throttl|TooManyRequests|RequestLimitExceeded/.test(code);
const isAccessDenied = (code: string) => /AccessDenied|UnauthorizedOperation|NotAuthorized/.test(code);

/** What one round found: resources that are not there yet, and changes AWS refused. */
type Round = { pending: string[]; refused: string[] };

/**
 * Makes one change. A refusal is collected, so one resource that cannot change does not keep the others from
 * changing. A call without a clear answer ends the round.
 */
const change = async (
  access: PowerStateAccess,
  round: Round,
  { resourceName, what }: { resourceName: string; what: string },
  call: (signal: AbortSignal) => Promise<unknown>
): Promise<'applied' | 'throttled' | 'refused'> => {
  const result = await access.mutate(what, call);
  if (result.outcome === 'unknown') throw new OutcomeUnknownError(what);
  if (result.outcome === 'succeeded' || isThrottle(result.code)) {
    // Either way the resource is not there yet: the next round looks again, and asks again after a throttle.
    round.pending.push(resourceName);
    return result.outcome === 'succeeded' ? 'applied' : 'throttled';
  }
  // Plain words for a person. The error's own message can quote a request, so only its name is kept.
  round.refused.push(`AWS refused to ${what} (${result.code}).`);
  return 'refused';
};

/**
 * An operation that another run recorded and did not finish is continued by this caller: what it saved in `before`
 * stays, its marker goes. (`withOperationStarted` refuses to record a second operation over one in flight.) Nothing
 * finished here, so the record's `finishedAt` stays as it is: the stage check takes that time as proof that a
 * transition works again.
 */
const takenOver = (state: FeatureState | undefined, operationId: string): FeatureState | undefined => {
  if (!state?.operation || state.operation.id === operationId) return state;
  // The mark of a call without a clear answer goes with the operation it belongs to. This caller got the lease only
  // after that run's lease had ended, and reads every resource before it changes one.
  const { operation: _operation, unknownOutcome: _unknownOutcome, ...rest } = state;
  return rest;
};

const superseded = (state: FeatureState | undefined, requestId: string | undefined) =>
  requestId !== undefined && powerDataOf(state).request?.id !== requestId;

const withData = (state: FeatureState | undefined, data: Partial<PowerData>): FeatureState => ({
  ...(state ?? { phase: 'awake' }),
  data: { ...powerDataOf(state), ...data }
});

const withBefore = (state: FeatureState | undefined, before: PowerBefore): FeatureState => {
  const { before: _before, ...others } = state ?? { phase: 'awake' };
  return { ...others, ...(isEmptyBefore(before) ? {} : { before: before as unknown as Record<string, unknown> }) };
};

/** Removes one entry of `before`: its resource is back, or no longer there. */
const withoutEntry = (state: FeatureState | undefined, kind: keyof PowerBefore, resourceName: string) => {
  const before = beforeOf(state);
  return withBefore(state, {
    ...before,
    [kind]: (before[kind] as { resourceName: string }[]).filter((entry) => entry.resourceName !== resourceName)
  });
};

/**
 * What the sleep is about to change, for every target that has no entry yet. Only reads. A target that still has an
 * entry was not put back by the last wake, so the saved values are still the ones to restore.
 */
const capture = async (
  { aws, settings }: Pick<TransitionContext, 'aws' | 'settings'>,
  existing: PowerBefore
): Promise<{ before: PowerBefore; notStopped: StillBilling[] }> => {
  const resources = new Map((await aws.listStackResources()).map((resource) => [resource.logicalId, resource]));
  const before: PowerBefore = structuredClone(existing);
  const notStopped: StillBilling[] = [];
  const has = (kind: keyof PowerBefore, resourceName: string) =>
    (before[kind] as { resourceName: string }[]).some((entry) => entry.resourceName === resourceName);
  const skip = (resourceName: string, reason: string) => notStopped.push({ resourceName, reason, monthlyUsd: null });

  for (const target of settings.targets) {
    const physicalId = resources.get(target.logicalId)?.physicalId;
    // Not in the stack: the config names it, but this stack was deployed without it.
    if (!physicalId) continue;
    if (target.kind === 'service') {
      if (has('services', target.resourceName)) continue;
      const cluster = clusterOfServiceArn(physicalId);
      const live = cluster ? await aws.describeService(cluster, physicalId) : undefined;
      if (!cluster || !live) continue;
      if (!live.stoppable) {
        skip(target.resourceName, 'It does not run on Fargate with rolling updates, so it keeps running.');
        continue;
      }
      const resourceId = scalingResourceId(cluster, physicalId);
      const suspended = await aws.describeScaling(resourceId);
      before.services.push({
        resourceName: target.resourceName,
        cluster,
        service: physicalId,
        desiredCount: live.desiredCount,
        ...(suspended && { scaling: { resourceId, suspended } })
      });
    } else if (target.kind === 'cluster' || target.kind === 'instance') {
      const kind = target.kind === 'cluster' ? 'clusters' : 'instances';
      if (has(kind, target.resourceName)) continue;
      const live =
        target.kind === 'cluster' ? await aws.describeCluster(physicalId) : await aws.describeInstance(physicalId);
      if (!live) continue;
      if (live.cannotStop) {
        skip(target.resourceName, `AWS cannot stop this database: ${live.cannotStop}. It keeps running.`);
        continue;
      }
      // A database that is already stopped was stopped by someone else. It is not this sleep's to start.
      if (DATABASE_DOWN.includes(live.status)) continue;
      if (target.kind === 'cluster') before.clusters.push({ resourceName: target.resourceName, clusterId: physicalId });
      else before.instances.push({ resourceName: target.resourceName, instanceId: physicalId });
    } else {
      if (has('groups', target.resourceName)) continue;
      const live = await aws.describeGroup(physicalId);
      if (!live || (live.minSize === 0 && live.desiredCapacity === 0)) continue;
      before.groups.push({
        resourceName: target.resourceName,
        groupName: physicalId,
        use: target.use,
        minSize: live.minSize,
        desiredCapacity: live.desiredCapacity
      });
    }
  }
  return { before, notStopped };
};

/**
 * What a sleep must have stopped, as far as the resources themselves show it: a service with no tasks, a stopped
 * database, an instance group of size 0. For the case that the state record was lost while the stage slept. The
 * numbers from before the sleep are gone, so a service comes back with one task and its scaling resumed, and an
 * instance group with one instance; the next deploy sets what the config says.
 */
export const beforeFromLiveState = async ({
  aws,
  settings
}: Pick<TransitionContext, 'aws' | 'settings'>): Promise<PowerBefore> => {
  const resources = new Map((await aws.listStackResources()).map((resource) => [resource.logicalId, resource]));
  const before: PowerBefore = structuredClone(EMPTY_BEFORE);
  for (const target of settings.targets) {
    const physicalId = resources.get(target.logicalId)?.physicalId;
    if (!physicalId) continue;
    const { resourceName } = target;
    if (target.kind === 'service') {
      const cluster = clusterOfServiceArn(physicalId);
      const live = cluster ? await aws.describeService(cluster, physicalId) : undefined;
      if (!cluster || !live?.stoppable || live.desiredCount !== 0) continue;
      const resourceId = scalingResourceId(cluster, physicalId);
      const suspended = await aws.describeScaling(resourceId);
      before.services.push({
        resourceName,
        cluster,
        service: physicalId,
        desiredCount: 1,
        ...(suspended &&
          allSuspended(suspended) && {
            scaling: {
              resourceId,
              suspended: { dynamicScalingIn: false, dynamicScalingOut: false, scheduledScaling: false }
            }
          })
      });
    } else if (target.kind === 'cluster') {
      if (DATABASE_DOWN.includes((await aws.describeCluster(physicalId))?.status ?? '')) {
        before.clusters.push({ resourceName, clusterId: physicalId });
      }
    } else if (target.kind === 'instance') {
      if (DATABASE_DOWN.includes((await aws.describeInstance(physicalId))?.status ?? '')) {
        before.instances.push({ resourceName, instanceId: physicalId });
      }
    } else {
      const live = await aws.describeGroup(physicalId);
      if (live && live.minSize === 0 && live.desiredCapacity === 0) {
        before.groups.push({ resourceName, groupName: physicalId, use: target.use, minSize: 1, desiredCapacity: 1 });
      }
    }
  }
  return before;
};

export const STOPPED_DATABASE_REASON = 'It is stopped. Its storage and backups keep billing.';
/** The last entry of every list: a sleeping stage is never free, also when nothing else is listed. */
export const EVERYTHING_ELSE: StillBilling = {
  resourceName: 'Everything else',
  reason:
    'Functions, schedules and queue triggers keep running. Storage, logs and everything billed by use bill as before.',
  monthlyUsd: null
};
export const STOPPED_NAT_REASON = 'Its instance is gone while the stage sleeps. Its public IP address keeps billing.';
const BUSY_DATABASE_REASON =
  'It was busy with a backup or maintenance, so it is still running. Stacktape stops it once AWS allows.';

/** What keeps billing in this sleep: what AWS does not stop, what a stop leaves behind, and what the config listed. */
const stillBillingFor = (settings: StagePowerSettings, before: PowerBefore, notStopped: StillBilling[]) => {
  const listed = new Set<string>();
  const result: StillBilling[] = [];
  const add = (entry: StillBilling) => {
    if (listed.has(entry.resourceName)) return;
    listed.add(entry.resourceName);
    result.push(entry);
  };
  notStopped.forEach(add);
  for (const { resourceName } of [...before.clusters, ...before.instances]) {
    add({ resourceName, reason: STOPPED_DATABASE_REASON, monthlyUsd: null });
  }
  for (const { resourceName, use } of before.groups) {
    if (use === 'nat') add({ resourceName, reason: STOPPED_NAT_REASON, monthlyUsd: null });
  }
  settings.stillBilling.forEach(add);
  add(EVERYTHING_ELSE);
  return result;
};

const nextChangeFor = ({ settings, positivelyNonProduction }: TransitionContext, data: PowerData, nowMs: number) =>
  decidePower({ awakeHours: settings.awakeHours, positivelyNonProduction, data, nowMs }).nextChangeAt;

const fail = async ({ access, now }: TransitionContext, phase: PowerPhase, message: string) => {
  await access.update((state) => withOperationFailed(state, { phase, message, at: iso(now()) }));
  return { status: 'failed', message } as const;
};

const waiting = async ({ access, now }: TransitionContext, waitingFor: string): Promise<TransitionOutcome> => {
  await access.update((state) => withData(state, { heartbeatAt: iso(now()) }));
  return { status: 'waiting', waitSeconds: WAIT_SECONDS, waitingFor };
};

/** Turns an error nobody planned for into a recorded failure. An error that means "stop, a deploy took over" passes. */
const guarded = async (
  context: TransitionContext,
  phase: PowerPhase,
  round: () => Promise<TransitionOutcome>
): Promise<TransitionOutcome> => {
  try {
    return await round();
  } catch (error) {
    // After a call without a clear answer nothing may be recorded, not even a failure.
    if (isBackOffError(error) || error instanceof OutcomeUnknownError) throw error;
    return fail(context, phase, `Stacktape could not read or change the stage's resources (${errorName(error)}).`);
  }
};

/**
 * One round of going to sleep: services first, and once their tasks are gone, databases and instance groups.
 * Ends as `asleep` when everything that can stop has stopped, or when the operation's time is up and only a database
 * that was busy is left; the stage check stops such a database later.
 */
export const advanceSleep = async (context: TransitionContext): Promise<TransitionOutcome> => {
  const { aws, settings, access, operation, requestId, now } = context;
  let state = access.state();
  if (superseded(state, requestId)) return { status: 'superseded' };

  return guarded(context, 'going-to-sleep', async () => {
    if (state?.operation?.id !== operation.id || state.phase !== 'going-to-sleep') {
      const { before: captured, notStopped } = await capture(context, beforeOf(state));
      const alreadyAsleep = state?.phase === 'asleep';
      // Recorded before anything is changed: from here on a wake knows what to put back.
      state = await access.update((current) =>
        withData(
          withBefore(
            withOperationStarted(takenOver(current, operation.id), { phase: 'going-to-sleep', operation }),
            captured
          ),
          {
            heartbeatAt: iso(now()),
            // A sleep that only stops a database again keeps its start time.
            ...(!alreadyAsleep && { since: iso(now()) }),
            stillBilling: stillBillingFor(settings, captured, notStopped)
          }
        )
      );
    }
    const before = beforeOf(state);
    const round: Round = { pending: [], refused: [] };

    for (const entry of before.services) {
      const { resourceName, cluster, service, scaling } = entry;
      const live = await aws.describeService(cluster, service);
      if (!live) continue;
      if (scaling) {
        const suspended = await aws.describeScaling(scaling.resourceId);
        // Before the count goes to 0, so that no scaling rule brings tasks back while the stage sleeps.
        if (suspended && !allSuspended(suspended)) {
          const what = `suspend the scaling of ${resourceName}`;
          const result = await access.mutate(what, (signal) =>
            aws.setScalingSuspended(scaling.resourceId, ALL_SUSPENDED, signal)
          );
          if (result.outcome === 'unknown') throw new OutcomeUnknownError(what);
          if (result.outcome === 'refused') {
            if (isAccessDenied(result.code)) {
              // The role reaches a scaling target only through the stack's tag, which targets from before 2023 lack.
              // The service still stops: with no tasks there is no metric that a scaling rule could react to.
              await access.update((current) => {
                const currentBefore = beforeOf(current);
                return withBefore(current, {
                  ...currentBefore,
                  services: currentBefore.services.map((saved) => {
                    if (saved.resourceName !== resourceName) return saved;
                    const { scaling: _notSuspended, ...rest } = saved;
                    return rest;
                  })
                });
              });
            } else {
              // The tasks stay until the scaling is suspended: the next round tries again, or the sleep fails with
              // AWS's reason.
              if (isThrottle(result.code)) round.pending.push(resourceName);
              else round.refused.push(`AWS refused to ${what} (${result.code}).`);
              continue;
            }
          }
        }
      }
      if (live.desiredCount > 0) {
        await change(access, round, { resourceName, what: `stop the tasks of ${resourceName}` }, (signal) =>
          aws.setServiceDesiredCount(cluster, service, 0, signal)
        );
      } else if (live.runningCount + live.pendingCount > 0) round.pending.push(resourceName);
    }
    if (round.refused.length) return fail(context, 'going-to-sleep', round.refused.join(' '));
    if (round.pending.length) return waiting(context, `the tasks of ${round.pending.join(', ')} to stop`);

    // Only now: tasks that are shutting down may still need the database and the way out to the internet.
    const busy: string[] = [];
    const stopDatabase = async (
      resourceName: string,
      live: { status: string } | undefined,
      stop: (signal: AbortSignal) => Promise<unknown>
    ) => {
      if (!live || live.status === 'stopped') return;
      if (live.status === 'available') {
        await change(access, round, { resourceName, what: `stop the database ${resourceName}` }, stop);
      } else {
        // `stopping`, or a backup, an upgrade or maintenance in progress: AWS stops only a database that is `available`.
        if (live.status !== 'stopping') busy.push(resourceName);
        round.pending.push(resourceName);
      }
    };
    for (const { resourceName, clusterId } of before.clusters) {
      await stopDatabase(resourceName, await aws.describeCluster(clusterId), (signal) =>
        aws.stopCluster(clusterId, signal)
      );
    }
    for (const { resourceName, instanceId } of before.instances) {
      await stopDatabase(resourceName, await aws.describeInstance(instanceId), (signal) =>
        aws.stopInstance(instanceId, signal)
      );
    }
    for (const { resourceName, groupName } of before.groups) {
      const live = await aws.describeGroup(groupName);
      if (!live) continue;
      if (live.minSize > 0 || live.desiredCapacity > 0) {
        await change(access, round, { resourceName, what: `stop ${resourceName}` }, (signal) =>
          aws.setGroupSize(groupName, { minSize: 0, desiredCapacity: 0 }, signal)
        );
      } else if (live.instances > 0) round.pending.push(resourceName);
    }

    if (round.refused.length) return fail(context, 'going-to-sleep', round.refused.join(' '));
    const timeIsUp = now() >= Date.parse(operation.dueBy);
    // Out of time with only busy databases left: the stage is asleep, and the stage check stops them when AWS allows.
    const onlyBusyLeft = round.pending.every((name) => busy.includes(name));
    if (round.pending.length && !(timeIsUp && onlyBusyLeft)) {
      if (timeIsUp) return fail(context, 'going-to-sleep', `${round.pending.join(', ')} did not stop in time.`);
      return waiting(context, `${round.pending.join(', ')} to stop`);
    }

    const at = now();
    await access.update((current) => {
      const data = powerDataOf(current);
      const sleeps = withSleepInterval(data.sleeps, { started: data.since ?? iso(at) }, at);
      const next: PowerData = {
        ...data,
        why: data.request?.target === 'asleep' ? data.request.source : data.why,
        sleeps,
        stillBilling: [
          ...busy.map((resourceName) => ({ resourceName, reason: BUSY_DATABASE_REASON, monthlyUsd: null })),
          ...(data.stillBilling ?? []).filter(({ resourceName }) => !busy.includes(resourceName))
        ],
        heartbeatAt: iso(at),
        asleepHoursLast7Days: asleepHoursLast7Days(sleeps, at),
        statsAt: iso(at)
      };
      return withData(withOperationFinished(current, { phase: 'asleep', at: iso(at) }), {
        ...next,
        nextChangeAt: nextChangeFor(context, next, at)
      });
    });
    return { status: 'done', phase: 'asleep' };
  });
};

/**
 * One round of waking: instance groups and databases first, and once the databases run, the services; a service's
 * scaling is resumed when its tasks are healthy. With `clustersOnly`, for a delete, everything else is left as it is:
 * CloudFormation deletes a service with no tasks and a stopped RDS instance, but an Aurora cluster must run before AWS
 * deletes it.
 */
export const advanceWake = async (
  context: TransitionContext & { clustersOnly?: boolean }
): Promise<TransitionOutcome> => {
  const { aws, access, operation, requestId, now, clustersOnly = false } = context;
  let state = access.state();
  if (superseded(state, requestId)) return { status: 'superseded' };
  // Awake with nothing to put back: asking again changes nothing, not even since when the stage is awake.
  if (state?.phase === 'awake' && !state.operation && isEmptyBefore(beforeOf(state)))
    return { status: 'done', phase: 'awake' };
  if (!state) return { status: 'done', phase: 'awake' };

  return guarded(context, 'waking', async () => {
    if (state?.operation?.id !== operation.id || state.phase !== 'waking') {
      state = await access.update((current) =>
        withData(withOperationStarted(takenOver(current, operation.id), { phase: 'waking', operation }), {
          heartbeatAt: iso(now())
        })
      );
    }
    const before = beforeOf(state);
    const round: Round = { pending: [], refused: [] };
    const drop = async (kind: keyof PowerBefore, resourceName: string) => {
      await access.update((current) => withoutEntry(current, kind, resourceName));
    };
    const overdue = () => now() >= Date.parse(operation.dueBy);

    const wakeGroup = async ({ resourceName, groupName, minSize, desiredCapacity }: SleptGroup) => {
      const live = clustersOnly ? undefined : await aws.describeGroup(groupName);
      if (!live) return drop('groups', resourceName);
      // Still the size the sleep set. Any other size is someone else's and stays.
      if (live.minSize === 0 && live.desiredCapacity === 0) {
        await change(access, round, { resourceName, what: `start ${resourceName}` }, (signal) =>
          aws.setGroupSize(groupName, { minSize, desiredCapacity }, signal)
        );
      } else if (live.inService < Math.min(live.desiredCapacity, desiredCapacity)) round.pending.push(resourceName);
      else await drop('groups', resourceName);
    };
    const wakeDatabase = async (
      kind: 'clusters' | 'instances',
      resourceName: string,
      live: { status: string } | undefined,
      start: (signal: AbortSignal) => Promise<unknown>
    ) => {
      if (!live) return drop(kind, resourceName);
      if (live.status === 'stopped') {
        await change(access, round, { resourceName, what: `start the database ${resourceName}` }, start);
      } else if (DATABASE_DOWN.includes(live.status)) round.pending.push(resourceName);
      // Any other state is a running database: `available`, or busy with a backup or maintenance.
      else await drop(kind, resourceName);
    };

    for (const group of before.groups) await wakeGroup(group);
    for (const { resourceName, clusterId } of before.clusters) {
      await wakeDatabase('clusters', resourceName, await aws.describeCluster(clusterId), (signal) =>
        aws.startCluster(clusterId, signal)
      );
    }
    for (const { resourceName, instanceId } of before.instances) {
      const live = clustersOnly ? undefined : await aws.describeInstance(instanceId);
      await wakeDatabase('instances', resourceName, live, (signal) => aws.startInstance(instanceId, signal));
    }
    if (round.refused.length) return fail(context, 'waking', round.refused.join(' '));
    if (round.pending.length) {
      if (overdue()) return fail(context, 'waking', `${round.pending.join(', ')} did not start in time.`);
      return waiting(context, `${round.pending.join(', ')} to start`);
    }

    // The databases run and the way out to the internet is back: now the tasks can start and connect.
    for (const entry of before.services as SleptService[]) {
      const { resourceName, cluster, service, desiredCount, scaling } = entry;
      const live = clustersOnly ? undefined : await aws.describeService(cluster, service);
      if (!live) {
        await drop('services', resourceName);
        continue;
      }
      // Still the 0 the sleep set. Any other count is someone else's and stays.
      if (live.desiredCount === 0 && desiredCount > 0) {
        await change(access, round, { resourceName, what: `start the tasks of ${resourceName}` }, (signal) =>
          aws.setServiceDesiredCount(cluster, service, desiredCount, signal)
        );
        continue;
      }
      const healthy =
        live.steady && (!live.targetGroupArns.length || (await aws.countUnhealthyTargets(live.targetGroupArns)) === 0);
      if (!healthy) {
        round.pending.push(resourceName);
        continue;
      }
      if (scaling && !allSuspended(scaling.suspended)) {
        const suspended = await aws.describeScaling(scaling.resourceId);
        // Still all three flags as the sleep set them.
        if (suspended && allSuspended(suspended)) {
          const resumed = await change(
            access,
            round,
            { resourceName, what: `resume the scaling of ${resourceName}` },
            (signal) => aws.setScalingSuspended(scaling.resourceId, scaling.suspended, signal)
          );
          // Refused: reported at the end of the round. Throttled: the entry stays and the next round asks again.
          if (resumed !== 'applied') continue;
          // The flags are back. Nothing to wait for.
          round.pending = round.pending.filter((name) => name !== resourceName);
        }
      }
      await drop('services', resourceName);
    }
    if (round.refused.length) return fail(context, 'waking', round.refused.join(' '));
    if (round.pending.length) {
      if (overdue()) return fail(context, 'waking', `${round.pending.join(', ')} did not become healthy in time.`);
      return waiting(context, `${round.pending.join(', ')} to be healthy`);
    }

    const at = now();
    const finished = await access.update((current) => {
      const data = powerDataOf(current);
      const slept = data.sleeps?.some(({ to }) => !to) ?? false;
      const sleeps = withSleepInterval(data.sleeps, { ended: iso(at) }, at);
      const startedAt = data.request?.target === 'awake' ? data.request.at : operation.startedAt;
      const next: PowerData = {
        ...data,
        since: iso(at),
        why: data.request?.target === 'awake' ? data.request.source : data.why,
        sleeps,
        // Only for a stage that slept: waking one that never got to sleep says nothing about how long a wake takes.
        ...(slept && { lastWakeSeconds: Math.max(0, Math.round((at - Date.parse(startedAt)) / 1000)) }),
        asleepHoursLast7Days: asleepHoursLast7Days(sleeps, at),
        statsAt: iso(at),
        heartbeatAt: iso(at)
      };
      return withData(withBefore(withOperationFinished(current, { phase: 'awake', at: iso(at) }), EMPTY_BEFORE), {
        ...next,
        nextChangeAt: nextChangeFor(context, next, at)
      });
    });
    const { lastWakeSeconds, sleeps } = powerDataOf(finished);
    // For the long-term numbers. A wake that worked has not failed because CloudWatch did not take a number.
    if (sleeps?.at(-1)?.to === iso(at) && lastWakeSeconds !== undefined) {
      await aws
        .putMetric({ name: POWER_METRICS.wakeSeconds, value: lastWakeSeconds, at: new Date(at) })
        .catch(() => {});
    }
    return { status: 'done', phase: 'awake' };
  });
};

/**
 * Test only: tries each change on resources of another stack and reports what AWS answered, to prove that the
 * workflow's role reaches nothing outside its own stack. The values asked for are the ones a healthy stack already
 * has, so a role that wrongly allowed a call would still change nothing but a flag.
 */
const PROBE_CALL_MS = 10_000;

export const probeForeignTargets = async (
  aws: PowerAws,
  foreign: NonNullable<StagePowerSettings['foreignTargets']>
): Promise<Record<string, string>> => {
  const result: Record<string, string> = {};
  const attempt = async (name: string, call: (signal: AbortSignal) => Promise<unknown>) => {
    try {
      await call(AbortSignal.timeout(PROBE_CALL_MS));
      result[name] = 'allowed';
    } catch (error) {
      result[name] = errorName(error);
    }
  };
  const { service, cluster, instance, group, scalableTarget } = foreign;
  if (service) {
    await attempt('describeService', () => aws.describeService(service.cluster, service.service));
    await attempt('setServiceDesiredCount', (signal) =>
      aws.setServiceDesiredCount(service.cluster, service.service, 1, signal)
    );
  }
  if (scalableTarget) {
    await attempt('setScalingSuspended', (signal) =>
      aws.setScalingSuspended(
        scalableTarget,
        { dynamicScalingIn: false, dynamicScalingOut: false, scheduledScaling: false },
        signal
      )
    );
  }
  if (cluster) {
    await attempt('stopCluster', (signal) => aws.stopCluster(cluster, signal));
    await attempt('startCluster', (signal) => aws.startCluster(cluster, signal));
  }
  if (instance) {
    await attempt('stopInstance', (signal) => aws.stopInstance(instance, signal));
    await attempt('startInstance', (signal) => aws.startInstance(instance, signal));
  }
  if (group) {
    await attempt('setGroupSize', (signal) => aws.setGroupSize(group, { minSize: 1, desiredCapacity: 1 }, signal));
  }
  return result;
};
