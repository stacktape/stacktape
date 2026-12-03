import type { StpContainerWorkload } from '@domain-services/config-manager/resolved-types/multi-container-workloads';
import { createHash } from 'node:crypto';
import {
  MAX_STOP_HOURS,
  PROPOSAL_HOURS,
  type SpendProtectionSettings,
  type SpendStop,
  type SpendSubject,
  type SpendTrigger,
  FUNCTION_ALIAS,
  SPEND_SCHEDULER_ROLE_ENV,
  spendScheduleName
} from '@helper-lambdas/spendStop/contract';
import { parseStageType, stageTypeForAutomaticActions } from '@stacktape/console-api/stages';
import { leverFor } from '@helper-lambdas/stageCheck/checks/spend/decide';
import {
  METRICS_PER_CDN,
  METRICS_PER_NAT_GATEWAY,
  metricsPerSubject
} from '@helper-lambdas/stageCheck/checks/spend/meters';
import { getAtt, ref, sub } from '@stacktape/cloudformation/intrinsics';
import { type CloudFormationTemplate, cfnResource } from '@stacktape/cloudformation/resource';
import type { StpIamRoleStatement } from '@stacktape/config/shared';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { tagNames } from '@stacktape/naming/tag-names';
import { CliError } from '@utils/errors';
import type { FeatureContext, StacktapeFeatureDefinition } from '../definitions';
import {
  allowCostMetrics,
  allowOnResourcesTaggedWithStack,
  allowOnStackResources,
  allowReadOnly,
  stackResource
} from '../role-statements';
import { estimateMonitoringCost, getSpendUnitPrices } from './prices';

/**
 * Spend protection (`stackConfig.spendProtection`): an alert when a resource spends far above its own normal, and a
 * stop for causes that can be stopped without losing work. The `spend` stage check watches; the `spend-stop` workflow
 * stops and undoes. See `helper-lambdas/spendStop/contract.ts` for what it may promise.
 */

/**
 * Test only: `<resource name>=<function name>`. Lever 3 of that resource acts on the named function of another stack,
 * which the workflow's role must be refused on.
 */
export const SPEND_TEST_FOREIGN_TARGET_ENV = 'STP_INTERNAL_SPEND_TEST_FOREIGN_TARGET';
/** Test only: the longest a stop lasts, in minutes, so a real-AWS scenario sees a stop end by itself. */
export const SPEND_TEST_MAX_STOP_MINUTES_ENV = 'STP_INTERNAL_SPEND_TEST_MAX_STOP_MINUTES';

const DEFAULT_TIMES_NORMAL = 5;
const DEFAULT_MINIMUM_USD_PER_HOUR = 1;

const isFargate = (workload: StpContainerWorkload) => !workload.resources.instanceTypes?.length;

const configError = (message: string) =>
  new CliError({
    category: 'CONFIG_VALIDATION',
    code: 'CONFIG_SPEND_PROTECTION_INVALID',
    message,
    hints: 'See https://docs.stacktape.com/managing-costs/spend-protection/'
  });

const functionTriggers = (fn: FeatureContext['config']['functions'][number]): SpendTrigger[] =>
  (fn.events ?? []).flatMap((event, index): SpendTrigger[] => {
    // The same index the event resolvers use for the mapping's logical ID.
    const mappingLogicalId = cfLogicalNames.eventSourceMapping(fn.name, index);
    if (event.type === 'sqs') {
      const { sqsQueueName, sqsQueueArn } = event.properties;
      return [
        sqsQueueName
          ? { mappingLogicalId, source: 'sqs', sourceLogicalId: cfLogicalNames.sqsQueue(sqsQueueName) }
          : { mappingLogicalId, source: 'sqs', sourceArn: sqsQueueArn }
      ];
    }
    if (event.type === 'kinesis-stream') return [{ mappingLogicalId, source: 'kinesis' }];
    if (event.type === 'dynamo-db-stream') return [{ mappingLogicalId, source: 'dynamodb' }];
    return [];
  });

/** Event types that put a function on a public endpoint. */
const PUBLIC_EVENT_TYPES = new Set([
  'http-api-gateway',
  'application-load-balancer',
  'network-load-balancer',
  'websocket-api-gateway',
  'appsync-api'
]);
const MAPPING_EVENT_TYPES = new Set(['sqs', 'kinesis-stream', 'dynamo-db-stream']);

