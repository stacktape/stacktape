/**
 * `*.stacktape-app.com` addresses through the real synthesis path: friendly automatic names that the Console registers
 * for a new stack (version 3), and names chosen in `customDomains`. The Console is answered at the CLI's API client,
 * which records what a deploy sends; the Console's own rules run in `apps/console/api/scripts/stacktape-app-names-database.test.ts`.
 */
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { DefaultDomainsInfoParams, DefaultDomainsInfoResponse } from '@stacktape/console-api/api-key';
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { getDefaultDomainSuffixForStack } from '@stacktape/naming/domain-names';
import { synthesizeFixture } from '../characterization/synthesis-fixture';
import { compareCodeUnits } from '@utils/misc';
import { at, optionalAt } from '../../scripts/support/json-path';

const fixturesDir = join(import.meta.dir, 'fixtures');
const identity = {
  projectName: 'myshop',
  stage: 'production',
  accountId: '123456789999',
  region: 'eu-west-1'
} as const;
const stackName = 'myshop-production';
const hashedSuffix = getDefaultDomainSuffixForStack({ ...identity, stackName, version: 2 })!;

type Resource = { Type: string; Properties?: Record<string, unknown> };

const webService = (properties: Record<string, unknown> = {}) => ({
  type: 'web-service',
  properties: {
    packaging: { type: 'js-bundle', properties: { entryfilePath: './src/web.ts' } },
    resources: { cpu: 0.25, memory: 512 },
    port: 3000,
    loadBalancing: { type: 'application-load-balancer' },
    ...properties
  }
});
const httpApi = (properties: Record<string, unknown> = {}) => ({ type: 'http-api-gateway', properties });
const bucket = (cdn: Record<string, unknown> = {}) => ({
  type: 'bucket',
  properties: { cdn: { enabled: true, ...cdn } }
});

/**
 * A Console that registers each prefix as its own name, except `taken`, which gets a tail, and `unregistered`. An
 * `older` Console predates the registry: it answers without `domains`.
 */
const consoleFake = ({
  version = 3,
  taken = [],
  unregistered = [],
  older = false
}: { version?: number; taken?: string[]; unregistered?: string[]; older?: boolean } = {}) => {
  const requests: DefaultDomainsInfoParams[] = [];
  const answer = (input: DefaultDomainsInfoParams): DefaultDomainsInfoResponse => {
    requests.push(input);
    return {
      suffix: getDefaultDomainSuffixForStack({ ...identity, stackName, version })!,
      certDomainSuffix: '.stacktape-app.com',
      version,
      ...(!older && {
        domains: Object.fromEntries(
          (version === 3 ? (input.defaultDomainPrefixes ?? []) : [])
            .filter((prefix) => !unregistered.includes(prefix))
            .map((prefix) => [prefix, `${prefix}${taken.includes(prefix) ? '-x7k2' : ''}.stacktape-app.com`])
        )
      })
    };
  };
  return { requests, answer };
};

const synthesize = (
  resources: Record<string, unknown>,
  options: { console?: ReturnType<typeof consoleFake>; deployedTemplate?: CloudFormationTemplate } = {}
) =>
  synthesizeFixture({
    compiledConfig: { config: { resources } } as never,
    workingDir: fixturesDir,
    identity,
    deployedTemplate: options.deployedTemplate,
    defaultDomainsFromConsole: (options.console ?? consoleFake()).answer
  });

const resourcesOfType = (template: CloudFormationTemplate, type: string) =>
  Object.entries(template.Resources as Record<string, Resource>).filter(([, resource]) => resource.Type === type);

/** The domain each default-domain custom resource writes, by logical ID. */
const consoleDnsRecords = (template: CloudFormationTemplate) =>
  Object.fromEntries(
    Object.entries(template.Resources as Record<string, Resource>)
      .filter(([, resource]) => resource.Properties?.defaultDomain)
      .map(([logicalId, resource]) => [
        logicalId,
        {
          domainName: at(resource, 'Properties', 'defaultDomain', 'domainName'),
          version: at(resource, 'Properties', 'defaultDomain', 'version')
        }
      ])
  );
