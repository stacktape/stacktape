/**
 * What the CLI, the stage check and the `stage-power` workflow agree on: the feature's entry in the settings record,
 * its part of the state record, and the input of a run.
 *
 * Kept apart from the workflow's code, which the CLI must not load. The Console reads the state record too; the fields
 * it shows are named in `PowerData`.
 */

export const STAGE_POWER_FEATURE = 'stage-power';

/** A run does one of these and ends. Nothing else is read from a run's input, except the ID of a recorded request. */
export const POWER_ACTIONS = ['sleep', 'wake'] as const;
export type PowerAction = (typeof POWER_ACTIONS)[number];

/** Where the stage's resources are. The state record's `phase`. */
export type PowerPhase = 'awake' | 'going-to-sleep' | 'asleep' | 'waking';

export const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** `sleep.awakeHours` with its defaults filled in. */
export type AwakeHours = {
  /** An IANA time zone, for example `Europe/Prague`. */
  timezone: string;
  /** The days a window starts on. */
  days: Weekday[];
  /** `HH:MM`, 24-hour clock, in the time zone. */
  from: string;
  /** `HH:MM`, or `24:00` for the end of the day. Earlier than `from` means the window ends on the next day. */
  to: string;
};

/**
 * Something a sleep stops, named by its CloudFormation logical ID. The workflow finds the AWS resource behind it by
 * asking CloudFormation for the stack's resources, so it can only ever name a resource of its own stack.
 */
export type PowerTarget =
  /**
   * A Fargate service with rolling updates: its desired count goes to 0. `needs` names the other targets it uses (the
   * databases it connects to, the NAT instances of its subnets). A service that cannot be stopped keeps those running.
   * Absent in settings of earlier versions: such a service keeps every database and NAT instance running.
   *
   * `clusterLogicalId` is the ECS cluster the service runs in. The workflow may read that cluster's tasks, to wait
   * until the containers of tasks that are stopping have stopped. Absent in settings of earlier versions: the sleep
   * then goes by the service's task counts alone.
   */
  | { kind: 'service'; resourceName: string; logicalId: string; needs?: string[]; clusterLogicalId?: string }
  /** An Aurora cluster that does not pause by itself: stopped. */
  | { kind: 'cluster'; resourceName: string; logicalId: string }
  /** An RDS instance: stopped. */
  | { kind: 'instance'; resourceName: string; logicalId: string }
  /**
   * The Auto Scaling group of a NAT instance or a bastion: its size goes to 0. A NAT instance writes a heartbeat to
   * the SSM parameter `heartbeatParameter` once it forwards traffic; a wake waits for one from the new instance.
   */
  | { kind: 'group'; resourceName: string; logicalId: string; use: 'nat' | 'bastion'; heartbeatParameter?: string };

/**
 * An SQS queue that a service the sleep stops reads from (`connectTo`). Messages wait in it while the stage sleeps,
 * and SQS deletes a message once it is older than the queue's retention. The stage check wakes the stage before the
 * oldest one gets that old.
 */
export type WatchedQueue = {
  resourceName: string;
  /** The queue's name, the dimension of its CloudWatch metrics. */
  queueName: string;
  /**
   * For `GetQueueAttributes`: how many messages wait, also when CloudWatch has no datapoint (SQS stops publishing the
   * metrics of a queue nobody touched for six hours). Absent in settings of earlier versions.
   */
  queueUrl?: string;
  /** `MessageRetentionPeriod`: how long SQS keeps a message. */
  retentionSeconds: number;
  /** The services that read from it. */
  consumers: string[];
};

/** A resource that keeps costing money while the stage is asleep, and why. `monthlyUsd` is `null` when unknown. */
export type StillBilling = { resourceName: string; reason: string; monthlyUsd: number | null };

/**
 * The longest name and reason of a `StillBilling` entry the Console reads (`stage-controls.ts` in the Console). The
 * sleep writes longer ones cut to these lengths, so a long reason never makes the Console refuse the stage's record,
 * which also holds spend protection's Undo and the database approvals.
 */
export const STILL_BILLING_TEXT_LIMITS = { resourceName: 200, reason: 300 } as const;

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export const withinTextLimits = ({ resourceName, reason, monthlyUsd }: StillBilling): StillBilling => ({
  resourceName: cut(resourceName, STILL_BILLING_TEXT_LIMITS.resourceName),
  reason: cut(reason, STILL_BILLING_TEXT_LIMITS.reason),
  monthlyUsd
});