/**
 * Every way a function is invoked besides its queue and stream mappings: its other event types, a function URL, and
 * every other resource of the config that names it (`connectTo`, a destination, a state machine, a CloudFormation
 * resource). Errs towards finding too much: a function with anything here is never stopped without a person.
 */
const functionIngress = (
  fn: FeatureContext['config']['functions'][number],
  config: FeatureContext['config']
): { otherIngress: string[]; publicIngress: boolean } => {
  const otherIngress: string[] = [];
  let publicIngress = false;
  for (const event of fn.events ?? []) {
    if (MAPPING_EVENT_TYPES.has(event.type)) continue;
    otherIngress.push(`${event.type} event`);
    if (PUBLIC_EVENT_TYPES.has(event.type)) publicIngress = true;
  }
  if (fn.url?.enabled) {
    otherIngress.push('function URL');
    publicIngress = true;
  }
  const mentions = [
    `$ResourceParam('${fn.name}'`,
    `$ResourceParam(\\"${fn.name}\\"`,
    `$CfResourceParam('${fn.cfLogicalName}'`,
    `"${fn.cfLogicalName}"`,
    fn.resourceName
  ];
  const others: { name: string; type?: string; connectTo?: unknown }[] = [
    ...config.allConfigResources,
    ...config.cloudformationResources
  ];
  for (const other of others) {
    if (other.name === fn.name && other.type === 'function') continue;
    if (Array.isArray(other.connectTo) && other.connectTo.includes(fn.name)) {
      otherIngress.push(`connectTo of ${other.name}`);
      continue;
    }
    const text = JSON.stringify(other) ?? '';
    if (mentions.some((mention) => text.includes(mention))) otherIngress.push(`named by ${other.name}`);
  }
  return { otherIngress, publicIngress };
};

/** The resources spend protection watches, from the config. NAT gateways and CDNs are found at run time. */
export const getSpendSubjects = ({ config }: FeatureContext): SpendSubject[] => {
  const subjects: SpendSubject[] = [];
  for (const fn of config.functions) {
    subjects.push({
      meter: 'lambda',
      resourceName: fn.name,
      functionName: fn.resourceName,
      functionLogicalId: fn.cfLogicalName,
      memoryMb: fn.memory ?? 128,
      arm: fn.architecture === 'arm64',
      provisionedConcurrency: Boolean(fn.provisionedConcurrency),
      triggers: functionTriggers(fn),
      ...functionIngress(fn, config)
    });
    if (!fn.logging?.disabled) {
      subjects.push({
        meter: 'log-ingestion',
        resourceName: fn.name,
        logGroupLogicalIds: [cfLogicalNames.lambdaLogGroup(fn.name)]
      });
    }
  }
  for (const workload of config.allContainerWorkloads) {
    if (!isFargate(workload)) continue;
    const { minInstances, maxInstances } = workload.scaling ?? { minInstances: 1, maxInstances: 1 };
    subjects.push({
      meter: 'fargate',
      resourceName: workload.name,
      clusterLogicalId: cfLogicalNames.ecsCluster(workload.name),
      serviceLogicalId: cfLogicalNames.ecsService(workload.name, Boolean(workload.deployment)),
      scaling:
        workload.scaling && maxInstances > minInstances
          ? { scalableTargetLogicalId: cfLogicalNames.autoScalingTarget(workload.name), minInstances, maxInstances }
          : null,
      vcpu: workload.resources.cpu ?? 0.25,
      memoryGb: (workload.resources.memory ?? 512) / 1024,
      arm: workload.resources.architecture === 'arm64'
    });
    subjects.push({
      meter: 'log-ingestion',
      resourceName: workload.name,
      logGroupLogicalIds: workload.containers.map(({ name }) => cfLogicalNames.ecsLogGroup(workload.name, name))
    });
  }
  for (const database of config.databases ?? []) {
    const engine = database.engine as { type: string; properties?: { serverlessReadersCount?: number } };
    if (engine.type !== 'aurora-postgresql-serverless-v2' && engine.type !== 'aurora-mysql-serverless-v2') continue;
    const instances = (engine.properties?.serverlessReadersCount ?? 0) + 1;
    subjects.push({
      meter: 'aurora-acu',
      resourceName: database.name,
      instanceLogicalIds: Array.from({ length: instances }, (_, index) =>
        cfLogicalNames.auroraDbInstance(database.name, index)
      )
    });
  }
  for (const table of config.dynamoDbTables) {
    // A table with provisioned capacity bills the same however much it is used.
    if (table.provisionedThroughput) continue;
    subjects.push({
      meter: 'dynamodb-requests',
      resourceName: table.name,
      tableLogicalId: cfLogicalNames.dynamoGlobalTable(table.name)
    });
  }
  for (const api of config.httpApiGateways) {
    subjects.push({
      meter: 'http-api-requests',
      resourceName: api.name,
      apiLogicalId: cfLogicalNames.httpApi(api.name)
    });
  }
  return subjects;
};

