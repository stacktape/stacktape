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
 * How long a wake takes, measured on AWS (eu-west-1, December 2026), for a stage that has not woken before: containers
 * behind an HTTP API (96 s from the visit to the application's first answer), and a stage with a stopped RDS
 * PostgreSQL `db.t4g.micro` behind a load balancer (299 and 340 s). The stage's own last wake replaces these once there
 * is one.
 */
export const EXPECTED_WAKE_SECONDS = { containers: 100, database: 320 } as const;

/** How often the stage check runs (`STAGE_CHECK_INTERVAL_MINUTES` in the CLI's stage runtime). */
const STAGE_CHECK_MINUTES = 5;
/** A wake longer than this is an outlier (AWS had no Fargate Spot capacity, a retry) and does not move the next one. */
const LONGEST_LEAD_WAKE_SECONDS = 20 * 60;

/**
 * How many minutes before `from` the stage check starts a wake by the awake hours, so the stage is up at `from`: the
 * wake's length, one check interval (the check that starts it runs up to 5 minutes after the planned start) and a
 * minute in reserve. The wake's length is the stage's last wake, or the usual one when the last was quicker (a stage
 * that had not finished going to sleep wakes in seconds) or there was none yet: 8 minutes with containers only and 12
 * with a stopped database.
 */
export const scheduledWakeLeadMinutes = ({
  stopsDatabase,
  lastWakeSeconds
}: {
  /** The sleep stops a database: starting it takes most of a wake. */
  stopsDatabase: boolean;
  lastWakeSeconds?: number | undefined;
}) => {
  const usual = EXPECTED_WAKE_SECONDS[stopsDatabase ? 'database' : 'containers'];
  const wakeSeconds = Math.min(Math.max(lastWakeSeconds ?? 0, usual), LONGEST_LEAD_WAKE_SECONDS);
  return Math.ceil((wakeSeconds + 60) / 60) + STAGE_CHECK_MINUTES;
};

/**
 * Minutes a sleep bills after the check started it, measured on AWS: 1.5 minutes with containers only, 5 to 8 with a
 * database.
 */
const GOING_TO_SLEEP_MINUTES = { containers: 2, database: 7 } as const;

/**
 * Billed hours each awake period adds beyond its awake hours: the wake that starts before `from`
 * (`scheduledWakeLeadMinutes`) and going to sleep after `to`. The check runs up to 5 minutes after either time, which
 * shortens the first by as much as it lengthens the second.
 */
export const awakePeriodExtraHours = ({ stopsDatabase }: { stopsDatabase: boolean }) =>
  (scheduledWakeLeadMinutes({ stopsDatabase }) + GOING_TO_SLEEP_MINUTES[stopsDatabase ? 'database' : 'containers']) /
  60;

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
 * from `from` to `to` (the next day when `to` is not later), each awake period with its waking and going to sleep
 * (`awakePeriodExtraHours`), and `extraHours` more. Null for a value that is not awake hours.
 */
export const awakeHoursShare = (
  awakeHours: unknown,
  { stopsDatabase, extraHours = 0 }: { stopsDatabase: boolean; extraHours?: number }
): number | null => {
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
  return Math.min(1, (dayCount * (span + awakePeriodExtraHours({ stopsDatabase }) + extraHours)) / (7 * 24));
};

/** `whenIdle`'s minutes without use before the stage sleeps, as the deploy reads them (`stage-power-idle.ts`). */
const DEFAULT_IDLE_MINUTES = 30;

/** The minutes `sleep.whenIdle` waits before the stage sleeps, or null without `whenIdle`. */
const idleMinutesOf = (whenIdle: unknown): number | null => {
  if (whenIdle === undefined || whenIdle === null || whenIdle === false) return null;
  const afterMinutes = objectOrEmpty(whenIdle).afterMinutes;
  return typeof afterMinutes === 'number' ? afterMinutes : DEFAULT_IDLE_MINUTES;
};

/**
 * The share of the month what `sleep` stops runs, as a price estimate counts it: `awakeHours` with each awake period's
 * waking and stopping, and with `whenIdle` too the `afterMinutes` each awake period waits before the stage can sleep, so
 * the share is the least the stage can be awake. Null without awake hours (sleep when unused or by hand only), or with
 * awake hours that cannot be read: how long the stage sleeps cannot be told. `stopsDatabase`: the sleep stops a
 * database, which makes its wake start earlier and its sleep take longer.
 */
export const sleepAwakeShare = (
  sleep: { awakeHours?: unknown; whenIdle?: unknown },
  { stopsDatabase }: { stopsDatabase: boolean }
): number | null => {
  if (sleep.awakeHours === undefined) return null;
  return awakeHoursShare(sleep.awakeHours, { stopsDatabase, extraHours: (idleMinutesOf(sleep.whenIdle) ?? 0) / 60 });
};

// ---------------------------------------------------------------------------------------------------------------
// Sleep in a price estimate

const CONTAINER_SERVICE_TYPES = new Set([
  'multi-container-workload',
  'web-service',
  'private-service',
  'worker-service'
]);
const PAUSING_ENGINE_TYPES = new Set(['aurora-postgresql-serverless-v2', 'aurora-mysql-serverless-v2']);
/** The estimator's key for the stack's NAT (`@stacktape/pricing`). */
const NAT_ESTIMATE_KEY = 'vpc nat';

type RawResource = { type?: unknown; properties?: Record<string, unknown> | null } | null | undefined;
type SleepConfig = { awakeHours?: unknown; whenIdle?: unknown; keepAwake?: unknown };

const objectOrEmpty = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const stringsOf = (value: unknown) =>
  (Array.isArray(value) ? value : []).filter((item): item is string => typeof item === 'string');

/** `stackConfig.sleep` of an authored config, or undefined when the stage does not sleep. */
const sleepConfigOfConfig = (config: unknown): SleepConfig | undefined => {
  const sleep = objectOrEmpty(objectOrEmpty(config).stackConfig).sleep;
  return sleep && typeof sleep === 'object' && !Array.isArray(sleep) ? (sleep as SleepConfig) : undefined;
};

/**
 * `planSleep` on an authored config: the plan a deploy of that config writes, read from the config alone. A deploy
 * builds its plan from the resolved config (`stage-power-feature.ts`); this one serves a price estimate, which also
 * prices a deployed config the CLI cannot resolve again. Undefined when the config has no `sleep`.
 */
export const planSleepOfConfig = (config: unknown): SleepPlan | undefined => {
  const sleep = sleepConfigOfConfig(config);
  if (!sleep) return undefined;
  const stackConfig = objectOrEmpty(objectOrEmpty(config).stackConfig);
  const resources = Object.entries(objectOrEmpty(objectOrEmpty(config).resources)) as Array<[string, RawResource]>;
  const propertiesOf = (resource: RawResource) => objectOrEmpty(resource?.properties);
  const ofType = (types: (type: string) => boolean) =>
    resources.filter(([, resource]) => typeof resource?.type === 'string' && types(resource.type));
  const rawNat = stackConfig.nat;
  const natType = typeof rawNat === 'string' ? rawNat : objectOrEmpty(rawNat).type;
  const whenIdle = sleep.whenIdle !== undefined && sleep.whenIdle !== false;
  // Functions in the VPC reach the internet through the stack's NAT once `stackConfig.nat` is set.
  const natFunctions = rawNat
    ? resources
        .filter(([, resource]) => {
          const properties = propertiesOf(resource);
          return properties.joinDefaultVpc === true || objectOrEmpty(properties.serverLambda).joinDefaultVpc === true;
        })
        .map(([name]) => name)
    : [];
  const usesNat =
    !objectOrEmpty(stackConfig.vpc).reuseVpc &&
    (natFunctions.length > 0 ||
      resources.some(([, resource]) => propertiesOf(resource).usePrivateSubnetsWithNAT === true));
  return planSleep({
    connectTo: Object.fromEntries(
      resources.map(([name, resource]) => [name, stringsOf(propertiesOf(resource).connectTo)])
    ),
    keepAwake: stringsOf(sleep.keepAwake),
    services: ofType((type) => CONTAINER_SERVICE_TYPES.has(type)).map(([resourceName, resource]) => {
      const properties = propertiesOf(resource);
      return {
        resourceName,
        unstoppable: unstoppableServiceReason({
          onEc2: Boolean(objectOrEmpty(properties.resources).instanceTypes),
          gradual: Boolean(properties.deployment)
        })
      };
    }),
    databases: ofType((type) => type === 'relational-database').map(([resourceName, resource]) => {
      const engine = objectOrEmpty(propertiesOf(resource).engine);
      const engineType = typeof engine.type === 'string' ? engine.type : '';
      const engineProperties = objectOrEmpty(engine.properties);
      return {
        resourceName,
        aurora: engineType.startsWith('aurora-'),
        pausing: PAUSING_ENGINE_TYPES.has(engineType) && !engineProperties.minCapacity,
        readReplicas: Array.isArray(engineProperties.readReplicas) && engineProperties.readReplicas.length > 0
      };
    }),
    bastions: ofType((type) => type === 'bastion').map(([name]) => name),
    nat: !usesNat ? 'none' : natType === 'ec2' || natType === 'ha-ec2' ? 'instances' : 'gateways',
    whenIdle,
    natFunctions: whenIdle ? natFunctions : []
  });
};

/**
 * What a price estimate assumes about a stage's sleep. `schedule`: what sleep stops is priced for `awakeShare` of the
 * month; `asleepHours` per day when the stage is awake every day, else per week. `minimum` with `whenIdle` too: the
 * stage stays awake all its awake hours and, after them, at least `afterMinutes` more before it can sleep, and a visit
 * wakes it again. The estimate counts the hours and those minutes, so it is the lowest the bill can be, and
 * `asleepHours` the most the stage can sleep. `unscheduled`: the stage sleeps when unused or by hand, for hours nobody
 * can tell, so nothing is scaled.
 */
type EstimateSleep =
  | { kind: 'schedule'; awakeShare: number; asleepHours: number; per: 'day' | 'week'; minimum: boolean }
  | { kind: 'unscheduled' };

/** The parts of `@stacktape/pricing`'s `StackPricingEstimate` that sleep changes. */
export type SleepEstimateShape = {
  flatMonthlyCost?: number;
  resourcesBreakdown: Record<
    string,
    {
      priceInfo: {
        totalMonthlyFlat?: number;
        costBreakdown: Array<{
          priceModel: string;
          unsupportedProduct?: boolean | undefined;
          pricePerMonth?: number | false | undefined;
          pricePerMonthUpper?: number | false | undefined;
          stopsWithCompute?: boolean | undefined;
        }>;
      };
    }
  >;
};

/** A fixed charge with a price that ends while sleep stops its resource. */
const stops = (product: SleepEstimateShape['resourcesBreakdown'][string]['priceInfo']['costBreakdown'][number]) =>
  product.stopsWithCompute === true &&
  !product.unsupportedProduct &&
  product.priceModel === 'flat' &&
  typeof product.pricePerMonth === 'number' &&
  product.pricePerMonth > 0;

/**
 * What each database the config's sleep stops costs a month while it runs, at the price of a whole month awake: the
 * charges that end while it is stopped, without its storage. Listing one in `sleep.keepAwake` adds at most this.
 * `estimate` is the estimate of the config as if it never slept. A database the estimate does not price is left out.
 */
export const sleepingDatabasesMonthlyUsd = ({
  config,
  estimate
}: {
  config: unknown;
  estimate: SleepEstimateShape;
}): { resourceName: string; monthlyUsd: number }[] =>
  (planSleepOfConfig(config)?.databases ?? []).flatMap(({ resourceName }) => {
    const products = estimate.resourcesBreakdown[resourceName]?.priceInfo.costBreakdown.filter(stops) ?? [];
    const monthlyUsd = products.reduce((sum, product) => sum + (product.pricePerMonth as number), 0);
    return monthlyUsd > 0 ? [{ resourceName, monthlyUsd }] : [];
  });

/**
 * A price estimate of `config` with its `sleep`: the one rule `stacktape deploy`, `diff` and `stacktape cost` use.
 *
 * Only what the sleep plan stops is scaled, and of it only the charges that end while it is stopped
 * (`stopsWithCompute`: tasks, database instances, bastion and NAT instances). Storage, load balancers and addresses
 * that stay allocated keep billing in full. With `awakeHours` those charges are priced for the awake share of the month;
 * without them (sleep when unused or by hand) nothing is scaled, because how long the stage sleeps is not known.
 *
 * Undefined when the config has no `sleep`, or its sleep stops nothing the estimate prices.
 */
export const estimateWithSleep = <Estimate extends SleepEstimateShape>({
  config,
  estimate
}: {
  config: unknown;
  estimate: Estimate;
}): { estimate: Estimate; sleep: EstimateSleep } | undefined => {
  const sleep = sleepConfigOfConfig(config);
  const plan = planSleepOfConfig(config);
  if (!sleep || !plan) return undefined;
  const stopping = stoppingKeysOf(plan);
  const stoppable = Object.entries(estimate.resourcesBreakdown).some(
    ([key, resource]) => stopping.has(key) && resource.priceInfo.costBreakdown.some(stops)
  );
  if (!stoppable) return undefined;
  const awakeShare = sleepAwakeShare(sleep, { stopsDatabase: plan.databases.length > 0 });
  if (awakeShare === null) return { estimate, sleep: { kind: 'unscheduled' } };
  if (awakeShare >= 1) return undefined;
  const scale = (amount: number | false | undefined) => (typeof amount === 'number' ? amount * awakeShare : amount);
  let flatChange = 0;
  const resourcesBreakdown = Object.fromEntries(
    Object.entries(estimate.resourcesBreakdown).map(([key, resource]) => {
      if (!stopping.has(key)) return [key, resource];
      let change = 0;
      const costBreakdown = resource.priceInfo.costBreakdown.map((product) => {
        if (!stops(product)) return product;
        change -= (product.pricePerMonth as number) * (1 - awakeShare);
        return {
          ...product,
          pricePerMonth: scale(product.pricePerMonth),
          pricePerMonthUpper: scale(product.pricePerMonthUpper)
        };
      });
      flatChange += change;
      const priceInfo = {
        ...resource.priceInfo,
        costBreakdown,
        ...(resource.priceInfo.totalMonthlyFlat === undefined
          ? {}
          : { totalMonthlyFlat: resource.priceInfo.totalMonthlyFlat + change })
      };
      return [key, { ...resource, priceInfo }];
    })
  );
  const everyDay =
    new Set(stringsOf(objectOrEmpty(sleep.awakeHours).days).filter((day) => WEEKDAYS.has(day))).size === 7;
  return {
    estimate: {
      ...estimate,
      resourcesBreakdown,
      ...(estimate.flatMonthlyCost === undefined ? {} : { flatMonthlyCost: estimate.flatMonthlyCost + flatChange })
    },
    sleep: {
      kind: 'schedule',
      awakeShare,
      asleepHours: (everyDay ? 24 : 7 * 24) * (1 - awakeShare),
      per: everyDay ? 'day' : 'week',
      minimum: idleMinutesOf(sleep.whenIdle) !== null
    }
  };
};

/** The estimate's keys of what the plan stops: services, databases, bastions and the stack's NAT instances. */
export const stoppingKeysOf = (plan: SleepPlan) =>
  new Set([
    ...plan.services,
    ...plan.databases.map(({ resourceName }) => resourceName),
    ...plan.bastions,
    ...(plan.natInstancesStop ? [NAT_ESTIMATE_KEY] : [])
  ]);

/**
 * What the resources under these estimate keys bill a month while they run, of the charges that end while sleep stops
 * them (`stopsWithCompute`). Storage, load balancers and addresses that stay allocated are not in it. `estimate` prices
 * the config as if it never slept.
 */
export const stoppedMonthlyUsdOf = ({
  estimate,
  stopping
}: {
  estimate: SleepEstimateShape;
  stopping: Iterable<string>;
}): number => {
  let total = 0;
  for (const key of new Set(stopping)) {
    for (const product of estimate.resourcesBreakdown[key]?.priceInfo.costBreakdown ?? []) {
      if (stops(product)) total += product.pricePerMonth as number;
    }
  }
  return total;
};

/**
 * What the config's sleep stops costs a month while it runs: `stoppedMonthlyUsdOf` for the resources its sleep plan
 * stops. Undefined when the config has no `sleep`.
 */
export const sleepStoppedMonthlyUsd = ({ config, estimate }: { config: unknown; estimate: SleepEstimateShape }) => {
  const plan = planSleepOfConfig(config);
  return plan ? stoppedMonthlyUsdOf({ estimate, stopping: stoppingKeysOf(plan) }) : undefined;
};

/** Hours in the month of `@stacktape/pricing`'s monthly prices. */
const PRICED_HOURS_PER_MONTH = 720;

/**
 * What a stage did not bill while it slept, projected from list prices: the hours asleep times the hourly price of what
 * its sleep stops. An estimate, not a measurement: what a sleep stops can stay up when it is busy.
 */
export const notBilledWhileAsleepUsd = ({
  asleepHours,
  stoppedMonthlyUsd
}: {
  asleepHours: number;
  stoppedMonthlyUsd: number;
}) => (Math.max(0, asleepHours) * Math.max(0, stoppedMonthlyUsd)) / PRICED_HOURS_PER_MONTH;
