/**
 * What `sleep` stops and what it leaves running. One description for the deploy that writes the sleep settings
 * (`apps/cli` stage-power feature), the workflow that checks each database again before it stops it
 * (`helper-lambdas/stagePower`), and `stacktape cost`, which prices a sleep before it exists.
 */

/** For an Aurora Serverless v2 database with minimum capacity 0, which Stacktape does not stop. */
export const PAUSING_DATABASE_REASON =
  'It pauses by itself after 5 minutes without connections. Its storage and backups keep billing.';
export const READ_REPLICAS_REASON = 'AWS cannot stop a database that has read replicas. It keeps running.';
export const NAT_KEPT_AWAKE_REASON = 'Something is kept awake and may need the internet, so it keeps running.';

export type SleepPlanInput = {
  /** Every resource of the config, with its `connectTo` names (an empty list without any). */
  connectTo: Record<string, readonly string[]>;
  /** `sleep.keepAwake`. Every name must be a resource; the deploy refuses an unknown one before it plans. */
  keepAwake: readonly string[];
  /** Container workloads by their owner resource. `unstoppable`: why sleep cannot stop it, if it cannot. */
  services: Array<{ resourceName: string; unstoppable?: string | undefined }>;
  databases: Array<{
    resourceName: string;
    aurora: boolean;
    /** Aurora Serverless v2 with a minimum capacity of 0. */
    pausing: boolean;
    /** The database has read replicas, in the config or in AWS. */
    readReplicas: boolean;
  }>;
  bastions: string[];
  /** The stack's own NAT: instances sleep can stop, gateways it cannot, or none. */
  nat: 'instances' | 'gateways' | 'none';
  /**
   * `sleep.whenIdle`. Functions, batch jobs and web apps on Lambda keep answering while the stage sleeps, and a request
   * to them never reaches the waker, so what they connect to keeps running: every resource in `connectTo` that is not a
   * service, a database or a bastion counts as one of them. Without `whenIdle`, `awakeHours` stops what they use at
   * the hours someone chose.
   */
  whenIdle?: boolean;
  /** `whenIdle`: functions in the VPC that reach the internet through the stack's NAT instances. */
  natFunctions?: readonly string[];
};

export type SleepPlan = {
  services: string[];
  databases: Array<{ resourceName: string; kind: 'instance' | 'cluster' }>;
  bastions: string[];
  /** The NAT instances stop only when nothing is kept awake. */
  natInstancesStop: boolean;
  /** What keeps running, in this order: services, databases, bastions, NAT. */
  stillBilling: Array<{ resourceName: string; reason: string }>;
  /**
   * `whenIdle`: the services and databases that keep running only because something that does not sleep connects to
   * them, with what does. A deploy says so in one line.
   */
  usedWhileAsleep: Array<{ resourceName: string; users: string[] }>;
};

/** Services a sleep cannot stop, as the config says: on EC2 instances, or with gradual deployments. */
export const unstoppableServiceReason = ({ onEc2, gradual }: { onEc2: boolean; gradual: boolean }) =>
  onEc2
    ? 'It runs on EC2 instances (`instanceTypes`). Sleep stops only containers on Fargate.'
    : gradual
      ? 'It uses gradual deployments (`deployment`). Sleep does not stop such a service yet.'
      : undefined;

const quoted = (names: readonly string[]) => names.map((name) => `\`${name}\``).join(', ');
/** Names users of a resource: all of up to three, else two and how many more, so a reason stays short. */
const someOf = (names: readonly string[]) =>
  names.length <= 3 ? quoted(names) : `${quoted(names.slice(0, 2))} and ${names.length - 2} more`;

