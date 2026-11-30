import type { TemplateDiff } from '@aws-cdk/cloudformation-diff';
import { ResourceImpact } from '@aws-cdk/cloudformation-diff';
import type { StackActionType } from '@domain-services/cloudformation-stack-manager/types';
import type { EnrichedStackResourceInfo } from '@domain-services/cloudformation-stack-manager/types';
import type { StackInfoMap } from '@domain-services/stack-info/types';

/** At most this many runs are counted per workflow; the warning says "50 or more" beyond it. */
export const MAX_COUNTED_RUNS = 50;

/** A deployed durable workflow whose function this operation deletes, so its runs in progress cannot finish. */
export type WorkflowRunsAtRisk = {
  stpResourceName: string;
  functionLogicalId: string;
  functionName: string;
  /** `unknown` when the runs could not be listed: the operation still asks, as if there were some. */
  runsInProgress: number | 'unknown';
  impact: 'deleted' | 'replaced';
};

/**
 * The deployed workflows whose function the operation deletes or replaces: every workflow when the stack is deleted,
 * otherwise those whose function the template removes or replaces. Lambda keeps the function in the Deleting state
 * while its runs wait, but each run fails the next time it continues, because what it runs with (its role) is gone.
 * Observed on AWS: a run woke 15 minutes after its stack was deleted and failed with AccessDeniedException.
 */
export const findWorkflowFunctionsEndedByOperation = ({
  operation,
  cfTemplateDiff,
  deployedStackInfoMap,
  existingStackResources
}: {
  operation: StackActionType;
  cfTemplateDiff: TemplateDiff;
  deployedStackInfoMap: StackInfoMap | undefined;
  existingStackResources: EnrichedStackResourceInfo[];
}): Omit<WorkflowRunsAtRisk, 'runsInProgress'>[] => {
  if (operation !== 'delete' && operation !== 'update') return [];
  return Object.entries(deployedStackInfoMap?.resources ?? {}).flatMap(
    ([stpResourceName, resource]): Omit<WorkflowRunsAtRisk, 'runsInProgress'>[] => {
      if (resource.resourceType !== 'durable-workflow') return [];
      const functionLogicalId = Object.entries(resource.cloudformationChildResources).find(
        ([, { cloudformationResourceType }]) => cloudformationResourceType === 'AWS::Lambda::Function'
      )?.[0];
      if (!functionLogicalId) return [];
      const functionName = existingStackResources.find(
        ({ LogicalResourceId }) => LogicalResourceId === functionLogicalId
      )?.PhysicalResourceId;
      if (!functionName) return [];
      if (operation === 'delete')
        return [{ stpResourceName, functionLogicalId, functionName, impact: 'deleted' as const }];
      const change = cfTemplateDiff.resources.changes[functionLogicalId];
      if (!change) return [];
      if (change.isRemoval) return [{ stpResourceName, functionLogicalId, functionName, impact: 'deleted' as const }];
      if (change.changeImpact === ResourceImpact.WILL_REPLACE) {
        return [{ stpResourceName, functionLogicalId, functionName, impact: 'replaced' as const }];
      }
      return [];
    }
  );
};

/** Counts the runs in progress of each workflow the operation ends, and keeps those that have some. */
export const findWorkflowRunsAtRisk = async ({
  workflows,
  listRunningDurableExecutions
}: {
  workflows: Omit<WorkflowRunsAtRisk, 'runsInProgress'>[];
  listRunningDurableExecutions: (args: { functionName: string; maxItems: number }) => Promise<unknown[]>;
}): Promise<WorkflowRunsAtRisk[]> => {
  const counted = await Promise.all(
    workflows.map(async (workflow) => ({
      ...workflow,
      runsInProgress: await listRunningDurableExecutions({
        functionName: workflow.functionName,
        maxItems: MAX_COUNTED_RUNS
      }).then(
        (runs) => runs.length,
        () => 'unknown' as const
      )
    }))
  );
  return counted.filter(({ runsInProgress }) => runsInProgress === 'unknown' || runsInProgress > 0);
};

/** The warning shown before asking, and in the error when the run cannot ask. */
export const describeWorkflowRunsAtRisk = (workflows: WorkflowRunsAtRisk[]) =>
  [
    'Runs in progress will fail. Each one fails the next time it continues, because its workflow is deleted, and it cannot be resumed:',
    ...workflows.map(({ stpResourceName, runsInProgress, impact }) => {
      const what = impact === 'deleted' ? 'its function is deleted' : 'its function is replaced';
      if (runsInProgress === 'unknown') return `- ${stpResourceName}: its runs could not be listed (${what})`;
      const runs =
        runsInProgress >= MAX_COUNTED_RUNS
          ? `${MAX_COUNTED_RUNS} or more runs`
          : `${runsInProgress} run${runsInProgress === 1 ? '' : 's'}`;
      return `- ${stpResourceName}: ${runs} in progress (${what})`;
    })
  ].join('\n');

/** The workflow entries in the list of endangered resources, so a deploy confirms them like stateful resources. */
export const toEndangeredResources = (workflows: WorkflowRunsAtRisk[]) =>
  workflows.map(({ stpResourceName, functionLogicalId, impact }) => ({
    stpResourceName,
    resourceType: 'durable-workflow',
    impactedCfResources: {
      [functionLogicalId]: {
        cfResourceType: 'AWS::Lambda::Function' as const,
        impact: impact === 'deleted' ? ResourceImpact.WILL_DESTROY : ResourceImpact.WILL_REPLACE
      }
    }
  }));
