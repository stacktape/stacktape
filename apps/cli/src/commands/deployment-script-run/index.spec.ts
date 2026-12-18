import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
// The real modules, loaded before the mocks below replace them, so a mock keeps every export it does not replace.
import * as realFnDeployment from '../_utils/fn-deployment';
import * as realInitialization from '../_utils/initialization';
import * as realSleepingStage from '../_utils/sleeping-stage';
import { operationProgress, operationSession } from '@application-services/operation-manager';
import { configManager } from '@domain-services/config-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { commandDeploymentScriptRun } from './index';

/**
 * `stacktape deployment-script:run` invokes the script's function. When the function returns an error, the command
 * fails, and so does the activity that ran the script.
 */
let response = { FunctionError: undefined as string | undefined, Payload: '' };

// Module mocks last for the whole process, which other spec files can share: outside these tests they are the real
// functions.
let active = false;
mock.module('../_utils/initialization', () => ({
  ...realInitialization,
  initializeStackServicesForHotSwapDeploy: (
    ...args: Parameters<typeof realInitialization.initializeStackServicesForHotSwapDeploy>
  ) =>
    active
      ? Promise.resolve({ args: { resourceName: 'migrate' }, stackContext: { stackName: 'shop-dev' } })
      : realInitialization.initializeStackServicesForHotSwapDeploy(...args)
}));
mock.module('../_utils/fn-deployment', () => ({
  ...realFnDeployment,
  buildAndUpdateFunctionCode: (...args: Parameters<typeof realFnDeployment.buildAndUpdateFunctionCode>) =>
    active
      ? Promise.resolve({ lambdaArn: 'arn:aws:lambda:eu-west-1:123456789012:function:migrate' })
      : realFnDeployment.buildAndUpdateFunctionCode(...args)
}));
mock.module('../_utils/sleeping-stage', () => ({
  ...realSleepingStage,
  assertStageAwakeFor: (...args: Parameters<typeof realSleepingStage.assertStageAwakeFor>) =>
    active ? Promise.resolve() : realSleepingStage.assertStageAwakeFor(...args)
}));

/** Instance properties that shadow the managers' own for one test, removed after it. */
const overrides: [object, string][] = [];
const override = (target: object, values: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(target, key, { configurable: true, value });
    overrides.push([target, key]);
  }
};

beforeEach(() => {
  active = true;
  operationProgress.setSilentMode(false);
  operationSession.reset({ preset: 'deploy', showPhaseHeaders: false });
  override(configManager, {
    deploymentScripts: [
      { name: 'migrate', parameters: {}, _nestedResources: { scriptFunction: { name: 'migrateFn' } } }
    ],
    findResourceInConfig: () => ({ resource: { type: 'deployment-script' } }),
    resolveDirectives: async ({ itemToResolve }: { itemToResolve: unknown }) => itemToResolve
  });
  override(deployedStackOverviewManager, { getStpResource: () => ({ resourceType: 'deployment-script' }) });
  override(awsSdkManager, { lambda: { invoke: async () => response } });
});

afterEach(() => {
  active = false;
  for (const [target, key] of overrides.splice(0)) delete (target as Record<string, unknown>)[key];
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
