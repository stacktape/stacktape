import { afterEach, describe, expect, test } from 'bun:test';
import {
  getPublicAddressParams,
  getPublicUrl,
  getPublicUrls,
  resetPublicUrlSession,
  resolvePublicResourceNames,
  resolvePublicUrlPassword,
  servePublicUrl,
  startPublicUrlSession,
  stopPublicUrls
} from './public-urls';

const configuredTypes = {
  api: 'web-service',
  web: 'nextjs-web',
  site: 'hosting-bucket',
  internal: 'private-service',
  jobs: 'worker-service',
  mcw: 'multi-container-workload',
  fn: 'function'
};
const running = [
  { name: 'api', type: 'web-service' },
  { name: 'web', type: 'nextjs-web' },
  { name: 'internal', type: 'private-service' },
  { name: 'jobs', type: 'worker-service' },
  { name: 'fn', type: 'function' }
];

const resolve = (requested: string[], runningResources = running) =>
  resolvePublicResourceNames({ requested: new Set(requested), running: runningResources, configuredTypes });

const errorOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error as { code: string; message: string; hints?: string[] | string };
  }
  throw new Error('expected an error');
};

describe('--public', () => {
  test('nothing requested makes nothing public', () => {
    expect(resolve([])).toEqual(new Set());
  });

  test('all means every web service and frontend that runs in the session', () => {
    expect(resolve(['all'])).toEqual(new Set(['api', 'web']));
  });

  test('all without one in the session fails and says what can be public', () => {
    const error = errorOf(() => resolve(['all'], [{ name: 'internal', type: 'private-service' }]));
    expect(error.code).toBe('CLI_DEV_PUBLIC_NOTHING_ELIGIBLE');
  });

  test('names a selection of the eligible resources', () => {
    expect(resolve(['web'])).toEqual(new Set(['web']));
  });

  test('a private or worker service is refused with the reason', () => {
    const privateError = errorOf(() => resolve(['internal']));
    expect(privateError.code).toBe('CLI_DEV_PUBLIC_RESOURCE_NOT_ELIGIBLE');
    expect(privateError.message).toContain('private-service');
    expect(privateError.message).toContain('only resources in its VPC reach it');
    const workerError = errorOf(() => resolve(['jobs']));
    expect(workerError.message).toContain('receives no requests');
    expect(errorOf(() => resolve(['mcw'])).message).toContain('load balancer or HTTP API');
    expect(errorOf(() => resolve(['fn'])).message).toContain('runs in AWS');
  });

  test('an unknown name or one that does not run in the session is refused', () => {
    expect(errorOf(() => resolve(['nope'])).code).toBe('CLI_DEV_PUBLIC_RESOURCE_NOT_FOUND');
    const notRunning = errorOf(() => resolve(['site']));
    expect(notRunning.code).toBe('CLI_DEV_PUBLIC_RESOURCE_NOT_RUNNING');
    expect(String(notRunning.hints)).toContain('dev.command');
  });
});

describe('the password of public URLs', () => {
  test('comes from --password or STACKTAPE_TUNNEL_PASSWORD', () => {
    expect(resolvePublicUrlPassword({ argPassword: 'secret', hasPublic: true, environment: {} })).toBe('secret');
    expect(
      resolvePublicUrlPassword({
        argPassword: undefined,
        hasPublic: true,
        environment: { STACKTAPE_TUNNEL_PASSWORD: 'from-env' }
      })
    ).toBe('from-env');
    expect(resolvePublicUrlPassword({ argPassword: undefined, hasPublic: true, environment: {} })).toBeUndefined();
  });

  test('is ignored from the environment without --public and refused as an argument', () => {
    expect(
      resolvePublicUrlPassword({
        argPassword: undefined,
        hasPublic: false,
        environment: { STACKTAPE_TUNNEL_PASSWORD: 'from-env' }
      })
    ).toBeUndefined();
    expect(
      errorOf(() => resolvePublicUrlPassword({ argPassword: 'secret', hasPublic: false, environment: {} })).code
    ).toBe('CLI_DEV_PASSWORD_WITHOUT_PUBLIC');
    expect(errorOf(() => resolvePublicUrlPassword({ argPassword: '', hasPublic: true, environment: {} })).code).toBe(
      'TUNNEL_PASSWORD_EMPTY'
    );
  });
});

describe('the public URL session', () => {
  afterEach(() => resetPublicUrlSession());

  const endpoint = (resourceName: string) => ({
    resourceName,
    url: `https://${resourceName}.lambda-url.eu-west-1.on.aws`,
    queueUrl: 'https://sqs.eu-west-1.amazonaws.com/1/q',
    tableName: 'table',
    functionName: `stack-${resourceName}-public`
  });

  test('gives other local workloads the public address instead of the loopback one', () => {
    startPublicUrlSession({
      workloads: [
        { name: 'api', resourceType: 'web-service', endpoint: endpoint('api') },
        { name: 'web', resourceType: 'nextjs-web', endpoint: endpoint('web') }
      ],
      takeOver: false
    });
    expect(getPublicUrl('api')).toBe('https://api.lambda-url.eu-west-1.on.aws');
    expect(getPublicUrl('internal')).toBeUndefined();
    expect(getPublicUrls()).toEqual({
      api: 'https://api.lambda-url.eu-west-1.on.aws',
      web: 'https://web.lambda-url.eu-west-1.on.aws'
    });
    expect(getPublicAddressParams('api')).toEqual({
      url: 'https://api.lambda-url.eu-west-1.on.aws',
      domain: 'api.lambda-url.eu-west-1.on.aws'
    });
    expect(getPublicAddressParams('internal')).toBeUndefined();
  });

  test('serves nothing without a session, for a workload that is not public, or after the stop', async () => {
    // None of these may reach AWS: the test has no credentials.
    servePublicUrl('api', 3000);
    startPublicUrlSession({
      workloads: [{ name: 'api', resourceType: 'web-service', endpoint: endpoint('api') }],
      takeOver: false
    });
    servePublicUrl('internal', 3000);
    servePublicUrl('api', undefined);
    await stopPublicUrls();
    servePublicUrl('api', 3000);
    await stopPublicUrls();
  });
});