/** `whenIdle`: what something that keeps running connects to, with what connects to it. */
const usersWhileAsleep = (input: SleepPlanInput) => {
  const users = new Map<string, string[]>();
  if (!input.whenIdle) return users;
  const sleeps = new Set([
    ...input.services.map(({ resourceName }) => resourceName),
    ...input.databases.map(({ resourceName }) => resourceName),
    ...input.bastions
  ]);
  for (const [name, targets] of Object.entries(input.connectTo)) {
    if (sleeps.has(name)) continue;
    for (const target of new Set(targets)) {
      if (Object.hasOwn(input.connectTo, target)) users.set(target, [...(users.get(target) ?? []), name]);
    }
  }
  return users;
};

/**
 * `keepAwake`, the services a sleep cannot stop, with `whenIdle` what keeps running connects to, and everything those
 * resources connect to, directly or through another resource. A service that keeps running needs its database.
 * `byUse`: the resources kept only because something that keeps running connects to them.
 */
const keptAwake = (input: SleepPlanInput) => {
  const reason = new Map<string, string>();
  const byUse = new Map<string, string[]>();
  const visit = (name: string, why: string) => {
    if (reason.has(name)) return;
    reason.set(name, why);
    for (const target of input.connectTo[name] ?? []) {
      if (Object.hasOwn(input.connectTo, target)) {
        visit(target, `\`${name}\`, which is kept awake, connects to it, so it keeps running.`);
      }
    }
  };
  for (const name of input.keepAwake) visit(name, 'It is listed in `keepAwake`, so it keeps running.');
  for (const { resourceName, unstoppable } of input.services) if (unstoppable) visit(resourceName, unstoppable);
  for (const [name, users] of usersWhileAsleep(input)) {
    if (reason.has(name)) continue;
    byUse.set(name, users);
    visit(
      name,
      users.length === 1
        ? `\`${users[0]}\` connects to it and keeps running while the stage sleeps, so it keeps running too.`
        : `${someOf(users)} connect to it and keep running while the stage sleeps, so it keeps running too.`
    );
  }
  return { reason, byUse };
};

export const planSleep = (input: SleepPlanInput): SleepPlan => {
  const { reason: kept, byUse } = keptAwake(input);
  const plan: SleepPlan = {
    services: [],
    databases: [],
    bastions: [],
    natInstancesStop: false,
    stillBilling: [],
    usedWhileAsleep: []
  };
  const billing = (resourceName: string, reason: string) => plan.stillBilling.push({ resourceName, reason });

  for (const { resourceName } of input.services) {
    const why = kept.get(resourceName);
    if (why) billing(resourceName, why);
    else plan.services.push(resourceName);
  }
  for (const database of input.databases) {
    const why = kept.get(database.resourceName);
    if (why) billing(database.resourceName, why);
    else if (database.pausing) billing(database.resourceName, PAUSING_DATABASE_REASON);
    else if (database.readReplicas) billing(database.resourceName, READ_REPLICAS_REASON);
    else plan.databases.push({ resourceName: database.resourceName, kind: database.aurora ? 'cluster' : 'instance' });
  }
  for (const name of input.bastions) {
    const why = kept.get(name);
    if (why) billing(name, why);
    else plan.bastions.push(name);
  }
  // Only what the sleep would stop otherwise: a database that pauses by itself or has read replicas runs anyway.
  const wouldStop = new Set([
    ...input.services.filter(({ unstoppable }) => !unstoppable).map(({ resourceName }) => resourceName),
    ...input.databases
      .filter(({ pausing, readReplicas }) => !pausing && !readReplicas)
      .map(({ resourceName }) => resourceName)
  ]);
  for (const [resourceName, users] of byUse) {
    if (wouldStop.has(resourceName)) plan.usedWhileAsleep.push({ resourceName, users });
  }
  const natFunctions = input.whenIdle ? (input.natFunctions ?? []) : [];
  if (input.nat === 'instances') {
    if (kept.size) billing('NAT instance', NAT_KEPT_AWAKE_REASON);
    else if (natFunctions.length) {
      billing(
        'NAT instance',
        `${someOf(natFunctions)} reach${natFunctions.length === 1 ? 'es' : ''} the internet through it and keep${natFunctions.length === 1 ? 's' : ''} running while the stage sleeps, so it keeps running.`
      );
    } else plan.natInstancesStop = true;
  } else if (input.nat === 'gateways') {
    billing('NAT gateway', 'AWS bills a NAT gateway by the hour, used or not. It cannot be stopped.');
  }
  return plan;
};

