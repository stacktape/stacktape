import type { ConfigManager } from '@domain-services/config-manager';
import {
  describeAwakeHours,
  isAlwaysAwake,
  isTimeZone,
  longestSleepSeconds,
  parseClock
} from '@helper-lambdas/stagePower/schedule';
import {
  type AwakeHours,
  MIN_SLEEP_QUEUE_RETENTION_SECONDS,
  type PowerTarget,
  type StagePowerSettings,
  type StillBilling,
  type WatchedQueue,
  type Weekday,
  WEEKDAYS
} from '@helper-lambdas/stagePower/contract';
import { ASSUMED_WAKE_SECONDS, queueWakeMarginSeconds } from '@helper-lambdas/stagePower/decide';
import { getAtt, ref, sub } from '@stacktape/cloudformation/intrinsics';
import {
  EXPECTED_WAKE_SECONDS,
  planSleep,
  scheduledWakeLeadMinutes,
  unstoppableServiceReason
} from '@stacktape/cost/sleep-plan';
import type { ResolvedIamRoleStatement } from '@domain-services/config-manager/resolved-types/shared';
import { parseStageType, stageTypeForAutomaticActions } from '@stacktape/console-api/stages';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getNatInstanceHeartbeatParameterName } from '@stacktape/naming/ssm-parameter-paths';
import { CliError } from '@utils/errors';
import type { FeatureContext, StacktapeFeatureDefinition } from './definitions';
import {
  allowCostMetrics,
  allowOnResourcesTaggedWithStack,
  allowOnStackResources,
  allowReadOnly,
  stackResource
} from './role-statements';
import { REGIONS_WITHOUT_DURABLE_FUNCTIONS } from './names';
import { resolveWhenIdle, sleepConfigOf } from './stage-power-idle';

/**
 * Stage sleep (`stackConfig.sleep`): what a deploy writes for the `stage-power` workflow and the `power` check, and
 * what those may touch.
 *
 * The settings name every resource a sleep stops by its CloudFormation logical ID. The workflow asks CloudFormation
 * for the resources of its own stack and acts on the ones it finds there, so the list can name a resource that this
 * particular stack does not have (the NAT instance of a second zone, for example) without harm.
 */

/** Test only: AWS identities of another stack, to prove on real AWS that the workflow's role refuses them. */
export const STAGE_POWER_FOREIGN_TARGETS_ENV = 'STP_INTERNAL_STAGE_POWER_FOREIGN_TARGETS';

const DEFAULT_DAYS: Weekday[] = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
const MAX_NAT_ZONES = 3;
/**
 * The shortest awake window. The stage check looks every five minutes, so a shorter window can pass between two
 * looks without the stage ever waking.
 */
const MIN_WINDOW_MINUTES = 15;
/** SQS keeps a message for four days unless the queue says otherwise. */
const DEFAULT_RETENTION_SECONDS = 4 * 24 * 3600;

const configError = (code: string, message: string, hints: string | string[]) =>
  new CliError({ category: 'CONFIG_VALIDATION', code, message, hints });

const resolveAwakeHours = (config: ConfigManager): AwakeHours | undefined => {
  const awakeHours = sleepConfigOf(config)?.awakeHours;
  if (!awakeHours) return undefined;
  const { timezone, from, to } = awakeHours;
  const days = awakeHours.days ?? DEFAULT_DAYS;
  if (!isTimeZone(timezone)) {
    throw configError(
      'CONFIG_SLEEP_TIMEZONE_INVALID',
      `\`sleep.awakeHours.timezone\` is \`${String(timezone)}\`, which is not a time zone Stacktape knows.`,
      'Use an IANA time zone name, for example `Europe/Prague`, `America/New_York` or `UTC`.'
    );
  }
  const fromMinutes = parseClock(from);
  const toMinutes = parseClock(to, { endOfDay: true });
  if (fromMinutes === undefined || toMinutes === undefined) {
    throw configError(
      'CONFIG_SLEEP_HOURS_INVALID',
      `\`sleep.awakeHours\` needs \`from\` and \`to\` as \`HH:MM\` on a 24-hour clock. It has \`from: ${String(from)}\` and \`to: ${String(to)}\`.`,
      "Write them in quotes, for example `from: '08:00'` and `to: '19:00'`. Only `to` may be `24:00`, the end of the day."
    );
  }
  if (fromMinutes === toMinutes) {
    throw configError(
      'CONFIG_SLEEP_HOURS_INVALID',
      `\`sleep.awakeHours\` has the same \`from\` and \`to\` (\`${from}\`), so it is unclear whether the stage should be awake all day or never.`,
      "To keep the stage awake for whole days, use `from: '00:00'` and `to: '24:00'`."
    );
  }
  const windowMinutes = toMinutes > fromMinutes ? toMinutes - fromMinutes : toMinutes + 1440 - fromMinutes;
  if (windowMinutes < MIN_WINDOW_MINUTES) {
    throw configError(
      'CONFIG_SLEEP_HOURS_INVALID',
      `\`sleep.awakeHours\` from \`${from}\` to \`${to}\` is ${windowMinutes} minutes long. Stacktape looks at the stage every 5 minutes, so the awake hours must last at least ${MIN_WINDOW_MINUTES} minutes.`,
      'Make the awake hours longer, or put the stage to sleep and wake it by hand: `stacktape stage sleep|wake`.'
    );
  }
  const unknownDay = days.find((day) => !WEEKDAYS.includes(day));
  if (!days.length || unknownDay || new Set(days).size !== days.length) {
    throw configError(
      'CONFIG_SLEEP_DAYS_INVALID',
      unknownDay
        ? `\`sleep.awakeHours.days\` has \`${String(unknownDay)}\`, which is not a day of the week.`
        : '`sleep.awakeHours.days` must list at least one day, each day once.',
      `Use ${WEEKDAYS.map((day) => `\`${day}\``).join(', ')}. Leave \`days\` out for Monday to Friday.`
    );
  }
  return { timezone, days: WEEKDAYS.filter((day) => days.includes(day)), from, to };
};

