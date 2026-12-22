import { strict as assert } from 'node:assert';
import { dirname, join } from 'node:path';
import { globalStateManager } from '@application-services/global-state-manager';
import { ConfigResolver } from '@domain-services/config-manager/config-resolver';
import type { StacktapeConfig } from '@stacktape/config';
import type { ConfigRunParams } from '@stacktape/config-authoring/tooling';

const smokeConfigPath = join(process.cwd(), '_test-stacks', 'config-loading-smoke', 'stacktape.ts');
const smokeAuthoringParams: ConfigRunParams = {
  projectName: 'smoke',
  stage: 'tst',
  region: 'eu-west-1',
  command: 'synth',
  awsProfile: '',
  cliArgs: {},
  user: { id: 'smoke-user', name: 'Smoke User', email: 'smoke@example.com' }
};

const setSmokeState = () => {
  globalStateManager.rawCommands = ['synth'];
  globalStateManager.rawArgs = {
    projectName: 'smoke',
    stage: 'tst',
    region: 'eu-west-1',
    configPath: smokeConfigPath,
    currentWorkingDirectory: dirname(smokeConfigPath)
  };
  globalStateManager.configPath = smokeConfigPath;
  globalStateManager.persistedState = { systemId: null, cliArgsDefaults: {}, otherDefaults: {} };
  globalStateManager.awsConfigFileContent = {};
  globalStateManager.userData = {
    id: 'smoke-user',
    name: 'Smoke User',
    email: 'smoke@example.com'
  };
  globalStateManager.targetStack = {
    projectName: 'smoke',
    stage: 'tst',
    stackName: 'smoke-tst',
    globallyUniqueStackHash: 'xxxxxxxx'
  };
};

const smokeTestTsConfigLoading = async () => {
  const configResolver = new ConfigResolver();
  const { config } = await configResolver.loadTypescriptConfig({
    filePath: smokeConfigPath,
    authoringParams: smokeAuthoringParams
  });

  assert.ok(config);
  assert.equal(config.resources.lambda.type, 'function');
  assert.deepEqual(config.resources.lambda.properties.connectTo, ['uploads']);
  const { events } = config.resources.lambda.properties;
  assert.ok(events, 'Expected the config-loading smoke function to have events.');
  const event = events[0];
  assert.equal(event.type, 'http-api-gateway');
  if (event.type !== 'http-api-gateway') {
    throw new Error('Expected the config-loading smoke event to be an HTTP API event.');
  }
  assert.equal(event.properties.httpApiGatewayName, 'api');
  assert.deepEqual(config.resources.lambda.properties.environment, [
    {
      name: 'CONFIG_LOADING_BUCKET',
      value: "$ResourceParam('uploads','name')"
    },
    {
      name: 'CONFIG_LOADING_SUFFIX',
      value: 'config-loading-from-pkg-b'
    },
    {
      name: 'CONFIG_LOADING_PROJECT',
      value: 'smoke'
    },
    {
      name: 'CONFIG_LOADING_REGION',
      value: 'eu-west-1'
    },
    {
      name: 'CONFIG_LOADING_STAGE',
      value: 'tst'
    }
  ]);
};

const smokeTestNestedDirectiveResolution = async () => {
  const configResolver = new ConfigResolver();
  configResolver.rawConfig = { resources: {} } as StacktapeConfig;
  configResolver.registerBuiltInDirectives();
  configResolver.registerDirective({
    name: 'First',
    isRuntime: false,
    requiredParams: {},
    resolveFunction: () => () => "$Format('{}-{}', 'prefix', $Stage())"
  });

  const resolved = await configResolver.resolveDirectives<{
    value: string;
  }>({
    itemToResolve: { value: '$First()' },
    resolveRuntime: true
  });

  assert.deepEqual(resolved, { value: 'prefix-tst' });
};

const main = async () => {
  setSmokeState();
  await smokeTestTsConfigLoading();
  await smokeTestNestedDirectiveResolution();
  console.info('Smoke config resolution passed.');
};

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
