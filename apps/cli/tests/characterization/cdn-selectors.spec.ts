import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { CdnCacheKey, CdnCachingOptions, CdnForwardingOptions } from '@stacktape/config/cdn';
import type { NextjsWebProps } from '@stacktape/config/nextjs-web';
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import configSchema from '@stacktape/config/config-schema.json';
import { Bucket, CdnBucketRoute, HttpApiGateway, NextjsWeb, defineConfig } from '@stacktape/config-authoring';
import { validateConfigStructure } from '../../src/domain/config-manager/utils/validation';
import { validateConfigWithZod } from '../../src/domain/config-manager/utils/zod-validator';
import { synthesizeFixture } from './synthesis-fixture';
import { defined } from '../defined';
import { at, listAt, recordAt, textAt } from '../../scripts/support/json-path';

/**
 * CDN cookie, header and query-string selectors are exclusive choices. Each sets exactly one option; boolean options
 * must be `true`. Stacktape 3 accepted `{ all: false }` and applied `all` anyway, so v4 rejects false values, empty
 * selectors and several options with an error that lists the valid choices. Valid one-option selectors synthesize the
 * same cache and origin-request policies as before.
 */

type Kind = 'cacheKeyParameters' | 'forwardingOptions';
type Property = 'cookies' | 'headers' | 'queryString';

// Every valid option of the six selectors, with the CloudFormation behaviour and list it must produce.
const validChoices: { kind: Kind; property: Property; selector: Record<string, unknown> }[] = [
  { kind: 'cacheKeyParameters', property: 'cookies', selector: { none: true } },
  { kind: 'cacheKeyParameters', property: 'cookies', selector: { all: true } },
  { kind: 'cacheKeyParameters', property: 'cookies', selector: { whitelist: ['session'] } },
  { kind: 'cacheKeyParameters', property: 'cookies', selector: { allExcept: ['tracking'] } },
  { kind: 'cacheKeyParameters', property: 'headers', selector: { none: true } },
  { kind: 'cacheKeyParameters', property: 'headers', selector: { whitelist: ['accept-language'] } },
  { kind: 'cacheKeyParameters', property: 'queryString', selector: { none: true } },
  { kind: 'cacheKeyParameters', property: 'queryString', selector: { all: true } },
  { kind: 'cacheKeyParameters', property: 'queryString', selector: { whitelist: ['lang'] } },
  { kind: 'forwardingOptions', property: 'cookies', selector: { none: true } },
  { kind: 'forwardingOptions', property: 'cookies', selector: { all: true } },
  { kind: 'forwardingOptions', property: 'cookies', selector: { whitelist: ['session'] } },
  { kind: 'forwardingOptions', property: 'headers', selector: { none: true } },
  { kind: 'forwardingOptions', property: 'headers', selector: { allViewer: true } },
  { kind: 'forwardingOptions', property: 'headers', selector: { whitelist: ['authorization'] } },
  {
    kind: 'forwardingOptions',
    property: 'headers',
    selector: { allViewerAndWhitelistCloudFront: ['CloudFront-Viewer-Country'] }
  },
  { kind: 'forwardingOptions', property: 'headers', selector: { allExcept: ['host'] } },
  { kind: 'forwardingOptions', property: 'queryString', selector: { none: true } },
  { kind: 'forwardingOptions', property: 'queryString', selector: { all: true } },
  { kind: 'forwardingOptions', property: 'queryString', selector: { whitelist: ['page'] } }
];

const invalidSelectors: { selector: Record<string, unknown>; problem: string }[] = [
  { selector: { all: false }, problem: 'all' },
  { selector: { none: false }, problem: '`none: false`' },
  { selector: {}, problem: 'sets no option' },
  { selector: { none: true, all: true }, problem: 'sets 2 options' },
  { selector: { all: true, whitelist: ['session'] }, problem: 'sets 2 options' },
  { selector: { allViewer: true }, problem: 'unknown option `allViewer`' }
];

const cdnWith = (kind: Kind, property: Property, selector: Record<string, unknown>) =>
  kind === 'cacheKeyParameters'
    ? { enabled: true, cachingOptions: { cacheKeyParameters: { [property]: selector } } }
    : { enabled: true, forwardingOptions: { [property]: selector } };

