import { afterEach, beforeEach, expect, test } from 'bun:test';
import { globalStateManager } from '@application-services/global-state-manager';
import { getHintsAfterStackFailureOperation } from './utils';

beforeEach(() => {
  Object.defineProperty(globalStateManager, 'region', { configurable: true, get: () => 'eu-west-1' });
});
afterEach(() => {
  // Back to the getter of the class.
  Reflect.deleteProperty(globalStateManager, 'region');
});

const hints = (logicalResourceIds: string[]) =>
  getHintsAfterStackFailureOperation({
    cfStackAction: 'delete',
    stackId: 'arn:aws:cloudformation:eu-west-1:123456789012:stack/app-dev/id',
    rolledBack: false,
    isFirstDeploy: false,
    failedDelete: { stackName: 'app-dev', logicalResourceIds }
  }).join('\n');

test('a failed delete names the resources and gives the command that leaves them out', () => {
  const text = hints(['SeedCustomResource', 'DataBucket']);
  expect(text).toContain('AWS could not delete SeedCustomResource, DataBucket.');
  expect(text).toContain(
    'aws cloudformation delete-stack --stack-name app-dev --region eu-west-1 --retain-resources SeedCustomResource DataBucket'
  );
});

test('a failed delete gives no command when the failed resources are unknown', () => {
  expect(hints([])).not.toContain('--retain-resources');
});
