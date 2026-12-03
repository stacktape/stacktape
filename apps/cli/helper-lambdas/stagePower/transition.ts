import { type MutationResult, isBackOffError, RUNTIME_CALL_TIMEOUT_MS } from '../stage-runtime/runtime-writer';
import {
  type FeatureState,
  type StageOperation,
  withOperationFailed,
  withOperationFinished,
  withOperationStarted
} from '../stage-runtime/stage-state';
import {
  type LiveGroup,
  type LiveRuleForward,
  type PowerAws,
  type ScalingSuspension,
  clusterOfServiceArn,
  scalingResourceId
} from './aws';
import {
  type PowerBefore,
  type PowerData,
  type PowerPhase,
  type PowerTarget,
  type SleptGroup,
  type SleptService,
  type StagePowerSettings,
  type StillBilling,
  type SwappedRoute,
  type SwappedRule,
  POWER_METRICS,
  TASK_STOP_WAIT_MINUTES,
  withinTextLimits
} from './contract';
import {
  asleepHoursLast7Days,
  decidePower,
  isStillWanted,
  phaseOf,
  powerDataOf,
  sleepStopsDatabase,
  withSleepInterval
} from './decide';

/**
 * Putting a stage to sleep and waking it, as steps that can stop anywhere and be continued by anyone.
 *
 * `advanceSleep` and `advanceWake` each make as much progress as AWS allows right now and say whether more is left.
 * The caller repeats them: the workflow in separate steps with a wait in between, the CLI in a loop before a deploy.
 * Nothing is remembered between calls except the state record:
 *
 * - `before` lists every resource the sleep changed, with what was there. An entry is written before its resource is
 *   touched and removed once a wake has put the resource back. Whatever is listed there is work a wake still has to
 *   do, so nothing removes an entry that was not put back: not a delete, not a failure.
 * - A call always reads the real state of a resource first and acts on that, never on what an earlier call meant to do.
 * - A value is put back only where the live value is still the one the sleep put there. A service that someone scaled
 *   by hand in the meantime keeps its count, and a scaling flag someone turned back on stays on.
 * - A run started for a request checks at every round that the stage should still go where the request says. A sleep
 *   that could not run in the evening does not run in the morning.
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

/** How many requests the AWS client sent for an answer or an error. One when it does not say. */
const attemptsOf = (answer: unknown) => {
  const attempts = (answer as { $metadata?: { attempts?: unknown } } | null | undefined)?.$metadata?.attempts;
  return typeof attempts === 'number' ? attempts : 1;
};

/**
 * `mutate` for a caller without a run-time writer: the CLI, which holds the stack's lease for its whole command.
 *
 * It follows the writer's rules (`runtime-writer.ts`): `beforeCall` renews and checks the lease right before the call,
 * the call gets `RUNTIME_CALL_TIMEOUT_MS` in all, and only an answer of the 4xx kind to the only attempt is a refusal.
 * A timeout, a lost connection, an error of AWS's own, or an answer to a retry leaves open whether AWS applied the
 * call: that is `unknown`, and the caller waits before it looks at the resource again.
 */
