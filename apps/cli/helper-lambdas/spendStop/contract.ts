/**
 * What the CLI, the `spend` stage check and the `spend-stop` workflow share. Kept apart from the workflow's code, which
 * the CLI must not load.
 *
 * Spend protection may promise two things: an alert when one resource spends far above its own normal, usually within
 * 10–20 minutes, and a stop for causes that can be stopped without losing work. It never promises a bound on the bill.
 *
 * Everything here is read by code that already runs in customers' accounts. A run keeps the version that started it,
 * so a change must stay readable by the previous version until its runs have ended.
 */

import { createHash } from 'node:crypto';

export const SPEND_FEATURE = 'spend-stop' as const;

/**
 * What a run may be started with. Nothing else in a run's input is read, and nothing a run's input says can approve,
 * refuse or undo a stop: a person does that by answering the run's own callbacks (`SPEND_CALLBACKS`), which needs the
 * separate IAM permission `lambda:SendDurableExecutionCallbackSuccess`.
 *
 * - `stop`: carry out a stop the stage check proposed and recorded. Only the check starts it, with the generation it
 *   decided on (`authorizedBy`); a `stop` without one is refused. A stop that needs a person waits for the `approval`
 *   callback.
 * - `expire`: end a stop whose end time has passed. It does nothing before that time, so anyone may start it.
 */
export const SPEND_ACTIONS = ['stop', 'expire'] as const;
export type SpendAction = (typeof SPEND_ACTIONS)[number];

/** The callbacks a stop's run waits on. The CLI and the Console answer them; their result names the plan. */
export const SPEND_CALLBACKS = { approval: 'approval', undo: 'undo' } as const;

/** What a person sends as a callback's result: the plan they saw. A result for another plan is refused. */
export type SpendCallbackResult = { planId: string };

/** The ways to stop a cause, in the order of how safely they can be undone. */
export type SpendLever =
  /** Lever 1: disable a function's only trigger, a queue of this stack. Messages wait in the queue. */
  | 'disable-trigger'
  /** Lever 3: set a function's reserved concurrency to 0. Every trigger is throttled. Always asks. */
  | 'zero-concurrency';

/**
 * The levers this version can carry out and undo. Lever 2 (`cap-tasks`, lowering a container service's maximum number
 * of tasks) was removed before 4.1.0; a stop of it that a development build recorded is dropped when the record is read
 * (`readSpendData`).
 */
export const SPEND_LEVERS: readonly SpendLever[] = ['disable-trigger', 'zero-concurrency'];

/** What a meter measures. Each has its own formula and its own list of what it does not count (`meters.ts`). */
export type SpendMeter =
  | 'lambda'
  | 'fargate'
  | 'aurora-acu'
  | 'dynamodb-requests'
  | 'http-api-requests'
  | 'log-ingestion'
  | 'nat-data'
  | 'cdn-data';

/** The meters whose spend rarely names one producer. They raise an alert and never a stop. */
export const ALERT_ONLY_METERS: readonly SpendMeter[] = [
  'aurora-acu',
  'dynamodb-requests',
  'http-api-requests',
  'log-ingestion',
  'nat-data',
  'cdn-data'
];

/** The meters whose estimate is approximate (says so in the alert). */
export const APPROXIMATE_METERS: readonly SpendMeter[] = ['fargate'];

export type SpendTrigger = {
  /** The event source mapping's logical ID. Its UUID is read from CloudFormation at run time. */
  mappingLogicalId: string;
  source: 'sqs' | 'kinesis' | 'dynamodb';
  /** The source's ARN when the config names it directly; otherwise its logical ID in this stack. */
  sourceArn?: string;
  sourceLogicalId?: string;
};

/**
 * One resource the check watches, as the deploy describes it. Identities are CloudFormation logical IDs: the check and
 * the workflow read the physical IDs from the stack (`ListStackResources`), so the record stays plain JSON and a
 * replaced resource is noticed.
 */
