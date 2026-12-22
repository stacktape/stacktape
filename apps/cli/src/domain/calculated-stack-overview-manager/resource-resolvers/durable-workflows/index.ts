import { ref, sub, type Intrinsic } from '@stacktape/cloudformation/intrinsics';
import type { ResolvedIamRoleStatement } from '@domain-services/config-manager/resolved-types/shared';
import type { StpLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import type { StacktapeFeature } from '@helper-lambdas/stage-runtime/contracts';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';

/** What the stack info of a durable workflow records besides its referenceable parameters. */
export type DurableWorkflowOutputs = {
  functionName: string;
  aliasName: string;
  /** A reference to the alias in the template, its ARN once deployed. */
  aliasArn: string | Intrinsic;
  /** Seconds. */
  runTimeout: number;
  historyRetentionDays: number;
  /**
   * Set only on a workflow Stacktape adds itself for a feature that acts inside the stack (`stage-power`,
   * `database-resize`, `spend-stop`). The Console and the CLI find such workflows by it, and neither starts, stops or
   * answers their runs through the generic workflow actions. Absent on a user's workflow.
   */
  stacktapeFeature?: StacktapeFeature;
};

/** The function ARN built from the known name, so the role does not depend on the function it belongs to. */
const getFunctionArn = (lambdaResourceName: string, suffix = '') =>
  sub(`arn:\${AWS::Partition}:lambda:\${AWS::Region}:\${AWS::AccountId}:function:${lambdaResourceName}${suffix}`);

/**
 * What the workflow's own role needs to record finished steps and read them back on replay (the actions of AWS's
 * `AWSLambdaBasicDurableExecutionRolePolicy`), and to pause a run when a retry strategy asks for it: without
 * `PauseDurableExecution` the SDK silently retries instead. A run executes as a version, so both the unqualified and
 * the qualified ARNs are listed.
 */
export const getDurableWorkflowRoleStatements = ({
  lambdaResourceName
}: {
  lambdaResourceName: string;
}): ResolvedIamRoleStatement[] => {
  return [
    {
      Effect: 'Allow',
      Action: ['lambda:CheckpointDurableExecution', 'lambda:GetDurableExecutionState', 'lambda:PauseDurableExecution'],
      Resource: [getFunctionArn(lambdaResourceName), getFunctionArn(lambdaResourceName, ':*')]
    }
  ];
};

/**
 * The stack info of a workflow. `arn` is the alias ARN, because AWS refuses unqualified invocations of a durable
 * function: `connectTo` injects it as `STP_<NAME>_ARN`, which `@stacktape/workflows` reads to start runs.
 */
export const resolveDurableWorkflowStackInfo = ({
  lambdaProps,
  durableConfig
}: {
  lambdaProps: StpLambdaFunction;
  durableConfig: NonNullable<StpLambdaFunction['durableConfig']>;
}) => {
  const { nameChain, aliasLogicalName, resourceName, stacktapeFeature } = lambdaProps;
  const aliasArn = ref(aliasLogicalName!);
  calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
    nameChain,
    paramName: 'arn',
    paramValue: aliasArn,
    showDuringPrint: true
  });
  calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
    nameChain,
    paramName: 'functionName',
    paramValue: resourceName,
    showDuringPrint: false
  });
  calculatedStackOverviewManager.addStacktapeResourceOutput<'durable-workflow'>({
    nameChain,
    output: {
      functionName: resourceName,
      aliasName: awsResourceNames.lambdaStpAlias(),
      aliasArn,
      runTimeout: durableConfig.runTimeout,
      historyRetentionDays: durableConfig.historyRetentionDays,
      ...(stacktapeFeature && { stacktapeFeature })
    }
  });
};
