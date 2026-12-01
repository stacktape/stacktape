import type { HelperLambdaName } from '@config';
import type { HelperLambdaDetails } from '@utils/helper-lambdas';
import type { StpHelperLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import { type StacktapeFeature, STAGE_RUNTIME_ENV, STAGE_STATE_S3_KEY } from '@helper-lambdas/stage-runtime/contracts';
import { STAGE_SETTINGS_S3_KEY_PREFIX } from '@helper-lambdas/stage-runtime/contracts';
import {
  type StageAlertChannel,
  type StageSettingsRecord,
  buildStageSettingsRecord,
  STAGE_SETTINGS_FORMAT_VERSION
} from '@helper-lambdas/stage-runtime/stage-settings';
import { STACK_LOCK_S3_KEY } from '@domain-services/stack-operation-lock/lock';
import { ref, sub } from '@stacktape/cloudformation/intrinsics';
import type { EnvironmentVar, StpIamRoleStatement } from '@stacktape/config/shared';
import { parseStageType, stageTypeForAutomaticActions } from '@stacktape/console-api/stages';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { PARENT_IDENTIFIER_SHARED_GLOBAL } from 'src/config/constants';
import { transformIntoCloudformationSubstitutedString } from '@utils/cloudformation';
import { CliError } from '@utils/errors';
import { type FeatureContext, type StacktapeFeatureDefinition, STACKTAPE_FEATURE_DEFINITIONS } from './definitions';
import { internalWorkflowResourceName, STAGE_CHECK_RESOURCE_NAME } from './names';

/**
 * What a stack gets for the features that act inside it: the stage's settings record, one function per feature
 * workflow, and the stage check. Everything here is empty for a stack that uses none of them.
 */

/** Regions where AWS does not offer Lambda durable functions, which every internal workflow is. */
const REGIONS_WITHOUT_DURABLE_FUNCTIONS = ['me-south-1'];

const HISTORY_RETENTION_DAYS = 14;
const LOG_RETENTION_DAYS = 30;
/** Pinned. A workflow's handler and the durable SDK inside its artifact are built and tested for this runtime. */
const INTERNAL_FUNCTION_RUNTIME = 'nodejs22.x' as const;

export type EnabledStacktapeFeature = { definition: StacktapeFeatureDefinition; settings: Record<string, unknown> };

/** A feature's readable name in messages to the user. Its config option, where it has one. */
const FEATURE_OPTION_NAMES: Record<StacktapeFeature, string> = {
  example: 'The example feature',
  'stage-power': '`sleep`',
  'database-resize': '`autoResize`',
  'spend-stop': '`spendProtection.stop`'
};

export const getEnabledStacktapeFeatures = (
  context: FeatureContext,
  definitions: StacktapeFeatureDefinition[] = STACKTAPE_FEATURE_DEFINITIONS
): EnabledStacktapeFeature[] => {
  const enabled = definitions.flatMap((definition) => {
    const settings = definition.settings(context);
    return settings ? [{ definition, settings }] : [];
  });
  const needsWorkflow = enabled.find(({ definition }) => definition.workflow);
  if (needsWorkflow && REGIONS_WITHOUT_DURABLE_FUNCTIONS.includes(context.stack.region)) {
    throw new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_STACKTAPE_FEATURE_REGION_UNSUPPORTED',
      message: `${FEATURE_OPTION_NAMES[needsWorkflow.definition.feature]} cannot be used in ${context.stack.region}. It runs as a Lambda durable function inside your stack, and AWS does not offer durable functions in that region.`,
      hints: 'Remove the option for stages in this region, or deploy the stage to another region.'
    });
  }
  return enabled;
};

/** The channels the stack's organization-wide alarms notify: a failed internal operation is reported to the same. */
const getAlertChannels = ({ config }: FeatureContext): StageAlertChannel[] => {
  const channels = new Map<string, StageAlertChannel>();
  for (const { notificationChannels } of config.globalConfigAlarms ?? []) {
    for (const channel of notificationChannels ?? []) {
      // Only channels the Console delivers. An inline channel's properties can hold a credential.
      if (channel.type !== 'console-channel' && channel.type !== 'slack-app') continue;
      channels.set(JSON.stringify(channel), channel as StageAlertChannel);
    }
  }
  return [...channels.keys()].toSorted().map((key) => channels.get(key)!);
};