export const mutateDirectly =
  ({
    signal,
    beforeCall = async () => {},
    timeoutMs = RUNTIME_CALL_TIMEOUT_MS
  }: { signal?: AbortSignal; beforeCall?: () => Promise<void>; timeoutMs?: number } = {}): PowerStateAccess['mutate'] =>
  async (_description, call) => {
    await beforeCall();
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeUp = new Promise<{ ended: 'time-up' }>((resolve) => {
      timer = setTimeout(() => {
        controller.abort(Object.assign(new Error('The call got no answer in time.'), { name: 'TimeoutError' }));
        resolve({ ended: 'time-up' });
      }, timeoutMs);
    });
    try {
      const answer = await Promise.race([
        Promise.resolve()
          .then(() => call(controller.signal))
          .then(
            (value) => ({ ended: 'answered' as const, value }),
            (error: unknown) => ({ ended: 'failed' as const, error })
          ),
        timeUp
      ]);
      if (answer.ended === 'answered') return { outcome: 'succeeded', value: answer.value };
      if (answer.ended === 'time-up')
        return { outcome: 'unknown', error: new Error('The call got no answer in time.') };
      const { name, $metadata } = (answer.error ?? {}) as { name?: string; $metadata?: { httpStatusCode?: number } };
      const status = $metadata?.httpStatusCode;
      const refused =
        status !== undefined &&
        status >= 400 &&
        status <= 499 &&
        status !== 408 &&
        attemptsOf(answer.error) === 1 &&
        !/timeout/iu.test(name ?? '');
      return refused
        ? { outcome: 'refused', code: name || `HTTP ${status}`, error: answer.error }
        : { outcome: 'unknown', error: answer.error };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  };

export type TransitionContext = {
  aws: PowerAws;
  settings: StagePowerSettings;
  positivelyNonProduction: boolean;
  access: PowerStateAccess;
  /** The operation this caller carries. A different one in the state record is taken over. */
  operation: StageOperation;
  /**
   * The request this call serves. When the state record names another one, or the stage should no longer go where the
   * request says, the call stops without changing anything. The CLI's wake before a command serves no request.
   */
  requestId?: string;
  /**
   * The databases whose automatic resize a run has claimed (`databasesBeingMoved`). A sleep leaves them running, as it
   * does a busy database, and the stage check stops them once the move is done. Without it, none.
   */
  movingDatabases?: () => string[];
  now: () => number;
};

/**
 * How far a wake goes.
 *
 * - `full`: everything back, and done only once every service is healthy (`stage wake`, the schedule, a queue).
 * - `infrastructure`: before a deploy, rollback or `dev` update. Databases, NAT instances and the bastion run, task
 *   counts and scaling flags are back, and the command goes on without waiting for the application: the deploy may be
 *   the fix for a service that does not start.
 * - `delete`: before a delete. Only what AWS cannot delete as it is: a stopped Aurora cluster. Everything else stays as
 *   the sleep left it, and stays listed in `before`, so a delete that does not finish leaves a stage that can still be
 *   woken.
 */
export type WakeMode = 'full' | 'infrastructure' | 'delete';

export type TransitionOutcome =
  | { status: 'done'; phase: PowerPhase }
  | { status: 'waiting'; waitSeconds: number; waitingFor: string }
  /** A newer request replaced the one this call serves, or the stage should no longer go where it says. */
  | { status: 'superseded' }
  | { status: 'failed'; message: string };

const ALL_SUSPENDED: ScalingSuspension = { dynamicScalingIn: true, dynamicScalingOut: true, scheduledScaling: true };
const SCALING_FLAGS = ['dynamicScalingIn', 'dynamicScalingOut', 'scheduledScaling'] as const;
const allSuspended = (flags: ScalingSuspension) => SCALING_FLAGS.every((flag) => flags[flag]);
const sameFlags = (a: ScalingSuspension, b: ScalingSuspension) => SCALING_FLAGS.every((flag) => a[flag] === b[flag]);

/**
 * The scaling flags a wake puts back. A flag the sleep suspended and that is still suspended goes back to what it was;
 * a flag someone turned back on during the sleep stays on.
 */
export const flagsToRestore = (original: ScalingSuspension, live: ScalingSuspension): ScalingSuspension => ({
  dynamicScalingIn: live.dynamicScalingIn ? original.dynamicScalingIn : false,
  dynamicScalingOut: live.dynamicScalingOut ? original.dynamicScalingOut : false,
  scheduledScaling: live.scheduledScaling ? original.scheduledScaling : false
});

const WAIT_SECONDS = 20;
/** How fresh a NAT instance's heartbeat must be. It writes one every 20 seconds while it forwards traffic. */
const NAT_HEARTBEAT_MAX_AGE_MS = 90_000;
const EMPTY_BEFORE: PowerBefore = { services: [], clusters: [], instances: [], groups: [], routes: [], rules: [] };
export const beforeOf = (state: FeatureState | undefined): PowerBefore => ({
  ...EMPTY_BEFORE,
  ...(state?.before as Partial<PowerBefore> | undefined)
});
export const isEmptyBefore = ({ services, clusters, instances, groups, routes, rules }: PowerBefore) =>
  !services.length && !clusters.length && !instances.length && !groups.length && !routes.length && !rules.length;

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
 * Makes one change and says what became of it. A refusal is collected, so one resource that cannot change does not
 * keep the others from changing. A call without a clear answer ends the round.
 */
const attempt = async (
  access: PowerStateAccess,
  round: Round,
  what: string,
  call: (signal: AbortSignal) => Promise<unknown>
): Promise<'applied' | 'throttled' | 'refused'> => {
  const result = await access.mutate(what, call);
  if (result.outcome === 'unknown') throw new OutcomeUnknownError(what);
  if (result.outcome === 'succeeded') return 'applied';
  if (isThrottle(result.code)) return 'throttled';
  // Plain words for a person. The error's own message can quote a request, so only its name is kept.
  round.refused.push(`AWS refused to ${what} (${result.code}).`);
  return 'refused';
};

/** A change after which the resource is not there yet: the next round looks again, and asks again after a throttle. */
const change = async (
  access: PowerStateAccess,
  round: Round,
  { resourceName, what }: { resourceName: string; what: string },
  call: (signal: AbortSignal) => Promise<unknown>
) => {
  const outcome = await attempt(access, round, what, call);
  if (outcome !== 'refused') round.pending.push(resourceName);
  return outcome;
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

/** Whether this call must stop: its request was replaced, or the stage should no longer go where it says. */
const notWanted = (
  { requestId, settings, positivelyNonProduction, now }: TransitionContext,
  state: FeatureState | undefined,
  target: 'awake' | 'asleep'
) =>
  requestId !== undefined &&
  (powerDataOf(state).request?.id !== requestId ||
    !isStillWanted({
      target,
      awakeHours: settings.awakeHours,
      whenIdle: Boolean(settings.whenIdle),
      stopsDatabase: sleepStopsDatabase(settings),
      positivelyNonProduction,
      state,
      nowMs: now()
    }));

/** Every write of the feature's data. What still bills is kept within the lengths the Console reads. */
const withData = (state: FeatureState | undefined, data: Partial<PowerData>): FeatureState => ({
  ...(state ?? { phase: 'awake' }),
  data: {
    ...powerDataOf(state),
    ...data,
    ...(data.stillBilling && { stillBilling: data.stillBilling.map(withinTextLimits) })
  }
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
 * A sleeping rule forwards to the service's target group with weight 0 and to the waker's with weight 1. Requests reach
 * the waker only, and the load balancer keeps health-checking the service's targets: a target group that no rule uses
 * is not checked, and its targets would never show as healthy to the wake.
 */
const toWaker = ({ targetGroupArn, wakerTargetGroupArn }: SwappedRule) => [
  { targetGroupArn, weight: 0 },
  { targetGroupArn: wakerTargetGroupArn, weight: 1 }
];

/**
 * Where a rule leads: to the service as the template has it, to the waker as a sleep set it (or as a sleep of an
 * earlier version set it: the waker alone), or somewhere else, which is someone else's.
 */
const ruleLeadsTo = (
  { targetGroupArn, wakerTargetGroupArn }: SwappedRule,
  live: LiveRuleForward | undefined
): 'service' | 'waker' | 'elsewhere' => {
  if (!live || live === 'other') return 'elsewhere';
  const weightOf = (arn: string) => live.groups.find((group) => group.targetGroupArn === arn)?.weight;
  const others = live.groups.filter(
    (group) => group.targetGroupArn !== targetGroupArn && group.targetGroupArn !== wakerTargetGroupArn
  );
  if (others.length) return 'elsewhere';
  if (live.groups.length === 1 && weightOf(targetGroupArn) !== undefined) return 'service';
  if ((weightOf(wakerTargetGroupArn) ?? 0) > 0 && !weightOf(targetGroupArn)) return 'waker';
  return 'elsewhere';
};

/** Removes one swapped route or rule from `before`: it points where the template says, or is no longer the sleep's. */
const withoutSwap = (state: FeatureState | undefined, swapped: SwappedRoute | SwappedRule) => {
  const before = beforeOf(state);
  return withBefore(state, {
    ...before,
    routes: before.routes.filter((route) => !('routeId' in swapped) || route.routeId !== swapped.routeId),
    rules: before.rules.filter((rule) => !('ruleArn' in swapped) || rule.ruleArn !== swapped.ruleArn)
  });
};

/** The databases and NAT instances a service uses. Settings of earlier versions do not say: then all of them. */
const needsOf = (settings: StagePowerSettings, serviceName: string): Set<string> => {
  const target = settings.targets.find((each) => each.kind === 'service' && each.resourceName === serviceName);
  if (target?.kind === 'service' && target.needs) return new Set(target.needs);
  return new Set(
    settings.targets
      .filter(
        (each) => each.kind === 'cluster' || each.kind === 'instance' || (each.kind === 'group' && each.use === 'nat')
      )
      .map(({ resourceName }) => resourceName)
  );
};

/** `keptRunning` with more names, each once. */
const withKeptRunning = (current: FeatureState | undefined, names: string[]) => [
  ...new Set([...(powerDataOf(current).keptRunning ?? []), ...names])
];

const KEPT_FOR_SERVICE = (serviceName: string) =>
  `\`${serviceName}\` keeps running and uses it, so it keeps running too.`;

/**
 * What the sleep is about to change, for every target that has no entry yet. Only reads. A target that still has an
 * entry was not put back by the last wake, so the saved values are still the ones to restore.
 *
 * A service that a sleep cannot stop keeps what it uses: its databases and the NAT instances. Services are looked at
 * first for that reason.
 */
const capture = async (
  { aws, settings }: Pick<TransitionContext, 'aws' | 'settings'>,
  existing: PowerBefore
): Promise<{ before: PowerBefore; notStopped: StillBilling[] }> => {
  const resources = new Map((await aws.listStackResources()).map((resource) => [resource.logicalId, resource]));
  const before: PowerBefore = structuredClone(existing);
  const notStopped: StillBilling[] = [];
  /** Targets a service that keeps running uses, with the name of that service. */
  const kept = new Map<string, string>();
  const has = (kind: keyof PowerBefore, resourceName: string) =>
    (before[kind] as { resourceName: string }[]).some((entry) => entry.resourceName === resourceName);
  const skip = (resourceName: string, reason: string) => notStopped.push({ resourceName, reason, monthlyUsd: null });
  const byKind = (targets: PowerTarget[]) => [
    ...targets.filter(({ kind }) => kind === 'service'),
    ...targets.filter(({ kind }) => kind !== 'service')
  ];

  for (const target of byKind(settings.targets)) {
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
        for (const need of needsOf(settings, target.resourceName)) {
          if (!kept.has(need)) kept.set(need, target.resourceName);
        }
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
      continue;
    }
    const keptFor = kept.get(target.resourceName);
    if (keptFor) {
      skip(target.resourceName, KEPT_FOR_SERVICE(keptFor));
      continue;
    }
    if (target.kind === 'cluster' || target.kind === 'instance') {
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
  captureSwaps(settings, resources, before);
  return { before, notStopped };
};

/**
 * The routes and load balancer rules that lead to a service this sleep stops, with the targets to swap between. The
 * value a wake puts back is the one in the stack's template, which is what CloudFormation expects to find. A service
 * that keeps running keeps its routes.
 */
const captureSwaps = (
  settings: StagePowerSettings,
  resources: Map<string, { physicalId: string }>,
  before: PowerBefore,
  include: (resourceName: string) => boolean = (name) => before.services.some((s) => s.resourceName === name)
) => {
  const id = (logicalId: string) => resources.get(logicalId)?.physicalId;
  for (const swap of settings.whenIdle?.swaps ?? []) {
    if (!include(swap.resourceName)) continue;
    if (swap.kind === 'http-api-route') {
      const [apiId, routeId, integrationId, wakerId] = [
        swap.apiLogicalId,
        swap.routeLogicalId,
        swap.integrationLogicalId,
        swap.wakerIntegrationLogicalId
      ].map(id);
      if (!apiId || !routeId || !integrationId || !wakerId) continue;
      if (before.routes.some((route) => route.routeId === routeId)) continue;
      before.routes.push({
        resourceName: swap.resourceName,
        apiId,
        routeId,
        target: `integrations/${integrationId}`,
        wakerTarget: `integrations/${wakerId}`
      });
    } else {
      const [ruleArn, targetGroupArn, wakerTargetGroupArn] = [
        swap.ruleLogicalId,
        swap.targetGroupLogicalId,
        swap.wakerTargetGroupLogicalId
      ].map(id);
      if (!ruleArn || !targetGroupArn || !wakerTargetGroupArn) continue;
      if (before.rules.some((rule) => rule.ruleArn === ruleArn)) continue;
      before.rules.push({ resourceName: swap.resourceName, ruleArn, targetGroupArn, wakerTargetGroupArn });
    }
  }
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
  // Every route and rule of the template that points at the waker now, whether its service is stopped or not: the
  // template's target goes back.
  const swappable = structuredClone(EMPTY_BEFORE);
  captureSwaps(settings, resources, swappable, () => true);
  for (const route of swappable.routes) {
    if ((await aws.getRouteTarget(route.apiId, route.routeId)) === route.wakerTarget) before.routes.push(route);
  }
  for (const rule of swappable.rules) {
    if (ruleLeadsTo(rule, await aws.getRuleForward(rule.ruleArn)) === 'waker') before.rules.push(rule);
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
const MOVING_DATABASE_REASON =
  'Stacktape is moving it to another size, so it is still running. Stacktape stops it once the move is done.';
const UNSUSPENDABLE_SCALING_REASON =
  'Its scaling cannot be paused, so a scaling rule could start tasks while the stage sleeps. It keeps running.';
/** `whenIdle`: a route or rule of the service leads somewhere the deploy did not set, so a visit could not wake it. */
const UNSWAPPABLE_ROUTE_REASON =
  'A route or load balancer rule to it was changed outside Stacktape, so a visit could not wake it. It keeps running.';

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

const nextChangeFor = (
  { settings, positivelyNonProduction }: TransitionContext,
  { phase, data, nowMs }: { phase: PowerPhase; data: PowerData; nowMs: number }
) =>
  decidePower({
    awakeHours: settings.awakeHours,
    whenIdle: Boolean(settings.whenIdle),
    stopsDatabase: sleepStopsDatabase(settings),
    positivelyNonProduction,
    phase,
    data,
    nowMs
  }).nextChangeAt;

const fail = async ({ access, now }: TransitionContext, phase: PowerPhase, message: string) => {
  await access.update((state) => withOperationFailed(state, { phase, message, at: iso(now()) }));
  return { status: 'failed', message } as const;
};

const waiting = async (
  { access, now }: TransitionContext,
  waitingFor: string,
  data: Partial<PowerData> = {}
): Promise<TransitionOutcome> => {
  await access.update((state) => withData(state, { heartbeatAt: iso(now()), ...data }));
  return { status: 'waiting', waitSeconds: WAIT_SECONDS, waitingFor };
};

/**
 * Points every swapped route and rule at the waker, unless it already does. A route that points somewhere else was
 * changed by someone else: the sleep leaves it, and has nothing to put back.
 */
const swapToWaker = async (context: TransitionContext, before: PowerBefore, round: Round) => {
  const { aws, access } = context;
  // A service that keeps running keeps its routes: the restore further down puts back any it had already lost.
  const serviceOf = (name: string) =>
    beforeOf(access.state()).services.find(({ resourceName }) => resourceName === name);
  /**
   * A route or rule that leads somewhere else was changed by someone else: the sleep leaves it and has nothing to put
   * back. Its service then keeps running, unless this sleep has already stopped it: a request to that route could not
   * reach the waker, and nothing would wake the service.
   */
  const leftAlone = async (swapped: SwappedRoute | SwappedRule) => {
    await access.update((current) => withoutSwap(current, swapped));
    const service = serviceOf(swapped.resourceName);
    const live = service && (await aws.describeService(service.cluster, service.service));
    if (service && live && live.desiredCount > 0) await keepServiceRunning(context, service, UNSWAPPABLE_ROUTE_REASON);
  };
  for (const route of before.routes) {
    if (!serviceOf(route.resourceName)) continue;
    const live = await aws.getRouteTarget(route.apiId, route.routeId);
    if (live === route.wakerTarget) continue;
    if (live !== route.target) {
      await leftAlone(route);
      continue;
    }
    await change(
      access,
      round,
      { resourceName: route.resourceName, what: `send the requests of ${route.resourceName} to the waking page` },
      (signal) => aws.setRouteTarget(route.apiId, route.routeId, route.wakerTarget, signal)
    );
  }
  for (const rule of before.rules) {
    if (!serviceOf(rule.resourceName)) continue;
    const live = await aws.getRuleForward(rule.ruleArn);
    const leadsTo = ruleLeadsTo(rule, live);
    if (leadsTo === 'waker') continue;
    if (leadsTo !== 'service' || !live || live === 'other') {
      await leftAlone(rule);
      continue;
    }
    await change(
      access,
      round,
      { resourceName: rule.resourceName, what: `send the requests of ${rule.resourceName} to the waking page` },
      (signal) => aws.setRuleForward(rule.ruleArn, { groups: toWaker(rule), order: live.order }, signal)
    );
  }
};

/** Points every route and rule that still leads to the waker back where the template says. */
const restoreFromWaker = async ({ aws, access }: TransitionContext, before: PowerBefore, round: Round) => {
  for (const route of before.routes) {
    // Only while it is still the waker the sleep put there. Anything else is someone else's and stays.
    if ((await aws.getRouteTarget(route.apiId, route.routeId)) !== route.wakerTarget) {
      await access.update((current) => withoutSwap(current, route));
      continue;
    }
    await change(
      access,
      round,
      { resourceName: route.resourceName, what: `send the requests of ${route.resourceName} back to it` },
      (signal) => aws.setRouteTarget(route.apiId, route.routeId, route.target, signal)
    );
  }
  for (const rule of before.rules) {
    const live = await aws.getRuleForward(rule.ruleArn);
    if (ruleLeadsTo(rule, live) !== 'waker' || !live || live === 'other') {
      await access.update((current) => withoutSwap(current, rule));
      continue;
    }
    await change(
      access,
      round,
      { resourceName: rule.resourceName, what: `send the requests of ${rule.resourceName} back to it` },
      (signal) =>
        aws.setRuleForward(
          rule.ruleArn,
          { groups: [{ targetGroupArn: rule.targetGroupArn, weight: 1 }], order: live.order },
          signal
        )
    );
  }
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

/** Starts the operation of this call, taking over one that another run left, unless it is already recorded. */
const recordOperation = async (
  { access, operation, now }: TransitionContext,
  state: FeatureState | undefined,
  phase: PowerPhase
) =>
  state?.operation?.id === operation.id && state.phase === phase
    ? state
    : access.update((current) =>
        withData(withOperationStarted(takenOver(current, operation.id), { phase, operation }), {
          heartbeatAt: iso(now())
        })
      );

/**
 * A service that a sleep cannot stop safely keeps running, and so does everything it uses: its entry and theirs leave
 * `before`, and the list of what keeps billing says why. Only called before any of those resources was changed.
 */
const keepServiceRunning = async ({ access, settings }: TransitionContext, service: SleptService, reason: string) => {
  const needs = needsOf(settings, service.resourceName);
  await access.update((current) => {
    const before = beforeOf(current);
    const kept = [...before.clusters, ...before.instances, ...before.groups]
      .map(({ resourceName }) => resourceName)
      .filter((name) => needs.has(name));
    const next = withBefore(current, {
      ...before,
      services: before.services.filter(({ resourceName }) => resourceName !== service.resourceName),
      clusters: before.clusters.filter(({ resourceName }) => !needs.has(resourceName)),
      instances: before.instances.filter(({ resourceName }) => !needs.has(resourceName)),
      groups: before.groups.filter(({ resourceName }) => !needs.has(resourceName))
    });
    const added: StillBilling[] = [
      { resourceName: service.resourceName, reason, monthlyUsd: null },
      ...kept.map((resourceName) => ({
        resourceName,
        reason: KEPT_FOR_SERVICE(service.resourceName),
        monthlyUsd: null
      }))
    ];
    const names = new Set(added.map(({ resourceName }) => resourceName));
    return withData(next, {
      stillBilling: [
        ...added,
        ...(powerDataOf(current).stillBilling ?? []).filter(({ resourceName }) => !names.has(resourceName))
      ],
      keptRunning: withKeptRunning(current, [...names])
    });
  });
};

/**
 * One round of going to sleep: services first, and once their tasks are gone, databases and instance groups.
 * Ends as `asleep` when everything that can stop has stopped, or when the operation's time is up and only a database
 * that was busy is left; the stage check stops such a database later.
 *
 * With `scope: 'databases'` it stops again the databases this sleep stopped that are running again, and nothing else.
 */
export const advanceSleep = async (
  context: TransitionContext & { scope?: 'databases' }
): Promise<TransitionOutcome> => {
  const { aws, settings, access, operation, now } = context;
  let state = access.state();
  if (notWanted(context, state, 'asleep')) return { status: 'superseded' };
  if (context.scope === 'databases') return restopDatabases(context);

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
            spotShortage: undefined,
            stillBilling: stillBillingFor(settings, captured, notStopped),
            // The targets this sleep leaves running, from scratch: a new sleep may stop what the last one could not.
            keptRunning: [
              ...new Set(
                notStopped
                  .map(({ resourceName }) => resourceName)
                  .filter((name) => settings.targets.some(({ resourceName }) => resourceName === name))
              )
            ],
            tasksStillStopping: undefined
          }
        )
      );
    }
    const before = beforeOf(state);
    const round: Round = { pending: [], refused: [] };
    /** Services with no task left in `runningCount` whose stopping tasks still run containers. */
    const stopping: string[] = [];

    // First the routes, before any task stops: from now on a visit reaches the waker, which asks for a wake.
    await swapToWaker(context, before, round);
    if (round.refused.length) return fail(context, 'going-to-sleep', round.refused.join(' '));
    if (round.pending.length) return waiting(context, `the requests of ${round.pending.join(', ')} to reach the waker`);

    // Read again: a service whose route could not be swapped keeps running, and is out of `before` now.
    for (const entry of beforeOf(access.state()).services) {
      const { resourceName, cluster, service, scaling } = entry;
      const live = await aws.describeService(cluster, service);
      if (!live) continue;
      if (scaling) {
        const suspended = await aws.describeScaling(scaling.resourceId);
        // Before the count goes to 0, so that no scaling rule brings tasks back while the stage sleeps.
        if (suspended && !allSuspended(suspended)) {
          const what = `suspend the scaling of ${resourceName}`;
          const outcome = await access.mutate(what, (signal) =>
            aws.setScalingSuspended(scaling.resourceId, ALL_SUSPENDED, signal)
          );
          if (outcome.outcome === 'unknown') throw new OutcomeUnknownError(what);
          if (outcome.outcome === 'refused') {
            if (isThrottle(outcome.code)) {
              round.pending.push(resourceName);
            } else if (isAccessDenied(outcome.code)) {
              // The role reaches a scaling target only through the stack's tag, which targets from before 2023 lack.
              // A scheduled action could then start tasks after the database and the NAT instance are gone, so the
              // service keeps running, and so does what it uses.
              await keepServiceRunning(context, entry, UNSUSPENDABLE_SCALING_REASON);
            } else {
              round.refused.push(`AWS refused to ${what} (${outcome.code}).`);
            }
            // The tasks stay until the scaling is suspended.
            continue;
          }
        }
      }
      if (live.desiredCount > 0) {
        await change(access, round, { resourceName, what: `stop the tasks of ${resourceName}` }, (signal) =>
          aws.setServiceDesiredCount(cluster, service, 0, signal)
        );
      } else if (live.runningCount + live.pendingCount > 0) {
        round.pending.push(resourceName);
      } else if (readsTasksOf(settings, resourceName) && (await aws.countUnstoppedTasks(cluster, service)) > 0) {
        stopping.push(resourceName);
      }
    }
    if (round.refused.length) return fail(context, 'going-to-sleep', round.refused.join(' '));
    if (round.pending.length) return waiting(context, `the tasks of ${round.pending.join(', ')} to stop`);
    // ECS takes a task out of `runningCount` as soon as it starts stopping, while its containers still drain requests
    // and finish their work, and may still need the database or the way out to the internet.
    if (stopping.length) {
      const waitedLongEnough = now() >= Date.parse(operation.startedAt) + TASK_STOP_WAIT_MINUTES * 60_000;
      if (!waitedLongEnough) return waiting(context, `the containers of ${stopping.join(', ')} to stop`);
      // Not a failure: the containers had more time than ECS gives them. On record, so that an error of a task's last
      // moments can be explained.
      if (!powerDataOf(access.state()).tasksStillStopping) {
        await access.update((current) =>
          withData(current, { tasksStillStopping: { resourceNames: stopping, at: iso(now()) } })
        );
      }
    }

    // Read again: a service that keeps running took what it uses out of `before`.
    const left = beforeOf(access.state());
    // Its routes were swapped before it turned out to keep running: they go back to it.
    const running = (name: string) => !left.services.some(({ resourceName }) => resourceName === name);
    const keptRoutes: PowerBefore = {
      ...left,
      routes: left.routes.filter(({ resourceName }) => running(resourceName)),
      rules: left.rules.filter(({ resourceName }) => running(resourceName))
    };
    if (keptRoutes.routes.length || keptRoutes.rules.length) {
      await restoreFromWaker(context, keptRoutes, round);
      if (round.refused.length) return fail(context, 'going-to-sleep', round.refused.join(' '));
      if (round.pending.length)
        return waiting(context, `the requests of ${round.pending.join(', ')} to reach it again`);
    }
    // Only now: tasks that are shutting down may still need the database and the way out to the internet.
    const { busy, moving } = await stopDatabases(context, left, round);
    for (const { resourceName, groupName } of left.groups) {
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
        stillBilling: withBusy(data.stillBilling, busy, moving),
        heartbeatAt: iso(at),
        asleepHoursLast7Days: asleepHoursLast7Days(sleeps, at),
        statsAt: iso(at)
      };
      return withData(withOperationFinished(current, { phase: 'asleep', at: iso(at) }), {
        ...next,
        nextChangeAt: nextChangeFor(context, { phase: 'asleep', data: next, nowMs: at })
      });
    });
    return { status: 'done', phase: 'asleep' };
  });
};