export const getSpendSettings = (context: FeatureContext): SpendProtectionSettings | undefined => {
  const { config, stack } = context;
  const option = config.stackConfig?.spendProtection;
  if (!option || option.alarm === false) return undefined;
  const alarm = typeof option.alarm === 'object' ? option.alarm : {};
  const timesNormal = alarm.timesNormal ?? DEFAULT_TIMES_NORMAL;
  const minimumUsdPerHour = alarm.minimumUsdPerHour ?? DEFAULT_MINIMUM_USD_PER_HOUR;
  if (!(timesNormal >= 1.5 && timesNormal <= 1000)) {
    throw configError(
      `\`stackConfig.spendProtection.alarm.timesNormal\` is ${timesNormal}. Use a number from 1.5 to 1000: how many times its normal a resource must spend before it alerts.`
    );
  }
  if (!(minimumUsdPerHour >= 0 && minimumUsdPerHour <= 100_000)) {
    throw configError(
      `\`stackConfig.spendProtection.alarm.minimumUsdPerHour\` is ${minimumUsdPerHour}. Use a number of US dollars an hour, 0 or more.`
    );
  }
  if (option.stop !== undefined && !['never', 'ask', 'automatic'].includes(option.stop)) {
    throw configError(`\`stackConfig.spendProtection.stop\` must be \`never\`, \`ask\` or \`automatic\`.`);
  }
  const [foreignResource, foreignFunction] = (process.env[SPEND_TEST_FOREIGN_TARGET_ENV] ?? '').split('=');
  const testForeignTarget =
    foreignResource && foreignFunction ? { resourceName: foreignResource, functionName: foreignFunction } : undefined;
  const testMaxStopMinutes = Number(process.env[SPEND_TEST_MAX_STOP_MINUTES_ENV]) || undefined;
  const subjects = getSpendSubjects(context);
  return {
    alarm: { timesNormal, minimumUsdPerHour },
    ...(option.stop ? { stop: option.stop } : {}),
    subjects,
    discover: ['nat-data', 'cdn-data'],
    prices: getSpendUnitPrices(stack.region),
    ...(queueLeverSubjects(subjects).length ? { scheduleGroupName: spendScheduleGroupName(stack.stackName) } : {}),
    ...(testForeignTarget ? { testForeignTarget } : {}),
    ...(testMaxStopMinutes ? { testMaxStopMinutes } : {})
  };
};

/** Whether the stage counts as non-production for automatic actions, as the settings record will say. */
const isPositivelyNonProduction = ({ config, stack }: FeatureContext) =>
  stageTypeForAutomaticActions({
    stageName: stack.stage,
    explicitStageType: parseStageType(config.stackConfig?.stageType),
    consoleStageType: parseStageType(config.consoleStageType)
  }).type === 'non-production';

/** The functions whose only trigger is a queue of the stack: the only ones lever 1 may stop. */
const queueLeverSubjects = (subjects: SpendSubject[]) =>
  subjects.filter(
    (subject): subject is Extract<SpendSubject, { meter: 'lambda' }> =>
      subject.meter === 'lambda' && (leverFor(subject, false) as { lever?: string }).lever === 'disable-trigger'
  );

/** The schedule group of the stack's stop ends: `<stack name>-spend`, shortened with a hash when too long. */
export const spendScheduleGroupName = (stackName: string) => {
  const name = `${stackName}-spend`;
  if (name.length <= 64) return name;
  const hash = createHash('sha256').update(stackName).digest('hex').slice(0, 8);
  return `${stackName.slice(0, 64 - hash.length - 7)}-${hash}-spend`;
};

