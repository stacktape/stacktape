/*
 * The runtime-provided SDK rule as the artifact scenarios cannot see it: every Lambda Node runtime on the list, the
 * spellings the version arrives in, and the SDK families the rule must not widen to. `bundler-parity.test.ts`
 * executes the decision itself on Node 24, 16 and a container.
 */
import { describe, expect, test } from 'bun:test';
import { createAwsSdkRule } from './import-classification';

const isProvided = ({
  moduleName = '@aws-sdk/client-s3',
  installed = false,
  ...options
}: {
  moduleName?: string;
  installed?: boolean;
  bundleAwsSdk?: boolean | undefined;
  packagesOutsideBundle?: string[];
  nodeTarget?: number | string;
}) =>
  createAwsSdkRule({ packagesOutsideBundle: [], isLambda: true, nodeTarget: 24, ...options }).isRuntimeProvided({
    moduleName,
    isInstalled: () => installed
  });

describe('modules a Lambda runtime provides', () => {
  test.each([26, 24, 22, 20, 18, '24', 'nodejs24.x'])('Node %s ships the AWS SDK v3 clients', (nodeTarget) => {
    expect(isProvided({ nodeTarget })).toBe(true);
  });

  test.each([
    ['bundled when the project has it installed', undefined, true, false],
    ['left to the runtime when the project does not', undefined, false, true],
    ['left to the runtime on request', false, true, true],
    ['never left to the runtime on request', true, false, false]
  ])('an SDK client is %s', (_, bundleAwsSdk, installed, provided) => {
    expect(isProvided({ bundleAwsSdk, installed })).toBe(provided);
  });

  test('keeping an SDK package, or every package, out of the bundle leaves the whole SDK to the runtime', () => {
    expect(isProvided({ installed: true, packagesOutsideBundle: ['@aws-sdk/lib-storage'] })).toBe(true);
    expect(isProvided({ installed: true, packagesOutsideBundle: ['*'] })).toBe(true);
    expect(isProvided({ installed: true, packagesOutsideBundle: ['pg'] })).toBe(false);
  });

  test('a build that bundles one SDK package and cannot bundle another is split', () => {
    const rule = createAwsSdkRule({ packagesOutsideBundle: [], isLambda: true, nodeTarget: 24 });
    rule.isRuntimeProvided({ moduleName: '@aws-sdk/client-s3', isInstalled: () => true });
    expect(rule.isSplit()).toBe(false);
    rule.isRuntimeProvided({ moduleName: '@aws-sdk/lib-storage', isInstalled: () => false });
    expect(rule.isSplit()).toBe(true);
  });

  test('the clients and the lib helpers built on them are provided; the rest of the SDK is not assumed', () => {
    expect(isProvided({ moduleName: '@aws-sdk/lib-dynamodb' })).toBe(true);
    expect(isProvided({ moduleName: '@aws-sdk/util-dynamodb' })).toBe(false);
    expect(isProvided({ moduleName: 'aws-sdk' })).toBe(false);
  });
});
