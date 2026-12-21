import { compareCodeUnits } from '@utils/misc';
import { describe, expect, test } from 'bun:test';
import { diffTemplate } from '@aws-cdk/cloudformation-diff';
import type { LambdaClient } from '@aws-sdk/client-lambda';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { StackInfoMap } from '@domain-services/stack-info/types';
import type { EnrichedStackResourceInfo } from '@domain-services/cloudformation-stack-manager/types';
import { AwsLambda } from '../../aws/lambda';
import {
  describeWorkflowRunsAtRisk,
  findWorkflowFunctionsEndedByOperation,
  findWorkflowRunsAtRisk,
  partitionWorkflowsEnded
} from './durable-workflow-guard';

const workflow = (functionLogicalId: string) => ({
  resourceType: 'durable-workflow',
  referencableParams: {},
  links: {},
  outputs: {},
  cloudformationChildResources: {
    [functionLogicalId]: { cloudformationResourceType: 'AWS::Lambda::Function' },
    [`${functionLogicalId}Role`]: { cloudformationResourceType: 'AWS::IAM::Role' }
  }
});
const deployedStackInfoMap = {
  metadata: {},
  customOutputs: {},
  resources: {
    onboarding: workflow('OnboardingFunction'),
    reports: workflow('ReportsFunction'),
    api: { ...workflow('ApiFunction'), resourceType: 'function' }
  }
} as unknown as StackInfoMap;
const existingStackResources = [
  { LogicalResourceId: 'OnboardingFunction', PhysicalResourceId: 'app-prod-onboarding' },
  { LogicalResourceId: 'ReportsFunction', PhysicalResourceId: 'app-prod-reports' },
  { LogicalResourceId: 'ApiFunction', PhysicalResourceId: 'app-prod-api' }
] as EnrichedStackResourceInfo[];

type Template = CloudFormationTemplate;
const fn = (name: string, extra: Record<string, unknown> = {}, properties: Record<string, unknown> = {}) => ({
  Type: 'AWS::Lambda::Function',
  Properties: { FunctionName: `app-prod-${name}`, Runtime: 'nodejs24.x', ...properties },
  ...extra
});
const deployed: Template = {
  Resources: { OnboardingFunction: fn('onboarding'), ReportsFunction: fn('reports'), ApiFunction: fn('api') }
};
const withResources = (resources: Template['Resources'], rest: Omit<Template, 'Resources'> = {}): Template => ({
  ...rest,
  Resources: { ...deployed.Resources, ...resources }
});
const ended = (operation: 'delete' | 'update' | 'dev' | 'create', oldTemplate: Template, newTemplate: Template) =>
  findWorkflowFunctionsEndedByOperation({
    operation,
    cfTemplateDiff: diffTemplate(oldTemplate, newTemplate),
    templates: { old: oldTemplate, new: newTemplate },
    deployedStackInfoMap,
    existingStackResources
  }).map(({ stpResourceName, impact }) => [stpResourceName, impact]);