const rawConfig = (cdn: unknown) => ({
  resources: { api: { type: 'http-api-gateway', properties: { cdn } } }
});

const policyFieldNames = {
  cacheKeyParameters: {
    cookies: ['CookiesConfig', 'CookieBehavior', 'Cookies'],
    headers: ['HeadersConfig', 'HeaderBehavior', 'Headers'],
    queryString: ['QueryStringsConfig', 'QueryStringBehavior', 'QueryStrings']
  },
  forwardingOptions: {
    cookies: ['CookiesConfig', 'CookieBehavior', 'Cookies'],
    headers: ['HeadersConfig', 'HeaderBehavior', 'Headers'],
    queryString: ['QueryStringsConfig', 'QueryStringBehavior', 'QueryStrings']
  }
} as const;

const authoringParams = {
  projectName: 'characterization',
  stage: 'baseline',
  region: 'eu-west-1',
  cliArgs: {},
  command: 'synth',
  awsProfile: '',
  user: { id: 'test-user', name: 'Test User', email: 'test@example.com' }
};

const synthesizeRewrites = (choices: typeof validChoices) =>
  synthesizeFixture({
    compiledConfig: defineConfig(() => {
      const api = new HttpApiGateway({
        cdn: {
          enabled: true,
          routeRewrites: choices.map(({ kind, property, selector }, index) => ({
            path: `/choice-${index}/*`,
            ...(kind === 'cacheKeyParameters'
              ? {
                  // A TTL that differs from the default gives every rewrite its own cache policy.
                  cachingOptions: { defaultTTL: 60, cacheKeyParameters: { [property]: selector } as CdnCacheKey }
                }
              : { forwardingOptions: { [property]: selector } as CdnForwardingOptions })
          }))
        }
      });
      return { resources: { api } };
    })(authoringParams),
    workingDir: join(import.meta.dir, 'fixtures', 'dense-application')
  });

const behaviorForPath = (template: CloudFormationTemplate, path: string) => {
  const distribution = Object.values(template.Resources).find(
    (resource) => (resource as { Type: string }).Type === 'AWS::CloudFront::Distribution'
  ) as {
    Properties: {
      DistributionConfig: {
        CacheBehaviors: {
          PathPattern: string;
          CachePolicyId: { Ref: string };
          OriginRequestPolicyId: { Ref: string };
        }[];
      };
    };
  };
  return defined(
    distribution.Properties.DistributionConfig.CacheBehaviors.find(
      (cacheBehavior) => cacheBehavior.PathPattern === path
    ),
    `the cache behavior of ${path}`
  );
};

const cachePolicyForPath = (template: CloudFormationTemplate, path: string) =>
  recordAt(template.Resources[behaviorForPath(template, path).CachePolicyId.Ref], 'Properties', 'CachePolicyConfig');

const policyForPath = (template: CloudFormationTemplate, path: string, kind: Kind) => {
  const behavior = behaviorForPath(template, path);
  const policyId = kind === 'cacheKeyParameters' ? behavior.CachePolicyId : behavior.OriginRequestPolicyId;
  const policy = template.Resources[policyId.Ref] as {
    Properties: {
      CachePolicyConfig: { ParametersInCacheKeyAndForwardedToOrigin: Record<string, unknown> };
      OriginRequestPolicyConfig: Record<string, unknown>;
    };
  };
  return kind === 'cacheKeyParameters'
    ? policy.Properties.CachePolicyConfig.ParametersInCacheKeyAndForwardedToOrigin
    : policy.Properties.OriginRequestPolicyConfig;
};