/** Settings from before `clusterLogicalId` came with a role that cannot read tasks. */
const readsTasksOf = (settings: StagePowerSettings, resourceName: string) =>
  settings.targets.some(
    (target) => target.kind === 'service' && target.resourceName === resourceName && target.clusterLogicalId
  );

/** What keeps billing, with the databases left running now. One that was left running before and is stopped now leaves. */
const withBusy = (stillBilling: StillBilling[] | undefined, busy: string[], moving: string[]): StillBilling[] => [
  ...busy.map((resourceName) => ({ resourceName, reason: BUSY_DATABASE_REASON, monthlyUsd: null })),
  ...moving.map((resourceName) => ({ resourceName, reason: MOVING_DATABASE_REASON, monthlyUsd: null })),
  ...(stillBilling ?? []).filter(
    ({ resourceName, reason }) =>
      reason !== BUSY_DATABASE_REASON &&
      reason !== MOVING_DATABASE_REASON &&
      !busy.includes(resourceName) &&
      !moving.includes(resourceName)
  )
];

/**
 * Stops the databases listed in `before` that run. Returns the ones that are busy (a backup, maintenance): AWS stops
 * only an `available` database. A database that is gone leaves `before`; one that AWS can no longer stop (someone
 * added a read replica) leaves it too, and the list of what keeps billing says why.
 *
 * Also returns the ones an automatic resize is moving (`movingDatabases`). Stopping one would end a move a person may
 * have approved. It stays in `before`, so the stage check stops it once the move is done; the sleep does not wait.
 */