/** The metrics the check reads every tick, counting one NAT gateway per availability zone the stack has. */
export const countSpendMetrics = (
  settings: SpendProtectionSettings,
  template?: Pick<CloudFormationTemplate, 'Resources'>
) => {
  const resources = Object.values(template?.Resources ?? {});
  const natGateways = resources.filter(({ Type }) => Type === 'AWS::EC2::NatGateway').length;
  const cdns = resources.filter(({ Type }) => Type === 'AWS::CloudFront::Distribution').length;
  return (
    settings.subjects.reduce((total, subject) => total + metricsPerSubject(subject), 0) +
    natGateways * METRICS_PER_NAT_GATEWAY +
    cdns * METRICS_PER_CDN
  );
};

/** One line for the deploy: what is watched and what the monitoring itself costs a month. */
export const describeSpendMonitoring = ({
  settings,
  region,
  template
}: {
  settings: SpendProtectionSettings;
  region: string;
  template?: Pick<CloudFormationTemplate, 'Resources'>;
}) => {
  const metrics = countSpendMetrics(settings, template);
  const cost = estimateMonitoringCost({ metrics, region });
  const resources = new Set(settings.subjects.map(({ resourceName }) => resourceName)).size;
  return `Spend protection watches ${resources} resource${resources === 1 ? '' : 's'} (${metrics} CloudWatch metrics every five minutes). The monitoring itself costs about $${cost.monthlyUsd.toFixed(2)} a month at list prices: $${cost.metricReadsUsd.toFixed(2)} for metric reads, $${cost.stackMetricUsd.toFixed(2)} for the stack's spend metric, $${cost.checkFunctionUsd.toFixed(2)} for the check function.`;
};

const lambdaSubjects = (settings: SpendProtectionSettings) =>
  settings.subjects.filter(
    (subject): subject is Extract<SpendSubject, { meter: 'lambda' }> => subject.meter === 'lambda'
  );

const fargateSubjects = (settings: SpendProtectionSettings) =>
  settings.subjects.filter(
    (subject): subject is Extract<SpendSubject, { meter: 'fargate' }> =>
      subject.meter === 'fargate' && Boolean(subject.scaling)
  );

/** The functions lever 3 may throttle on a stage of this type. */
const zeroConcurrencySubjects = (settings: SpendProtectionSettings, positivelyNonProduction: boolean) =>
  lambdaSubjects(settings).filter((subject) => {
    const fit = leverFor(subject, positivelyNonProduction);
    return 'lever' in fit && fit.lever === 'zero-concurrency';
  });

/**
 * Whether the workflow of a release with these settings may restore what a stop changed. Its role has each lever only
 * on the subjects that lever fits (`workflowStatements`), and lever 1 also needs the release's end schedule group.
 */
export const releaseCanRestore = ({
  settings,
  positivelyNonProduction,
  stop
}: {
  settings: SpendProtectionSettings;
  positivelyNonProduction: boolean;
  stop: Pick<SpendStop, 'resourceName' | 'lever'>;
}) => {
  if (settings.stop === 'never') return false;
  const subjects =
    stop.lever === 'disable-trigger'
      ? queueLeverSubjects(settings.subjects)
      : stop.lever === 'zero-concurrency'
        ? zeroConcurrencySubjects(settings, positivelyNonProduction)
        : fargateSubjects(settings);
  return subjects.some(({ resourceName }) => resourceName === stop.resourceName);
};

const queueArns = (settings: SpendProtectionSettings) =>
  lambdaSubjects(settings).flatMap(({ triggers }) =>
    triggers.flatMap(({ source, sourceArn, sourceLogicalId }) =>
      source !== 'sqs'
        ? []
        : sourceLogicalId
          ? [stackResource.arnAttribute(sourceLogicalId).arn as unknown as string]
          : sourceArn
            ? [sourceArn]
            : []
    )
  );