/**
 * A route or a load balancer rule that sends requests to a service the sleep stops, and the waker's counterpart that
 * the deploy created next to it. A sleep points the route at the waker before the service's tasks stop; a wake points
 * it back once the service is healthy. All names are CloudFormation logical IDs of this stack.
 */
export type VisitSwap =
  | {
      kind: 'http-api-route';
      /** The service the route leads to. */
      resourceName: string;
      apiLogicalId: string;
      routeLogicalId: string;
      integrationLogicalId: string;
      wakerIntegrationLogicalId: string;
    }
  | {
      kind: 'listener-rule';
      resourceName: string;
      ruleLogicalId: string;
      targetGroupLogicalId: string;
      wakerTargetGroupLogicalId: string;
    };

/**
 * `sleep.whenIdle` as the deploy resolved it. The stage check finds where requests reach the stage in the stack itself
 * (every HTTP API, application load balancer, function URL and CloudFront distribution), so they are not listed here.
 */
export type WhenIdleSettings = {
  afterMinutes: number;
  /**
   * Requests a minute that count as no traffic: the probes of the uptime checks in the config. Every other request
   * counts as use.
   */
  backgroundRequestsPerMinute: number;
  /**
   * The SQS queues the services the sleep stops connect to. Messages in them, and messages received or deleted in the
   * idle window, keep the stage awake; messages in them wake it.
   */
  queues: { resourceName: string; logicalId: string }[];
  swaps: VisitSwap[];
};

/** `sleep.whenIdle.afterMinutes` when the config says `true`, and the smallest value allowed. */
export const DEFAULT_IDLE_MINUTES = 30;
export const MIN_IDLE_MINUTES = 10;
export const MAX_IDLE_MINUTES = 24 * 60;
/**
 * The shortest retention of a queue whose workers a sleep stops, scheduled, idle or by hand. A message that arrives just
 * after a check waits up to 5 minutes for the next one, and the slowest wake measured took about 6 minutes; an hour
 * leaves a wide margin.
 */
export const MIN_SLEEP_QUEUE_RETENTION_SECONDS = 3600;

/**
 * The waker's environment. `awsNameTargetGroups`: comma-separated names of the waker's target groups in load balancers
 * whose AWS address (`*.elb.amazonaws.com`) is an address people and the stack's own functions use: internal load
 * balancers, and load balancers whose `domain` parameter is that address. A request to such an address wakes the stage.
 */
export const STAGE_WAKER_ENV = { awsNameTargetGroups: 'STP_STAGE_WAKER_AWS_NAME_TARGET_GROUPS' } as const;
/** How many requests the waker answers at once. More wait in line or get a `503` from AWS: the stage is asleep anyway. */
export const STAGE_WAKER_RESERVED_CONCURRENCY = 5;

/**
 * How long a wake takes, measured on AWS (eu-west-1, December 2026), for the waking page when the stage has not woken
 * before: containers behind an HTTP API (96 s from the visit to the application's first answer), and a stage with a
 * stopped RDS PostgreSQL `db.t4g.micro` behind a load balancer (299 and 340 s). The page uses the stage's own last wake
 * when there is one.
 */
export const EXPECTED_WAKE_SECONDS = { containers: 100, database: 320 } as const;

/** The feature's entry in the settings record. Written by the deploy (`stagePowerFeature.settings`). */
export type StagePowerSettings = {
  /** Absent: no schedule. The stage sleeps and wakes only when asked. */
  awakeHours?: AwakeHours;
  /** Absent: the stage does not sleep by itself when nobody uses it. */
  whenIdle?: WhenIdleSettings;
  targets: PowerTarget[];
  /** What a sleep leaves running, as the config says it at deploy time. */
  stillBilling: StillBilling[];
  /** The queues that services the sleep stops read from. Absent when there are none. */
  queues?: WatchedQueue[];
  /**
   * Test only: AWS identities to act on instead of the stack's own, to prove that the workflow's role refuses another
   * stack's resources. Never set by a real deploy.
   */
  foreignTargets?: {
    service?: { cluster: string; service: string };
    cluster?: string;
    instance?: string;
    group?: string;
    scalableTarget?: string;
  };
};

/** How long a wake by hand or by a deploy keeps the stage awake, whatever the schedule says. */
export const WAKE_HOLD_MINUTES = 120;
/** How long a wake for a queue keeps the stage awake, so its workers can work through the queue. */
export const QUEUE_WAKE_HOLD_MINUTES = 30;

