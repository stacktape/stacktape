import type { ConfigManager } from '@domain-services/config-manager';
import { isTimeZone, parseClock } from '@helper-lambdas/stagePower/schedule';
import {
  type AwakeHours,
  type PowerTarget,
  PAUSING_DATABASE_REASON,
  type StagePowerSettings,
  type StillBilling,
  type Weekday,
  WEEKDAYS
} from '@helper-lambdas/stagePower/contract';
import { ref, sub } from '@stacktape/cloudformation/intrinsics';
import type { StpIamRoleStatement } from '@stacktape/config/shared';
import { parseStageType, stageTypeForAutomaticActions } from '@stacktape/console-api/stages';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { CliError } from '@utils/errors';
import type { FeatureContext, StacktapeFeatureDefinition } from './definitions';
import {
  allowCostMetrics,
  allowOnResourcesTaggedWithStack,
  allowOnStackResources,
  allowReadOnly,
  stackResource
} from './role-statements';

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

/** `keepAwake` and everything those resources connect to, directly or through another resource. */
const resolveKeptAwake = (config: ConfigManager) => {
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
  return reason;
};

/** Refuses `sleep` unless the stage is positively not production. A name that says nothing counts as production. */
const assertNotProduction = ({ config, stack }: FeatureContext) => {
  const stageType = stageTypeForAutomaticActions({
    stageName: stack.stage,
    explicitStageType: parseStageType(config.stackConfig.stageType),
    consoleStageType: parseStageType(config.consoleStageType)
  });
  if (stageType.type === 'non-production') return;
  const why = {
    explicit: 'its config says `stageType: production`',
    console: 'it was created as a production stage in the Stacktape Console',
    name: `its name \`${stack.stage}\` says production`,
    'unknown-name': `its name \`${stack.stage}\` does not say whether it is production, and then Stacktape takes it for production`
  }[stageType.source];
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
const resolveTargets = (config: ConfigManager): Pick<StagePowerSettings, 'targets' | 'stillBilling'> => {
  const keptAwake = resolveKeptAwake(config);
  const targets: PowerTarget[] = [];
  const stillBilling: StillBilling[] = [];

  for (const workload of config.allContainerWorkloads) {
    const resourceName = ownerName(workload.nameChain, workload.name);
    const kept = keptAwake.get(resourceName);
    if (kept) stillBilling.push(billing(resourceName, kept));
    else if (workload.resources?.instanceTypes) {
      stillBilling.push(
        billing(resourceName, 'It runs on EC2 instances (`instanceTypes`). Sleep stops only containers on Fargate.')
      );
    } else if (workload.deployment) {
      stillBilling.push(
        billing(resourceName, 'It uses gradual deployments (`deployment`). Sleep does not stop such a service yet.')
      );
    } else {
      targets.push({ kind: 'service', resourceName, logicalId: cfLogicalNames.ecsService(workload.name, false) });
    }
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

  const { kind: natKind, type: natType } = config.natSettings;
  const usesNat = config.allResourcesRequiringPrivateSubnets.length > 0 && !config.reuseVpcConfig;
  if (usesNat && natKind === 'instance') {
    if (keptAwake.size) {
      stillBilling.push(
        billing('NAT instance', 'Something is kept awake and may need the internet, so it keeps running.')
      );
    } else {
      // The zones a stack really has are found in the stack: a single-zone `ec2` NAT has only the first.
      for (let azIndex = 0; azIndex < MAX_NAT_ZONES; azIndex++) {
        targets.push({
          kind: 'group',
          use: 'nat',
          resourceName: natType === 'ec2' ? 'NAT instance' : `NAT instance ${azIndex + 1}`,
          logicalId: cfLogicalNames.natInstanceAutoscalingGroup(azIndex)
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
  return { targets, stillBilling };
};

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
  return { ...(awakeHours && { awakeHours }), ...resolveTargets(config), ...(foreign && { foreignTargets: foreign }) };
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
  settingsFields: ['awakeHours', 'targets', 'stillBilling', 'foreignTargets'],
  settings: (context) => resolveStagePowerSettings(context),
  workflow: {
    memory: 256,
    // One round of a run: a few reads and changes, each with its own short deadline.
    timeout: 120,
    // A run ends when the stage is asleep or awake. Stopping or starting a database takes the longest: minutes.
    runTimeout: 3600,
    iamRoleStatements: (context) => {
      const { targets = [] } = resolveStagePowerSettings(context) ?? {};
      const { stackName } = context.stack;
      const of = (kind: PowerTarget['kind']) => targets.filter((target) => target.kind === kind);
      const services = of('service');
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
          : [])
      ];
    }
  },
  // The check looks whether a database the sleep stopped is running again, and writes how long the stage slept.
  checkIamRoleStatements: (context) => [
    ...databaseReadStatements(resolveStagePowerSettings(context)?.targets ?? []),
    allowCostMetrics()
  ]
};
