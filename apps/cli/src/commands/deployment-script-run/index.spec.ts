import { beforeEach, expect, mock, test } from 'bun:test';
// The real modules, loaded before the mocks below replace them, so a mock keeps every export it does not replace.
import * as realConfigManager from '@domain-services/config-manager';
import * as realOverview from '@domain-services/deployed-stack-overview-manager';
import * as realSdk from '@utils/aws-sdk-manager';
import * as realFnDeployment from '../_utils/fn-deployment';
import * as realInitialization from '../_utils/initialization';
import * as realSleepingStage from '../_utils/sleeping-stage';
import { operationProgress, operationSession } from '@application-services/operation-manager';
import { commandDeploymentScriptRun } from './index';

/**
 * `stacktape deployment-script:run` invokes the script's function. When the function returns an error, the command
 * fails, and so does the activity that ran the script.
 */
let response = { FunctionError: undefined as string | undefined, Payload: '' };

mock.module('../_utils/initialization', () => ({
  ...realInitialization,
  initializeStackServicesForHotSwapDeploy: async () => ({
    args: { resourceName: 'migrate' },
    stackContext: { stackName: 'shop-dev' }
  })
}));
mock.module('@domain-services/config-manager', () => ({
  ...realConfigManager,
  configManager: {
    deploymentScripts: [
      { name: 'migrate', parameters: {}, _nestedResources: { scriptFunction: { name: 'migrateFn' } } }
    ],
    findResourceInConfig: () => ({ resource: { type: 'deployment-script' } }),
    resolveDirectives: async ({ itemToResolve }: { itemToResolve: unknown }) => itemToResolve
  }
}));
mock.module('@domain-services/deployed-stack-overview-manager', () => ({
  ...realOverview,
  deployedStackOverviewManager: { getStpResource: () => ({ resourceType: 'deployment-script' }) }
}));
mock.module('../_utils/fn-deployment', () => ({
  ...realFnDeployment,
  buildAndUpdateFunctionCode: async () => ({ lambdaArn: 'arn:aws:lambda:eu-west-1:123456789012:function:migrate' })
}));
mock.module('../_utils/sleeping-stage', () => ({ ...realSleepingStage, assertStageAwakeFor: async () => {} }));
mock.module('@utils/aws-sdk-manager', () => ({
  ...realSdk,
  awsSdkManager: { lambda: { invoke: async () => response } }
}));

beforeEach(() => {
  operationProgress.setSilentMode(false);
  operationSession.reset({ preset: 'deploy', showPhaseHeaders: false });
});

const scriptActivity = () =>
  Object.values(operationSession.store.getSnapshot().activities).find(
    (activity) => activity.eventType === 'RUN_DEPLOYMENT_SCRIPT'
  );

test('a script that returns an error fails its activity and the command', async () => {
  response = { FunctionError: 'Unhandled', Payload: '{"errorMessage":"relation users does not exist"}' };
  const run = commandDeploymentScriptRun();
  await expect(run).rejects.toMatchObject({ code: 'DEPLOYMENT_SCRIPT_FAILED' });
  await expect(run).rejects.toThrow('Failed. Error from migrate:');
  expect(scriptActivity()).toMatchObject({ status: 'error' });
});

test('a script that succeeds ends its activity as success', async () => {
  response = { FunctionError: undefined, Payload: '{"migrated":3}' };
  expect(await commandDeploymentScriptRun()).toMatchObject({ success: true });
  expect(scriptActivity()).toMatchObject({ status: 'success' });
});