/**
 * Why the stage is, or should be, awake or asleep.
 *
 * - `schedule`: `awakeHours`.
 * - `manual`: `stacktape stage sleep|wake`, the Console's button, or `stacktape database resize` waking a stage first.
 * - `deploy`: a deploy, rollback or `dev` update woke the stage before it changed the stack.
 * - `production`: the stage counts as production, where nothing sleeps: its deployed settings say so, or the state
 *   record does (`StageStateRecord.production`, after a rollback brought sleep back to a stage that is production now).
 * - `queue`: the oldest message of a queue that a stopped service reads from is close to the queue's retention.
 * - `idle`: nobody used the stage for `whenIdle.afterMinutes`.
 * - `visit`: someone opened the stage's address while it slept.
 * - `work`: a message arrived in the queue of a worker that sleeps (`whenIdle`).
 */
export type PowerSource = 'schedule' | 'manual' | 'deploy' | 'production' | 'queue' | 'idle' | 'visit' | 'work';

/**
 * The newest request to sleep or wake. It is written before a run is started for it, so a request is never lost
 * because no run was ready. A run started with a request's ID stops when a newer request has replaced it.
 */
export type PowerRequest = {
  /** Also the `subjectId` of the runs started for it. */
  id: string;
  target: 'awake' | 'asleep';
  source: PowerSource;
  at: string;
  /**
   * `databases`: stop again the databases a sleep stopped that are running again (AWS starts a stopped database after
   * seven days), and change nothing else. Set by the stage check on a stage that is asleep.
   */
  scope?: 'databases';
};

export type SleptService = {
  resourceName: string;
  /** The cluster's name and the service's ARN. */
  cluster: string;
  service: string;
  desiredCount: number;
  /** Present when the service has a scaling target. The three flags as they were before the sleep suspended all. */
  scaling?: {
    resourceId: string;
    suspended: { dynamicScalingIn: boolean; dynamicScalingOut: boolean; scheduledScaling: boolean };
  };
};
export type SleptCluster = { resourceName: string; clusterId: string };
export type SleptInstance = { resourceName: string; instanceId: string };
export type SleptGroup = {
  resourceName: string;
  groupName: string;
  use: 'nat' | 'bastion';
  minSize: number;
  desiredCapacity: number;
};
/** An HTTP API route the sleep pointed at the waker. Targets are `integrations/<id>`. */
export type SwappedRoute = {
  resourceName: string;
  apiId: string;
  routeId: string;
  target: string;
  wakerTarget: string;
};
/** A load balancer rule the sleep pointed at the waker's target group. */
export type SwappedRule = {
  resourceName: string;
  ruleArn: string;
  targetGroupArn: string;
  wakerTargetGroupArn: string;
};

/**
 * The state record's `before`: what a sleep changed and what was there. An entry is written before its resource is
 * changed and removed when a wake has put the resource back, so whatever is listed here is not back yet.
 */
export type PowerBefore = {
  services: SleptService[];
  clusters: SleptCluster[];
  instances: SleptInstance[];
  groups: SleptGroup[];
  /** `whenIdle`. Absent in a record written before `whenIdle` existed, and read as empty (`beforeOf`). */
  routes: SwappedRoute[];
  rules: SwappedRule[];
};

/** A finished or running sleep, for the hours asleep. `to` is absent while the stage is still asleep. */
export type SleepInterval = { from: string; to?: string };

/**
 * The state record's `data` for this feature. The Console shows `since`, `nextChangeAt`, `nextAwakeHoursAt`,
 * `heldAwakeUntil`, `idleAfterMinutes`, `asleepHoursLast7Days`, `lastWakeSeconds` and `stillBilling`.
 */
