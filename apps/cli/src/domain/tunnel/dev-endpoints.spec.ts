import { describe, expect, test } from 'bun:test';
import type { GetAttIntrinsic, JoinIntrinsic, SelectIntrinsic } from '@stacktape/cloudformation/intrinsics';
import {
  buildDevPublicEndpoints,
  getDevPublicEndpointParamIntrinsic,
  getDevPublicEndpointsFingerprintInput,
  getPublicAddressParamValues,
  isPublicAddressParam,
  isPublicEndpointResourceType,
  parseDevRelayDistributionComment,
  readDevPublicEndpoints
} from './dev-endpoints';
import { RELAY_TUNNEL_CONTRACT_VERSION } from './gateway-template';
import { TUNNEL_CONTRACT_VERSION } from './template';
import { valueAt } from '../../../tests/value-at';

const serverless = (...names: string[]) => new Map(names.map((name) => [name, { transport: 'serverless' as const }]));
const origin = {
  networkName: 'stp-dev-network-eu-west-1',
  vpcOriginId: 'vo_abc',
  originDomain: 'ip-10-0-0-1.eu-west-1.compute.internal',
  offlinePageDomain: 'off.lambda-url.eu-west-1.on.aws'
};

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
    const { resources, outputs } = buildDevPublicEndpoints({
      stackName: 'shop-dev',
      endpoints: serverless('web', 'api')
    });
    const ids = Object.keys(resources).sort();
    expect(ids.filter((id) => id.startsWith('apiPublicEndpoint'))).toHaveLength(8);
    expect(ids.filter((id) => id.startsWith('webPublicEndpoint'))).toHaveLength(8);
    expect(resources).toHaveProperty('apiPublicEndpointFunction.Properties.FunctionName', 'shop-dev-api-public');
    expect(resources).toHaveProperty('apiPublicEndpointQueue.Properties.QueueName', 'shop-dev-api-public');
    expect(resources).toHaveProperty('apiPublicEndpointUrl.Properties.InvokeMode', 'RESPONSE_STREAM');
    expect(Object.keys(outputs).sort()).toEqual(
      ['Url', 'QueueUrl', 'TableName', 'FunctionName']
        .flatMap((suffix) => [`apiPublicEndpoint${suffix}`, `webPublicEndpoint${suffix}`])
        .sort()
    );
  });

  test('a resource whose name another one starts with gets its own ids', () => {
    const { resources } = buildDevPublicEndpoints({ stackName: 's', endpoints: serverless('api', 'apiUrl') });
    expect(Object.keys(resources)).toHaveLength(16);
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
      transport: 'serverless',
      resourceName: 'api',
      url: 'https://abc.lambda-url.eu-west-1.on.aws',
      queueUrl: 'https://sqs.eu-west-1.amazonaws.com/1/q',
      tableName: 'table',
      functionName: 'shop-dev-api-public'
    });
  });

  test('the dev stack references the URL and the host of the endpoint, without the trailing slash', () => {
    const host: SelectIntrinsic = {
      'Fn::Select': [2, { 'Fn::Split': ['/', { 'Fn::GetAtt': ['apiPublicEndpointUrl', 'FunctionUrl'] }] }]
    };
    const url: JoinIntrinsic = { 'Fn::Join': ['', ['https://', host]] };
    expect(
      getDevPublicEndpointParamIntrinsic({
        resourceName: 'api',
        resourceType: 'web-service',
        param: 'url',
        transport: 'serverless'
      })
    ).toEqual(url);
    expect(
      getDevPublicEndpointParamIntrinsic({
        resourceName: 'api',
        resourceType: 'web-service',
        param: 'domain',
        transport: 'serverless'
      })
    ).toEqual(host);
    expect(
      getDevPublicEndpointParamIntrinsic({
        resourceName: 'api',
        resourceType: 'web-service',
        param: 'loadBalancerArn',
        transport: 'serverless'
      })
    ).toBeUndefined();
    expect(
      getDevPublicEndpointParamIntrinsic({
        resourceName: 'api',
        resourceType: 'private-service',
        param: 'url',
        transport: 'serverless'
      })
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
    expect(getDevPublicEndpointsFingerprintInput(new Map())).toBeUndefined();
    // Exactly what stacks recorded before WebSocket endpoints existed, so they are not updated.
    expect(getDevPublicEndpointsFingerprintInput(serverless('web', 'api'))).toEqual({
      contractVersion: TUNNEL_CONTRACT_VERSION,
      names: ['api', 'web']
    });
    // The default sort's order, as #611 recorded it: `apiWeb` before `apiadmin` (localeCompare orders them the other way).
    expect(getDevPublicEndpointsFingerprintInput(serverless('apiadmin', 'apiWeb'))).toEqual({
      contractVersion: TUNNEL_CONTRACT_VERSION,
      names: ['apiWeb', 'apiadmin']
    });
  });

  // Its own logical id, so changing the transport replaces the function URL with a distribution and back, and the
  // address with it; nothing else of the stack changes.
  test('a WebSocket endpoint is a CloudFront distribution in front of the dev box', () => {
    const { resources, outputs } = buildDevPublicEndpoints({
      stackName: 'shop-dev',
      endpoints: new Map([
        ['web', { transport: 'relay', origin }],
        ['api', { transport: 'serverless' }]
      ])
    });
    expect(Object.keys(resources).filter((id) => id.startsWith('webPublicEndpoint'))).toEqual([
      'webPublicEndpointDistribution'
    ]);
    const distribution = resources.webPublicEndpointDistribution;
    expect(distribution.Type).toBe('AWS::CloudFront::Distribution');
    expect(valueAt(distribution, 'Properties.DistributionConfig.Origins.0')).toMatchObject({
      Id: 'gateway',
      DomainName: origin.originDomain,
      VpcOriginConfig: { VpcOriginId: origin.vpcOriginId }
    });
    expect(distribution).toHaveProperty('Properties.DistributionConfig.Origins.1.DomainName', origin.offlinePageDomain);
    // `dev network delete` names the stage and resource that keep the network's VPC origin in use.
    const comment = valueAt(distribution, 'Properties.DistributionConfig.Comment');
    expect(parseDevRelayDistributionComment(String(comment))).toEqual({ resourceName: 'web', stackName: 'shop-dev' });
    expect(parseDevRelayDistributionComment('Stacktape tunnel shop-ws')).toBeUndefined();
    expect(
      Object.keys(outputs)
        .filter((key) => key.startsWith('webPublicEndpoint'))
        .sort()
    ).toEqual(
      ['DistributionId', 'NetworkName', 'OfflinePageDomain', 'OriginDomain', 'Url', 'VpcOriginId'].map(
        (suffix) => `webPublicEndpoint${suffix}`
      )
    );
    expect(Object.keys(resources).filter((id) => id.startsWith('apiPublicEndpoint'))).toHaveLength(8);
  });

  test('a WebSocket endpoint is read back with its origin; one without it is not an endpoint', () => {
    const outputs = {
      webPublicEndpointUrl: 'https://d1.cloudfront.net',
      webPublicEndpointDistributionId: 'E1',
      webPublicEndpointNetworkName: origin.networkName,
      webPublicEndpointVpcOriginId: origin.vpcOriginId,
      webPublicEndpointOriginDomain: origin.originDomain,
      webPublicEndpointOfflinePageDomain: origin.offlinePageDomain,
      docsPublicEndpointUrl: 'https://d2.cloudfront.net',
      docsPublicEndpointDistributionId: 'E2'
    };
    const endpoints = readDevPublicEndpoints(outputs);
    expect([...endpoints.keys()]).toEqual(['web']);
    expect(endpoints.get('web')).toEqual({
      transport: 'relay',
      resourceName: 'web',
      url: 'https://d1.cloudfront.net',
      distributionId: 'E1',
      origin
    });
  });

  test('the dev stack references the address and the host of a WebSocket endpoint', () => {
    const host: GetAttIntrinsic = { 'Fn::GetAtt': ['webPublicEndpointDistribution', 'DomainName'] };
    expect(
      getDevPublicEndpointParamIntrinsic({
        resourceName: 'web',
        resourceType: 'web-service',
        param: 'url',
        transport: 'relay'
      })
    ).toEqual({ 'Fn::Join': ['', ['https://', host]] });
    expect(
      getDevPublicEndpointParamIntrinsic({
        resourceName: 'web',
        resourceType: 'web-service',
        param: 'domain',
        transport: 'relay'
      })
    ).toEqual(host);
  });

  test('WebSocket endpoints add their origin to the fingerprint', () => {
    expect(
      getDevPublicEndpointsFingerprintInput(
        new Map([
          ['web', { transport: 'relay', origin }],
          ['api', { transport: 'serverless' }]
        ])
      )
    ).toEqual({
      contractVersion: TUNNEL_CONTRACT_VERSION,
      names: ['api'],
      relay: { contractVersion: RELAY_TUNNEL_CONTRACT_VERSION, endpoints: [{ name: 'web', ...origin }] }
    });
  });
});