/** What the workflow may do: exactly the three levers on the stack's own resources, and the reads they need. */
const workflowStatements = (context: FeatureContext): StpIamRoleStatement[] => {
  const settings = getSpendSettings(context);
  if (!settings) return [];
  const statements: StpIamRoleStatement[] = [
    allowReadOnly({ actions: ['cloudformation:ListStackResources'], resources: [ref('AWS::StackId')] }),
    allowReadOnly({ actions: ['cloudwatch:GetMetricData'] })
  ];
  if (settings.stop === 'never') return statements;
  const leverOne = queueLeverSubjects(settings.subjects);
  if (leverOne.length) {
    // Lever 1, and the one-time schedule that turns the trigger back on by itself.
    statements.push(
      allowOnStackResources({
        actions: ['lambda:GetEventSourceMapping', 'lambda:UpdateEventSourceMapping'],
        resources: leverOneMappingArns(leverOne)
      }),
      allowReadOnly({ actions: ['lambda:ListEventSourceMappings'] }),
      allowOnStackResources({
        // Before an automatic stop the workflow checks that nothing else invokes the function (`otherWaysIn`).
        actions: ['lambda:GetPolicy'],
        resources: leverOne.flatMap(({ functionLogicalId }) => [
          stackResource.arnAttribute(functionLogicalId),
          stackResource.arnFromTemplate(`\${${functionLogicalId}.Arn}:${FUNCTION_ALIAS}`)
        ])
      }),
      allowOnStackResources({
        actions: ['scheduler:CreateSchedule', 'scheduler:GetSchedule', 'scheduler:DeleteSchedule'],
        resources: leverOne.map(({ resourceName }) =>
          stackResource.arnFromTemplate(
            `arn:\${AWS::Partition}:scheduler:\${AWS::Region}:\${AWS::AccountId}:schedule/\${${cfLogicalNames.spendStopScheduleGroup()}}/${spendScheduleName(resourceName)}`
          )
        )
      }),
      allowOnStackResources({
        actions: ['iam:PassRole'],
        resources: [stackResource.arnAttribute(cfLogicalNames.spendStopSchedulerRole())]
      }),
      // A queue that is another queue's dead-letter queue is never paused (`retentionHeadroomHours`).
      allowOnStackResources({
        actions: ['sqs:ListDeadLetterSourceQueues'],
        resources: leverOne.map(({ triggers }) => stackResource.arnAttribute(triggers[0]!.sourceLogicalId!))
      })
    );
  }
  const queues = queueArns(settings);
  if (queues.length) statements.push(allowReadOnly({ actions: ['sqs:GetQueueAttributes'], resources: queues }));
  const levelThree = zeroConcurrencySubjects(settings, isPositivelyNonProduction(context));
  if (levelThree.length) {
    // Lever 3.
    statements.push(
      allowOnStackResources({
        actions: [
          'lambda:GetFunctionConcurrency',
          'lambda:ListProvisionedConcurrencyConfigs',
          'lambda:PutFunctionConcurrency',
          'lambda:DeleteFunctionConcurrency'
        ],
        resources: levelThree.map(({ functionLogicalId }) => stackResource.arnAttribute(functionLogicalId))
      })
    );
  }
  const services = fargateSubjects(settings);
  if (services.length) {
    // Lever 2. The scalable targets carry the stack's tag (`tagScalableTargets`): IAM cannot name them by ARN.
    statements.push(
      allowReadOnly({ actions: ['application-autoscaling:DescribeScalableTargets'] }),
      allowOnResourcesTaggedWithStack({
        actions: ['application-autoscaling:RegisterScalableTarget'],
        resourceArnPatterns: [
          'arn:${AWS::Partition}:application-autoscaling:${AWS::Region}:${AWS::AccountId}:scalable-target/*'
        ],
        stackName: context.stack.stackName
      }),
      allowOnStackResources({
        actions: ['ecs:DescribeServices', 'ecs:UpdateService'],
        resources: services.map(({ serviceLogicalId }) => stackResource.ref(serviceLogicalId))
      })
    );
  }
  return statements;
};

const leverOneMappingArns = (subjects: Extract<SpendSubject, { meter: 'lambda' }>[]) =>
  subjects.flatMap(({ triggers }) =>
    triggers.map(({ mappingLogicalId }) =>
      stackResource.arnFromTemplate(
        `arn:\${AWS::Partition}:lambda:\${AWS::Region}:\${AWS::AccountId}:event-source-mapping:\${${mappingLogicalId}}`
      )
    )
  );

/** What the check may read, beyond the records. Nothing that changes a resource. */
const checkStatements = (context: FeatureContext): StpIamRoleStatement[] => {
  const settings = getSpendSettings(context);
  if (!settings) return [];
  const queues = queueArns(settings);
  return [
    allowReadOnly({ actions: ['cloudformation:ListStackResources'], resources: [ref('AWS::StackId')] }),
    allowReadOnly({
      actions: [
        'cloudwatch:GetMetricData',
        'lambda:GetEventSourceMapping',
        'lambda:GetFunctionConcurrency',
        'application-autoscaling:DescribeScalableTargets'
      ]
    }),
    ...(queues.length ? [allowReadOnly({ actions: ['sqs:GetQueueAttributes'], resources: queues })] : []),
    allowCostMetrics()
  ];
};