describe('CDN selectors are exclusive choices', () => {
  test('the published types accept one option and reject false values and several options', () => {
    const accepted: CdnCacheKey = { cookies: { all: true }, headers: { whitelist: ['accept'] } };
    const forwarded: CdnForwardingOptions = { headers: { allViewer: true }, queryString: { none: true } };
    // @ts-expect-error A boolean option must be `true`.
    const falseValue: CdnCacheKey = { cookies: { all: false } };
    // @ts-expect-error Only one option can be set.
    const twoOptions: CdnForwardingOptions = { cookies: { none: true, all: true } };
    // @ts-expect-error An empty selector chooses nothing.
    const empty: CdnCacheKey = { queryString: {} };
    expect([accepted, forwarded, falseValue, twoOptions, empty]).toHaveLength(5);
  });

  test('the JSON schema allows exactly one option per selector, with boolean options fixed to true', () => {
    const { definitions } = configSchema;
    for (const name of [
      'CacheKeyCookies',
      'CacheKeyHeaders',
      'CacheKeyQueryString',
      'ForwardCookies',
      'ForwardHeaders',
      'ForwardQueryString'
    ]) {
      for (const choice of listAt(definitions, name, 'anyOf')) {
        const arm = at(definitions, textAt(choice, '$ref').replace('#/definitions/', ''));
        const options = Object.values(recordAt(arm, 'properties'));
        expect(options).toHaveLength(1);
        expect(at(arm, 'required')).toEqual(Object.keys(recordAt(arm, 'properties')));
        expect(at(arm, 'additionalProperties')).toBe(false);
        const [option] = options;
        expect(at(option, 'type') === 'array' || at(option, 'const') === true).toBe(true);
      }
    }
  });

  test.each(validChoices)('the validator accepts $kind.$property $selector', ({ kind, property, selector }) => {
    expect(validateConfigWithZod({ config: rawConfig(cdnWith(kind, property, selector)), configPath: 'a.ts' })).toEqual(
      { valid: true }
    );
  });

  for (const kind of ['cacheKeyParameters', 'forwardingOptions'] as const) {
    for (const property of ['cookies', 'headers', 'queryString'] as const) {
      // `allViewer` is a valid option for forwarded headers only.
      const cases = invalidSelectors.filter(
        ({ selector }) => !(selector.allViewer && kind === 'forwardingOptions' && property === 'headers')
      );
      test.each(cases)(`${kind}.${property} rejects $selector`, async ({ selector, problem }) => {
        expect(
          validateConfigWithZod({ config: rawConfig(cdnWith(kind, property, selector)), configPath: 'a.ts' }).valid
        ).toBe(false);
        const error = await synthesizeFixture({
          compiledConfig: { config: rawConfig(cdnWith(kind, property, selector)) } as unknown as Parameters<
            typeof synthesizeFixture
          >[0]['compiledConfig'],
          workingDir: join(import.meta.dir, 'fixtures', 'dense-application')
        }).catch((caught: Error) => caught);
        expect(error).toBeInstanceOf(Error);
        const message = (error as Error).message;
        const path =
          kind === 'cacheKeyParameters'
            ? `properties.cdn.cachingOptions.cacheKeyParameters.${property}`
            : `properties.cdn.forwardingOptions.${property}`;
        expect(message).toContain(`Resource \`api\`: \`${path}\``);
        // Headers have no `all` option, so `all: false` is reported as an unknown option there.
        expect(message).toContain(
          problem === 'all' ? (property === 'headers' ? 'unknown option `all`' : '`all: false`') : problem
        );
        expect(message).toContain('Set exactly one of:');
      });
    }
  }

  test('the same key names outside a CDN are not selectors', async () => {
    await validateConfigStructure({
      configPath: 'stacktape.yml',
      config: {
        resources: {
          workflow: {
            type: 'state-machine',
            properties: {
              definition: {
                StartAt: 'Respond',
                States: {
                  Respond: {
                    Type: 'Pass',
                    Result: { forwardingOptions: { headers: { 'x-custom': 'value' } } },
                    End: true
                  }
                }
              }
            }
          }
        }
      } as never
    });
  });

  test('every valid option synthesizes the matching CloudFront policy', async () => {
    const template = await synthesizeRewrites(validChoices);
    validChoices.forEach(({ kind, property, selector }, index) => {
      const [configName, behaviourName, listName] = policyFieldNames[kind][property];
      const [behaviour, value] = Object.entries(selector)[0];
      expect(policyForPath(template, `/choice-${index}/*`, kind)[configName]).toEqual(
        Array.isArray(value) ? { [behaviourName]: behaviour, [listName]: value } : { [behaviourName]: behaviour }
      );
    });
  });
});

const synthesizeNextjsWeb = (cdn?: NextjsWebProps['cdn']) =>
  synthesizeFixture({
    compiledConfig: defineConfig(() => ({ resources: { web: new NextjsWeb({ appDirectory: './web', cdn }) } }))(
      authoringParams
    ),
    workingDir: join(import.meta.dir, '../synthesis-families/fixtures')
  });