type RawResource = { type?: string; properties?: { connectTo?: unknown } };

/** Refuses a `keepAwake` entry that is not a resource of the config. */
const assertKeepAwakeKnown = (config: ConfigManager) => {
  const resources = (config.config?.resources ?? {}) as Record<string, RawResource>;
  const unknown = (sleepConfigOf(config)?.keepAwake ?? []).find((name) => !resources[name]);
  if (unknown === undefined) return;
  throw configError(
    'CONFIG_SLEEP_KEEP_AWAKE_UNKNOWN',
    `\`sleep.keepAwake\` lists \`${String(unknown)}\`, which is not a resource of this config.`,
    `The resources are: ${Object.keys(resources)
      .map((name) => `\`${name}\``)
      .join(', ')}.`
  );
};

/**
 * The one rule for every path that can make sleep active on a stage: a deploy, a rollback, and CloudFormation's own
 * rollback. `sleep` is allowed only where the stage is positively not production now: the config's `stageType`, then
 * the type chosen in the Stacktape Console, then the stage name. A name that says nothing counts as production.
 */
export const stageClassificationForSleep = ({
  stageName,
  explicitStageType,
  consoleStageType
}: {
  stageName: string;
  explicitStageType?: string | null;
  consoleStageType?: string | null;
}) =>
  stageTypeForAutomaticActions({
    stageName,
    explicitStageType: parseStageType(explicitStageType),
    consoleStageType: parseStageType(consoleStageType)
  });

export const stageMaySleep = (input: Parameters<typeof stageClassificationForSleep>[0]) =>
  stageClassificationForSleep(input).type === 'non-production';

/**
 * Whether a deploy suggests sleep under its price estimate: the stage is positively not production, its config has no
 * `sleep` (`sleep: false` hides the suggestion), sleep is available in its region, and it is not a preview, whose
 * defaults already decide about sleep.
 */
export const deploySuggestsSleep = ({
  sleep,
  preview,
  region,
  ...classification
}: Parameters<typeof stageClassificationForSleep>[0] & { sleep: unknown; preview: boolean; region: string }) =>
  sleep === undefined &&
  !preview &&
  !REGIONS_WITHOUT_DURABLE_FUNCTIONS.includes(region) &&
  stageMaySleep(classification);

/**
 * The first Stacktape release with sleep. Every deploy, rollback and delete of a stage that uses sleep needs it: the
 * Console refuses older versions (`FIRST_STACKTAPE_VERSION_WITH_SLEEP` in the Console's `sleep-cli-version.ts`, which
 * must name the same release).
 */
export const FIRST_STACKTAPE_VERSION_WITH_SLEEP = '4.1.0';

/** What the deploy that turns on sleep in a stage says once: from now on, older Stacktape versions are refused. */
export const describeSleepVersionRequirement = (stage: string) =>
  `From now on, every deploy, rollback and delete of ${stage} needs Stacktape ${FIRST_STACKTAPE_VERSION_WITH_SLEEP} or newer. Teammates update with \`stacktape upgrade\`. CI that installs a fixed version must install ${FIRST_STACKTAPE_VERSION_WITH_SLEEP} or newer.`;

export const productionReason = (stageName: string, source: ReturnType<typeof stageClassificationForSleep>['source']) =>
  ({
    explicit: 'its config says `stageType: production`',
    console: 'it was created as a production stage in the Stacktape Console',
    name: `its name \`${stageName}\` says production`,
    'unknown-name': `its name \`${stageName}\` does not say whether it is production, and then Stacktape takes it for production`
  })[source];

/**
 * Refuses a rollback to a release with `sleep` on a stage that is not positively non-production now. The release was
 * deployed when the stage was non-production; its settings say so, and the stage check would trust them.
 *
 * `productionMark` is the stage's production mark (`StageStateRecord.production`): a deploy or a rollback recorded the
 * stage as production.
 * Neither the stage's name nor the stage type stored with a release outweighs it, only the config on disk
 * (`configStageType`) saying `non-production`.
 */