/**
 * Adds what spend protection needs on the stack's own resources:
 *
 * - The stack's tag on the scalable targets lever 2 may change, so its role reaches only them. A tag is changed in
 *   place; the scalable target is not replaced.
 * - For lever 1, the schedule group and the role its one-time schedules act with. A schedule created with a stop turns
 *   the queue trigger back on at the stop's end by itself, whether or not the stage check or the workflow still run.
 *   The role may do only that, on exactly the watched triggers.
 */
const addSpendResources = (context: FeatureContext, template: CloudFormationTemplate) => {
  const settings = getSpendSettings(context);
  if (!settings) return;
  const leverOne = settings.stop === 'never' ? [] : queueLeverSubjects(settings.subjects);
  if (leverOne.length) {
    const groupName = settings.scheduleGroupName!;
    template.Resources[cfLogicalNames.spendStopScheduleGroup()] = cfnResource('AWS::Scheduler::ScheduleGroup', {
      Name: groupName
    });
    template.Resources[cfLogicalNames.spendStopSchedulerRole()] = cfnResource('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Version: '2012-10-17',
        Statement: [
          {
            Effect: 'Allow',
            Principal: { Service: 'scheduler.amazonaws.com' },
            Action: 'sts:AssumeRole',
            Condition: {
              StringEquals: { 'aws:SourceAccount': ref('AWS::AccountId') },
              // Only schedules of the stack's own group. AWS names the group or the schedule here, depending on the
              // call, so both are listed; the group's name is unique to the stack.
              ArnLike: {
                'aws:SourceArn': [
                  sub(
                    `arn:\${AWS::Partition}:scheduler:\${AWS::Region}:\${AWS::AccountId}:schedule-group/${groupName}`
                  ),
                  sub(`arn:\${AWS::Partition}:scheduler:\${AWS::Region}:\${AWS::AccountId}:schedule/${groupName}/*`)
                ]
              }
            }
          }
        ]
      },
      Policies: [
        {
          PolicyName: 'end-spend-stop',
          PolicyDocument: {
            Version: '2012-10-17',
            Statement: [
              {
                Effect: 'Allow',
                Action: ['lambda:UpdateEventSourceMapping'],
                Resource: leverOneMappingArns(leverOne).map(({ arn }) => arn)
              }
            ]
          }
        }
      ]
    }) as CloudFormationTemplate['Resources'][string];
  }
  for (const { scaling } of fargateSubjects(settings)) {
    const resource = template.Resources[scaling!.scalableTargetLogicalId] as
      | { Properties: { Tags?: { Key: string; Value: string }[] } }
      | undefined;
    if (!resource) continue;
    const tags = (resource.Properties.Tags ?? []).filter(({ Key }) => Key !== tagNames.stackName());
    resource.Properties.Tags = [...tags, { Key: tagNames.stackName(), Value: context.stack.stackName }];
  }
};

/** The fields of the settings entry (`SpendProtectionSettings`). */
const SPEND_SETTINGS_FIELDS = [
  'alarm',
  'stop',
  'subjects',
  'discover',
  'prices',
  'scheduleGroupName',
  'testForeignTarget',
  'testMaxStopMinutes'
] as const;

/** A run lasts from the proposal to the stop's end: up to 6 hours waiting for a person, 24 in effect, then the undo. */
const RUN_TIMEOUT_SECONDS = (PROPOSAL_HOURS + MAX_STOP_HOURS + 1) * 3600;

export const spendProtectionFeature: StacktapeFeatureDefinition = {
  feature: 'spend-stop',
  settings: (context) => getSpendSettings(context),
  settingsFields: SPEND_SETTINGS_FIELDS,
  workflow: {
    memory: 256,
    timeout: 60,
    runTimeout: RUN_TIMEOUT_SECONDS,
    iamRoleStatements: workflowStatements,
    environment: (context) => {
      const settings = getSpendSettings(context);
      if (!settings?.scheduleGroupName || settings.stop === 'never') return [];
      return [
        {
          name: SPEND_SCHEDULER_ROLE_ENV,
          value: getAtt(cfLogicalNames.spendStopSchedulerRole(), 'Arn') as unknown as string
        }
      ];
    }
  },
  checkIamRoleStatements: checkStatements,
  templateOverride: addSpendResources,
  deployNotice: ({ settings, context, template }) =>
    describeSpendMonitoring({
      settings: settings as SpendProtectionSettings,
      region: context.stack.region,
      template
    })
};
