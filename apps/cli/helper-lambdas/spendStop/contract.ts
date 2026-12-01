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

export const SPEND_FEATURE = 'spend-stop' as const;

/**
 * What a run may be asked to do. Nothing else in a run's input is read: the stop comes from the state record by its
 * ID, and what it acts on comes from the settings record a deploy wrote.
 *
 * - `stop`: carry out a proposed stop that may run without a person (only levers 1 and 2, only where the settings allow).
 * - `approve`: carry out a proposed stop that a person approved.
 * - `reject`: drop a proposed stop.
 * - `release`: end an active stop and restore exactly what was there before it (the CLI calls this "undo").
 */
export const SPEND_ACTIONS = ['stop', 'approve', 'reject', 'release'] as const;
export type SpendAction = (typeof SPEND_ACTIONS)[number];

/** The ways to stop a cause, in the order of how safely they can be undone. */
export type SpendLever =
  /** Lever 1: disable a function's queue or stream triggers. Messages and records wait. */
  | 'disable-trigger'
  /** Lever 2: lower a container service's maximum number of tasks. The service keeps running. */
  | 'cap-tasks'
  /** Lever 3: set a function's reserved concurrency to 0. Every trigger is throttled. Always needs a person. */
  | 'zero-concurrency';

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
      /** Queue and stream triggers: lever 1. */
      triggers: SpendTrigger[];
    }
  | {
      meter: 'fargate';
      resourceName: string;
      clusterLogicalId: string;
      serviceLogicalId: string;
      /** Present when the service scales between a minimum and a maximum: lever 2. */
      scaling: { scalableTargetLogicalId: string; minInstances: number; maxInstances: number } | null;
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
  /** Where they came from: B2's price snapshot, or the fixture this version ships until the snapshot is merged. */
  source: 'snapshot' | 'fixture';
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
  /** As configured. Left out, it is `automatic` on a positively non-production stage and `ask` elsewhere. */
  stop?: 'never' | 'ask' | 'automatic';
  subjects: SpendSubject[];
  /** NAT gateways and CloudFront distributions of the stack are found at run time by their type. */
  discover: ('nat-data' | 'cdn-data')[];
  prices: SpendUnitPrices;
  /** Test only: a resource the role must be refused on. Never set by a config. */
  testForeignFunctionName?: string;
};

/** Whether a lever may run without a person, from the deployed settings alone. Lever 3 never may. */
export const mayStopWithoutPerson = ({
  lever,
  stop,
  positivelyNonProduction
}: {
  lever: SpendLever;
  stop: SpendProtectionSettings['stop'];
  positivelyNonProduction: boolean;
}) => {
  if (lever === 'zero-concurrency' || stop === 'never' || stop === 'ask') return false;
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
  /** When the spend came back under the level (`null` while it lasts). */
  endedAt: string | null;
  /** The stop proposed or taken for it, if any. */
  stopId: string | null;
  /** Why there is no stop, in plain words, when there is none. */
  noStopReason: string | null;
};

/** What a stop changed, so undo can restore exactly that. Recorded before the change. */
export type SpendStopBefore =
  | {
      lever: 'disable-trigger';
      /** Only mappings that were enabled are disabled and later enabled again. */
      mappings: { uuid: string; logicalId: string; state: string }[];
    }
  | {
      lever: 'cap-tasks';
      resourceId: string;
      minCapacity: number;
      maxCapacity: number;
      suspendedState: {
        DynamicScalingInSuspended?: boolean;
        DynamicScalingOutSuspended?: boolean;
        ScheduledScalingSuspended?: boolean;
      };
      desiredCount: number;
      serviceArn: string;
      clusterArn: string;
      /** The maximum the stop set. */
      cappedAt: number;
    }
  | {
      lever: 'zero-concurrency';
      functionName: string;
      /** Whether reserved concurrency was set before, and its value. Absent is restored with `DeleteFunctionConcurrency`. */
      reservedConcurrency: number | null;
    };

/**
 * A stop: proposed by the check, carried out by the workflow, ended by a person, by its expiry, or by a deploy that
 * changed or replaced the resource.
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
  proposedAt: string;
  /** Set when the stop took effect. */
  startedAt: string | null;
  /**
   * A proposal: when it stops being offered. An active stop: when it ends by itself and what was there is restored.
   * For a disabled queue trigger it comes before the queue's oldest message would expire.
   */
  expiresAt: string | null;
  /** The estimate when it was proposed, in USD an hour. */
  estimatedUsdPerHour: number;
  /**
   * Lever 2 only: the maximum number of tasks to keep, from the resource's normal. The workflow keeps it within the
   * minimum and maximum the deployed settings name, whatever the record says.
   */
  capTo?: number;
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
    | 'deploy'
    | 'replaced'
    | 'stage-type'
    | 'feature-off'
    | null;
  /** Plain words about how it ended or why it was refused, for example that the queue could not hold messages long enough. */
  note: string | null;
};

/** The resource's normal, recomputed about once an hour from CloudWatch's history. */
export type SpendBaseline = {
  /** The 99th percentile of its five-minute estimates over the last 7 days, outside earlier events. */
  usdPerHour: number;
  /** How far back its data, or the check's first sight of it, goes. */
  historyHours: number;
  computedAt: string;
};

/** The feature's `data` in the state record. */
export type SpendData = {
  formatVersion: 1;
  events: SpendEvent[];
  stops: SpendStop[];
  baselines: Record<string, SpendBaseline>;
  /** When the check first saw each subject (key: `<resourceName>:<meter>`). */
  firstSeen: Record<string, string>;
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
  deploys: [],
  stackUsdPerHour: null,
  lastWindowEnd: null
});

/** Reads the feature's data from its state, or an empty one. A newer format is treated as unreadable. */
export const readSpendData = (data: Record<string, unknown> | undefined): SpendData | undefined => {
  if (!data) return emptySpendData();
  if (data.formatVersion !== 1) return undefined;
  return { ...emptySpendData(), ...(data as Partial<SpendData>) } as SpendData;
};

export const subjectKey = ({ resourceName, meter }: { resourceName: string; meter: SpendMeter }) =>
  `${resourceName}:${meter}`;

/** How long a person has to answer a proposed stop. */
export const PROPOSAL_HOURS = 6;
/** The longest a stop lasts before it ends by itself. A queue's retention can make it shorter. */
export const MAX_STOP_HOURS = 24;
/** A disabled queue trigger ends at least this long before its oldest message would expire. */
export const RETENTION_SAFETY_HOURS = 2;
/** A trigger is not disabled when the queue cannot hold its messages at least this long. */
export const MIN_STOP_HOURS = 1;
/** Ended events and stops are kept this long, then dropped from the record. */
export const KEEP_ENDED_DAYS = 7;