export const assertRollbackMaySleep = ({
  targetVersion,
  productionMark,
  configStageType,
  ...classification
}: Parameters<typeof stageClassificationForSleep>[0] & {
  targetVersion: string;
  productionMark?: { since: string; why: string };
  configStageType?: string;
}) => {
  if (productionMark && configStageType !== 'non-production') {
    throw new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'ROLLBACK_SLEEP_ON_PRODUCTION_STAGE',
      message: `Release ${targetVersion} puts stage \`${classification.stageName}\` to sleep outside its awake hours, but Stacktape has kept the stage awake as production since ${productionMark.since}. The rollback stops before it changes anything.`,
      hints: [
        'If this stage is not production, set `stackConfig.stageType: non-production` in the config and run the rollback from the project directory.',
        'Otherwise deploy the old code without `sleep` instead of rolling back.'
      ]
    });
  }
  const stageType = stageClassificationForSleep(classification);
  if (stageType.type === 'non-production') return;
  throw new CliError({
    category: 'CONFIG_VALIDATION',
    code: 'ROLLBACK_SLEEP_ON_PRODUCTION_STAGE',
    message: `Release ${targetVersion} puts stage \`${classification.stageName}\` to sleep outside its awake hours, and the stage counts as production now: ${productionReason(classification.stageName, stageType.source)}. The rollback stops before it changes anything.`,
    hints: [
      'If this stage is not production, set `stackConfig.stageType: non-production` in the config and run the rollback from the project directory.',
      'Otherwise deploy the old code without `sleep` instead of rolling back.'
    ]
  });
};

/**
 * Refuses `sleep` unless the stage is positively not production. A name that says nothing counts as production.
 *
 * A loaded config never gets here with `sleep` on a production stage: the config manager turns it off for that stage
 * first (`turnOffSleepOnProduction`). This guard keeps any other path from putting production to sleep.
 */
const assertNotProduction = ({ config, stack }: FeatureContext) => {
  const stageType = stageClassificationForSleep({
    stageName: stack.stage,
    explicitStageType: config.stackConfig.stageType,
    consoleStageType: config.consoleStageType
  });
  if (stageType.type === 'non-production') return;
  const why = productionReason(stack.stage, stageType.source);
  throw configError(
    'CONFIG_SLEEP_NOT_ALLOWED_IN_PRODUCTION',
    `\`sleep\` stops a stage's containers and databases, so it is only allowed outside production. Stage \`${stack.stage}\` counts as production: ${why}.`,
    [
      'If this stage is not production, say so: `stackConfig: { stageType: non-production }`.',
      'If it is production, leave `sleep` out for this stage.'
    ]
  );
};

const billing = (resourceName: string, reason: string): StillBilling => ({ resourceName, reason, monthlyUsd: null });

/** The user's name for a resource: `api`, or `api.loadBalancer` for something Stacktape creates inside it. */
const displayName = (nameChain: string[] | undefined, name: string) => (nameChain?.length ? nameChain.join('.') : name);
const ownerName = (nameChain: string[] | undefined, name: string) => nameChain?.[0] ?? name;

const isPausingServerless = ({ engine }: ConfigManager['databases'][number]) =>
  (engine.type === 'aurora-postgresql-serverless-v2' || engine.type === 'aurora-mysql-serverless-v2') &&
  !(engine.properties as { minCapacity?: number } | undefined)?.minCapacity;
const isAurora = ({ engine }: ConfigManager['databases'][number]) => engine.type.startsWith('aurora-');

const connectionsOf = (config: ConfigManager) => {
  const resources = (config.config?.resources ?? {}) as Record<string, RawResource>;
  return (name: string) => {
    const connectTo = resources[name]?.properties?.connectTo;
    return (Array.isArray(connectTo) ? connectTo : []).filter((target): target is string => typeof target === 'string');
  };
};

/**
 * What stops and what keeps running: the plan the deploy writes. A price estimate reads the same plan from the config
 * alone (`planSleepOfConfig`), and a test keeps the two equal.
 */
export const sleepPlanOf = (config: ConfigManager) => {
  const resources = (config.config?.resources ?? {}) as Record<string, RawResource>;
  const connectsTo = connectionsOf(config);
  const usesNat = config.allResourcesRequiringPrivateSubnets.length > 0 && !config.reuseVpcConfig;
  const whenIdle = Boolean(sleepConfigOf(config)?.whenIdle);
  return planSleep({
    connectTo: Object.fromEntries(Object.keys(resources).map((name) => [name, connectsTo(name)])),
    keepAwake: sleepConfigOf(config)?.keepAwake ?? [],
    services: config.allContainerWorkloads.map((workload) => ({
      resourceName: ownerName(workload.nameChain, workload.name),
      unstoppable: unstoppableServiceReason({
        onEc2: Boolean(workload.resources?.instanceTypes),
        gradual: Boolean(workload.deployment)
      })
    })),
    databases: config.databases.map((database) => ({
      resourceName: ownerName(database.nameChain, database.name),
      aurora: isAurora(database),
      pausing: isPausingServerless(database),
      readReplicas: Boolean(
        (database.engine.properties as { readReplicas?: unknown[] } | undefined)?.readReplicas?.length
      )
    })),
    bastions: config.bastions.map((bastion) => bastion.name),
    nat: !usesNat ? 'none' : config.natSettings.kind === 'instance' ? 'instances' : 'gateways',
    whenIdle,
    natFunctions: whenIdle
      ? [...new Set(config.vpcLambdasUsingNat.map(({ name, nameChain }) => ownerName(nameChain, name)))]
      : []
  });
};