const httpApiDomainNames = (template: CloudFormationTemplate) =>
  resourcesOfType(template, 'AWS::ApiGatewayV2::DomainName').map(([, resource]) => resource.Properties?.DomainName);
const cloudFrontAliases = (template: CloudFormationTemplate) =>
  resourcesOfType(template, 'AWS::CloudFront::Distribution').flatMap(
    ([, resource]) => optionalAt(resource, 'Properties', 'DistributionConfig', 'Aliases') ?? []
  );
/** Resources of the own-domain pipeline: a Route 53 record or an ACM certificate in the user's account. */
const ownDomainResources = (template: CloudFormationTemplate) =>
  Object.values(template.Resources as Record<string, Resource>)
    .map(({ Type }) => Type)
    .filter((type) => type === 'AWS::Route53::RecordSet' || type === 'AWS::CertificateManager::Certificate');

const resources = {
  shop: webService({ cdn: { enabled: true } }),
  api: httpApi(),
  assets: bucket()
};

describe('stacktape-app.com addresses', () => {
  test('a new stack asks the Console for friendly names and serves every address on them', async () => {
    const fakeConsole = consoleFake({
      taken: ['api-myshop-production'],
      unregistered: ['assets-cdn-myshop-production']
    });
    const template = await synthesize(resources, { console: fakeConsole });
    expect(fakeConsole.requests).toEqual([
      {
        stackName,
        region: identity.region,
        awsAccountId: identity.accountId,
        deployedVersion: null,
        defaultDomainPrefixes: [
          'shop-myshop-production',
          'shop-cdn-myshop-production',
          'api-myshop-production',
          'assets-cdn-myshop-production'
        ],
        chosenLabels: []
      }
    ]);
    expect(consoleDnsRecords(template)).toEqual({
      ShopDefaultDomainCustomResource: {
        domainName: 'shop-myshop-production.stacktape-app.com',
        version: 3
      },
      ApiDefaultDomainCustomResource: { domainName: 'api-myshop-production-x7k2.stacktape-app.com', version: 3 },
      ShopCdnDefaultDomainCustomResource: {
        domainName: 'shop-cdn-myshop-production.stacktape-app.com',
        version: 3
      },
      // A prefix the Console did not register falls back to the hashed name, which the Console accepts for the stack.
      AssetsCdnDefaultDomainCustomResource: {
        domainName: `assets-cdn-myshop-production${hashedSuffix}`,
        version: 3
      }
    });
    expect(httpApiDomainNames(template)).toEqual(['api-myshop-production-x7k2.stacktape-app.com']);
    expect(cloudFrontAliases(template).sort(compareCodeUnits)).toEqual(
      ['shop-cdn-myshop-production.stacktape-app.com', `assets-cdn-myshop-production${hashedSuffix}`].sort(
        compareCodeUnits
      )
    );
    const cert = Object.values(template.Resources as Record<string, Resource>).find(
      (resource) => resource.Properties?.defaultDomainCert
    );
    expect(cert?.Properties?.defaultDomainCert).toEqual({ certDomainSuffix: '.stacktape-app.com', version: 3 });
  });

  test('names chosen in customDomains replace the automatic ones without changing logical IDs', async () => {
    const automatic = await synthesize(resources);
    const fakeConsole = consoleFake();
    const chosen = await synthesize(
      {
        shop: webService({
          customDomains: [{ domainName: 'MyShop.stacktape-app.com' }],
          cdn: { enabled: true, customDomains: [{ domainName: 'shop-cdn.stacktape-app.com' }] }
        }),
        api: httpApi({ customDomains: [{ domainName: 'api-myshop.stacktape-app.com' }] }),
        assets: bucket({ customDomains: [{ domainName: 'assets-myshop.stacktape-app.com' }] })
      },
      { console: fakeConsole }
    );
    expect(
      fakeConsole.requests.map(({ defaultDomainPrefixes, chosenLabels }) => ({ defaultDomainPrefixes, chosenLabels }))
    ).toEqual([{ defaultDomainPrefixes: [], chosenLabels: ['myshop', 'shop-cdn', 'api-myshop', 'assets-myshop'] }]);
    expect(
      Object.values(consoleDnsRecords(chosen))
        .map(({ domainName }) => domainName)
        .sort(compareCodeUnits)
    ).toEqual(
      [
        'myshop.stacktape-app.com',
        'shop-cdn.stacktape-app.com',
        'api-myshop.stacktape-app.com',
        'assets-myshop.stacktape-app.com'
      ].sort()
    );
    expect(httpApiDomainNames(chosen)).toEqual(['api-myshop.stacktape-app.com']);
    expect(cloudFrontAliases(chosen).sort(compareCodeUnits)).toEqual([
      'assets-myshop.stacktape-app.com',
      'shop-cdn.stacktape-app.com'
    ]);
    // The resource's `url` is the chosen name; the CDN's origin is the load balancer's chosen name.
    expect(JSON.stringify(chosen)).toContain('https://myshop.stacktape-app.com');
    expect(ownDomainResources(chosen)).toEqual([]);
    // Switching between an automatic and a chosen name updates resources in place.
    expect(Object.keys(chosen.Resources).sort()).toEqual(Object.keys(automatic.Resources).sort());
  });

  test('a stack with hashed default domains keeps them, and a chosen name still works there', async () => {
    const deployedTemplate: CloudFormationTemplate = {
      Resources: {
        StpDefaultDomainCertCustomResource: {
          Type: 'AWS::CloudFormation::CustomResource',
          Properties: { defaultDomainCert: { certDomainSuffix: '.stacktape-app.com', version: 2 } }
        }
      }
    };
    const fakeConsole = consoleFake({ version: 2 });
    const template = await synthesize(
      { ...resources, api: httpApi({ customDomains: [{ domainName: 'api-myshop.stacktape-app.com' }] }) },
      { console: fakeConsole, deployedTemplate }
    );
    expect(fakeConsole.requests[0]?.deployedVersion).toBe(2);
    expect(consoleDnsRecords(template)).toMatchObject({
      ShopDefaultDomainCustomResource: {
        domainName: `shop-myshop-production${hashedSuffix}`,
        version: 2
      },
      ApiDefaultDomainCustomResource: { domainName: 'api-myshop.stacktape-app.com', version: 2 }
    });
  });

  const refusal = (resourcesWithName: Record<string, unknown>, consoleConnected = true) =>
    synthesizeFixture({
      compiledConfig: { config: { resources: resourcesWithName } } as never,
      workingDir: fixturesDir,
      identity,
      consoleConnected,
      defaultDomainsFromConsole: consoleConnected ? consoleFake().answer : undefined
    }).then(
      () => '',
      (error: { code?: string; message: string }) => `${error.code}: ${error.message}`
    );

  test.each([
    [
      'two parts before stacktape-app.com',
      { api: httpApi({ customDomains: [{ domainName: 'api.myshop.stacktape-app.com' }] }) },
      'CONFIG_STACKTAPE_APP_DOMAIN_INVALID: The name api.myshop.stacktape-app.com in resources.api.properties.customDomains has more than one part'
    ],
    [
      'a hashed-looking name',
      { api: httpApi({ customDomains: [{ domainName: 'api-deadbeef.stacktape-app.com' }] }) },
      'CONFIG_STACKTAPE_APP_DOMAIN_INVALID: The name api-deadbeef.stacktape-app.com in resources.api.properties.customDomains cannot end with a hyphen and 8 or 20 hex characters'
    ],
    [
      'two names in one list',
      {
        api: httpApi({
          customDomains: [{ domainName: 'one-shop.stacktape-app.com' }, { domainName: 'two-shop.stacktape-app.com' }]
        })
      },
      'CONFIG_STACKTAPE_APP_DOMAIN_MULTIPLE: resources.api.properties.customDomains has 2 stacktape-app.com names'
    ],
    [
      'a name next to own domains',
      {
        api: httpApi({ customDomains: [{ domainName: 'myshop.stacktape-app.com' }, { domainName: 'api.example.com' }] })
      },
      'CONFIG_STACKTAPE_APP_DOMAIN_WITH_OWN_DOMAINS: resources.api.properties.customDomains mixes a stacktape-app.com name with your own domains'
    ],
    [
      'a name with its own certificate',
      {
        api: httpApi({
          customDomains: [
            { domainName: 'myshop.stacktape-app.com', customCertificateArn: 'arn:aws:acm:eu-west-1:1:certificate/x' }
          ]
        })
      },
      'CONFIG_STACKTAPE_APP_DOMAIN_OPTIONS: resources.api.properties.customDomains sets `customCertificateArn`'
    ],
    [
      'one name on two resources',
      {
        api: httpApi({ customDomains: [{ domainName: 'myshop.stacktape-app.com' }] }),
        other: httpApi({ customDomains: [{ domainName: 'myshop.stacktape-app.com' }] })
      },
      'CONFIG_DOMAIN_ASSOCIATION_CONFLICT: myshop.stacktape-app.com is set in both'
    ],
    [
      'a WebSocket API',
      {
        ws: {
          type: 'websocket-api-gateway',
          properties: { customDomains: [{ domainName: 'ws-shop.stacktape-app.com' }] }
        }
      },
      'CONFIG_STACKTAPE_APP_DOMAIN_UNSUPPORTED: ws-shop.stacktape-app.com (resources.ws.properties.customDomains[0]): a websocket-api-gateway resource cannot use a stacktape-app.com name'
    ],
    [
      'a Convex domain',
      {
        backend: {
          type: 'convex',
          properties: {
            appDirectory: './convex',
            customDomains: {
              cloud: { domainName: 'convex-shop.stacktape-app.com' },
              site: { domainName: 'site.example.com' }
            }
          }
        }
      },
      'CONFIG_STACKTAPE_APP_DOMAIN_UNSUPPORTED: convex-shop.stacktape-app.com (resources.backend.properties.customDomains.cloud): a convex resource cannot use a stacktape-app.com name'
    ],
    [
      'a CDN that is not enabled',
      { assets: bucket({ enabled: false, customDomains: [{ domainName: 'assets-shop.stacktape-app.com' }] }) },
      'CONFIG_STACKTAPE_APP_DOMAIN_UNUSED: assets-shop.stacktape-app.com in resources.assets.properties.cdn.customDomains is not used: the CDN is not enabled.'
    ]
  ])('refuses %s', async (_case, resourcesWithName, message) => {
    expect(await refusal(resourcesWithName)).toStartWith(message);
  });

  test('a Console that predates the registry refuses chosen names before the deploy', async () => {
    const message = await synthesize(
      { api: httpApi({ customDomains: [{ domainName: 'api-myshop.stacktape-app.com' }] }) },
      { console: consoleFake({ version: 2, older: true }) }
    ).then(
      () => '',
      (error: { code?: string; message: string }) => `${error.code}: ${error.message}`
    );
    expect(message).toStartWith(
      'STACKTAPE_APP_NAME_UNSUPPORTED_BY_CONSOLE: The Stacktape Console does not register stacktape-app.com names from customDomains yet, so api-myshop.stacktape-app.com cannot be used.'
    );
  });

  test('a CDN route may point at a stacktape-app.com address of another stack', async () => {
    const template = await synthesize(
      {
        assets: bucket({
          routeRewrites: [
            {
              path: '/api/*',
              routeTo: { type: 'custom-origin', properties: { domainName: 'api-other-production.stacktape-app.com' } }
            }
          ]
        })
      },
      { console: consoleFake({}) }
    );
    expect(cloudFrontAliases(template)).toEqual(['assets-cdn-myshop-production.stacktape-app.com']);
  });

  test('a chosen name needs the Console', async () => {
    const message = await refusal(
      { api: httpApi({ customDomains: [{ domainName: 'api-myshop.stacktape-app.com' }] }) },
      false
    );
    expect(message).toStartWith('CONFIG_NEEDS_CONSOLE');
    expect(message).toContain('The stacktape-app.com names in customDomains (`api-myshop.stacktape-app.com`) need');
  });
});