const stopDatabases = async (
  { aws, access, movingDatabases }: TransitionContext,
  before: PowerBefore,
  round: Round
): Promise<{ busy: string[]; moving: string[] }> => {
  const busy: string[] = [];
  const moving: string[] = [];
  const claimed = new Set(movingDatabases?.() ?? []);
  const databases = [
    ...before.clusters.map(({ resourceName, clusterId }) => ({
      kind: 'clusters' as const,
      resourceName,
      describe: () => aws.describeCluster(clusterId),
      stop: (signal: AbortSignal) => aws.stopCluster(clusterId, signal)
    })),
    ...before.instances.map(({ resourceName, instanceId }) => ({
      kind: 'instances' as const,
      resourceName,
      describe: () => aws.describeInstance(instanceId),
      stop: (signal: AbortSignal) => aws.stopInstance(instanceId, signal)
    }))
  ];
  for (const { kind, resourceName, describe, stop } of databases) {
    const live = await describe();
    if (!live) {
      await access.update((current) => withoutEntry(current, kind, resourceName));
      continue;
    }
    if (live.status === 'stopped') continue;
    if (live.cannotStop) {
      await access.update((current) =>
        withData(withoutEntry(current, kind, resourceName), {
          stillBilling: [
            {
              resourceName,
              reason: `AWS cannot stop this database: ${live.cannotStop}. It keeps running.`,
              monthlyUsd: null
            },
            ...(powerDataOf(current).stillBilling ?? []).filter((entry) => entry.resourceName !== resourceName)
          ],
          keptRunning: withKeptRunning(current, [resourceName])
        })
      );
      continue;
    }
    if (claimed.has(resourceName)) {
      moving.push(resourceName);
    } else if (live.status === 'available') {
      await change(access, round, { resourceName, what: `stop the database ${resourceName}` }, stop);
    } else {
      // `stopping`, or a backup, an upgrade or maintenance in progress: AWS stops only a database that is `available`.
      if (live.status !== 'stopping') busy.push(resourceName);
      round.pending.push(resourceName);
    }
  }
  return { busy, moving };
};

