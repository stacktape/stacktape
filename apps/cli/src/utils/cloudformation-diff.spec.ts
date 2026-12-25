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

test('a hidden change replaces what depends on it, and is shown as it is written', () => {
  const template = (TopicName: string) => ({
    Resources: {
      Topic: { Type: 'AWS::SNS::Topic', Properties: { TopicName } },
      Queue: { Type: 'AWS::SQS::Queue', Properties: { QueueName: { 'Fn::GetAtt': ['Topic', 'TopicName'] } } }
    }
  });
  const next = template('0001');
  const diff = diffTemplates(template('001'), next);
  expect(diff.resources.get('Topic').changeImpact).toBe(ResourceImpact.WILL_REPLACE);
  expect(diff.resources.get('Queue').changeImpact).toBe(ResourceImpact.WILL_REPLACE);
  // The same result as for a change the library sees itself.
  const visible = JSON.stringify(diffTemplates(template('001'), template('002')));
  expect(JSON.stringify(diff)).toBe(visible.replaceAll('"002"', '"0001"'));
  expect(next).toEqual(template('0001'));
});
