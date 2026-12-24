import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { CdnCacheKey, CdnForwardingOptions } from '@stacktape/config/cdn';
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

describe('a cache time of 0 is kept', () => {
  // CloudFront rejects a policy that turns caching off and still lists cache key parameters or compression.
  const cachingOff = {
    DefaultTTL: 0,
    MinTTL: 0,
    MaxTTL: 0,
    ParametersInCacheKeyAndForwardedToOrigin: {
      CookiesConfig: { CookieBehavior: 'none' },
      HeadersConfig: { HeaderBehavior: 'none' },
      QueryStringsConfig: { QueryStringBehavior: 'none' },
      EnableAcceptEncodingGzip: false,
      EnableAcceptEncodingBrotli: false
    }
  };

  test.each([
    ['all three', { defaultTTL: 0, minTTL: 0, maxTTL: 0 }],
    ['only maxTTL', { maxTTL: 0 }]
  ])('%s on the image route turn caching off, and the function still gets the image parameters', async (_, ttls) => {
    const template: CloudFormationTemplate = await synthesizeNextjsWeb({
      pathCachingOverrides: [{ path: '/_next/image*', cachingOptions: ttls }]
    });
    expect(cachePolicyForPath(template, '_next/image*')).toMatchObject(cachingOff);
    // AWS's `AllViewerExceptHostHeader`: the query string and `Accept` are no longer forwarded as cache key parameters.
    expect(behaviorForPath(template, '_next/image*').OriginRequestPolicyId).toBe(
      'b689b0a8-53d0-40ab-baf2-68738e2966ac' as never
    );
  });

  test.each([{ defaultTTL: 0 }, { defaultTTL: 0, maxTTL: 31536000 }, { minTTL: 0 }])(
    'the image route keeps `Accept` in its cache key with %o',
    async (cachingOptions) => {
      const template: CloudFormationTemplate = await synthesizeNextjsWeb({
        pathCachingOverrides: [{ path: '_next/image*', cachingOptions }]
      });
      const policy = cachePolicyForPath(template, '_next/image*');
      expect(policy).toMatchObject({ DefaultTTL: 0, MinTTL: 0 });
      expect(at(policy, 'ParametersInCacheKeyAndForwardedToOrigin', 'HeadersConfig', 'Headers')).toEqual(['accept']);
    }
  );

  test('on APIs, pages and buckets', async () => {
    const template: CloudFormationTemplate = await synthesizeFixture({
      compiledConfig: defineConfig(() => {
        const files = new Bucket({});
        const routeTo = new CdnBucketRoute({ bucketName: files });
        return {
          resources: {
            files,
            api: new HttpApiGateway({
              cdn: {
                enabled: true,
                routeRewrites: [
                  { path: '/api-max/*', cachingOptions: { maxTTL: 0 } },
                  { path: '/api-default/*', cachingOptions: { defaultTTL: 0 } },
                  { path: '/files-max/*', routeTo, cachingOptions: { maxTTL: 0 } },
                  { path: '/files-default/*', routeTo, cachingOptions: { defaultTTL: 0 } },
                  { path: '/files-short/*', routeTo, cachingOptions: { maxTTL: 60 } }
                ]
              }
            })
          }
        };
      })(authoringParams),
      workingDir: join(import.meta.dir, 'fixtures', 'dense-application')
    });
    expect(cachePolicyForPath(template, '/api-max/*')).toMatchObject(cachingOff);
    expect(cachePolicyForPath(template, '/files-max/*')).toMatchObject(cachingOff);
    expect(cachePolicyForPath(template, '/files-default/*')).toMatchObject({ DefaultTTL: 0, MaxTTL: 31536000 });
    // The default time follows a lower maximum; CloudFront rejects a policy with a default above it.
    expect(cachePolicyForPath(template, '/files-short/*')).toMatchObject({ DefaultTTL: 60, MaxTTL: 60 });
    // 0 is already the default of an API, so it needs no policy of its own.
    expect(behaviorForPath(template, '/api-default/*').CachePolicyId).toEqual({
      Ref: 'StpCdnDefDynamicCachePolicy'
    });
  });
});