/**
 * `whenIdle`: one line for the deploy's output when what keeps running keeps a container service or a database awake
 * that the sleep would stop otherwise. `undefined` when there is none.
 */
export const describeKeptAwakeWhileIdle = (config: ConfigManager): string | undefined => {
  if (!sleepConfigOf(config)?.whenIdle) return undefined;
  const kept = sleepPlanOf(config).usedWhileAsleep;
  if (!kept.length) return undefined;
  const quoted = (names: string[]) => names.map((name) => `\`${name}\``).join(', ');
  return `\`sleep.whenIdle\` keeps ${kept
    .map(({ resourceName, users }) => `\`${resourceName}\` (used by ${quoted(users)})`)
    .join(
      ', '
    )} running while the stage sleeps: functions and other resources that do not sleep connect to ${kept.length === 1 ? 'it' : 'them'}.`;
};

/**
 * Refuses a sleep that stops the reader of a queue keeping messages for less than an hour. A message that arrives just
 * after a check waits up to 5 minutes for the next one and several more while the stage wakes, so it could expire
 * unread. Scheduled, idle and manual sleep all wake on the same checks, so they share this rule.
 */
const assertQueueOutlastsWake = ({
  queueName,
  retentionSeconds,
  consumers
}: {
  queueName: string;
  retentionSeconds: number | undefined;
  consumers: string[];
}) => {
  if (retentionSeconds === undefined || retentionSeconds >= MIN_SLEEP_QUEUE_RETENTION_SECONDS) return;
  const reader = consumers[0]!;
  throw configError(
    'CONFIG_SLEEP_QUEUE_RETENTION_TOO_SHORT',
    `\`sleep\` lets \`${reader}\` sleep, and it reads queue \`${queueName}\`, which keeps a message for ${retentionSeconds} seconds. A message can wait up to 5 minutes before Stacktape notices it and several more minutes while the stage wakes, so it could expire before \`${reader}\` reads it.`,
    [
      `List \`${reader}\` in \`sleep.keepAwake\`, so it keeps running and reads every message at once.`,
      `Or raise \`messageRetentionPeriodSeconds\` of \`${queueName}\` to at least ${MIN_SLEEP_QUEUE_RETENTION_SECONDS} (1 hour).`
    ]
  );
};

/**
 * What a sleep stops and what it leaves running, as the config says it. The workflow checks every target against the
 * real resource again before it stops it.
 */
