import type { TemplateDiff } from '@aws-cdk/cloudformation-diff';
import { ResourceImpact } from '@aws-cdk/cloudformation-diff';
import type { StackActionType } from '@domain-services/cloudformation-stack-manager/types';
import type { EnrichedStackResourceInfo } from '@domain-services/cloudformation-stack-manager/types';
import type { StackInfoMap } from '@domain-services/stack-info/types';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';

/** At most this many runs are counted per status and workflow; the warning says "50 or more" beyond it. */
export const MAX_COUNTED_RUNS = 50;

/**
 * What the operation does to a workflow's function. `may-be-deleted`: the update changes template conditions,
 * mappings or parameters that the function's definition uses, so CloudFormation may delete or replace it although the
 * definition itself looks the same. Nothing evaluates those before the update starts, so it is confirmed like a deletion.
 */
export type WorkflowFunctionImpact = 'deleted' | 'replaced' | 'may-be-deleted';

/** A deployed durable workflow whose function this operation deletes, so its runs in progress cannot finish. */
export type WorkflowRunsAtRisk = {
  stpResourceName: string;
  functionLogicalId: string;
  functionName: string;
  /** Running, pausing and paused runs. `unknown` when they could not be listed: the operation still asks. */
  runsInProgress: number | 'unknown';
  impact: WorkflowFunctionImpact;
  /**
   * Set on a workflow Stacktape added itself for a feature (the stack info's `outputs.stacktapeFeature`). Its runs are
   * Stacktape's to end: the operation never asks about them, reconciles what they were changing, and then stops them.
   */
  stacktapeFeature?: string;
};

type TemplateSections = Pick<CloudFormationTemplate, 'Resources' | 'Parameters'>;

/** Whether a resource definition uses a template condition, mapping or parameter. */
const usesTemplateInputs = (value: unknown, isParameter: (name: string) => boolean): boolean => {
  if (Array.isArray(value)) return value.some((item) => usesTemplateInputs(item, isParameter));
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(
    ([key, child]) =>
      key === 'Condition' ||
      key === 'Fn::If' ||
      key === 'Fn::FindInMap' ||
      (key === 'Ref' && typeof child === 'string' && isParameter(child)) ||
      usesTemplateInputs(child, isParameter)
  );
};

/**
 * Whether CloudFormation may delete or replace the function although the diff shows no removal or replacement: its
 * `Condition` changes, or the update changes conditions, mappings or parameters and the function's definition uses
 * any of them. Deliberately broad: conditions can depend on each other and on parameters, and a false alarm only asks
 * once more before a workflow with runs in progress.
 */
const mayBeDeletedIndirectly = ({
  cfTemplateDiff,
  templates,
  functionLogicalId
}: {
  cfTemplateDiff: TemplateDiff;
  templates: { old: TemplateSections; new: TemplateSections };
  functionLogicalId: string;
}) => {
  const definitions = [templates.old.Resources?.[functionLogicalId], templates.new.Resources?.[functionLogicalId]];
  const [oldCondition, newCondition] = definitions.map((definition) =>
    JSON.stringify((definition as { Condition?: unknown } | undefined)?.Condition)
  );
  if (oldCondition !== newCondition) return true;
  const inputsChange = [cfTemplateDiff.conditions, cfTemplateDiff.mappings, cfTemplateDiff.parameters].some(
    (section) => section && section.differenceCount > 0
  );
  if (!inputsChange) return false;
  const parameterNames = new Set([
    ...Object.keys(templates.old.Parameters ?? {}),
    ...Object.keys(templates.new.Parameters ?? {})
  ]);
  return definitions.some((definition) => usesTemplateInputs(definition, (name) => parameterNames.has(name)));
};

/**
 * The deployed workflows whose function the operation deletes or replaces: every workflow when the stack is deleted,
 * otherwise those whose function the new template (deploy, `dev` or rollback) removes, replaces, or may delete through
 * a changed condition, mapping or parameter. Lambda keeps the function in the Deleting state while its runs wait, but
 * each run fails the next time it continues, because what it runs with (its role) is gone. Observed on AWS: a run woke
 * 15 minutes after its stack was deleted and failed with AccessDeniedException.
 */