export type SpendSubject =
  | {
      meter: 'lambda';
      resourceName: string;
      functionName: string;
      functionLogicalId: string;
      memoryMb: number;
      arm: boolean;
      /** Lever 3 is never offered for a function with provisioned concurrency. */
      provisionedConcurrency: boolean;
      /** Queue and stream triggers. */
      triggers: SpendTrigger[];
      /**
       * Every other way the function is invoked: its other event types, a function URL, and the resources whose
       * `connectTo` names it. A function with any of these is never stopped without a person.
       */
      otherIngress: string[];
      /** It answers public requests (HTTP API, load balancer, WebSocket, function URL). */
      publicIngress: boolean;
    }
  | {
      meter: 'fargate';
      resourceName: string;
      clusterLogicalId: string;
      serviceLogicalId: string;
      /** Present when the service scales between a minimum and a maximum. Its alert names the maximum. */
      scaling: { minInstances: number; maxInstances: number } | null;
      vcpu: number;
      memoryGb: number;
      arm: boolean;
    }
  | { meter: 'aurora-acu'; resourceName: string; instanceLogicalIds: string[] }
  | { meter: 'dynamodb-requests'; resourceName: string; tableLogicalId: string }
  | { meter: 'http-api-requests'; resourceName: string; apiLogicalId: string }
  | { meter: 'log-ingestion'; resourceName: string; logGroupLogicalIds: string[] };

/**
 * Unit list prices in USD for the stack's region, from the price snapshot on the deploying machine. A price that the
 * snapshot does not have is `null`, and the meters that need it estimate nothing.
 */
export type SpendUnitPrices = {
  /** ISO date of the prices. */
  asOf: string;
  /** Where they came from: the AWS price snapshot (`@stacktape/pricing/snapshot`). */
  source: 'snapshot';
  lambdaGbSecond: { x86: number | null; arm: number | null };
  lambdaRequest: number | null;
  fargateVcpuHour: { x86: number | null; arm: number | null };
  fargateGbHour: { x86: number | null; arm: number | null };
  auroraAcuHour: number | null;
  dynamoDbWriteRequestUnit: number | null;
  dynamoDbReadRequestUnit: number | null;
  httpApiRequest: number | null;
  logIngestionGb: number | null;
  natGatewayGb: number | null;
  /** Data transfer out of AWS to the internet, first tier. */
  internetEgressGb: number | null;
  /** CloudFront data transfer out, the lowest regional rate (North America and Europe). */
  cdnGb: number | null;
};

/** The feature's entry in the stage's settings record. */
export type SpendProtectionSettings = {
  /** `null` when `alarm: false`: nothing is alerted and nothing is stopped. */
  alarm: { timesNormal: number; minimumUsdPerHour: number } | null;
  /** As configured. Left out, lever 1 runs without a person on a positively non-production stage only. */
  stop?: 'never' | 'ask' | 'automatic';
  subjects: SpendSubject[];
  /** NAT gateways and CloudFront distributions of the stack are found at run time by their type. */
  discover: ('nat-data' | 'cdn-data')[];
  prices: SpendUnitPrices;
  /** The schedule group that ends lever-1 stops by itself (`${stackName}-spend`). */
  scheduleGroupName?: string;
  /** Test only: lever 3 of this resource acts on a function of another stack, which the role must be refused on. */
  testForeignTarget?: { resourceName: string; functionName: string };
  /** Test only: the longest a stop lasts, in minutes, instead of 24 hours. Never set by a config. */
  testMaxStopMinutes?: number;
};

/**
 * Whether a lever may run without a person, from the deployed settings alone. Only lever 1, which this stack can undo
 * exactly and whose messages wait in its own queue; lever 3 always asks.
 */
export const mayStopWithoutPerson = ({
  lever,
  stop,
  positivelyNonProduction
}: {
  lever: SpendLever;
  stop: SpendProtectionSettings['stop'];
  positivelyNonProduction: boolean;
}) => {
  if (lever !== 'disable-trigger' || stop === 'never' || stop === 'ask') return false;
  return stop === 'automatic' || positivelyNonProduction;
};

/** A time a resource spent far above its normal. One per resource and meter while it lasts. */
export type SpendEvent = {
  eventId: string;
  resourceName: string;
  meter: SpendMeter;
  /** The start of the first complete five-minute window above the alert level. */
  since: string;
  /** The estimate of the last complete window, in USD an hour. */
  usdPerHourNow: number;
  /** The highest window estimate while the event lasted. */
  peakUsdPerHour: number;
  /** The resource's normal: `null` while it has too little history, when only the absolute rule applies. */
  normalUsdPerHour: number | null;
  /** The level it crossed. */
  alertAtUsdPerHour: number;
  /** The last deploy before `since`, when the CLI recorded one. */
  deployBefore: { at: string; operation: string } | null;
  /** When the alert went out. */
  alertedAt: string | null;
  /** When the message that the spend is back under the level went out. */
  endAlertedAt: string | null;
  /** When the spending was back under the level, or the event was closed (`null` while it lasts). */
  endedAt: string | null;
  /** The stop proposed or taken for it, if any. */
  stopId: string | null;
  /** Why there is no stop, in plain words, when there is none. */
  noStopReason: string | null;
  /** Plain words about how it ended, for example that a deploy closed it. */
  note?: string | null;
};