const resolveTargets = (
  config: ConfigManager,
  stack: FeatureContext['stack']
): Pick<StagePowerSettings, 'targets' | 'stillBilling' | 'queues'> => {
  assertKeepAwakeKnown(config);
  const targets: PowerTarget[] = [];
  const resources = (config.config?.resources ?? {}) as Record<string, RawResource>;
  const connectsTo = connectionsOf(config);
  const { type: natType, availabilityZones } = config.natSettings;
  const natNames = Array.from({ length: Math.min(availabilityZones, MAX_NAT_ZONES) }, (_, azIndex) =>
    natType === 'ec2' ? 'NAT instance' : `NAT instance ${azIndex + 1}`
  );
  const plan = sleepPlanOf(config);
  const stillBilling: StillBilling[] = plan.stillBilling.map(({ resourceName, reason }) =>
    billing(resourceName, reason)
  );

  /** The services the sleep stops, with the queues they read from. */
  const stopped: { name: string; queues: string[] }[] = [];
  const stoppedServices = new Set(plan.services);
  for (const workload of config.allContainerWorkloads) {
    const resourceName = ownerName(workload.nameChain, workload.name);
    if (!stoppedServices.has(resourceName)) continue;
    const uses = connectsTo(resourceName);
    const usesNatInstances = plan.natInstancesStop && workload.usePrivateSubnetsWithNAT;
    targets.push({
      kind: 'service',
      resourceName,
      logicalId: cfLogicalNames.ecsService(workload.name, false),
      needs: [...uses, ...(usesNatInstances ? natNames : [])],
      clusterLogicalId: cfLogicalNames.ecsCluster(workload.name)
    });
    stopped.push({ name: resourceName, queues: uses.filter((name) => resources[name]?.type === 'sqs-queue') });
  }

  const stoppedDatabases = new Map(plan.databases.map(({ resourceName, kind }) => [resourceName, kind]));
  for (const database of config.databases) {
    const resourceName = ownerName(database.nameChain, database.name);
    const kind = stoppedDatabases.get(resourceName);
    if (kind === 'cluster') {
      targets.push({ kind: 'cluster', resourceName, logicalId: cfLogicalNames.auroraDbCluster(database.name) });
    } else if (kind === 'instance') {
      targets.push({ kind: 'instance', resourceName, logicalId: cfLogicalNames.dbInstance(database.name) });
    }
  }

  for (const name of plan.bastions) {
    targets.push({
      kind: 'group',
      use: 'bastion',
      resourceName: name,
      logicalId: cfLogicalNames.bastionEc2AutoscalingGroup(name)
    });
  }

  if (plan.natInstancesStop) {
    // One NAT instance group for each zone: a single-zone `ec2` NAT has only the first.
    for (let azIndex = 0; azIndex < natNames.length; azIndex++) {
      targets.push({
        kind: 'group',
        use: 'nat',
        resourceName: natNames[azIndex]!,
        logicalId: cfLogicalNames.natInstanceAutoscalingGroup(azIndex),
        heartbeatParameter: getNatInstanceHeartbeatParameterName({
          stackName: stack.stackName,
          region: stack.region,
          azIndex
        })
      });
    }
  }

  const alwaysOn: [{ name: string; nameChain?: string[] }[], string][] = [
    [config.allApplicationLoadBalancers, 'AWS bills a load balancer by the hour, used or not. It cannot be stopped.'],
    [config.allNetworkLoadBalancers, 'AWS bills a load balancer by the hour, used or not. It cannot be stopped.'],
    [config.redisCaches, 'Sleep does not stop Redis. It keeps running.'],
    [config.openSearchDomains, 'Sleep does not stop OpenSearch. It keeps running.'],
    [config.kafkaClusters, 'Sleep does not stop Kafka. It keeps running.']
  ];
  for (const [alwaysOnResources, reason] of alwaysOn) {
    for (const { name, nameChain } of alwaysOnResources)
      stillBilling.push(billing(displayName(nameChain, name), reason));
  }

  const queues: WatchedQueue[] = config.sqsQueues.flatMap((queue) => {
    const consumers = stopped.filter(({ queues: read }) => read.includes(queue.name)).map(({ name }) => name);
    if (!consumers.length) return [];
    assertQueueOutlastsWake({
      queueName: queue.name,
      retentionSeconds: queue.messageRetentionPeriodSeconds,
      consumers
    });
    const queueName = awsResourceNames.sqsQueue(queue.name, stack.stackName, Boolean(queue.fifoEnabled));
    return [
      {
        resourceName: queue.name,
        queueName,
        queueUrl: `https://sqs.${stack.region}.amazonaws.com/${stack.accountId}/${queueName}`,
        retentionSeconds: queue.messageRetentionPeriodSeconds ?? DEFAULT_RETENTION_SECONDS,
        consumers
      }
    ];
  });
  return { targets, stillBilling, ...(queues.length && { queues }) };
};

const formatList = (items: string[]) => new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(items);

/**
 * How long a visit waits for the stage, in minutes: a stopped database takes longest to start. Measured on AWS
 * (`EXPECTED_WAKE_SECONDS`), so the deploy can say it before the stage has ever woken.
 */
export const expectedWakeMinutes = (withDatabase: boolean) =>
  Math.round(EXPECTED_WAKE_SECONDS[withDatabase ? 'database' : 'containers'] / 60);

/** The databases a sleep stops, by resource name. */
export const sleepingDatabasesOf = (targets: PowerTarget[]) => [
  ...new Set(
    targets.filter(({ kind }) => kind === 'instance' || kind === 'cluster').map(({ resourceName }) => resourceName)
  )
];

/**
 * "Opening the stage's address wakes it in about 5 minutes, because `db` has to start. To keep `db` running (about
 * $13/mo), list it in `sleep.keepAwake`." The price is the databases' instances for a whole month, when the estimate
 * has all of them. `keepAwake: false` leaves out the second sentence.
 */
export const describeVisitWake = ({
  databases,
  queues = false,
  monthlyUsd,
  keepAwake = true
}: {
  databases: string[];
  queues?: boolean;
  monthlyUsd?: number;
  keepAwake?: boolean;
}) => {
  const what = `Opening the stage's address${queues ? " or a message in a worker's queue" : ''}`;
  const minutes = expectedWakeMinutes(databases.length > 0);
  if (!databases.length) return `${what} wakes it in about ${minutes} minutes.`;
  const names = formatList(databases.map((name) => `\`${name}\``));
  const one = databases.length === 1;
  const price = monthlyUsd !== undefined && monthlyUsd >= 1 ? ` (about $${Math.round(monthlyUsd)}/mo)` : '';
  const waits = `${what} wakes it in about ${minutes} minutes, because ${names} ${one ? 'has' : 'have'} to start.`;
  if (!keepAwake) return waits;
  return `${waits} To keep ${one ? names : 'them'} running${price}, list ${one ? 'it' : 'them'} in \`sleep.keepAwake\`.`;
};

/** What keeping these databases awake costs a month, when the estimate prices every one of them. */
const keepAwakeMonthlyUsd = (
  databases: string[],
  priced: { resourceName: string; monthlyUsd: number }[] | undefined
) => {
  const amounts = databases.map((name) => priced?.find(({ resourceName }) => resourceName === name)?.monthlyUsd);
  return amounts.every((amount) => amount !== undefined)
    ? amounts.reduce<number>((sum, amount) => sum + amount!, 0)
    : undefined;
};

