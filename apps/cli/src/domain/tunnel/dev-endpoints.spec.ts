import { describe, expect, test } from 'bun:test';
import {
  buildDevPublicEndpoints,
  getDevPublicEndpointParamIntrinsic,
  getDevPublicEndpointsFingerprintInput,
  getPublicAddressParamValues,
  isPublicAddressParam,
  isPublicEndpointResourceType,
  readDevPublicEndpoints
} from './dev-endpoints';
import { TUNNEL_CONTRACT_VERSION } from './template';

type Resources = Record<string, { Type: string; Properties: Record<string, any> }>;

describe('public endpoints of a dev stack', () => {
  test('web services, SSR frontends and hosting buckets can be public; other local types cannot', () => {
    for (const type of ['web-service', 'nextjs-web', 'astro-web', 'remix-web', 'hosting-bucket']) {
      expect(isPublicEndpointResourceType(type)).toBe(true);
    }
    for (const type of ['private-service', 'worker-service', 'multi-container-workload', 'function']) {
      expect(isPublicEndpointResourceType(type)).toBe(false);
    }
    expect(isPublicAddressParam('web-service', 'url')).toBe(true);
    expect(isPublicAddressParam('web-service', 'domain')).toBe(true);
    expect(isPublicAddressParam('web-service', 'customDomainUrl')).toBe(false);
    expect(isPublicAddressParam('hosting-bucket', 'cdnUrl')).toBe(true);
    expect(isPublicAddressParam('nextjs-web', 'domain')).toBe(false);
  });

  // A replaced function or URL resource gets a new address, which a public URL promises never to change.
  test('each endpoint has logical ids prefixed by its resource and a stable function name', () => {
    const { resources, outputs } = buildDevPublicEndpoints({ stackName: 'shop-dev', resourceNames: ['web', 'api'] });
    const ids = Object.keys(resources as Resources).sort();
    expect(ids.filter((id) => id.startsWith('apiPublicEndpoint'))).toHaveLength(8);
    expect(ids.filter((id) => id.startsWith('webPublicEndpoint'))).toHaveLength(8);
    const all = resources as Resources;
    expect(all.apiPublicEndpointFunction.Properties.FunctionName).toBe('shop-dev-api-public');
    expect(all.apiPublicEndpointQueue.Properties.QueueName).toBe('shop-dev-api-public');
    expect(all.apiPublicEndpointUrl.Properties.InvokeMode).toBe('RESPONSE_STREAM');
    expect(Object.keys(outputs).sort()).toEqual(
      ['Url', 'QueueUrl', 'TableName', 'FunctionName']
        .flatMap((suffix) => [`apiPublicEndpoint${suffix}`, `webPublicEndpoint${suffix}`])
        .sort()
    );
  });

  test('a resource whose name another one starts with gets its own ids', () => {
    const { resources } = buildDevPublicEndpoints({ stackName: 's', resourceNames: ['api', 'apiUrl'] });
    expect(Object.keys(resources as Resources)).toHaveLength(16);
  });

  test('endpoints are read back from the stack outputs, complete ones only', () => {
    const outputs = {
      apiPublicEndpointUrl: 'https://abc.lambda-url.eu-west-1.on.aws/',
      apiPublicEndpointQueueUrl: 'https://sqs.eu-west-1.amazonaws.com/1/q',
      apiPublicEndpointTableName: 'table',
      apiPublicEndpointFunctionName: 'shop-dev-api-public',
      // No queue: an endpoint that cannot serve is not one.
      webPublicEndpointUrl: 'https://def.lambda-url.eu-west-1.on.aws/',
      DeploymentVersion: 'v000001'
    };
    const endpoints = readDevPublicEndpoints(outputs);
    expect([...endpoints.keys()]).toEqual(['api']);
    expect(endpoints.get('api')).toEqual({
      resourceName: 'api',
      url: 'https://abc.lambda-url.eu-west-1.on.aws',
      queueUrl: 'https://sqs.eu-west-1.amazonaws.com/1/q',
      tableName: 'table',
      functionName: 'shop-dev-api-public'
    });
  });

  test('the dev stack references the URL and the host of the endpoint, without the trailing slash', () => {
    const host: unknown = {
      'Fn::Select': [2, { 'Fn::Split': ['/', { 'Fn::GetAtt': ['apiPublicEndpointUrl', 'FunctionUrl'] }] }]
    };
    const url: unknown = { 'Fn::Join': ['', ['https://', host]] };
    expect(
      getDevPublicEndpointParamIntrinsic({ resourceName: 'api', resourceType: 'web-service', param: 'url' })
    ).toEqual(url as never);
    expect(
      getDevPublicEndpointParamIntrinsic({ resourceName: 'api', resourceType: 'web-service', param: 'domain' })
    ).toEqual(host as never);
    expect(
      getDevPublicEndpointParamIntrinsic({ resourceName: 'api', resourceType: 'web-service', param: 'loadBalancerArn' })
    ).toBeUndefined();
    expect(
      getDevPublicEndpointParamIntrinsic({ resourceName: 'api', resourceType: 'private-service', param: 'url' })
    ).toBeUndefined();
  });

  test('local workloads get the public URL and host of a public resource', () => {
    expect(
      getPublicAddressParamValues({ resourceType: 'web-service', url: 'https://abc.lambda-url.eu-west-1.on.aws' })
    ).toEqual({
      url: 'https://abc.lambda-url.eu-west-1.on.aws',
      domain: 'abc.lambda-url.eu-west-1.on.aws'
    });
    expect(getPublicAddressParamValues({ resourceType: 'nextjs-web', url: 'https://x.on.aws' })).toEqual({
      url: 'https://x.on.aws'
    });
    expect(getPublicAddressParamValues({ resourceType: 'hosting-bucket', url: 'https://x.on.aws' })).toEqual({
      cdnUrl: 'https://x.on.aws',
      cdnDomain: 'x.on.aws'
    });
  });

  test('a dev stack without endpoints adds nothing to its fingerprint', () => {
    expect(getDevPublicEndpointsFingerprintInput([])).toBeUndefined();
    expect(getDevPublicEndpointsFingerprintInput(['web', 'api'])).toEqual({
      contractVersion: TUNNEL_CONTRACT_VERSION,
      names: ['api', 'web']
    });
  });
});
