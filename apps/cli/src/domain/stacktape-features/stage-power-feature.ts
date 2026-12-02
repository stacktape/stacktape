import type { ConfigManager } from '@domain-services/config-manager';
import { longestSleepSeconds, isTimeZone, parseClock } from '@helper-lambdas/stagePower/schedule';
import {
  type AwakeHours,
  type PowerTarget,
  PAUSING_DATABASE_REASON,
  type StagePowerSettings,
  type StillBilling,
  type WatchedQueue,
  type Weekday,
  WEEKDAYS
} from '@helper-lambdas/stagePower/contract';
import { ASSUMED_WAKE_SECONDS, queueWakeMarginSeconds } from '@helper-lambdas/stagePower/decide';
import { getAtt, ref, sub } from '@stacktape/cloudformation/intrinsics';
import type { StpIamRoleStatement } from '@stacktape/config/shared';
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
import { resolveWhenIdle } from './stage-power-idle';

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
  const awakeHours = config.stackConfig.sleep?.awakeHours;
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

/** Resource types a sleep can stop. Everything else keeps running while the stage sleeps. */
const SLEEPING_TYPES = new Set([
  'web-service',
  'private-service',
  'worker-service',
  'multi-container-workload',
  'relational-database',
  'bastion'
]);

const quoted = (names: string[]) => names.map((name) => `\`${name}\``).join(', ');

/**
 * `whenIdle`: the resources that something running connects to, with what connects to them. Functions, batch jobs and
 * web apps on Lambda keep answering while the stage sleeps, and a request to them never reaches the waker, so what they
 * use must keep running. Empty without `whenIdle`: `awakeHours` alone stops what they use at the hours someone chose.
 */
export const usedWhileAsleep = (config: ConfigManager): Map<string, string[]> => {
  const users = new Map<string, string[]>();
  if (!config.stackConfig.sleep?.whenIdle) return users;
  const resources = (config.config?.resources ?? {}) as Record<string, RawResource>;
  for (const [name, resource] of Object.entries(resources)) {
    if (SLEEPING_TYPES.has(resource.type ?? '')) continue;
    const connectTo = resource.properties?.connectTo;
    for (const target of Array.isArray(connectTo) ? connectTo : []) {
      if (typeof target === 'string' && resources[target]) users.set(target, [...(users.get(target) ?? []), name]);
    }
  }
  return users;
};

/**
 * `keepAwake`, the services a sleep cannot stop, what keeps running anyway connects to (`usedWhileAsleep`), and
 * everything those resources connect to, directly or through another resource. A service that keeps running needs its
 * database.
 */
const resolveKeptAwake = (config: ConfigManager, unstoppable: { name: string; reason: string }[]) => {
  const resources = (config.config?.resources ?? {}) as Record<string, RawResource>;
  const listed = config.stackConfig.sleep?.keepAwake ?? [];
  const unknown = listed.find((name) => !resources[name]);
  if (unknown !== undefined) {
    throw configError(
      'CONFIG_SLEEP_KEEP_AWAKE_UNKNOWN',
      `\`sleep.keepAwake\` lists \`${String(unknown)}\`, which is not a resource of this config.`,
      `The resources are: ${Object.keys(resources)
        .map((name) => `\`${name}\``)
        .join(', ')}.`
    );
  }
  const reason = new Map<string, string>();
  const visit = (name: string, why: string) => {
    if (reason.has(name)) return;
    reason.set(name, why);
    const connectTo = resources[name]?.properties?.connectTo;
    for (const target of Array.isArray(connectTo) ? connectTo : []) {
      if (typeof target === 'string' && resources[target]) {
        visit(target, `\`${name}\`, which is kept awake, connects to it, so it keeps running.`);
      }
    }
  };
  for (const name of listed) visit(name, 'It is listed in `keepAwake`, so it keeps running.');
  for (const { name, reason: why } of unstoppable) visit(name, why);
  for (const [name, users] of usedWhileAsleep(config)) {
    visit(
      name,
      users.length === 1
        ? `\`${users[0]}\` connects to it and keeps running while the stage sleeps, so it keeps running too.`
        : `${quoted(users)} connect to it and keep running while the stage sleeps, so it keeps running too.`
    );
  }
  return reason;
};