/**
 * A stage that is asleep, with a database the sleep stopped running again: AWS starts a stopped database after seven
 * days, and a database that was busy when the stage went to sleep was left running. Stops those databases and changes
 * nothing else. A service someone started by hand meanwhile keeps running, and what `before` says about it stays.
 */
const restopDatabases = (context: TransitionContext): Promise<TransitionOutcome> =>
  guarded(context, 'asleep', async () => {
    const { access, operation, now } = context;
    const state = await recordOperation(context, context.access.state(), 'asleep');
    const round: Round = { pending: [], refused: [] };
    const { busy, moving } = await stopDatabases(context, beforeOf(state), round);
    if (round.refused.length) return fail(context, 'asleep', round.refused.join(' '));
    const timeIsUp = now() >= Date.parse(operation.dueBy);
    if (round.pending.length && !(timeIsUp && round.pending.every((name) => busy.includes(name)))) {
      if (timeIsUp) return fail(context, 'asleep', `${round.pending.join(', ')} did not stop in time.`);
      return waiting(context, `${round.pending.join(', ')} to stop`);
    }
    const at = now();
    await access.update((current) =>
      withData(withOperationFinished(current, { phase: 'asleep', at: iso(at) }), {
        heartbeatAt: iso(at),
        stillBilling: withBusy(powerDataOf(current).stillBilling, busy, moving)
      })
    );
    return { status: 'done', phase: 'asleep' };
  });