/**
 * The line a deploy prints for `sleep`: what a sleep stops, when, and what wakes it. The awake hours start their wake
 * early enough to have the stage up at `from`. With `whenIdle` a visit wakes the
 * stage, and the line says how long that takes and how to keep a slow database running. With only awake hours a visit
 * does not wake it. Some resources keep billing while the stage sleeps (a load balancer, storage, an Elastic IP);
 * `stacktape stage status` lists them with their prices. `sleepingDatabases` comes from the deploy's price estimate.
 */
export const describeSleepOnDeploy = (
  { awakeHours, whenIdle, targets }: StagePowerSettings,
  sleepingDatabases?: { resourceName: string; monthlyUsd: number }[]
): string => {
  if (!targets.length) {
    return 'Sleep: nothing in this stage can be stopped, so a sleep changes nothing. `stacktape stage status` lists what keeps billing.';
  }
  const isNat = (target: PowerTarget) => target.kind === 'group' && target.use === 'nat';
  const nats = targets.filter(isNat).length;
  const names = [
    ...new Set(targets.filter((target) => !isNat(target)).map(({ resourceName }) => `\`${resourceName}\``)),
    ...(nats ? [nats === 1 ? 'the NAT instance' : 'the NAT instances'] : [])
  ];
  const stops = formatList(names);
  const hours = awakeHours && `outside the awake hours (${describeAwakeHours(awakeHours)})`;
  const idle = whenIdle && `once nobody has used the stage for ${whenIdle.afterMinutes} minutes`;
  const when = hours && idle ? `${hours}, ${idle}` : (hours ?? idle);
  const databases = sleepingDatabasesOf(targets);
  const early =
    awakeHours && !isAlwaysAwake(awakeHours)
      ? ` The wake starts about ${scheduledWakeLeadMinutes({ stopsDatabase: databases.length > 0 })} minutes before ${awakeHours.from}, so the stage is up at ${awakeHours.from}.`
      : '';
  const wakes = whenIdle
    ? ` ${describeVisitWake({ databases, queues: whenIdle.queues.length > 0, monthlyUsd: keepAwakeMonthlyUsd(databases, sleepingDatabases) })}`
    : hours
      ? ' Outside those hours, opening its address does not wake it: use `stacktape stage wake` or the Console.'
      : '';
  return when
    ? `Sleep: Stacktape stops ${stops} ${when}.${early}${wakes} Some resources keep billing while it sleeps: \`stacktape stage status\` lists them.`
    : `Sleep: Stacktape stops ${stops} only when someone puts the stage to sleep (\`stacktape stage sleep\` or the Console). Some resources keep billing while it sleeps: \`stacktape stage status\` lists them.`;
};

/**
 * The queues a schedule leaves without their workers for longer than SQS keeps a message, with what to say about
 * each. Nothing is lost: the stage check wakes the stage before a message gets that old. But the stage then wakes
 * outside its awake hours, which the people who set the hours should know.
 */
export const describeQueueRetentionRisks = (settings: StagePowerSettings | undefined): string[] => {
  if (!settings?.awakeHours || !settings.queues?.length) return [];
  const longest = longestSleepSeconds(settings.awakeHours);
  return settings.queues
    .filter(
      ({ retentionSeconds }) =>
        longest > retentionSeconds - queueWakeMarginSeconds({ retentionSeconds, lastWakeSeconds: ASSUMED_WAKE_SECONDS })
    )
    .map(
      ({ resourceName, retentionSeconds, consumers }) =>
        `Queue \`${resourceName}\` keeps a message for ${describeSeconds(retentionSeconds)}, and \`sleep.awakeHours\` leaves ${consumers.map((name) => `\`${name}\``).join(', ')} asleep for up to ${describeSeconds(longest)}. When a message waits that long, Stacktape wakes the stage before SQS deletes it, outside the awake hours. To avoid that, raise the queue's \`messageRetentionPeriodSeconds\` or shorten the sleep.`
    );
};

const describeSeconds = (seconds: number) =>
  seconds >= 86_400 && seconds % 86_400 === 0
    ? `${seconds / 86_400} ${seconds === 86_400 ? 'day' : 'days'}`
    : seconds >= 3600
      ? `${Math.round(seconds / 360) / 10} hours`
      : `${Math.round(seconds / 60)} minutes`;

const foreignTargets = (): StagePowerSettings['foreignTargets'] => {
  const raw = process.env[STAGE_POWER_FOREIGN_TARGETS_ENV];
  return raw ? (JSON.parse(raw) as StagePowerSettings['foreignTargets']) : undefined;
};