export const buildStageSettings = (
  context: FeatureContext,
  enabled: EnabledStacktapeFeature[]
): StageSettingsRecord | undefined => {
  if (!enabled.length) return undefined;
  const { config, stack } = context;
  const { stackName, projectName, stage, region } = stack;
  const stageType = stageTypeForAutomaticActions({
    stageName: stage,
    explicitStageType: parseStageType(config.stackConfig?.stageType),
    consoleStageType: parseStageType(config.consoleStageType)
  });
  return buildStageSettingsRecord({
    formatVersion: STAGE_SETTINGS_FORMAT_VERSION,
    stack: { name: stackName, projectName, stage, region },
    stageType: { ...stageType, positivelyNonProduction: stageType.type === 'non-production' },
    alertChannels: getAlertChannels(context),
    features: Object.fromEntries(enabled.map(({ definition, settings }) => [definition.feature, settings]))
  });
};

const deploymentBucketObjectArn = ({ stack }: FeatureContext, key: string) =>
  sub(
    `arn:\${AWS::Partition}:s3:::${awsResourceNames.deploymentBucket(stack.globallyUniqueStackHash)}/${key}`
  ) as unknown as string;

/** Reading the settings of any revision, and reading and conditionally writing the state record. */
const getRecordStatements = (context: FeatureContext, { lease }: { lease: boolean }): StpIamRoleStatement[] => [
  {
    Effect: 'Allow',
    Action: ['s3:GetObject'],
    Resource: [deploymentBucketObjectArn(context, `${STAGE_SETTINGS_S3_KEY_PREFIX}*`)]
  },
  {
    Effect: 'Allow',
    Action: ['s3:GetObject', 's3:PutObject'],
    Resource: [
      deploymentBucketObjectArn(context, STAGE_STATE_S3_KEY),
      ...(lease ? [deploymentBucketObjectArn(context, STACK_LOCK_S3_KEY)] : [])
    ]
  }
];

const getRuntimeEnvironment = (context: FeatureContext, settingsRevision: string): EnvironmentVar[] => [
  { name: STAGE_RUNTIME_ENV.stackName, value: context.stack.stackName },
  { name: STAGE_RUNTIME_ENV.stackId, value: ref('AWS::StackId') as unknown as string },
  {
    name: STAGE_RUNTIME_ENV.deploymentBucket,
    value: awsResourceNames.deploymentBucket(context.stack.globallyUniqueStackHash)
  },
  { name: STAGE_RUNTIME_ENV.settingsRevision, value: settingsRevision }
];

const getHelperArtifact = (helperArtifacts: Partial<HelperLambdaDetails>, artifactName: HelperLambdaName) => {
  const artifact = helperArtifacts[artifactName];
  if (!artifact) {
    throw new CliError({
      category: 'CLI',
      code: 'STACKTAPE_FEATURE_ARTIFACT_MISSING',
      message: `This Stacktape installation does not include the \`${artifactName}\` function, which the config needs.`,
      hints: [
        'Reinstall Stacktape.',
        'When running the CLI from source, rebuild with `pnpm --filter @stacktape/cli run build:dev-artifacts`.'
      ]
    });
  }
  return artifact;
};

/**
 * Each feature workflow as the Lambda function it compiles to. The function resolver gives it what a user's durable
 * workflow gets (`DurableConfig`, the version publisher, the `stp-live` alias, the durable role statements, a stack
 * info entry), because `durableConfig` is set. `stacktapeFeature` marks it as Stacktape's: no alarms attach to it.
 *
 * It is not in `durableWorkflows`, which also feeds the user-code build, `deploy function` and warm dev. Those would
 * try to build an artifact that is already built.
 */
export const getInternalWorkflowFunctions = (
  context: FeatureContext,
  enabled: EnabledStacktapeFeature[],
  settingsRevision: string | undefined,
  helperArtifacts: Partial<HelperLambdaDetails>
): StpHelperLambdaFunction[] =>
  enabled.flatMap(({ definition: { feature, workflow } }) => {
    if (!workflow || !settingsRevision) return [];
    const name = internalWorkflowResourceName(feature);
    // The artifact is named like the function. A feature without a registered artifact is a bug in its definition.
    const artifact = getHelperArtifact(helperArtifacts, name as HelperLambdaName);
    return [
      {
        name,
        nameChain: [name],
        type: 'function',
        configParentResourceType: 'durable-workflow',
        packaging: { type: 'helper-lambda', properties: artifact },
        artifactName: name,
        artifactPath: artifact.artifactPath,
        handler: artifact.handler,
        runtime: INTERNAL_FUNCTION_RUNTIME,
        memory: workflow.memory,
        timeout: workflow.timeout,
        resourceName: awsResourceNames.lambda(name, context.stack.stackName),
        cfLogicalName: cfLogicalNames.lambda(name),
        aliasLogicalName: cfLogicalNames.lambdaStpAlias(name),
        durableConfig: { runTimeout: workflow.runTimeout, historyRetentionDays: HISTORY_RETENTION_DAYS },
        stacktapeFeature: feature,
        events: [],
        logging: { retentionDays: LOG_RETENTION_DAYS },
        environment: [...getRuntimeEnvironment(context, settingsRevision), ...(workflow.environment?.(context) ?? [])]
      }
    ];
  });

