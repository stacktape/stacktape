import type { HelperLambdaName } from '@config';
import type { HelperLambdaDetails } from '@utils/helper-lambdas';
import type { StpHelperLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import {
  type StacktapeFeature,
  STAGE_RUNTIME_ENV,
  STAGE_SETTINGS_S3_KEY_PREFIX,
  STAGE_STATE_BACKUP_S3_KEY,
  STAGE_STATE_S3_KEY
} from '@helper-lambdas/stage-runtime/contracts';
import {
  type StageAlertChannel,
  type StageSettingsRecord,
  assertPersistableSettings,
  buildStageSettingsRecord,
  STAGE_SETTINGS_FORMAT_VERSION
} from '@helper-lambdas/stage-runtime/stage-settings';
import { STACKTAPE_TRPC_API_ENDPOINT } from '../../config/params';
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
export const LOG_RETENTION_DAYS = 30;
/** Pinned. A workflow's handler and the durable SDK inside its artifact are built and tested for this runtime. */
export const INTERNAL_FUNCTION_RUNTIME = 'nodejs22.x' as const;

export type EnabledStacktapeFeature = { definition: StacktapeFeatureDefinition; settings: Record<string, unknown> };

/** A feature's readable name in messages to the user. Its config option, where it has one. */
const FEATURE_OPTION_NAMES: Record<StacktapeFeature, string> = {
  example: 'The example feature',
  'stage-power': '`sleep`',
  'database-resize': '`autoResize`',
  'spend-stop': '`stackConfig.spendProtection`'
};

export const getEnabledStacktapeFeatures = (
  context: FeatureContext,
  definitions: StacktapeFeatureDefinition[] = STACKTAPE_FEATURE_DEFINITIONS
): EnabledStacktapeFeature[] => {
  // A `dev` session is a stack someone works in right now, and its command stays running for hours. None of these
  // features is for it. A `dev` update of a stack that has one removes it, after bringing back what it changed.
  if (context.config.deploymentContext.command === 'dev') return [];
  const enabled = definitions.flatMap((definition) => {
    const settings = definition.settings(context);
    if (!settings) return [];
    try {
      assertPersistableSettings(definition.feature, settings, definition.settingsFields);
    } catch (error) {
      // A mistake in the feature's definition, not in the user's config.
      throw new CliError({
        category: 'CLI',
        code: 'STACKTAPE_FEATURE_SETTINGS_NOT_STORABLE',
        message: (error as Error).message,
        hints: 'This is a bug in Stacktape. Please report it.'
      });
    }
    return [{ definition, settings }];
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

/**
 * Reading the settings of any revision, and reading and replacing the state record and its copy. A write is allowed
 * only with `If-Match`: the role can replace the version it read and can never create an object, also not after a
 * stack delete removed the record.
 */
export const getRecordStatements = (context: FeatureContext, { lease }: { lease: boolean }): StpIamRoleStatement[] => {
  const lock = deploymentBucketObjectArn(context, STACK_LOCK_S3_KEY);
  const written = [
    deploymentBucketObjectArn(context, STAGE_STATE_S3_KEY),
    deploymentBucketObjectArn(context, STAGE_STATE_BACKUP_S3_KEY),
    ...(lease ? [lock] : [])
  ];
  return [
    {
      Effect: 'Allow',
      Action: ['s3:GetObject'],
      // The stage check reads the lock and never writes it: it starts nothing while a deploy holds it, and tells
      // someone when a deploy left it behind.
      Resource: [
        deploymentBucketObjectArn(context, `${STAGE_SETTINGS_S3_KEY_PREFIX}*`),
        ...written,
        ...(lease ? [] : [lock])
      ]
    },
    {
      Effect: 'Allow',
      Action: ['s3:PutObject'],
      Resource: written,
      Condition: { Null: { 's3:if-match': 'false' } }
    } as StpIamRoleStatement
  ];
};

export const getRuntimeEnvironment = (context: FeatureContext, settingsRevision: string): EnvironmentVar[] => [
  { name: STAGE_RUNTIME_ENV.stackName, value: context.stack.stackName },
  { name: STAGE_RUNTIME_ENV.stackId, value: ref('AWS::StackId') as unknown as string },
  {
    name: STAGE_RUNTIME_ENV.deploymentBucket,
    value: awsResourceNames.deploymentBucket(context.stack.globallyUniqueStackHash)
  },
  { name: STAGE_RUNTIME_ENV.settingsRevision, value: settingsRevision }
];

export const getHelperArtifact = (helperArtifacts: Partial<HelperLambdaDetails>, artifactName: HelperLambdaName) => {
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

/**
 * A feature's own records in the deployment bucket (`StacktapeFeatureDefinition.recordKeys`): read for the stage check,
 * read and conditional writes for the feature's workflow.
 */
export const getFeatureRecordStatements = (
  context: FeatureContext,
  recordKeys: readonly string[],
  { write }: { write: boolean }
): StpIamRoleStatement[] => {
  if (!recordKeys.length) return [];
  const objects = recordKeys.map((key) => deploymentBucketObjectArn(context, key));
  return [
    { Effect: 'Allow', Action: ['s3:GetObject'], Resource: objects },
    ...(write
      ? ([
          {
            Effect: 'Allow',
            Action: ['s3:PutObject'],
            Resource: objects,
            Condition: { Null: { 's3:if-match': 'false' } }
          },
          {
            Effect: 'Allow',
            Action: ['s3:PutObject'],
            Resource: objects,
            Condition: { Null: { 's3:if-none-match': 'false' } }
          }
        ] as StpIamRoleStatement[])
      : [])
  ];
};

/**
 * What every internal workflow may do besides what its feature asks for: read settings, keep state, hold the lease, and
 * read its own stack's CloudFormation status. A run changes nothing while CloudFormation is changing the stack.
 */
export const getInternalWorkflowBaseStatements = (context: FeatureContext): StpIamRoleStatement[] => [
  ...getRecordStatements(context, { lease: true }),
  {
    Effect: 'Allow',
    Action: ['cloudformation:DescribeStacks'],
    Resource: [ref('AWS::StackId') as unknown as string]
  }
];

/**
 * The stage check: one small function, present only when a feature is on. It may read the records, start runs of the
 * stack's internal workflows and write the state record. Nothing else. It reports a failed operation to the Stacktape
 * Console itself, over HTTPS with its own AWS identity, which needs no permission in the account.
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
    // Longer than the time a whole tick has (`TICK_TIME_MS`), so a tick ends by itself.
    timeout: 60,
    resourceName: awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stackName),
    cfLogicalName: cfLogicalNames.lambda(STAGE_CHECK_RESOURCE_NAME),
    events: [],
    logging: { retentionDays: LOG_RETENTION_DAYS },
    environment: [
      ...getRuntimeEnvironment(context, settingsRevision),
      // A stack deployed without the Console gets no endpoint, and its stage check never calls the Console.
      ...(context.config.consoleConnected
        ? [{ name: STAGE_RUNTIME_ENV.consoleApiEndpoint, value: STACKTAPE_TRPC_API_ENDPOINT }]
        : []),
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
 * What the stage check may do besides the reads its features ask for: read the records, write the state record, and
 * start runs of the stack's internal workflows on their alias.
 *
 * It may not invoke the stack's service function. That function creates, tags and changes resources and decides what
 * to do from the event it is given, so a role that may invoke it can do everything it does.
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
    : [])
];