describe('a workflow Stacktape added for a feature', () => {
  const withInternal = {
    ...deployedStackInfoMap,
    resources: {
      ...deployedStackInfoMap.resources,
      stp_stagePower: { ...workflow('StpStagePowerFunction'), outputs: { stacktapeFeature: 'stage-power' } }
    }
  } as unknown as StackInfoMap;
  const resources = [
    ...existingStackResources,
    { LogicalResourceId: 'StpStagePowerFunction', PhysicalResourceId: 'app-prod-stp_stagePower' }
  ] as EnrichedStackResourceInfo[];
  const template: Template = withResources({ StpStagePowerFunction: fn('stp_stagePower') });

  test("never asks for a confirmation: only the user's workflows are counted", async () => {
    const endedWorkflows = findWorkflowFunctionsEndedByOperation({
      operation: 'delete',
      cfTemplateDiff: diffTemplate(template, template),
      templates: { old: template, new: template },
      deployedStackInfoMap: withInternal,
      existingStackResources: resources
    });
    const { userWorkflows, internalWorkflows } = partitionWorkflowsEnded(endedWorkflows);
    expect(userWorkflows.map(({ stpResourceName }) => stpResourceName)).toEqual(['onboarding', 'reports']);
    expect(internalWorkflows).toEqual([
      {
        stpResourceName: 'stp_stagePower',
        functionLogicalId: 'StpStagePowerFunction',
        functionName: 'app-prod-stp_stagePower',
        impact: 'deleted',
        stacktapeFeature: 'stage-power'
      }
    ]);
    const listed: string[] = [];
    const atRisk = await findWorkflowRunsAtRisk({
      workflows: userWorkflows,
      listOpenDurableExecutions: async ({ functionName }) => {
        listed.push(functionName);
        return [{}];
      }
    });
    // The internal workflow's runs are not even listed for the question.
    expect(listed.toSorted()).toEqual(['app-prod-onboarding', 'app-prod-reports']);
    expect(atRisk.map(({ stpResourceName }) => stpResourceName)).toEqual(['onboarding', 'reports']);
  });

  test('is found when a deploy removes it, and left alone when the deploy keeps it', () => {
    const args = { deployedStackInfoMap: withInternal, existingStackResources: resources };
    const removed = findWorkflowFunctionsEndedByOperation({
      operation: 'update',
      cfTemplateDiff: diffTemplate(template, deployed),
      templates: { old: template, new: deployed },
      ...args
    });
    expect(partitionWorkflowsEnded(removed)).toMatchObject({
      userWorkflows: [],
      internalWorkflows: [{ stpResourceName: 'stp_stagePower', impact: 'deleted' }]
    });
    const changed = withResources({ StpStagePowerFunction: fn('stp_stagePower', {}, { MemorySize: 512 }) });
    expect(
      findWorkflowFunctionsEndedByOperation({
        operation: 'update',
        cfTemplateDiff: diffTemplate(template, changed),
        templates: { old: template, new: changed },
        ...args
      })
    ).toEqual([]);
  });
});

describe('runs in progress before a delete, removal or replacement', () => {
  test('deleting the stack ends every workflow; an update or dev update ends the removed and replaced ones', () => {
    expect(ended('delete', deployed, deployed)).toEqual([
      ['onboarding', 'deleted'],
      ['reports', 'deleted']
    ]);
    const { OnboardingFunction: _removed, ApiFunction: _alsoRemoved, ...kept } = deployed.Resources;
    expect(ended('update', deployed, { Resources: kept })).toEqual([['onboarding', 'deleted']]);
    // `dev` updates an existing dev stage the same way: a workflow removed from the config is deleted.
    expect(ended('dev', deployed, { Resources: kept })).toEqual([['onboarding', 'deleted']]);
    // A new function name replaces the function.
    expect(ended('update', deployed, withResources({ ReportsFunction: fn('reports-v2') }))).toEqual([
      ['reports', 'replaced']
    ]);
    // A changed setting updates the function in place.
    expect(
      ended('update', deployed, withResources({ ReportsFunction: fn('reports', {}, { MemorySize: 2048 }) }))
    ).toEqual([]);
    expect(ended('create', deployed, { Resources: kept })).toEqual([]);
  });

  test('a changed condition, mapping or parameter that a workflow function uses may delete it', () => {
    const conditional = (value: string) =>
      withResources(
        { OnboardingFunction: fn('onboarding', { Condition: 'KeepOnboarding' }) },
        { Conditions: { KeepOnboarding: { 'Fn::Equals': [value, 'yes'] } } }
      );
    // The function's definition is identical; only the condition it depends on changes, so the resource diff is empty.
    const conditionDiff = diffTemplate(conditional('yes'), conditional('no'));
    expect(conditionDiff.resources.changes.OnboardingFunction).toBeUndefined();
    expect(ended('update', conditional('yes'), conditional('no'))).toEqual([['onboarding', 'may-be-deleted']]);
    // Adding a condition to the function can delete it even when no condition changes.
    const withCondition = withResources(
      { OnboardingFunction: fn('onboarding', { Condition: 'Never' }) },
      { Conditions: { Never: { 'Fn::Equals': ['a', 'b'] } } }
    );
    const withoutCondition = withResources({}, { Conditions: { Never: { 'Fn::Equals': ['a', 'b'] } } });
    expect(ended('update', withoutCondition, withCondition)).toEqual([['onboarding', 'may-be-deleted']]);
    // A parameter used in the function name changes the name without a resource difference.
    const named = (value: string) =>
      withResources(
        { ReportsFunction: fn('reports', {}, { FunctionName: { Ref: 'ReportsName' } }) },
        { Parameters: { ReportsName: { Type: 'String', Default: value } } }
      );
    expect(ended('update', named('a'), named('b'))).toEqual([['reports', 'may-be-deleted']]);
    // A condition that no workflow function uses changes nothing for them.
    const unrelated = (value: string) =>
      withResources(
        { ApiFunction: fn('api', { Condition: 'KeepApi' }) },
        { Conditions: { KeepApi: { 'Fn::Equals': [value, 'yes'] } } }
      );
    expect(ended('update', unrelated('yes'), unrelated('no'))).toEqual([]);
  });

  test('only workflows with runs in progress, or whose runs cannot be listed, need confirmation', async () => {
    const atRisk = await findWorkflowRunsAtRisk({
      workflows: findWorkflowFunctionsEndedByOperation({
        operation: 'delete',
        cfTemplateDiff: diffTemplate(deployed, deployed),
        templates: { old: deployed, new: deployed },
        deployedStackInfoMap,
        existingStackResources
      }),
      listOpenDurableExecutions: async ({ functionName }) => {
        if (functionName === 'app-prod-reports') throw new Error('AccessDenied');
        return [{}, {}, {}];
      }
    });
    expect(atRisk.map(({ stpResourceName, runsInProgress }) => [stpResourceName, runsInProgress])).toEqual([
      ['onboarding', 3],
      ['reports', 'unknown']
    ]);
    expect(describeWorkflowRunsAtRisk(atRisk)).toBe(
      [
        'Runs in progress (running or paused) will fail. Each one fails the next time it continues, because its workflow is deleted, and it cannot be resumed:',
        '- onboarding: 3 runs in progress (its function is deleted)',
        '- reports: its runs could not be listed (its function is deleted)'
      ].join('\n')
    );
    const none = await findWorkflowRunsAtRisk({
      workflows: [{ stpResourceName: 'a', functionLogicalId: 'A', functionName: 'a', impact: 'deleted' }],
      listOpenDurableExecutions: async () => []
    });
    expect(none).toEqual([]);
  });
});