/**
 * Whether the NAT instance of a group forwards traffic: its heartbeat names an instance that is in service now and is
 * fresh. The instance writes it only once forwarding and the outbound check work, so an instance that is in service
 * but still setting up does not count. Settings of earlier versions name no heartbeat: then in service is enough.
 */
const natForwards = async (
  { aws, settings, operation, now }: TransitionContext,
  { resourceName }: SleptGroup,
  live: LiveGroup
) => {
  const target = settings.targets.find((each) => each.kind === 'group' && each.resourceName === resourceName);
  const parameter = target?.kind === 'group' ? target.heartbeatParameter : undefined;
  if (!parameter) return true;
  const beat = await aws.readNatHeartbeat(parameter);
  const freshSince = Math.max(Date.parse(operation.startedAt), now() - NAT_HEARTBEAT_MAX_AGE_MS);
  return Boolean(beat && live.inServiceIds.includes(beat.instanceId) && beat.atMs >= freshSince);
};

/**
 * Before a delete: starts the Aurora clusters that are stopped, because AWS deletes an Aurora cluster only while it
 * runs. Also one that was stopped before the sleep, or by hand. Everything else stays as it is and stays in `before`:
 * CloudFormation deletes a service with no tasks, a stopped RDS instance and an empty instance group as they are, and
 * a delete that does not finish must leave a stage that can still be woken.
 */