/** The feature's settings for a config that uses `sleep`, or `undefined`. Throws for a `sleep` that cannot work. */
export const resolveStagePowerSettings = (context: FeatureContext): StagePowerSettings | undefined => {
  const { config } = context;
  if (!sleepConfigOf(config)) return undefined;
  assertNotProduction(context);
  const awakeHours = resolveAwakeHours(config);
  const foreign = foreignTargets();
  const targets = resolveTargets(config, context.stack);
  const whenIdle = resolveWhenIdle(config, targets.targets);
  return {
    ...(awakeHours && { awakeHours }),
    ...(whenIdle && { whenIdle }),
    ...targets,
    ...(foreign && { foreignTargets: foreign })
  };
};

/**
 * `whenIdle`: pointing a route at the waker and back, and a load balancer rule at the waker's target group and back.
 * Each statement names the stack's own routes and rules.
 */
const visitSwapStatements = (settings: StagePowerSettings | undefined): ResolvedIamRoleStatement[] => {
  const swaps = settings?.whenIdle?.swaps ?? [];
  const routes = swaps.flatMap((swap) => (swap.kind === 'http-api-route' ? [swap] : []));
  const rules = swaps.flatMap((swap) => (swap.kind === 'listener-rule' ? [swap] : []));
  return [
    ...(routes.length
      ? [
          allowOnStackResources({
            actions: ['apigateway:GET', 'apigateway:PATCH'],
            resources: routes.map(({ apiLogicalId, routeLogicalId }) =>
              stackResource.arnFromTemplate(
                `arn:\${AWS::Partition}:apigateway:\${AWS::Region}::/apis/\${${apiLogicalId}}/routes/\${${routeLogicalId}}`
              )
            )
          })
        ]
      : []),
    ...(rules.length
      ? [
          allowReadOnly({ actions: ['elasticloadbalancing:DescribeRules'] }),
          allowOnStackResources({
            actions: ['elasticloadbalancing:ModifyRule'],
            resources: rules.map(({ ruleLogicalId }) => stackResource.ref(ruleLogicalId))
          })
        ]
      : [])
  ];
};

/**
 * `whenIdle`: what the check reads to tell whether anyone uses the stage. The stack's own resource list (to find its
 * entry points and its queues), request and message counts in CloudWatch, and the message counts of the stage's own
 * queues. `cloudwatch:GetMetricData` and `sqs:GetQueueAttributes` on a queue come once: the retention
 * watch's statements already allow them for its queues.
 */
const idleCheckStatements = (settings: StagePowerSettings | undefined): ResolvedIamRoleStatement[] => {
  const whenIdle = settings?.whenIdle;
  if (!whenIdle) return [];
  const watched = new Set((settings.queues ?? []).map(({ resourceName }) => resourceName));
  const queues = whenIdle.queues.filter(({ resourceName }) => !watched.has(resourceName));
  return [
    allowReadOnly({ actions: ['cloudformation:ListStackResources'], resources: [ref('AWS::StackId')] }),
    // Request counts of every entry point of the stack, and how many messages its queues received.
    ...(!watched.size ? [allowReadOnly({ actions: ['cloudwatch:GetMetricData'] })] : []),
    ...(queues.length
      ? [
          allowReadOnly({
            actions: ['sqs:GetQueueAttributes'],
            resources: queues.map(({ logicalId }) => getAtt(logicalId, 'Arn'))
          })
        ]
      : [])
  ];
};

const rdsArn = (kind: 'cluster' | 'db', logicalId: string) =>
  `arn:\${AWS::Partition}:rds:\${AWS::Region}:\${AWS::AccountId}:${kind}:\${${logicalId}}`;

/** Reading the status of the stage's own databases, for the workflow and for the check. */
const databaseReadStatements = (targets: PowerTarget[]): ResolvedIamRoleStatement[] => {
  const clusters = targets.filter(({ kind }) => kind === 'cluster');
  const instances = targets.filter(({ kind }) => kind === 'instance');
  return [
    ...(clusters.length
      ? [
          allowReadOnly({
            actions: ['rds:DescribeDBClusters'],
            resources: clusters.map(({ logicalId }) => sub(rdsArn('cluster', logicalId)))
          })
        ]
      : []),
    ...(instances.length
      ? [
          allowReadOnly({
            actions: ['rds:DescribeDBInstances'],
            resources: instances.map(({ logicalId }) => sub(rdsArn('db', logicalId)))
          })
        ]
      : [])
  ];
};