/** What every internal workflow may do besides what its feature asks for: read settings, keep state, hold the lease. */
export const getInternalWorkflowBaseStatements = (context: FeatureContext) =>
  getRecordStatements(context, { lease: true });

/**
 * The stage check: one small function, present only when a feature is on. It may read the records, start runs of the
 * stack's internal workflows and hand an alert to the stack's service function. Nothing else.
 */
export const getStageCheckFunction = (
  context: FeatureContext,
  enabled: EnabledStacktapeFeature[],
  settingsRevision: string | undefined,
  helperArtifacts: Partial<HelperLambdaDetails>
): StpHelperLambdaFunction | undefined => {
  if (!enabled.length || !settingsRevision) return undefined;
  const { stackName } = context.stack;
  const artifact = getHelperArtifact(helperArtifacts, STAGE_CHECK_RESOURCE_NAME);
  const workflows = getInternalWorkflowFunctions(context, enabled, settingsRevision, helperArtifacts);
  const serviceFunctionName = awsResourceNames.stpServiceLambda(stackName);
  return {
    name: STAGE_CHECK_RESOURCE_NAME,
    nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL, 'stageCheck'],
    type: 'function',
    configParentResourceType: 'function',
    packaging: { type: 'helper-lambda', properties: artifact },
    artifactName: STAGE_CHECK_RESOURCE_NAME,
    artifactPath: artifact.artifactPath,
    handler: artifact.handler,
    runtime: INTERNAL_FUNCTION_RUNTIME,
    memory: 256,
    // Longer than the time the checks share (`TICK_BUDGET_MS`), so a tick ends by itself.
    timeout: 60,
    resourceName: awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stackName),
    cfLogicalName: cfLogicalNames.lambda(STAGE_CHECK_RESOURCE_NAME),
    events: [],
    logging: { retentionDays: LOG_RETENTION_DAYS },
    environment: [
      ...getRuntimeEnvironment(context, settingsRevision),
      { name: STAGE_RUNTIME_ENV.serviceFunctionName, value: serviceFunctionName },
      {
        name: STAGE_RUNTIME_ENV.workflowAliasArns,
        value: transformIntoCloudformationSubstitutedString(
          Object.fromEntries(
            workflows.map(({ stacktapeFeature, aliasLogicalName }) => [stacktapeFeature, ref(aliasLogicalName!)])
          )
        ) as unknown as string
      }
    ]
  };
};

/**
 * What the stage check may do besides the reads its features ask for: read the records, start runs of the stack's
 * internal workflows on their alias, and hand an alert to the stack's service function.
 */
export const getStageCheckBaseStatements = (
  context: FeatureContext,
  workflows: StpHelperLambdaFunction[]
): StpIamRoleStatement[] => [
  ...getRecordStatements(context, { lease: false }),
  ...(workflows.length
    ? [
        {
          Effect: 'Allow',
          Action: ['lambda:InvokeFunction'],
          // Only the alias: a run started on it keeps the version it started with.
          Resource: workflows.map(({ aliasLogicalName }) => ref(aliasLogicalName!)) as unknown as string[]
        },
        {
          Effect: 'Allow',
          // To notice a run that failed before it wrote anything to the state record.
          Action: ['lambda:ListDurableExecutionsByFunction'],
          Resource: workflows.map(
            ({ resourceName }) =>
              sub(
                `arn:\${AWS::Partition}:lambda:\${AWS::Region}:\${AWS::AccountId}:function:${resourceName}`
              ) as unknown as string
          )
        }
      ]
    : []),
  {
    Effect: 'Allow',
    Action: ['lambda:InvokeFunction'],
    Resource: [
      sub(
        `arn:\${AWS::Partition}:lambda:\${AWS::Region}:\${AWS::AccountId}:function:${awsResourceNames.stpServiceLambda(context.stack.stackName)}`
      ) as unknown as string
    ]
  }
];