/**
 * Why AWS cannot stop this Aurora cluster, from `DescribeDBClusters`. The workflow checks it before each stop; a
 * scan reads the same fields, so a replica in another stack keeps the database awake in both.
 */
export const clusterCannotStop = (cluster: {
  ReplicationSourceIdentifier?: string;
  ReadReplicaIdentifiers?: string[];
  EngineMode?: string;
}) =>
  cluster.ReplicationSourceIdentifier
    ? 'it replicates from another database'
    : cluster.ReadReplicaIdentifiers?.length
      ? 'another database replicates from it'
      : cluster.EngineMode && cluster.EngineMode !== 'provisioned'
        ? `AWS cannot stop a cluster in ${cluster.EngineMode} mode`
        : undefined;

/** Why AWS cannot stop this RDS instance, from `DescribeDBInstances`. */
export const instanceCannotStop = (instance: {
  ReadReplicaSourceDBInstanceIdentifier?: string;
  ReadReplicaDBInstanceIdentifiers?: string[];
  ReadReplicaDBClusterIdentifiers?: string[];
  DBClusterIdentifier?: string;
  MultiAZ?: boolean;
  Engine?: string;
}) =>
  instance.ReadReplicaSourceDBInstanceIdentifier
    ? 'it is a read replica'
    : instance.ReadReplicaDBInstanceIdentifiers?.length || instance.ReadReplicaDBClusterIdentifiers?.length
      ? 'it has read replicas'
      : instance.DBClusterIdentifier
        ? 'it belongs to a database cluster'
        : instance.MultiAZ && instance.Engine?.startsWith('sqlserver')
          ? 'AWS cannot stop SQL Server with a standby in a second zone'
          : undefined;

/** What the workflow says about a database AWS cannot stop. */
export const cannotStopReason = (cannotStop: string) =>
  `AWS cannot stop this database: ${cannotStop}. It keeps running.`;

/**
 * Billed hours each awake period adds beyond its awake hours: the check runs every 5 minutes, and a database takes
 * minutes to start before `from` is useful and to stop after `to`.
 */
export const SLEEP_TRANSITION_HOURS = 0.25;

const WEEKDAYS = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);
const DEFAULT_AWAKE_DAYS = 5;

const hoursOf = (time: unknown) => {
  const match = typeof time === 'string' ? /^(\d{2}):(\d{2})$/.exec(time) : null;
  if (!match) return null;
  const hours = Number(match[1]) + Number(match[2]) / 60;
  return hours <= 24 ? hours : null;
};

/**
 * The share of the month `sleep.awakeHours` keeps a stage awake: its days (Monday to Friday by default) times the hours
 * from `from` to `to` (the next day when `to` is not later), each awake period with its waking and stopping. Null for
 * a value that is not awake hours.
 */
export const awakeHoursShare = (awakeHours: unknown): number | null => {
  if (!awakeHours || typeof awakeHours !== 'object') return null;
  const { days, from, to } = awakeHours as { days?: unknown; from?: unknown; to?: unknown };
  const start = hoursOf(from);
  const end = hoursOf(to);
  if (start === null || end === null) return null;
  const dayCount =
    days === undefined
      ? DEFAULT_AWAKE_DAYS
      : Array.isArray(days)
        ? new Set(days.filter((day) => typeof day === 'string' && WEEKDAYS.has(day))).size
        : null;
  if (dayCount === null) return null;
  const span = end > start ? end - start : end - start + 24;
  return Math.min(1, (dayCount * (span + SLEEP_TRANSITION_HOURS)) / (7 * 24));
};
