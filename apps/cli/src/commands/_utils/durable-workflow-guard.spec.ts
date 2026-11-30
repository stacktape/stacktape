import { describe, expect, test } from 'bun:test';
import { ResourceImpact, type TemplateDiff } from '@aws-cdk/cloudformation-diff';
import type { StackInfoMap } from '@domain-services/stack-info/types';
import type { EnrichedStackResourceInfo } from '@domain-services/cloudformation-stack-manager/types';
import {
  describeWorkflowRunsAtRisk,
  findWorkflowFunctionsEndedByOperation,
  findWorkflowRunsAtRisk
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
const diff = (changes: Record<string, unknown>) => ({ resources: { changes } }) as unknown as TemplateDiff;

describe('runs in progress before a delete, removal or replacement', () => {
  test('deleting the stack ends every workflow; an update ends the removed and replaced ones', () => {
    expect(
      findWorkflowFunctionsEndedByOperation({
        operation: 'delete',
        cfTemplateDiff: diff({}),
        deployedStackInfoMap,
        existingStackResources
      }).map(({ functionName }) => functionName)
    ).toEqual(['app-prod-onboarding', 'app-prod-reports']);
    expect(
      findWorkflowFunctionsEndedByOperation({
        operation: 'update',
        cfTemplateDiff: diff({
          OnboardingFunction: { isRemoval: true },
          ReportsFunction: { isRemoval: false, changeImpact: ResourceImpact.WILL_UPDATE },
          ApiFunction: { isRemoval: true }
        }),
        deployedStackInfoMap,
        existingStackResources
      })
    ).toEqual([
      {
        stpResourceName: 'onboarding',
        functionLogicalId: 'OnboardingFunction',
        functionName: 'app-prod-onboarding',
        impact: 'deleted'
      }
    ]);
    expect(
      findWorkflowFunctionsEndedByOperation({
        operation: 'update',
        cfTemplateDiff: diff({ ReportsFunction: { isRemoval: false, changeImpact: ResourceImpact.WILL_REPLACE } }),
        deployedStackInfoMap,
        existingStackResources
      }).map(({ impact }) => impact)
    ).toEqual(['replaced']);
    expect(
      findWorkflowFunctionsEndedByOperation({
        operation: 'create',
        cfTemplateDiff: diff({}),
        deployedStackInfoMap,
        existingStackResources
      })
    ).toEqual([]);
  });

  test('only workflows with runs in progress, or whose runs cannot be listed, need confirmation', async () => {
    const atRisk = await findWorkflowRunsAtRisk({
      workflows: findWorkflowFunctionsEndedByOperation({
        operation: 'delete',
        cfTemplateDiff: diff({}),
        deployedStackInfoMap,
        existingStackResources
      }),
      listRunningDurableExecutions: async ({ functionName }) => {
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
        'Runs in progress will fail. Each one fails the next time it continues, because its workflow is deleted, and it cannot be resumed:',
        '- onboarding: 3 runs in progress (its function is deleted)',
        '- reports: its runs could not be listed (its function is deleted)'
      ].join('\n')
    );
    const none = await findWorkflowRunsAtRisk({
      workflows: [{ stpResourceName: 'a', functionLogicalId: 'A', functionName: 'a', impact: 'deleted' }],
      listRunningDurableExecutions: async () => []
    });
    expect(none).toEqual([]);
  });
});
