import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { globalStateManager } from '@application-services/global-state-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
// The real modules, loaded before the mocks below replace them, so a mock keeps every export it does not replace.
import * as realInitialization from '../_utils/initialization';
import * as realLogGroup from './log-group';

mock.module('../_utils/initialization', () => ({
  ...realInitialization,
  loadUserCredentials: async () => {},
  loadTargetStackContext: async () => {},
  getStackContext: () => ({ stackName: 'shop-dev' }),
  getConfigManagerContext: async () => ({})
}));
mock.module('./log-group', () => ({
  ...realLogGroup,
  parseStackInfoResources: () => ({}),
  resolveLogGroup: () => ({ logGroupName: '/shop-dev/api', otherFunctionNames: [] })
}));
const { commandLogs } = await import('./index');

let spies: ReturnType<typeof spyOn>[];
const denied = () =>
  Object.assign(new Error('not authorized to perform: logs:DescribeLogStreams'), { name: 'AccessDeniedException' });

beforeEach(() => {
  awsSdkManager.init({ credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, region: 'eu-west-1' });
  globalStateManager.rawCommands = ['logs'];
  globalStateManager.rawArgs = { region: 'eu-west-1', resourceName: 'api', raw: true };
  // A role that may query and read the logs, but not list their streams.
  spies = [
    spyOn(configManager, 'init').mockResolvedValue(undefined),
    spyOn(stackManager, 'init').mockResolvedValue(undefined),
    spyOn(awsSdkManager.observability, 'listLogStreams').mockRejectedValue(denied()),
    spyOn(awsSdkManager.observability, 'runLogsInsightsQuery').mockResolvedValue({ results: [] })
  ];
});
afterEach(() => {
  spies.forEach((spy) => spy.mockRestore());
});

test('an Infrequent Access log group is read without listing its streams', async () => {
  spies.push(
    spyOn(awsSdkManager.observability, 'getLogGroup').mockResolvedValue({ logGroupClass: 'INFREQUENT_ACCESS' })
  );
  expect(await commandLogs()).toBeNull();
  expect(awsSdkManager.observability.runLogsInsightsQuery).toHaveBeenCalledTimes(1);
});

test('a standard log group needs its streams, so the refusal ends the command', async () => {
  spies.push(spyOn(awsSdkManager.observability, 'getLogGroup').mockResolvedValue({ logGroupClass: 'STANDARD' }));
  await expect(commandLogs()).rejects.toThrow('logs:DescribeLogStreams');
});
