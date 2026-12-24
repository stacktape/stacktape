import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { commandLifecycle } from '@application-services/command-lifecycle';
import { globalStateManager } from '@application-services/global-state-manager';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { cloudformationRegistryManager } from '@domain-services/cloudformation-registry-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { cloudfrontManager } from '@domain-services/cloudfront-manager';
import { configManager } from '@domain-services/config-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { domainManager } from '@domain-services/domain-manager';
import { ec2Manager } from '@domain-services/ec2-manager';
import { notificationManager } from '@domain-services/notification-manager';
import { packagingManager } from '@domain-services/packaging-manager';
import { sesManager } from '@domain-services/ses-manager';
import { thirdPartyProviderManager } from '@domain-services/third-party-provider-credentials-manager';
import { vpcManager } from '@domain-services/vpc-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { resetDomainServiceInitialization } from '@utils/decorators';
import { dependencyInstaller } from '@domain-services/packaging-manager/dependency-installer';
import { initializeDeployOperation, initializeRemoteDeployOperation } from './initialization';

/**
 * A first deploy does not wait for the budgets while it loads its other metadata. Whatever the command does after the
 * initialization can change something (missing secrets, hooks, uploads, the EC2 runner), so a refused budgets request has
 * to end the initialization.
 */
const spies: { mockRestore: () => void }[] = [];
const overrides: [object, string][] = [];
const override = (target: object, values: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(target, key, { configurable: true, value });
    overrides.push([target, key]);
  }
};

beforeEach(() => {
  resetDomainServiceInitialization();
  globalStateManager.rawCommands = ['deploy'];
  globalStateManager.rawArgs = { region: 'eu-west-1', stage: 'dev', projectName: 'shop' };
  const done = async () => {};
  awsSdkManager.init({ credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, region: 'eu-west-1' });
  // A second one would replace the clients the tests watch.
  override(awsSdkManager, { init: () => {} });
  override(globalStateManager, {
    isAccountFree: true,
    targetAwsAccountId: '123456789012',
    targetStack: { stackName: 'shop-dev', projectName: 'shop', stage: 'dev', globallyUniqueStackHash: 'hash' },
    prepareLocalAwsCredentials: async () => ({ accessKeyId: 'test', secretAccessKey: 'test' }),
    resolveLocalCallerIdentity: done,
    loadLocalTargetStackInfo: done,
    loadHelperLambdas: async () => ({})
  });
  override(configManager, {
    init: done,
    loadRawConfigOnly: done,
    stacktapeAppAddresses: [],
    allUsedEc2InstanceTypes: [],
    allUsedOpenSearchVersionsAndInstanceTypes: [],
    reuseVpcConfig: undefined,
    allResourcesRequiringPrivateSubnets: [],
    allUsedDomainsInConfig: [],
    allEmailsUsedInAlertNotifications: [],
    requireAtlasCredentialsParameter: false,
    requireUpstashCredentialsParameter: false,
    hostNodeDependenciesRequired: true,
    hooks: undefined
  });
  for (const manager of [
    stackManager,
    ec2Manager,
    vpcManager,
    domainManager,
    sesManager,
    thirdPartyProviderManager,
    notificationManager,
    deployedStackOverviewManager,
    calculatedStackOverviewManager,
    cloudfrontManager,
    packagingManager,
    cloudformationRegistryManager
  ]) {
    override(manager, { init: done });
  }
  // The stage does not exist yet.
  stackManager.existingStackDetails = undefined;
  spies.push(
    spyOn(commandLifecycle, 'registerHooks').mockResolvedValue(undefined),
    spyOn(commandLifecycle, 'processHooks').mockResolvedValue(undefined),
    spyOn(dependencyInstaller, 'install').mockResolvedValue(undefined)
  );
});
afterEach(() => {
  spies.splice(0).forEach((spy) => spy.mockRestore());
  for (const [target, key] of overrides.splice(0)) delete (target as Record<string, unknown>)[key];
  resetDomainServiceInitialization();
});

/** Answers the budgets request once everything else the initialization waits for is done. */
const listBudgets = (answer: () => []) => {
  const spy = spyOn(awsSdkManager.costManagement, 'listBudgets').mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return answer();
  });
  spies.push(spy);
  return spy;
};

test.each<[string, () => Promise<unknown>]>([
  ['local', () => initializeDeployOperation()],
  ['EC2 runner', () => initializeRemoteDeployOperation()]
])('credentials that may not read budgets stop a first %s deploy before it can change anything', async (_, run) => {
  const denied = new Error('not authorized to perform: budgets:ViewBudget');
  const requests = listBudgets(() => {
    throw denied;
  });
  await expect(run()).rejects.toBe(denied);
  expect(requests).toHaveBeenCalledTimes(1);
  expect(commandLifecycle.processHooks).not.toHaveBeenCalled();
});

test('a first deploy installs dependencies while the budgets still load', async () => {
  const steps: string[] = [];
  listBudgets(() => {
    steps.push('budgets');
    return [];
  });
  spies.push(
    spyOn(dependencyInstaller, 'install').mockImplementation(async () => {
      steps.push('install');
    })
  );
  await initializeDeployOperation();
  expect(steps).toEqual(['install', 'budgets']);
});
