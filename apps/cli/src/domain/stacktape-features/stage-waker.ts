import type { HelperLambdaName } from '@config';
import type { StpHelperLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import { STAGE_RUNTIME_ENV } from '@helper-lambdas/stage-runtime/contracts';
import { STAGE_WAKER_ENV, type StagePowerSettings } from '@helper-lambdas/stagePower/contract';
import { sub } from '@stacktape/cloudformation/intrinsics';
import type { StpIamRoleStatement } from '@stacktape/config/shared';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import type { HelperLambdaDetails } from '@utils/helper-lambdas';
import { transformIntoCloudformationSubstitutedString } from '@utils/cloudformation';
import { PARENT_IDENTIFIER_SHARED_GLOBAL } from 'src/config/constants';
import type { FeatureContext } from './definitions';
import { resolveVisitEntries, STAGE_WAKER_RESOURCE_NAME } from './stage-power-idle';
import {
  type EnabledStacktapeFeature,
  getHelperArtifact,
  getRecordStatements,
  getRuntimeEnvironment,
  INTERNAL_FUNCTION_RUNTIME,
  LOG_RETENTION_DAYS
} from './stack-additions';

/**
 * `sleep.whenIdle`: what the deploy adds so that a visit wakes a sleeping stage.
 *
 * - The **waker**, one small function per stack (`stp_stageWaker`). While the stage sleeps, its HTTP API routes and
 *   load balancer rules lead to the waker, which asks for a wake and answers with a waking page.
 * - For every HTTP API with a route to a service that sleeps: a second integration, to the waker, and the permission
 *   for the API to invoke it. For every load balancer with such a rule: a target group of type `lambda` with the waker
 *   in it, and the permission for the load balancer to invoke it. Nothing points at them until a sleep swaps a route.
 *
 * A stack without `whenIdle`, or whose sleeping services have no HTTP API or load balancer, gets none of it.
 */

/** In the name of the waker's target groups. A hyphen: no user resource can be called this. */
const WAKER_TARGET_GROUP_WORKLOAD = 'stp-waker';

/**
 * The workflow's `stp-live` alias, written out from the function's name instead of referenced. The stack's routes
 * depend on the waker (`DependsOn`, so that a delete removes them first), and the workflow's role names those routes:
 * a reference from the waker to the workflow would close that circle, and CloudFormation refuses a circle.
 */
const workflowAliasArn = (workflow: StpHelperLambdaFunction) =>
  sub(
    `arn:\${AWS::Partition}:lambda:\${AWS::Region}:\${AWS::AccountId}:function:${workflow.resourceName}:${awsResourceNames.lambdaStpAlias()}`
  );

/** The `stage-power` settings of the features this stack turns on, when they ask for a waker. */
export const wakerSettingsOf = (enabled: EnabledStacktapeFeature[]) => {
  const power = enabled.find(({ definition }) => definition.feature === 'stage-power')?.settings as
    | StagePowerSettings
    | undefined;
  return power?.whenIdle?.swaps.length ? power : undefined;
};

/** The waker, as a function of the stack. `undefined` when no route or rule leads to a service that sleeps. */
export const getStageWakerFunction = (
  context: FeatureContext,
  enabled: EnabledStacktapeFeature[],
  settingsRevision: string | undefined,
  helperArtifacts: Partial<HelperLambdaDetails>,
  workflows: StpHelperLambdaFunction[]
): StpHelperLambdaFunction | undefined => {
  const workflow = workflows.find(({ stacktapeFeature }) => stacktapeFeature === 'stage-power');
  const power = wakerSettingsOf(enabled);
  if (!power || !settingsRevision || !workflow) return undefined;
  const artifact = getHelperArtifact(helperArtifacts, STAGE_WAKER_RESOURCE_NAME as HelperLambdaName);
  const awsNameTargetGroups = [
    ...new Set(
      resolveVisitEntries(context.config, power.targets).swaps.flatMap(({ awsNameIsAddress, loadBalancerName }) =>
        awsNameIsAddress && loadBalancerName ? [wakerTargetGroupName(context.stack.stackName, loadBalancerName)] : []
      )
    )
  ];
  return {
    name: STAGE_WAKER_RESOURCE_NAME,
    nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL, 'stageWaker'],
    type: 'function',
    configParentResourceType: 'function',
    packaging: { type: 'helper-lambda', properties: artifact },
    artifactName: STAGE_WAKER_RESOURCE_NAME,
    artifactPath: artifact.artifactPath,
    handler: artifact.handler,
    runtime: INTERNAL_FUNCTION_RUNTIME,
    memory: 256,
    // A visitor waits for the answer: two reads, one write and one call, each with a short deadline.
    timeout: 10,
    resourceName: awsResourceNames.lambda(STAGE_WAKER_RESOURCE_NAME, context.stack.stackName),
    cfLogicalName: cfLogicalNames.lambda(STAGE_WAKER_RESOURCE_NAME),
    events: [],
    logging: { retentionDays: LOG_RETENTION_DAYS },
    environment: [
      ...getRuntimeEnvironment(context, settingsRevision),
      {
        name: STAGE_RUNTIME_ENV.workflowAliasArns,
        value: transformIntoCloudformationSubstitutedString({
          'stage-power': workflowAliasArn(workflow)
        }) as unknown as string
      },
      ...(awsNameTargetGroups.length
        ? [{ name: STAGE_WAKER_ENV.awsNameTargetGroups, value: awsNameTargetGroups.join(',') }]
        : [])
    ]
  };
};

/**
 * The waker's role: read the settings, read and replace the state record and its copy (never create them), and start
 * runs of this stack's `stage-power` workflow on its alias. Nothing that changes a resource, and nothing of another
 * stack.
 */
export const getStageWakerStatements = (
  context: FeatureContext,
  workflow: StpHelperLambdaFunction
): StpIamRoleStatement[] => [
  ...getRecordStatements(context, { lease: false }),
  {
    Effect: 'Allow',
    Action: ['lambda:InvokeFunction'],
    Resource: [workflowAliasArn(workflow) as unknown as string]
  }
];

/** The AWS name of the waker's target group in one load balancer. At most 32 characters. */
export const wakerTargetGroupName = (stackName: string, loadBalancerName: string) =>
  awsResourceNames.lambdaTargetGroup(stackName, WAKER_TARGET_GROUP_WORKLOAD, loadBalancerName);