export const findWorkflowFunctionsEndedByOperation = ({
  operation,
  cfTemplateDiff,
  templates,
  deployedStackInfoMap,
  existingStackResources
}: {
  /** Undefined for a command that does not change the stack. */
  operation: StackActionType | undefined;
  /** The deployed template against the one the operation applies. */
  cfTemplateDiff: TemplateDiff;
  /** The two templates `cfTemplateDiff` compares; the diff leaves out resources that did not change. */
  templates: { old: TemplateSections; new: TemplateSections };
  deployedStackInfoMap: StackInfoMap | undefined;
  existingStackResources: EnrichedStackResourceInfo[];
}): Omit<WorkflowRunsAtRisk, 'runsInProgress'>[] => {
  if (operation !== 'delete' && operation !== 'update' && operation !== 'dev') return [];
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
      const stacktapeFeature = (resource.outputs as { stacktapeFeature?: unknown } | undefined)?.stacktapeFeature;
      const ended = (impact: WorkflowFunctionImpact) => [
        {
          stpResourceName,
          functionLogicalId,
          functionName,
          impact,
          ...(typeof stacktapeFeature === 'string' && { stacktapeFeature })
        }
      ];
      if (operation === 'delete') return ended('deleted');
      const change = cfTemplateDiff.resources.changes[functionLogicalId];
      if (change?.isRemoval) return ended('deleted');
      if (change?.changeImpact === ResourceImpact.WILL_REPLACE) return ended('replaced');
      if (mayBeDeletedIndirectly({ cfTemplateDiff, templates, functionLogicalId })) return ended('may-be-deleted');
      return [];
    }
  );
};

/**
 * The workflows an operation ends, split by whose they are. The user's need a confirmation when they have runs in
 * progress. The ones Stacktape added for a feature never do: the command reconciles what their runs were changing and
 * then ends the runs itself.
 */
export const partitionWorkflowsEnded = <Workflow extends { stacktapeFeature?: string }>(workflows: Workflow[]) => ({
  userWorkflows: workflows.filter(({ stacktapeFeature }) => !stacktapeFeature),
  internalWorkflows: workflows.filter(({ stacktapeFeature }) => stacktapeFeature)
});

/** Counts the runs in progress of each workflow the operation ends, and keeps those that have some. */
export const findWorkflowRunsAtRisk = async ({
  workflows,
  listOpenDurableExecutions
}: {
  workflows: Omit<WorkflowRunsAtRisk, 'runsInProgress'>[];
  listOpenDurableExecutions: (args: { functionName: string; maxItems: number }) => Promise<unknown[]>;
}): Promise<WorkflowRunsAtRisk[]> => {
  const counted = await Promise.all(
    workflows.map(async (workflow) => ({
      ...workflow,
      runsInProgress: await listOpenDurableExecutions({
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

const IMPACT_DESCRIPTIONS: Record<WorkflowFunctionImpact, string> = {
  deleted: 'its function is deleted',
  replaced: 'its function is replaced',
  'may-be-deleted':
    'its function may be deleted or replaced: the update changes template conditions, mappings or parameters it uses'
};

/** The warning shown before asking, and in the error when the run cannot ask. */
export const describeWorkflowRunsAtRisk = (workflows: WorkflowRunsAtRisk[]) =>
  [
    'Runs in progress (running or paused) will fail. Each one fails the next time it continues, because its workflow is deleted, and it cannot be resumed:',
    ...workflows.map(({ stpResourceName, runsInProgress, impact }) => {
      const what = IMPACT_DESCRIPTIONS[impact];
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
        impact:
          impact === 'deleted'
            ? ResourceImpact.WILL_DESTROY
            : impact === 'replaced'
              ? ResourceImpact.WILL_REPLACE
              : ResourceImpact.MAY_REPLACE
      }
    }
  }));