/**
 * What a stop is about: the exact resource, the release and the policy it was proposed under. A stop is carried out
 * only while all of it still holds; a deploy, a rollback, a replaced resource or a changed policy makes it void.
 */
export type SpendPlan = {
  /** A hash of everything below. A person's approval names it. */
  planId: string;
  settingsRevision: string;
  generation: number;
  lever: SpendLever;
  /** The physical identities the stop acts on, as the stack named them when the stop was proposed. */
  targets: { logicalId: string; physicalId: string }[];
  stop?: SpendProtectionSettings['stop'];
  positivelyNonProduction: boolean;
  automatic: boolean;
};

/** What a stop changed, so undo can restore exactly that, item by item. Recorded before the change. */
export type SpendStopBefore =
  | {
      lever: 'disable-trigger';
      mappings: { uuid: string; logicalId: string; state: string; restored: boolean }[];
    }
  | {
      lever: 'zero-concurrency';
      functionName: string;
      /** Whether reserved concurrency was set before, and its value. Absent is restored with `DeleteFunctionConcurrency`. */
      reservedConcurrency: number | null;
      restored: boolean;
      /** Plain words when the restore had to differ: AWS refused the old value, so the function was left unreserved. */
      fallback?: string;
    };

/**
 * A stop: proposed by the check, carried out by its own run (after a person's approval where needed), ended by a
 * person, by its end time, or by a deploy that changed or replaced the resource.
 *
 * `state` keeps to the three values the Console reads: `released` means it is no longer in effect or no longer offered,
 * and `endedBy` says why.
 */
export type SpendStop = {
  stopId: string;
  eventId: string;
  resourceName: string;
  meter: SpendMeter;
  lever: SpendLever;
  state: 'proposed' | 'active' | 'released';
  /** Whether the settings allowed it to run without a person when it was proposed. */
  automatic: boolean;
  plan: SpendPlan;
  /** The run that carries it. A second run for the same stop is refused. */
  runArn: string | null;
  /** The callback the run waits on now: `approval` for a proposal, `undo` for an active stop. */
  awaiting: 'approval' | 'undo' | null;
  proposedAt: string;
  /** Set when the stop took effect. */
  startedAt: string | null;
  /**
   * A proposal: when it stops being offered. An active stop: when it ends by itself and what was there is restored.
   * For a disabled queue trigger it comes well before the queue's oldest message would expire.
   */
  expiresAt: string | null;
  /** Lever 1: the one-time EventBridge Scheduler entry that ends the stop at `expiresAt` by itself. */
  scheduleName: string | null;
  /** The estimate when it was proposed, in USD an hour. */
  estimatedUsdPerHour: number;
  /** What waits while the stop is active. Updated by the check. */
  heldBack: { messagesWaiting: number | null; description: string } | null;
  /**
   * A projection, not a measurement: the rate when the stop started times the hours it has been active. Updated by
   * the check while the stop is active.
   */
  projectedUsdNotSpent: number | null;
  before: SpendStopBefore | null;
  approvedAt: string | null;
  endedAt: string | null;
  endedBy:
    | 'person'
    | 'expiry'
    | 'rejected'
    | 'not-answered'
    | 'refused'
    | 'void'
    | 'deploy'
    | 'replaced'
    | 'stage-type'
    | 'feature-off'
    | null;
  /** Plain words about how it ended or why it was refused, for example that the queue could not hold messages long enough. */
  note: string | null;
  /**
   * After a stop ends, no new automatic stop for the same resource until two complete windows after its end were under
   * the alert level: the backlog it held back drains first.
   */
  recovered?: boolean;
  /**
   * When the follow-up alert went out that says a person can now answer this proposal. Set only for a proposal that
   * came after its event's first alert; a proposal that the first alert already named needs no follow-up.
   */
  offerAlertedAt?: string | null;
};