export type PowerData = {
  /** When the stage entered its current phase. */
  since?: string;
  /** What put the stage into its current phase. */
  why?: PowerSource;
  request?: PowerRequest;
  /** How many runs were started for `request`, and when the last one was. */
  attempt?: number;
  attemptAt?: string;
  /** A wake by hand or by a deploy holds the stage awake until then. */
  heldAwakeUntil?: string | null;
  /** A sleep by hand holds the stage asleep until then: the next time the schedule would wake it. */
  heldAsleepUntil?: string | null;
  /** The next change the schedule or a hold will make. `null` when none is planned. */
  nextChangeAt?: string | null;
  /**
   * When the awake hours next start, `null` without awake hours (or when they never end). Written by the stage check
   * with the numbers below, so the Console can say until when a sleep by hand lasts before anyone asks for one.
   */
  nextAwakeHoursAt?: string | null;
  /** Written by a run after every step, so the stage check can tell a run that is working from one that died. */
  heartbeatAt?: string;
  /** How long the last wake took, from its start to healthy services. */
  lastWakeSeconds?: number;
  /** The last wake of a stage that slept: what asked for it, when it finished, and how long it took. */
  lastWake?: { by: PowerSource; at: string; seconds: number };
  /**
   * `whenIdle`: the first check that watched the stage for traffic. Before `afterMinutes` have passed since then, the
   * stage does not count as unused. Only for a stage that has not changed state since `whenIdle` was turned on.
   */
  idleWatchSince?: string;
  /**
   * `whenIdle.afterMinutes` of the deployed settings, `null` without `whenIdle`. Written by the stage check, so the
   * Console can say that an awake stage sleeps only once nobody has used it for that long, not at `nextChangeAt`.
   */
  idleAfterMinutes?: number | null;
  /** While a wake waits for Fargate Spot capacity that AWS does not have: since when, and for which services. */
  spotShortage?: { at: string; resourceNames: string[] };
  /** Hours asleep in the last 7 days, the current sleep included up to `statsAt`. */
  asleepHoursLast7Days?: number;
  statsAt?: string;
  /** The sleeps of the last days, oldest first. */
  sleeps?: SleepInterval[];
  /** What keeps billing in the current or the last sleep. Never empty: a sleeping stage is not free. */
  stillBilling?: StillBilling[];
  /**
   * The targets of the settings that the current or the last sleep left running, by resource name. `stillBilling`
   * says why. While the stage sleeps, the stage check reports each of them in `KeptRunningSeconds`, so a preview's
   * receipt counts their hours as awake.
   */
  keptRunning?: string[];
  /**
   * The stage check failed this many ticks in a row, since then. After three, the check records a `failure`, which
   * the foundation reports. Removed by the next tick that works.
   */
  checkFailures?: { count: number; since: string; error: string };
  /**
   * The services whose tasks were still stopping when this sleep stopped the databases and NAT instances anyway,
   * because `TASK_STOP_WAIT_MINUTES` had passed since the sleep began. Set by the sleep it happened in, removed when
   * the next sleep begins.
   */
  tasksStillStopping?: { resourceNames: string[]; at: string };
};

/**
 * How long a sleep waits for the containers of its stopped services to stop before it stops the databases and NAT
 * instances they may use. ECS takes a task out of `runningCount` as soon as it starts stopping, while its containers
 * still run: the load balancer drains it (30 seconds) and the containers get up to 2 minutes to exit.
 */
export const TASK_STOP_WAIT_MINUTES = 10;

/** Run IDs carry what the run is for, so the same decision never starts two runs: `sleep-20261201T180000Z-1`. */
export const powerRunId = ({ action, cycle, attempt }: { action: PowerAction; cycle: string; attempt: number }) =>
  `${action}-${cycle}-${attempt}`;

/** `20261201T180000Z`: a time as it appears in a run ID or a request ID. */
export const compactTime = (time: Date | number | string) =>
  new Date(time).toISOString().slice(0, 19).replace(/[-:]/g, '').concat('Z');

/**
 * The run ID of an attempt for a request. The request's ID ends with the time its decision holds from. A re-stop of
 * databases is named `restop-…`.
 */
export const runIdFor = (request: PowerRequest, attempt: number) => {
  const cycle = request.id.slice(request.id.lastIndexOf('-') + 1);
  if (request.scope === 'databases') return `restop-${cycle}-${attempt}`;
  return powerRunId({ action: request.target === 'asleep' ? 'sleep' : 'wake', cycle, attempt });
};

export const targetOf = (action: PowerAction): PowerRequest['target'] => (action === 'sleep' ? 'asleep' : 'awake');
export const actionFor = (target: PowerRequest['target']): PowerAction => (target === 'asleep' ? 'sleep' : 'wake');

/**
 * The CloudWatch metrics of this feature, namespace `Stacktape/Cost`, dimension `Stack`. `KeptRunningSeconds` also has
 * `Resource`: one series for each target a sleep left running, written only while the stage sleeps with it running.
 */
export const POWER_METRIC_NAMESPACE = 'Stacktape/Cost';
export const POWER_METRICS = {
  asleepSeconds: 'AsleepSeconds',
  wakeSeconds: 'WakeSeconds',
  keptRunningSeconds: 'KeptRunningSeconds'
} as const;
