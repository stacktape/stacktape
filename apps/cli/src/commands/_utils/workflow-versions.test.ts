import { describe, expect, test } from 'bun:test';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { publishedWorkflowVersions, readWorkflowAliasVersions, workflowFunctionNamesOf } from './workflow-versions';

const versions = (entries: Record<string, string | null>) => new Map(Object.entries(entries));

describe('which workflow versions an operation published', () => {
  test('a workflow whose alias moved, and one the operation created', () => {
    expect(
      publishedWorkflowVersions(
        versions({ 'shop-onboarding': '6', 'shop-import': null }),
        versions({ 'shop-onboarding': '7', 'shop-import': '1' })
      )
    ).toEqual([
      { functionName: 'shop-onboarding', version: '7' },
      { functionName: 'shop-import', version: '1' }
    ]);
  });

  test.each([
    ['unchanged code: the alias did not move', { a: '6' }, { a: '6' }],
    ['a failed deploy rolled the alias back', { a: '6' }, { a: '6' }],
    ['the alias could not be read before', {}, { a: '7' }],
    ['the alias could not be read after', { a: '6' }, {}],
    ['the alias serves no numbered version', { a: '6' }, { a: '$LATEST' }],
    ['the workflow has no alias after', { a: null }, { a: null }]
  ])('nothing for %s', (_case, before, after) => {
    expect(publishedWorkflowVersions(versions(before), versions(after))).toEqual([]);
  });
});

describe('reading the aliases', () => {
  test('a read error leaves the workflow out; a missing alias reads as null', async () => {
    const lambda = {
      getAliasVersion: async ({ lambdaResourceName }: { lambdaResourceName: string; aliasName: string }) => {
        if (lambdaResourceName === 'denied') throw new Error('AccessDenied');
        return lambdaResourceName === 'new' ? null : '4';
      }
    } as never;
    expect(await readWorkflowAliasVersions(['ok', 'new', 'denied'], lambda)).toEqual(versions({ ok: '4', new: null }));
  });
});

describe('the workflows of a template', () => {
  test('functions with a DurableConfig and a literal name', () => {
    const template = {
      Resources: {
        OnboardingFunction: {
          Type: 'AWS::Lambda::Function',
          Properties: { FunctionName: 'shop-onboarding', DurableConfig: { ExecutionTimeout: 3600 } }
        },
        ApiFunction: { Type: 'AWS::Lambda::Function', Properties: { FunctionName: 'shop-api' } },
        Bucket: { Type: 'AWS::S3::Bucket', Properties: {} }
      }
    } as unknown as CloudFormationTemplate;
    expect(workflowFunctionNamesOf(template)).toEqual(['shop-onboarding']);
  });
});