const startClustersForDelete = (context: TransitionContext): Promise<TransitionOutcome> => {
  const { aws, settings, access, operation, now } = context;
  const phase = phaseOf(access.state());
  return guarded(context, phase, async () => {
    const state = await recordOperation(context, access.state(), phase);
    const listed = beforeOf(state).clusters;
    const resources = settings.targets.some(({ kind }) => kind === 'cluster') ? await aws.listStackResources() : [];
    const others = settings.targets
      .filter((target) => target.kind === 'cluster')
      .map(({ resourceName, logicalId }) => ({
        resourceName,
        clusterId: resources.find((resource) => resource.logicalId === logicalId)?.physicalId ?? ''
      }))
      .filter(({ clusterId }) => clusterId && !listed.some((entry) => entry.clusterId === clusterId));
    const round: Round = { pending: [], refused: [] };
    for (const { resourceName, clusterId } of [...listed, ...others]) {
      const inBefore = listed.some((entry) => entry.clusterId === clusterId);
      const live = await aws.describeCluster(clusterId);
      if (live?.status === 'stopped') {
        await change(access, round, { resourceName, what: `start the database ${resourceName}` }, (signal) =>
          aws.startCluster(clusterId, signal)
        );
      } else if (live && DATABASE_DOWN.includes(live.status)) {
        round.pending.push(resourceName);
      } else if (inBefore) {
        // Running again, or gone: nothing of it is left to bring back.
        await access.update((current) => withoutEntry(current, 'clusters', resourceName));
      }
    }
    if (round.refused.length) return fail(context, phase, round.refused.join(' '));
    if (round.pending.length) {
      if (now() >= Date.parse(operation.dueBy))
        return fail(context, phase, `${round.pending.join(', ')} did not start in time.`);
      return waiting(context, `${round.pending.join(', ')} to start`);
    }
    const at = now();
    await access.update((current) =>
      withData(withOperationFinished(current, { phase: phaseOf(current), at: iso(at) }), { heartbeatAt: iso(at) })
    );
    return { status: 'done', phase };
  });
};

/**
 * Puts a service's task count and scaling flags back. Returns whether both are back: then only health is left.
 *
 * The count is put back only where it is still the 0 the sleep set. The scaling flags go back flag by flag
 * (`flagsToRestore`). Registering a scaling target can move the task count into the target's bounds, so a count that
 * someone set by hand is read again after the call and put back if AWS moved it.
 */
const restoreService = async (
  { aws, access }: TransitionContext,
  round: Round,
  entry: SleptService,
  live: { desiredCount: number }
): Promise<boolean> => {
  const { resourceName, cluster, service, desiredCount, scaling } = entry;
  if (live.desiredCount === 0 && desiredCount > 0) {
    const outcome = await attempt(access, round, `start the tasks of ${resourceName}`, (signal) =>
      aws.setServiceDesiredCount(cluster, service, desiredCount, signal)
    );
    if (outcome !== 'applied') {
      if (outcome === 'throttled') round.pending.push(resourceName);
      return false;
    }
  }
  if (!scaling) return true;
  const flags = await aws.describeScaling(scaling.resourceId);
  if (!flags) return true;
  const wanted = flagsToRestore(scaling.suspended, flags);
  if (sameFlags(wanted, flags)) return true;
  const countBefore = (await aws.describeService(cluster, service))?.desiredCount;
  const outcome = await attempt(access, round, `resume the scaling of ${resourceName}`, (signal) =>
    aws.setScalingSuspended(scaling.resourceId, wanted, signal)
  );
  if (outcome !== 'applied') {
    if (outcome === 'throttled') round.pending.push(resourceName);
    return false;
  }
  const countAfter = (await aws.describeService(cluster, service))?.desiredCount;
  if (countBefore !== undefined && countAfter !== undefined && countAfter !== countBefore) {
    const putBack = await attempt(
      access,
      round,
      `set the task count of ${resourceName} back to ${countBefore}`,
      (signal) => aws.setServiceDesiredCount(cluster, service, countBefore, signal)
    );
    if (putBack !== 'applied') {
      if (putBack === 'throttled') round.pending.push(resourceName);
      return false;
    }
  }
  return true;
};

/**
 * One round of waking: instance groups and databases first, and once the databases run and the NAT instances forward
 * traffic, the services' task counts and scaling flags. See `WakeMode` for how far it goes.
 */