describe('listing the runs in progress of a workflow', () => {
  const lambdaWith = (respond: (status: string) => unknown) => {
    const requested: string[][] = [];
    const lambda = new AwsLambda({
      createClient: () =>
        ({
          send: async (command: { input: { Statuses: string[] } }) => {
            requested.push(command.input.Statuses);
            return respond(command.input.Statuses[0]);
          }
        }) as unknown as LambdaClient,
      getErrorHandler: (message) => (error) => {
        throw new Error(`${message} ${error.message}`);
      }
    });
    return { lambda, requested };
  };

  test('counts running, pausing and paused runs, one status per request, each run once', async () => {
    const { lambda, requested } = lambdaWith((status) => ({
      DurableExecutions:
        status === 'RUNNING'
          ? [{ DurableExecutionArn: 'run-1' }, { DurableExecutionArn: 'run-2' }]
          : status === 'PAUSED'
            ? [{ DurableExecutionArn: 'run-3' }, { DurableExecutionArn: 'run-2' }]
            : []
    }));
    const runs = await lambda.listOpenDurableExecutions({ functionName: 'app-prod-onboarding', maxItems: 50 });
    expect(requested.toSorted((left, right) => compareCodeUnits(left.join(','), right.join(',')))).toEqual([
      ['PAUSED'],
      ['PAUSING'],
      ['RUNNING']
    ]);
    expect(runs.map(({ DurableExecutionArn }) => DurableExecutionArn)).toEqual(['run-1', 'run-2', 'run-3']);
  });

  test('a missing function has none; any other failure rejects so the guard asks', async () => {
    const notFound = Object.assign(new Error('gone'), { name: 'ResourceNotFoundException' });
    const missing = lambdaWith(() => Promise.reject(notFound));
    expect(await missing.lambda.listOpenDurableExecutions({ functionName: 'x', maxItems: 50 })).toEqual([]);
    const denied = lambdaWith((status) =>
      status === 'PAUSED' ? Promise.reject(Object.assign(new Error('denied'), { name: 'AccessDenied' })) : {}
    );
    await expect(denied.lambda.listOpenDurableExecutions({ functionName: 'x', maxItems: 50 })).rejects.toThrow(
      /denied/
    );
  });
});