test("only the image route of a Next.js web has the browser's image formats in its cache key", async () => {
  const template: CloudFormationTemplate = await synthesizeNextjsWeb();
  const headersInCacheKey = (path: string) =>
    at(policyForPath(template, path, 'cacheKeyParameters'), 'HeadersConfig', 'Headers');

  expect(headersInCacheKey('_next/image*')).toEqual(['accept']);
  expect(headersInCacheKey('api/*')).toEqual(['Authorization']);
  expect(headersInCacheKey('_next/data/*')).toEqual(['Authorization']);
});

describe('a cache time of 0 on the image route of a Next.js web', () => {
  test.each([
    ['all three', { defaultTTL: 0, minTTL: 0, maxTTL: 0 }],
    ['only maxTTL', { maxTTL: 0 }]
  ])('%s: nothing is cached, and the function still gets the image parameters', async (_, ttls) => {
    const template: CloudFormationTemplate = await synthesizeNextjsWeb({
      pathCachingOverrides: [{ path: '/_next/image*', cachingOptions: ttls }]
    });
    // AWS's `CachingDisabled` and `AllViewerExceptHostHeader`. The second one forwards the query string and `Accept`,
    // which otherwise reach the function as cache key parameters.
    expect(behaviorForPath(template, '_next/image*')).toMatchObject({
      CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
      OriginRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac'
    });
  });

  test.each([{ defaultTTL: 0 }, { defaultTTL: 0, maxTTL: 31536000 }, { minTTL: 0 }, { defaultTTL: 0, maxTTL: 60 }])(
    '%o keeps `Accept` in the cache key',
    async (cachingOptions) => {
      const template: CloudFormationTemplate = await synthesizeNextjsWeb({
        pathCachingOverrides: [{ path: '_next/image*', cachingOptions }]
      });
      const policy = cachePolicyForPath(template, '_next/image*');
      expect(policy).toMatchObject({ DefaultTTL: 0, MinTTL: 0 });
      expect(at(policy, 'ParametersInCacheKeyAndForwardedToOrigin', 'HeadersConfig', 'Headers')).toEqual(['accept']);
    }
  );

  test('a cache policy of the customer stays', async () => {
    const template: CloudFormationTemplate = await synthesizeNextjsWeb({
      pathCachingOverrides: [{ path: '_next/image*', cachingOptions: { maxTTL: 0, cachePolicyId: 'my-policy' } }]
    });
    expect(behaviorForPath(template, '_next/image*')).toMatchObject({
      CachePolicyId: 'my-policy',
      OriginRequestPolicyId: { Ref: 'AWS::NoValue' }
    });
  });
});

/**
 * Customers have these policies deployed. A route that moves to another cache policy can stop keying on `Authorization`
 * and serve one visitor's response to another, so every expectation here is what Stacktape 4.3.0 synthesizes.
 */