/** The resource's normal, recomputed about once an hour from CloudWatch's history. */
export type SpendBaseline = {
  /** The 99th percentile of its five-minute estimates over the last 7 days, outside earlier events. */
  usdPerHour: number;
  /** How far back its history goes: to the check's first sight of this physical resource at this shape. */
  historyHours: number;
  computedAt: string;
};

/** The feature's `data` in the state record. */
export type SpendData = {
  formatVersion: 1;
  events: SpendEvent[];
  stops: SpendStop[];
  baselines: Record<string, SpendBaseline>;
  /** When the check first saw each subject at its current physical identity and shape (key: `<resourceName>:<meter>`). */
  firstSeen: Record<string, string>;
  /** The physical identity and shape each subject had when it was first seen; a change restarts its history. */
  identities?: Record<string, string>;
  /** The last deploys and rollbacks, newest first, written by the CLI before each. */
  deploys: { at: string; operation: string }[];
  /** The last tick's estimate for the whole stack, in USD an hour. */
  stackUsdPerHour: number | null;
  /** The end of the last complete window the check read. */
  lastWindowEnd: string | null;
};

export const emptySpendData = (): SpendData => ({
  formatVersion: 1,
  events: [],
  stops: [],
  baselines: {},
  firstSeen: {},
  identities: {},
  deploys: [],
  stackUsdPerHour: null,
  lastWindowEnd: null
});

/**
 * Reads the feature's data from its state, or an empty one. A newer format is treated as unreadable.
 *
 * A stop of a lever this version does not have (lever 2, `cap-tasks`, which only development builds before 4.1.0
 * recorded) is dropped, and its event keeps going without a stop: nothing here could carry it out or undo it.
 */
export const readSpendData = (data: Record<string, unknown> | undefined): SpendData | undefined => {
  if (!data) return emptySpendData();
  if (data.formatVersion !== 1) return undefined;
  const read = { ...emptySpendData(), ...(data as Partial<SpendData>) } as SpendData;
  const stops = read.stops.filter(({ lever }) => SPEND_LEVERS.includes(lever));
  if (stops.length === read.stops.length) return read;
  const kept = new Set(stops.map(({ stopId }) => stopId));
  return {
    ...read,
    stops,
    events: read.events.map((event) => (event.stopId && !kept.has(event.stopId) ? { ...event, stopId: null } : event))
  };
};

export const subjectKey = ({ resourceName, meter }: { resourceName: string; meter: SpendMeter }) =>
  `${resourceName}:${meter}`;

/** The alias Stacktape gives a function with a deployment strategy (`awsResourceNames.lambdaStpAlias`); its triggers and permissions may sit on it. */
export const FUNCTION_ALIAS = 'stp-live';

/** The workflow's environment variable with the ARN of the role the end schedules act with. Set by the deploy. */
export const SPEND_SCHEDULER_ROLE_ENV = 'STP_SPEND_SCHEDULER_ROLE_ARN';

/**
 * The name of the schedule that ends a lever-1 stop of a resource. One stop per resource at a time. A name over the
 * 64 characters AWS allows is shortened with a hash of the whole name, so two resources never share a schedule.
 */
export const spendScheduleName = (resourceName: string) => {
  const name = `spend-${resourceName}`;
  if (name.length <= 64) return name;
  return `${name.slice(0, 55)}-${createHash('sha256').update(resourceName).digest('hex').slice(0, 8)}`;
};

/** How long a person has to answer a proposed stop. */
export const PROPOSAL_HOURS = 6;
/** The longest a stop lasts before it ends by itself. A queue's retention can make it shorter. */
export const MAX_STOP_HOURS = 24;
/** A disabled queue trigger ends at least this long before its oldest message would expire. */
export const RETENTION_SAFETY_HOURS = 2;
/** ...and with at least this share of the queue's retention left for the backlog to drain. */
export const RETENTION_SAFETY_SHARE = 0.25;
/** A trigger is not disabled when the queue cannot hold its messages at least this long. */
export const MIN_STOP_HOURS = 1;
/** Ended events and stops are kept this long, then dropped from the record. Live ones are never dropped. */
export const KEEP_ENDED_DAYS = 7;
/** At most this many ended events and ended stops each are kept. Live ones do not count. */
export const MAX_ENDED_KEPT = 50;
/** A run waits this long past the stop's end before the check asks another run to end it. */
export const EXPIRY_GRACE_MINUTES = 10;