export const stagePowerFeature: StacktapeFeatureDefinition = {
  feature: 'stage-power',
  settingsFields: ['awakeHours', 'whenIdle', 'targets', 'stillBilling', 'queues', 'foreignTargets'],
  settings: (context) => resolveStagePowerSettings(context),
  deployNotice: ({ settings, price, context, deployedFeatures }) =>
    [
      describeSleepOnDeploy(settings as StagePowerSettings, price?.sleepingDatabases),
      ...(deployedFeatures.includes('stage-power') ? [] : [describeSleepVersionRequirement(context.stack.stage)])
    ].join('\n'),
  workflow: {
    memory: 256,
    // One round of a run: a few reads and changes, each with its own short deadline.
    timeout: 120,
    // A run ends when the stage is asleep or awake. Stopping or starting a database takes the longest: minutes.
    runTimeout: 3600,
    iamRoleStatements: (context) => {
      const settings = resolveStagePowerSettings(context);
      const { targets = [] } = settings ?? {};
      const { stackName } = context.stack;
      const of = (kind: PowerTarget['kind']) => targets.filter((target) => target.kind === kind);
      const services = of('service');
      const clusterLogicalIds = [
        ...new Set(
          services.flatMap((target) =>
            target.kind === 'service' && target.clusterLogicalId ? [target.clusterLogicalId] : []
          )
        )
      ];
      const natZones = of('group')
        .filter((target) => target.kind === 'group' && target.use === 'nat')
        .map((_, azIndex) => azIndex);
      return [
        // Which AWS resource is behind each logical ID, for this stack only.
        allowReadOnly({ actions: ['cloudformation:ListStackResources'], resources: [ref('AWS::StackId')] }),
        // These reads cannot be limited to a resource in IAM.
        allowReadOnly({
          actions: [
            'application-autoscaling:DescribeScalableTargets',
            'autoscaling:DescribeAutoScalingGroups',
            'elasticloadbalancing:DescribeTargetHealth'
          ]
        }),
        allowCostMetrics(),
        ...databaseReadStatements(targets),
        ...(services.length
          ? [
              allowOnStackResources({
                actions: ['ecs:DescribeServices', 'ecs:UpdateService'],
                resources: services.map(({ logicalId }) => stackResource.ref(logicalId))
              }),
              // A sleep waits until the containers of stopping tasks have stopped. A task's ID is known only to AWS,
              // so the role may read every task of the stack's own clusters, and nothing else.
              allowReadOnly({ actions: ['ecs:ListTasks'] }),
              ...(clusterLogicalIds.length
                ? [
                    allowOnStackResources({
                      actions: ['ecs:DescribeTasks'],
                      resources: clusterLogicalIds.map((logicalId) =>
                        stackResource.childrenOf(
                          `arn:\${AWS::Partition}:ecs:\${AWS::Region}:\${AWS::AccountId}:task/\${${logicalId}}/`
                        )
                      )
                    })
                  ]
                : []),
              // A scaling target has an ID that only AWS knows, so it is reached through the stack's tag.
              allowOnResourcesTaggedWithStack({
                actions: ['application-autoscaling:RegisterScalableTarget'],
                resourceArnPatterns: [
                  'arn:${AWS::Partition}:application-autoscaling:${AWS::Region}:${AWS::AccountId}:scalable-target/*'
                ],
                stackName
              })
            ]
          : []),
        ...(of('cluster').length
          ? [
              allowOnStackResources({
                actions: ['rds:StopDBCluster', 'rds:StartDBCluster'],
                resources: of('cluster').map(({ logicalId }) =>
                  stackResource.arnFromTemplate(rdsArn('cluster', logicalId))
                )
              })
            ]
          : []),
        ...(of('instance').length
          ? [
              allowOnStackResources({
                actions: ['rds:StopDBInstance', 'rds:StartDBInstance'],
                resources: of('instance').map(({ logicalId }) => stackResource.arnFromTemplate(rdsArn('db', logicalId)))
              })
            ]
          : []),
        // A NAT instance group exists only in some stacks, so these are reached through the stack's tag too.
        ...(of('group').length
          ? [
              allowOnResourcesTaggedWithStack({
                actions: ['autoscaling:UpdateAutoScalingGroup'],
                resourceArnPatterns: [
                  'arn:${AWS::Partition}:autoscaling:${AWS::Region}:${AWS::AccountId}:autoScalingGroup:*:autoScalingGroupName/*'
                ],
                stackName
              })
            ]
          : []),
        // The heartbeat a NAT instance writes once it forwards traffic: a wake waits for it.
        ...(natZones.length
          ? [
              allowOnStackResources({
                actions: ['ssm:GetParameter'],
                resources: natZones.map((azIndex) =>
                  stackResource.arnFromTemplate(
                    `arn:\${AWS::Partition}:ssm:\${AWS::Region}:\${AWS::AccountId}:parameter\${${cfLogicalNames.natInstanceHeartbeatParameter(azIndex)}}`
                  )
                )
              })
            ]
          : []),
        ...visitSwapStatements(settings)
      ];
    }
  },
  // The check looks whether a database the sleep stopped is running again, how old the oldest message of a watched
  // queue is, and writes how long the stage slept. With `whenIdle`, it also reads the stage's traffic and queues.
  checkIamRoleStatements: (context) => {
    const settings = resolveStagePowerSettings(context);
    return [
      ...databaseReadStatements(settings?.targets ?? []),
      ...(settings?.queues?.length
        ? [
            // CloudWatch cannot limit a metric read to a resource in IAM.
            allowReadOnly({ actions: ['cloudwatch:GetMetricData'] }),
            // How many messages wait, when CloudWatch has no age: the watched queues only.
            allowReadOnly({
              actions: ['sqs:GetQueueAttributes'],
              resources: settings.queues.map(({ resourceName }) => getAtt(cfLogicalNames.sqsQueue(resourceName), 'Arn'))
            })
          ]
        : []),
      allowCostMetrics(),
      ...idleCheckStatements(settings)
    ];
  }
};