/**
 * `whenIdle`: one line for the deploy's output when what keeps running keeps a container service or a database awake
 * that the sleep would stop otherwise. `undefined` when there is none.
 */
export const describeKeptAwakeWhileIdle = (config: ConfigManager): string | undefined => {
  const sleeping = new Set([
    ...config.allContainerWorkloads.map(({ name, nameChain }) => ownerName(nameChain, name)),
    ...config.databases
      .filter((database) => !isPausingServerless(database))
      .map(({ name, nameChain }) => ownerName(nameChain, name))
  ]);
  const kept = [...usedWhileAsleep(config)].filter(([name]) => sleeping.has(name));
  if (!kept.length) return undefined;
  return `\`sleep.whenIdle\` keeps ${kept
    .map(([name, users]) => `\`${name}\` (used by ${quoted(users)})`)
    .join(
      ', '
    )} running while the stage sleeps: functions and other resources that do not sleep connect to ${kept.length === 1 ? 'it' : 'them'}.`;
};

/** Container workloads a sleep does not stop, and why. */
const unstoppableWorkloads = (config: ConfigManager) =>
  config.allContainerWorkloads.flatMap((workload) => {
    const name = ownerName(workload.nameChain, workload.name);
    if (workload.resources?.instanceTypes) {
      return [{ name, reason: 'It runs on EC2 instances (`instanceTypes`). Sleep stops only containers on Fargate.' }];
    }
    if (workload.deployment) {
      return [{ name, reason: 'It uses gradual deployments (`deployment`). Sleep does not stop such a service yet.' }];
    }
    return [];
  });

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

const productionReason = (stageName: string, source: ReturnType<typeof stageClassificationForSleep>['source']) =>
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
 * `productionMark` is `data.production` of the state record: a failed deploy that made the stage production left it.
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

/** Refuses `sleep` unless the stage is positively not production. A name that says nothing counts as production. */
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
      'If it is production, leave `sleep` out for this stage. In a TypeScript config, set it only for the stages that should sleep.'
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

/**
 * What a sleep stops and what it leaves running, as the config says it. The workflow checks every target against the
 * real resource again before it stops it.
 */
const resolveTargets = (
  config: ConfigManager,
  stack: FeatureContext['stack']
): Pick<StagePowerSettings, 'targets' | 'stillBilling' | 'queues'> => {
  const keptAwake = resolveKeptAwake(config, unstoppableWorkloads(config));
  const targets: PowerTarget[] = [];
  const stillBilling: StillBilling[] = [];
  const resources = (config.config?.resources ?? {}) as Record<string, RawResource>;
  const connectsTo = (name: string) => {
    const connectTo = resources[name]?.properties?.connectTo;
    return (Array.isArray(connectTo) ? connectTo : []).filter((target): target is string => typeof target === 'string');
  };
  const { kind: natKind, type: natType, availabilityZones } = config.natSettings;
  const usesNat = config.allResourcesRequiringPrivateSubnets.length > 0 && !config.reuseVpcConfig;
  const natNames = Array.from({ length: Math.min(availabilityZones, MAX_NAT_ZONES) }, (_, azIndex) =>
    natType === 'ec2' ? 'NAT instance' : `NAT instance ${azIndex + 1}`
  );
  // `whenIdle`: functions in the VPC keep running while the stage sleeps and reach the internet through the NAT.
  const natFunctions = config.stackConfig.sleep?.whenIdle
    ? [...new Set(config.vpcLambdasUsingNat.map(({ name, nameChain }) => ownerName(nameChain, name)))]
    : [];
  const natInstancesStop = usesNat && natKind === 'instance' && !keptAwake.size && !natFunctions.length;

  /** The services the sleep stops, with the queues they read from. */
  const stopped: { name: string; queues: string[] }[] = [];
  for (const workload of config.allContainerWorkloads) {
    const resourceName = ownerName(workload.nameChain, workload.name);
    const kept = keptAwake.get(resourceName);
    if (kept) {
      stillBilling.push(billing(resourceName, kept));
      continue;
    }
    const uses = connectsTo(resourceName);
    const usesNatInstances = natInstancesStop && workload.usePrivateSubnetsWithNAT;
    targets.push({
      kind: 'service',
      resourceName,
      logicalId: cfLogicalNames.ecsService(workload.name, false),
      needs: [...uses, ...(usesNatInstances ? natNames : [])],
      clusterLogicalId: cfLogicalNames.ecsCluster(workload.name)
    });
    stopped.push({ name: resourceName, queues: uses.filter((name) => resources[name]?.type === 'sqs-queue') });
  }

  for (const database of config.databases) {
    const resourceName = ownerName(database.nameChain, database.name);
    const kept = keptAwake.get(resourceName);
    const replicas = (database.engine.properties as { readReplicas?: unknown[] } | undefined)?.readReplicas;
    if (kept) stillBilling.push(billing(resourceName, kept));
    else if (isPausingServerless(database)) {
      stillBilling.push(billing(resourceName, PAUSING_DATABASE_REASON));
    } else if (isAurora(database)) {
      targets.push({ kind: 'cluster', resourceName, logicalId: cfLogicalNames.auroraDbCluster(database.name) });
    } else if (replicas?.length) {
      stillBilling.push(billing(resourceName, 'AWS cannot stop a database that has read replicas. It keeps running.'));
    } else {
      targets.push({ kind: 'instance', resourceName, logicalId: cfLogicalNames.dbInstance(database.name) });
    }
  }

  for (const bastion of config.bastions) {
    const kept = keptAwake.get(bastion.name);
    if (kept) stillBilling.push(billing(bastion.name, kept));
    else {
      targets.push({
        kind: 'group',
        use: 'bastion',
        resourceName: bastion.name,
        logicalId: cfLogicalNames.bastionEc2AutoscalingGroup(bastion.name)
      });
    }
  }

  if (usesNat && natKind === 'instance') {
    if (keptAwake.size) {
      stillBilling.push(
        billing('NAT instance', 'Something is kept awake and may need the internet, so it keeps running.')
      );
    } else if (natFunctions.length) {
      stillBilling.push(
        billing(
          'NAT instance',
          `${quoted(natFunctions)} reach${natFunctions.length === 1 ? 'es' : ''} the internet through it and keep${natFunctions.length === 1 ? 's' : ''} running while the stage sleeps, so it keeps running.`
        )
      );
    } else {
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
  } else if (usesNat) {
    stillBilling.push(
      billing('NAT gateway', 'AWS bills a NAT gateway by the hour, used or not. It cannot be stopped.')
    );
  }

  const alwaysOn: [{ name: string; nameChain?: string[] }[], string][] = [
    [config.allApplicationLoadBalancers, 'AWS bills a load balancer by the hour, used or not. It cannot be stopped.'],
    [config.allNetworkLoadBalancers, 'AWS bills a load balancer by the hour, used or not. It cannot be stopped.'],
    [config.redisCaches, 'Sleep does not stop Redis. It keeps running.'],
    [config.openSearchDomains, 'Sleep does not stop OpenSearch. It keeps running.'],
    [config.kafkaClusters, 'Sleep does not stop Kafka. It keeps running.']
  ];
  for (const [resources, reason] of alwaysOn) {
    for (const { name, nameChain } of resources) stillBilling.push(billing(displayName(nameChain, name), reason));
  }

  const queues: WatchedQueue[] = config.sqsQueues.flatMap((queue) => {
    const consumers = stopped.filter(({ queues: read }) => read.includes(queue.name)).map(({ name }) => name);
    if (!consumers.length) return [];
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
  if (!config.stackConfig.sleep) return undefined;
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
const visitSwapStatements = (settings: StagePowerSettings | undefined): StpIamRoleStatement[] => {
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
const idleCheckStatements = (settings: StagePowerSettings | undefined): StpIamRoleStatement[] => {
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
const databaseReadStatements = (targets: PowerTarget[]): StpIamRoleStatement[] => {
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