describe('a cache time of 0 on any other route selects the same policies as in 4.3.0', () => {
  const synthesizeApi = (
    routes: {
      path: string;
      toBucket?: boolean;
      cachingOptions?: CdnCachingOptions;
      forwarding?: CdnForwardingOptions;
    }[]
  ): Promise<CloudFormationTemplate> =>
    synthesizeFixture({
      compiledConfig: defineConfig(() => {
        const files = new Bucket({});
        return {
          resources: {
            files,
            api: new HttpApiGateway({
              cdn: {
                enabled: true,
                routeRewrites: routes.map(({ path, toBucket, cachingOptions, forwarding }) => ({
                  path,
                  cachingOptions,
                  forwardingOptions: forwarding,
                  ...(toBucket ? { routeTo: new CdnBucketRoute({ bucketName: files }) } : {})
                }))
              }
            })
          }
        };
      })(authoringParams),
      workingDir: join(import.meta.dir, 'fixtures', 'dense-application')
    });

  const dynamicDefaults = {
    CachePolicyId: { Ref: 'StpCdnDefDynamicCachePolicy' },
    OriginRequestPolicyId: { Ref: 'StpCdnDefDynamicOriginRequestPolicy' }
  };
  const staticDefaults = {
    CachePolicyId: { Ref: 'StpCdnDefStaticCachePolicy' },
    OriginRequestPolicyId: { Ref: 'StpCdnDefStaticOriginRequestPolicy' }
  };

  test('a 0 alone keeps the shared default policies', async () => {
    const zeros: CdnCachingOptions[] = [
      { maxTTL: 0 },
      { defaultTTL: 0 },
      { minTTL: 0 },
      { minTTL: 0, defaultTTL: 0, maxTTL: 0 }
    ];
    const template = await synthesizeApi(
      zeros.flatMap((cachingOptions, index) => [
        { path: `/api-${index}/*`, cachingOptions },
        { path: `/files-${index}/*`, toBucket: true, cachingOptions }
      ])
    );
    for (const index of zeros.keys()) {
      expect(behaviorForPath(template, `/api-${index}/*`)).toMatchObject(dynamicDefaults);
      expect(behaviorForPath(template, `/files-${index}/*`)).toMatchObject(staticDefaults);
    }
    expect(template.Resources.StpCdnDefDynamicCachePolicy).toMatchObject({
      Properties: {
        CachePolicyConfig: {
          DefaultTTL: 0,
          MinTTL: 0,
          MaxTTL: 31536000,
          ParametersInCacheKeyAndForwardedToOrigin: {
            HeadersConfig: { HeaderBehavior: 'whitelist', Headers: ['Authorization'] },
            QueryStringsConfig: { QueryStringBehavior: 'all' }
          }
        }
      }
    });
    expect(template.Resources.StpCdnDefStaticCachePolicy).toMatchObject({
      Properties: { CachePolicyConfig: { DefaultTTL: 15768000, MinTTL: 0, MaxTTL: 31536000 } }
    });
  });

  test.each([
    ['bucket first', true],
    ['API first', false]
  ])('an API and a bucket with the same options, %s: the API keeps `Authorization` in its key', async (_, first) => {
    const cachingOptions: CdnCachingOptions = {
      defaultTTL: 0,
      cacheKeyParameters: { queryString: { none: true } }
    };
    const files = { path: '/files/*', toBucket: true, cachingOptions };
    const api = { path: '/api/*', cachingOptions };
    const template = await synthesizeApi(first ? [files, api] : [api, files]);

    expect(behaviorForPath(template, '/files/*')).toMatchObject(staticDefaults);
    expect(behaviorForPath(template, '/api/*').OriginRequestPolicyId).toEqual(dynamicDefaults.OriginRequestPolicyId);
    expect(cachePolicyForPath(template, '/api/*')).toMatchObject({
      DefaultTTL: 0,
      MinTTL: 0,
      MaxTTL: 31536000,
      ParametersInCacheKeyAndForwardedToOrigin: {
        HeadersConfig: { HeaderBehavior: 'whitelist', Headers: ['Authorization'] },
        QueryStringsConfig: { QueryStringBehavior: 'none' }
      }
    });
  });

  test('an API with `maxTTL: 0` that forwards nothing itself still gets its cache key parameters', async () => {
    const template = await synthesizeApi([
      {
        path: '/api/*',
        cachingOptions: { maxTTL: 0, cacheKeyParameters: { headers: { whitelist: ['Authorization'] } } },
        forwarding: { headers: { none: true }, queryString: { none: true } }
      }
    ]);
    expect(behaviorForPath(template, '/api/*').CachePolicyId).toEqual(dynamicDefaults.CachePolicyId);
    expect(policyForPath(template, '/api/*', 'forwardingOptions')).toMatchObject({
      HeadersConfig: { HeaderBehavior: 'none' },
      QueryStringsConfig: { QueryStringBehavior: 'none' }
    });
  });

  test('the server routes of a Next.js web', async () => {
    const template: CloudFormationTemplate = await synthesizeNextjsWeb({
      pathCachingOverrides: [
        { path: 'api/*', cachingOptions: { maxTTL: 0 } },
        { path: 'reports/*', cachingOptions: { defaultTTL: 0, maxTTL: 0 } }
      ]
    });
    for (const path of ['api/*', 'reports/*']) {
      expect(behaviorForPath(template, path)).toMatchObject({
        CachePolicyId: dynamicDefaults.CachePolicyId,
        OriginRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac'
      });
    }
  });
});
