/*
 * The runtime-provided SDK rule as the artifact scenarios cannot see it: every Lambda Node runtime on the list, the
 * spellings the version arrives in, and the SDK families the rule must not widen to. `bundler-parity.test.ts`
 * executes the decision itself on Node 24, 16 and a container.
 */
import { describe, expect, test } from 'bun:test';
import { isRuntimeProvidedLambdaModule } from './import-classification';

const isInstalled = () => false;

describe('modules a Lambda runtime provides', () => {
  test.each([26, 24, 22, 20, 18])('Node %i ships the AWS SDK v3 clients', (nodeTarget) => {
    expect(
      isRuntimeProvidedLambdaModule({ isInstalled, isLambda: true, moduleName: '@aws-sdk/client-s3', nodeTarget })
    ).toBe(true);
  });

  test.each(['24', 'nodejs24.x'])('the runtime version may be written as %s', (nodeTarget) => {
    expect(
      isRuntimeProvidedLambdaModule({ isInstalled, isLambda: true, moduleName: '@aws-sdk/client-s3', nodeTarget })
    ).toBe(true);
  });

  test.each([
    ['bundled when the project has it installed', undefined, true, false],
    ['left to the runtime when the project does not', undefined, false, true],
    ['left to the runtime on request', false, true, true],
    ['never left to the runtime on request', true, false, false]
  ])('an SDK client is %s', (_, bundleAwsSdk, installed, provided) => {
    expect(
      isRuntimeProvidedLambdaModule({
        bundleAwsSdk,
        isInstalled: () => installed,
        isLambda: true,
        moduleName: '@aws-sdk/client-s3',
        nodeTarget: 24
      })
    ).toBe(provided);
  });

  test('the clients and the lib helpers built on them are provided; the rest of the SDK is not assumed', () => {
    expect(
      isRuntimeProvidedLambdaModule({
        isInstalled,
        isLambda: true,
        moduleName: '@aws-sdk/lib-dynamodb',
        nodeTarget: 24
      })
    ).toBe(true);
    expect(
      isRuntimeProvidedLambdaModule({
        isInstalled,
        isLambda: true,
        moduleName: '@aws-sdk/util-dynamodb',
        nodeTarget: 24
      })
    ).toBe(false);
    expect(isRuntimeProvidedLambdaModule({ isInstalled, isLambda: true, moduleName: 'aws-sdk', nodeTarget: 24 })).toBe(
      false
    );
  });
});
