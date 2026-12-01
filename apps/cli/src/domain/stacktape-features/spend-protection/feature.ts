import type { StpContainerWorkload } from '@domain-services/config-manager/resolved-types/multi-container-workloads';
import { type SpendProtectionSettings, type SpendSubject, type SpendTrigger } from '@helper-lambdas/spendStop/contract';
import { leverFor } from '@helper-lambdas/stageCheck/checks/spend/decide';
import {
  METRICS_PER_CDN,
  METRICS_PER_NAT_GATEWAY,
  metricsPerSubject
} from '@helper-lambdas/stageCheck/checks/spend/meters';
import { ref } from '@stacktape/cloudformation/intrinsics';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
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

/** Test only: the name of a function of another stack that the workflow must be refused on. */
export const SPEND_TEST_FOREIGN_FUNCTION_ENV = 'STP_INTERNAL_SPEND_TEST_FOREIGN_FUNCTION';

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
      triggers: functionTriggers(fn)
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
  // Spend protection watches deployed stages; a `stacktape dev` stack is a developer's own.
  if (!option || option.alarm === false || config.deploymentContext.command === 'dev') return undefined;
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
  const testForeignFunctionName = process.env[SPEND_TEST_FOREIGN_FUNCTION_ENV] || undefined;
  return {
    alarm: { timesNormal, minimumUsdPerHour },
    ...(option.stop ? { stop: option.stop } : {}),
    subjects: getSpendSubjects(context),
    discover: ['nat-data', 'cdn-data'],
    prices: getSpendUnitPrices(stack.region),
    ...(testForeignFunctionName ? { testForeignFunctionName } : {})
  };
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
  const lambdas = lambdaSubjects(settings);
  const mappings = lambdas.flatMap(({ triggers }) => triggers.map(({ mappingLogicalId }) => mappingLogicalId));
  if (mappings.length) {
    // Lever 1.
    statements.push(
      allowOnStackResources({
        actions: ['lambda:GetEventSourceMapping', 'lambda:UpdateEventSourceMapping'],
        resources: mappings.map((logicalId) =>
          stackResource.arnFromTemplate(
            `arn:\${AWS::Partition}:lambda:\${AWS::Region}:\${AWS::AccountId}:event-source-mapping:\${${logicalId}}`
          )
        )
      })
    );
  }
  const queues = queueArns(settings);
  if (queues.length) statements.push(allowReadOnly({ actions: ['sqs:GetQueueAttributes'], resources: queues }));
  const levelThree = lambdas.filter((subject) => {
    const fit = leverFor(subject);
    return 'lever' in fit && fit.lever === 'zero-concurrency';
  });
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
 * Puts the stack's tag on the scalable targets lever 2 may change, so its role reaches only them. A tag is
 * changed in place; the scalable target is not replaced.
 */
const tagScalableTargets = (context: FeatureContext, template: CloudFormationTemplate) => {
  const settings = getSpendSettings(context);
  if (!settings) return;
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
const SPEND_SETTINGS_FIELDS = ['alarm', 'stop', 'subjects', 'discover', 'prices', 'testForeignFunctionName'] as const;

export const spendProtectionFeature: StacktapeFeatureDefinition = {
  feature: 'spend-stop',
  settings: (context) => getSpendSettings(context),
  settingsFields: SPEND_SETTINGS_FIELDS,
  workflow: {
    memory: 256,
    timeout: 60,
    runTimeout: 900,
    iamRoleStatements: workflowStatements
  },
  checkIamRoleStatements: checkStatements,
  templateOverride: tagScalableTargets,
  deployNotice: ({ settings, context, template }) =>
    describeSpendMonitoring({
      settings: settings as SpendProtectionSettings,
      region: context.stack.region,
      template
    })
};
