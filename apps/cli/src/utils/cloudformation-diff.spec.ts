import { ResourceImpact } from '@aws-cdk/cloudformation-diff';
import { expect, test } from 'bun:test';
import { diffTemplates } from './cloudformation-diff';

const withTenant = (Value: unknown, MemorySize: unknown = 128) => ({
  Mappings: { Tenants: { eu: { id: Value } } },
  Resources: {
    Task: { Type: 'AWS::ECS::TaskDefinition', Properties: { ContainerDefinitions: [{ Environment: [{ Value }] }] } },
    Function: { Type: 'AWS::Lambda::Function', Properties: { MemorySize, Environment: { Variables: { Value } } } }
  }
});

test.each([
  ['1', '001'],
  ['', '0'],
  ['1.0', '1'],
  ['1', '2']
])('the change of a value from "%s" to "%s" is one', (before, after) => {
  const diff = diffTemplates(withTenant(before), withTenant(after));
  expect(Object.keys(diff.resources.changes)).toEqual(['Task', 'Function']);
  expect(Object.keys(diff.mappings.changes)).toEqual(['Tenants']);
  expect(Object.keys(diff.resources.get('Function').propertyUpdates)).toEqual(['Environment']);
  // The same as for any other change of the property.
  expect(diff.resources.get('Task').changeImpact).toBe(ResourceImpact.WILL_REPLACE);
  expect(diff.resources.get('Function').changeImpact).toBe(ResourceImpact.WILL_UPDATE);
});

test('a number and its text are the same, as for CloudFormation', () => {
  const diff = diffTemplates(withTenant('1', 128), withTenant(1, '128'));
  expect(Object.keys(diff.resources.changes)).toEqual([]);
  expect(Object.keys(diff.mappings.changes)).toEqual([]);
});