export const advanceWake = async (context: TransitionContext & { mode?: WakeMode }): Promise<TransitionOutcome> => {
  const { aws, access, operation, now, mode = 'full' } = context;
  let state = access.state();
  if (notWanted(context, state, 'awake')) return { status: 'superseded' };
  if (mode === 'delete') return startClustersForDelete(context);
  // Awake with nothing to put back: asking again changes nothing, not even since when the stage is awake.
  if (state?.phase === 'awake' && !state.operation && isEmptyBefore(beforeOf(state)))
    return { status: 'done', phase: 'awake' };
  if (!state) return { status: 'done', phase: 'awake' };

  return guarded(context, 'waking', async () => {
    state = await recordOperation(context, state, 'waking');
    const before = beforeOf(state);
    const round: Round = { pending: [], refused: [] };
    const drop = async (kind: keyof PowerBefore, resourceName: string) => {
      await access.update((current) => withoutEntry(current, kind, resourceName));
    };
    const overdue = () => now() >= Date.parse(operation.dueBy);

    const wakeGroup = async (group: SleptGroup) => {
      const { resourceName, groupName, minSize, desiredCapacity, use } = group;
      const live = await aws.describeGroup(groupName);
      if (!live) return drop('groups', resourceName);
      // Still the size the sleep set. Any other size is someone else's and stays.
      if (live.minSize === 0 && live.desiredCapacity === 0) {
        await change(access, round, { resourceName, what: `start ${resourceName}` }, (signal) =>
          aws.setGroupSize(groupName, { minSize, desiredCapacity }, signal)
        );
      } else if (live.inService < Math.min(live.desiredCapacity, desiredCapacity)) round.pending.push(resourceName);
      else if (use === 'nat' && !(await natForwards(context, group, live))) round.pending.push(resourceName);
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
      await wakeDatabase('instances', resourceName, await aws.describeInstance(instanceId), (signal) =>
        aws.startInstance(instanceId, signal)
      );
    }
    if (round.refused.length) return fail(context, 'waking', round.refused.join(' '));
    if (round.pending.length) {
      if (overdue()) return fail(context, 'waking', `${round.pending.join(', ')} did not start in time.`);
      return waiting(context, `${round.pending.join(', ')} to start`);
    }

    // The databases run and the way out to the internet works: now the tasks can start and connect. Counts and
    // scaling come back at once; only the report that the stage is awake waits for the services to be healthy.
    const spotShort: string[] = [];
    for (const entry of before.services as SleptService[]) {
      const { resourceName, cluster, service } = entry;
      const live = await aws.describeService(cluster, service);
      if (!live) {
        await drop('services', resourceName);
        continue;
      }
      if (!(await restoreService(context, round, entry, live))) continue;
      if (mode === 'full') {
        const current = (await aws.describeService(cluster, service)) ?? live;
        const healthy =
          current.steady &&
          (!current.targetGroupArns.length || (await aws.countUnhealthyTargets(current.targetGroupArns)) === 0);
        if (!healthy) {
          round.pending.push(resourceName);
          if (
            current.spotCapacityShortAt &&
            Date.parse(current.spotCapacityShortAt) >= Date.parse(operation.startedAt)
          ) {
            spotShort.push(resourceName);
          }
          continue;
        }
      }
      await drop('services', resourceName);
    }
    if (round.refused.length) return fail(context, 'waking', round.refused.join(' '));
    if (round.pending.length) {
      if (overdue()) {
        return fail(
          context,
          'waking',
          spotShort.length
            ? `AWS had no Fargate Spot capacity for ${spotShort.join(', ')}, so it did not start in time. Stacktape keeps trying.`
            : `${round.pending.join(', ')} did not become healthy in time.`
        );
      }
      const shortage = powerDataOf(access.state()).spotShortage;
      return waiting(context, `${round.pending.join(', ')} to be healthy`, {
        spotShortage: spotShort.length ? { at: shortage?.at ?? iso(now()), resourceNames: spotShort } : undefined
      });
    }

    // Last, the routes go back to the services. In a full wake once the services answer, and one round after the last
    // one became healthy: a task that passed its checks a moment ago may not take requests yet. Before a deploy right
    // away: CloudFormation compares the new template with its own, not with the live routes, and would leave a route
    // that leads to the waker as it is.
    if (before.routes.length || before.rules.length) {
      if (mode === 'full' && before.services.length) return waiting(context, 'the services to settle');
      await restoreFromWaker(context, before, round);
      if (round.refused.length) return fail(context, 'waking', round.refused.join(' '));
      if (round.pending.length)
        return waiting(context, `the requests of ${round.pending.join(', ')} to reach it again`);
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
        // Only for a full wake of a stage that slept: how long until the stage could be used again.
        ...(slept &&
          mode === 'full' && { lastWakeSeconds: Math.max(0, Math.round((at - Date.parse(startedAt)) / 1000)) }),
        ...(slept &&
          mode === 'full' && {
            lastWake: {
              by: data.request?.target === 'awake' ? data.request.source : (data.why ?? 'manual'),
              at: iso(at),
              seconds: Math.max(0, Math.round((at - Date.parse(startedAt)) / 1000))
            }
          }),
        spotShortage: undefined,
        asleepHoursLast7Days: asleepHoursLast7Days(sleeps, at),
        statsAt: iso(at),
        heartbeatAt: iso(at)
      };
      return withData(withBefore(withOperationFinished(current, { phase: 'awake', at: iso(at) }), EMPTY_BEFORE), {
        ...next,
        nextChangeAt: nextChangeFor(context, { phase: 'awake', data: next, nowMs: at })
      });
    });
    const { lastWakeSeconds, sleeps } = powerDataOf(finished);
    // For the long-term numbers. A wake that worked has not failed because CloudWatch did not take a number.
    if (mode === 'full' && sleeps?.at(-1)?.to === iso(at) && lastWakeSeconds !== undefined) {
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
