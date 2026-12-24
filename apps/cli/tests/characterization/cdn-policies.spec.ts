import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { CdnCachingOptions, CdnForwardingOptions, CdnRouteRewrite } from '@stacktape/config/cdn';
import { beforeAll, describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import {
  ApplicationLoadBalancer,
  AstroWeb,
  Bucket,
  CdnBucketRoute,
  CdnCustomDomainRoute,
  CdnHttpApiGatewayRoute,
  CdnLambdaFunctionRoute,
  HttpApiGateway,
  LambdaFunction,
  NextjsWeb,
  JsBundleLambdaPackaging,
  defineConfig
} from '@stacktape/config-authoring';
import { tuiManager } from '@application-services/tui-manager';
import { at, recordAt } from '../../scripts/support/json-path';
import { synthesizeFixture } from './synthesis-fixture';

/**
 * A cache policy decides who gets a cached response, and customers have theirs deployed. `cdn-policies-4.3.0.json` is
 * what Stacktape 4.3.0 synthesizes for `everyOption` and `steps`, written by this file with the 4.3.0 sources and
 * `STP_WRITE_CDN_POLICIES=1`. Do not regenerate it with newer code.
 */
setDefaultTimeout(60_000);

const authoringParams = {
  projectName: 'characterization',
  stage: 'baseline',
  region: 'eu-west-1',
  cliArgs: {},
  command: 'synth',
  awsProfile: '',
  user: { id: 'test-user', name: 'Test User', email: 'test@example.com' }
};

const synthesize = (resources: () => Record<string, unknown>): Promise<CloudFormationTemplate> =>
  synthesizeFixture({
    compiledConfig: defineConfig(() => ({ resources: resources() }) as never)(authoringParams),
    workingDir: join(import.meta.dir, '../synthesis-families/fixtures')
  });

type Behavior = { CachePolicyId: unknown; OriginRequestPolicyId: unknown; PathPattern?: string };

const behaviorsOf = (template: CloudFormationTemplate) =>
  Object.entries(template.Resources)
    .filter(([, { Type }]) => Type === 'AWS::CloudFront::Distribution')
    .flatMap(([distribution, resource]) => {
      const config = recordAt(resource, 'Properties', 'DistributionConfig');
      return [config.DefaultCacheBehavior as Behavior, ...((config.CacheBehaviors ?? []) as Behavior[])].map(
        ({ CachePolicyId, OriginRequestPolicyId, PathPattern }) => ({
          route: `${distribution} ${PathPattern ?? '(default)'}`,
          CachePolicyId,
          OriginRequestPolicyId
        })
      );
    });

const policiesAndBehaviorsOf = (template: CloudFormationTemplate) => ({
  policies: Object.fromEntries(
    Object.entries(template.Resources).filter(([, { Type }]) =>
      ['AWS::CloudFront::CachePolicy', 'AWS::CloudFront::OriginRequestPolicy'].includes(Type)
    )
  ),
  behaviors: behaviorsOf(template)
});

/** Without the image route of a Next.js web, which got `Accept` in its cache key after 4.3.0. */
const withoutImageRoute = ({ policies, behaviors }: ReturnType<typeof policiesAndBehaviorsOf>) => {
  const isImageRoute = ({ route }: { route: string }) => route.endsWith(' _next/image*');
  const imagePolicies = behaviors
    .filter(isImageRoute)
    .map(({ CachePolicyId }) => (CachePolicyId as { Ref: string }).Ref);
  return {
    policies: Object.fromEntries(Object.entries(policies).filter(([name]) => !imagePolicies.includes(name))),
    behaviors: behaviors.filter((behavior) => !isImageRoute(behavior))
  };
};

/** `routeTo` names a resource object here, which the configuration resolves to its name. */
type Route = Omit<CdnRouteRewrite, 'routeTo'> & { routeTo?: unknown };

const cachingChoices: CdnCachingOptions[] = [
  {},
  { cacheMethods: ['GET', 'HEAD'] },
  { disableCompression: true },
  { defaultTTL: 0 },
  { maxTTL: 0 },
  { defaultTTL: 60 },
  { maxTTL: 3600, disableCompression: true },
  { minTTL: 5 },
  { cachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad' },
  { cacheKeyParameters: { headers: { none: true } } },
  { cacheKeyParameters: { headers: { whitelist: [] } } },
  { cacheKeyParameters: { headers: { whitelist: ['authorization'] } } },
  // A list next to another option that needs its own policy has always been applied as it is.
  { defaultTTL: 60, cacheKeyParameters: { headers: { whitelist: ['accept-language'] } } },
  { cacheKeyParameters: { headers: { whitelist: ['accept-language'] }, cookies: { all: true } } },
  {
    cachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
    cacheKeyParameters: { headers: { whitelist: ['accept-language'] } }
  },
  { cacheKeyParameters: { cookies: { whitelist: ['session'] }, queryString: { whitelist: ['page'] } } }
];

const forwardingChoices: CdnForwardingOptions[] = [
  { allowedMethods: ['GET', 'HEAD'] },
  { cookies: { whitelist: ['session'] } },
  { headers: { none: true } },
  { headers: { whitelist: ['accept-language'] }, queryString: { whitelist: ['page'] } },
  { originRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac' }
];

const routesTo = (routeTo: () => unknown, prefix: string): Route[] => [
  ...cachingChoices.map((cachingOptions, index) => ({
    path: `/${prefix}-c${index}/*`,
    routeTo: routeTo(),
    cachingOptions
  })),
  ...forwardingChoices.map((forwardingOptions, index) => ({
    path: `/${prefix}-f${index}/*`,
    routeTo: routeTo(),
    forwardingOptions
  }))
];

const newBucketWithCdn = (props: { cdn: object }) => new Bucket(props as never);
const newHttpApiGatewayWithCdn = (props: { cdn: object }) => new HttpApiGateway(props as never);
const newApplicationLoadBalancerWithCdn = (props: { cdn: object }) => new ApplicationLoadBalancer(props as never);
const newFunction = (cdn?: object) =>
  new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
    cdn
  } as never);

/** Every option on every kind of origin, without two routes of one CDN that share options but not content. */
const everyOption = () => {
  const files = new Bucket({});
  const handler = newFunction();
  return {
    files,
    handler,
    site: newBucketWithCdn({
      cdn: { enabled: true, cachingOptions: { defaultTTL: 90 }, routeRewrites: routesTo(() => undefined, 'site') }
    }),
    api: newHttpApiGatewayWithCdn({
      cdn: { enabled: true, cachingOptions: { defaultTTL: 90 }, routeRewrites: routesTo(() => undefined, 'api') }
    }),
    web: newFunction({ enabled: true, routeRewrites: routesTo(() => undefined, 'web') }),
    balancer: newApplicationLoadBalancerWithCdn({
      cdn: { enabled: true, routeRewrites: routesTo(() => undefined, 'balancer') }
    }),
    mixed: newHttpApiGatewayWithCdn({
      cdn: {
        enabled: true,
        routeRewrites: [
          ...routesTo(() => new CdnCustomDomainRoute({ domainName: 'example.com' }), 'custom'),
          ...routesTo(() => new CdnLambdaFunctionRoute({ functionName: handler }), 'function'),
          { path: '/files/*', routeTo: new CdnBucketRoute({ bucketName: files }), cachingOptions: { defaultTTL: 61 } }
        ]
      }
    }),
    next: new NextjsWeb({
      appDirectory: './web',
      cdn: {
        pathCachingOverrides: [
          { path: 'api/*', cachingOptions: { defaultTTL: 60 } },
          { path: 'reports/*', cachingOptions: { cacheMethods: ['GET', 'HEAD'] } }
        ]
      }
    }),
    astro: new AstroWeb({
      appDirectory: './web',
      cdn: { pathCachingOverrides: [{ path: 'reports/*', cachingOptions: { defaultTTL: 60 } }] }
    })
  };
};

type Templates = ReturnType<typeof policiesAndBehaviorsOf>;

const contentOf = ({ policies }: Pick<Templates, 'policies'>, reference: unknown) => {
  const policy = policies[(reference as { Ref?: string } | undefined)?.Ref ?? ''];
  if (!policy) return reference;
  const { Name: _, ...content } = recordAt(
    policy,
    'Properties',
    policy.Type === 'AWS::CloudFront::CachePolicy' ? 'CachePolicyConfig' : 'OriginRequestPolicyConfig'
  );
  return content;
};

const isNamedByContent = (reference: unknown) =>
  /CdnCacheBehaviors[0-9a-z]+(?:CachePolicy|OriginRequestPolicy)$/.test((reference as { Ref?: string }).Ref ?? '');

/**
 * What two users can share, or an origin no longer gets, when a policy changes from `before` to `after`. A deployed
 * distribution keeps using the policy while CloudFormation has changed it already.
 */
const lossesOf = (before: Record<string, unknown>, after: Record<string, unknown>) => {
  const parameters = (content: Record<string, unknown>) =>
    (content.ParametersInCacheKeyAndForwardedToOrigin ?? content) as Record<string, Record<string, unknown>>;
  const covers = (wide: Record<string, unknown>, narrow: Record<string, unknown>, kind: string, items: string) => {
    const names = (selector: Record<string, unknown>) =>
      ((selector[items] ?? []) as string[]).map((name) => name.toLowerCase());
    if (narrow[kind] === 'none' || wide[kind] === 'all') return true;
    if (wide[kind] === 'allExcept') {
      const missing = names(wide);
      return narrow[kind] === 'allExcept'
        ? missing.every((name) => names(narrow).includes(name))
        : narrow[kind] === 'whitelist' && names(narrow).every((name) => !missing.includes(name));
    }
    return (
      wide[kind] === 'whitelist' &&
      narrow[kind] === 'whitelist' &&
      names(narrow).every((name) => names(wide).includes(name))
    );
  };
  const selectors = [
    ['HeadersConfig', 'HeaderBehavior', 'Headers'],
    ['CookiesConfig', 'CookieBehavior', 'Cookies'],
    ['QueryStringsConfig', 'QueryStringBehavior', 'QueryStrings']
  ] as const;
  return [
    ...selectors
      .filter(([name, kind, items]) => !covers(parameters(after)[name], parameters(before)[name], kind, items))
      .map(([name]) => name),
    ...['DefaultTTL', 'MinTTL', 'MaxTTL'].filter((name) => Number(after[name] ?? 0) > Number(before[name] ?? 0))
  ];
};

/** The routes that lose something while the distribution of `deployed` still runs, with the policies of `next`. */
const routesThatLose = (deployed: Templates, next: Templates) =>
  deployed.behaviors.flatMap(({ route, CachePolicyId, OriginRequestPolicyId }) =>
    [CachePolicyId, OriginRequestPolicyId].flatMap((reference) => {
      const id = (reference as { Ref?: string } | undefined)?.Ref ?? '';
      if (!deployed.policies[id] || !next.policies[id]) return [];
      const losses = lossesOf(
        contentOf(deployed, reference) as Record<string, unknown>,
        contentOf(next, reference) as Record<string, unknown>
      );
      return losses.length ? [`${route} ${id}: ${losses.join(', ')}`] : [];
    })
  );

const tenantList: CdnCachingOptions = { cacheKeyParameters: { headers: { whitelist: ['x-tenant'] } } };
const shared = {
  cachingOptions: { defaultTTL: 60 } satisfies CdnCachingOptions,
  forwardingOptions: { cookies: { whitelist: ['session'] } } satisfies CdnForwardingOptions
};
const changed = {
  cachingOptions: { defaultTTL: 60, maxTTL: 600 } satisfies CdnCachingOptions,
  forwardingOptions: { cookies: { whitelist: ['session', 'team'] } } satisfies CdnForwardingOptions
};

/** Configurations of one CDN. A customer can deploy any of them after any other. */
const routeSteps: Record<string, { path: string; to: 'bucket' | 'api' | 'function' | 'custom'; options?: object }[]> = {
  'an API route, then a bucket route with the same options': [
    { path: '/a/*', to: 'api', options: shared },
    { path: '/b/*', to: 'bucket', options: shared }
  ],
  'the bucket route first': [
    { path: '/b/*', to: 'bucket', options: shared },
    { path: '/a/*', to: 'api', options: shared }
  ],
  'other options on the API route': [
    { path: '/a/*', to: 'api', options: changed },
    { path: '/b/*', to: 'bucket', options: shared }
  ],
  'other options on the bucket route': [
    { path: '/a/*', to: 'api', options: shared },
    { path: '/b/*', to: 'bucket', options: changed }
  ],
  'the options of both routes switched': [
    { path: '/b/*', to: 'bucket', options: changed },
    { path: '/a/*', to: 'api', options: changed }
  ],
  'without the API route': [{ path: '/b/*', to: 'bucket', options: shared }],
  'without the bucket route': [{ path: '/a/*', to: 'api', options: shared }],
  'the API route now goes to the bucket': [
    { path: '/a/*', to: 'bucket', options: shared },
    { path: '/b/*', to: 'bucket', options: shared }
  ],
  'the targets switched': [
    { path: '/a/*', to: 'bucket', options: shared },
    { path: '/b/*', to: 'api', options: shared }
  ],
  'the API route now goes to a function': [
    { path: '/b/*', to: 'bucket', options: shared },
    { path: '/a/*', to: 'function', options: shared }
  ],
  'the API route now goes to a custom origin': [
    { path: '/b/*', to: 'bucket', options: shared },
    { path: '/a/*', to: 'custom', options: shared }
  ],
  'only a list of headers on both routes': [
    { path: '/a/*', to: 'api', options: { cachingOptions: tenantList } },
    { path: '/b/*', to: 'bucket', options: { cachingOptions: tenantList } }
  ],
  'another list of headers on the API route': [
    {
      path: '/a/*',
      to: 'api',
      options: { cachingOptions: { cacheKeyParameters: { headers: { whitelist: ['x-team'] } } } }
    },
    { path: '/b/*', to: 'bucket', options: { cachingOptions: tenantList } }
  ],
  'no options': [
    { path: '/a/*', to: 'api' },
    { path: '/b/*', to: 'bucket' }
  ],
  'the same options on the default route too': [
    { path: '/b/*', to: 'bucket', options: shared },
    { path: '/a/*', to: 'api', options: shared }
  ],
  'the same options on the default route, and none on the others': [
    { path: '/a/*', to: 'api' },
    { path: '/b/*', to: 'bucket' }
  ]
};

/** The routes on the CDN of an API and on that of a bucket, so the default route is of either kind. */
const stackWithRoutes = (step: string) => () => {
  const files = new Bucket({});
  const handler = newFunction();
  const api = new HttpApiGateway({});
  const cdn = {
    enabled: true,
    ...(step.includes('default route') ? shared : {}),
    routeRewrites: routeSteps[step].map(({ path, to, options }): Route => ({
      path,
      routeTo: {
        bucket: () => new CdnBucketRoute({ bucketName: files }),
        api: () => new CdnHttpApiGatewayRoute({ httpApiGatewayName: api }),
        function: () => new CdnLambdaFunctionRoute({ functionName: handler }),
        custom: () => new CdnCustomDomainRoute({ domainName: 'example.com' })
      }[to](),
      ...options
    }))
  };
  return { files, handler, api, gateway: newHttpApiGatewayWithCdn({ cdn }), site: newBucketWithCdn({ cdn }) };
};

/** An SSR web adds a header to the policies of its own dynamic routes, and has bucket routes next to them. */
const ssrSteps: Record<string, object> = {
  'an SSR web': {},
  'an SSR web with a cache time': { defaultCachingOptions: { defaultTTL: 60 } },
  'an SSR web with a cache time for one path': {
    pathCachingOverrides: [{ path: 'reports/*', cachingOptions: { defaultTTL: 60 } }]
  }
};
const stackWithSsrWeb = (step: string) => () => ({
  web: new AstroWeb({ appDirectory: './web', cdn: ssrSteps[step] } as never),
  api: newHttpApiGatewayWithCdn({ cdn: { enabled: true, ...shared } })
});

const steps: Record<string, () => Record<string, unknown>> = {
  ...Object.fromEntries(Object.keys(routeSteps).map((step) => [step, stackWithRoutes(step)])),
  ...Object.fromEntries(Object.keys(ssrSteps).map((step) => [step, stackWithSsrWeb(step)]))
};

describe('the policies of a CDN', () => {
  type AllTemplates = { everyOption: Templates; steps: Record<string, Templates> };
  const fixture = Bun.file(join(import.meta.dir, 'fixtures/cdn-policies-4.3.0.json'));
  let of430: AllTemplates;
  let current: AllTemplates;
  const pairs = Object.keys(steps).flatMap((from) => Object.keys(steps).map((to) => [from, to] as const));

  beforeAll(async () => {
    const plain = async (resources: () => Record<string, unknown>): Promise<Templates> =>
      JSON.parse(JSON.stringify(withoutImageRoute(policiesAndBehaviorsOf(await synthesize(resources)))));
    current = { everyOption: await plain(everyOption), steps: {} };
    for (const [step, resources] of Object.entries(steps)) current.steps[step] = await plain(resources);
    if (process.env.STP_WRITE_CDN_POLICIES) await Bun.write(fixture, `${JSON.stringify(current, null, 2)}\n`);
    of430 = await fixture.json();
  });

  test('have the content of 4.3.0 on every route, and its name unless a bucket has its own options', () => {
    expect(current.everyOption.behaviors.length).toBeGreaterThan(100);
    expect(current.everyOption.behaviors.map(({ route }) => route)).toEqual(
      of430.everyOption.behaviors.map(({ route }) => route)
    );
    const namedByContent = new Set<string>();
    for (const [index, behavior] of current.everyOption.behaviors.entries()) {
      const before = of430.everyOption.behaviors[index];
      for (const kind of ['CachePolicyId', 'OriginRequestPolicyId'] as const) {
        expect(contentOf(current.everyOption, behavior[kind])).toEqual(contentOf(of430.everyOption, before[kind]));
        if (isNamedByContent(behavior[kind])) namedByContent.add(behavior.route);
        else expect(behavior[kind]).toEqual(before[kind]);
      }
    }
    expect([...namedByContent].filter((route) => !/^SiteCdn| \/files\/\*$/.test(route))).toEqual([]);
    // The policies of 4.3.0 that keep their name are the same to the last property, the physical name included.
    for (const [id, policy] of Object.entries(current.everyOption.policies)) {
      if (!isNamedByContent({ Ref: id })) expect(policy).toEqual(of430.everyOption.policies[id]);
    }
  });

  test('are right for the origin of each route, whatever the other routes and their order', () => {
    for (const [step, routes] of Object.entries(routeSteps)) {
      for (const { path, to, options } of routes) {
        if (options !== shared) continue;
        for (const cdn of ['Gateway', 'Site']) {
          const behavior = current.steps[step].behaviors.find(
            ({ route }) => route === `${cdn}CdnDistribution0 ${path}`
          );
          expect(contentOf(current.steps[step], behavior?.CachePolicyId)).toMatchObject({
            DefaultTTL: 60,
            ParametersInCacheKeyAndForwardedToOrigin:
              to === 'bucket'
                ? { HeadersConfig: { HeaderBehavior: 'none' }, QueryStringsConfig: { QueryStringBehavior: 'none' } }
                : {
                    HeadersConfig: { HeaderBehavior: 'whitelist', Headers: ['Authorization'] },
                    QueryStringsConfig: { QueryStringBehavior: 'all' }
                  }
          });
          expect(contentOf(current.steps[step], behavior?.OriginRequestPolicyId)).toMatchObject({
            CookiesConfig: { CookieBehavior: 'whitelist', Cookies: ['session'] },
            HeadersConfig:
              to === 'bucket' ? { HeaderBehavior: 'whitelist' } : { HeaderBehavior: 'allExcept', Headers: ['host'] }
          });
        }
      }
    }
  });

  test('never change their content under the same ID, from any configuration to any other', () => {
    for (const [from, to] of pairs) {
      const [deployed, next] = [current.steps[from], current.steps[to]];
      for (const id of Object.keys(deployed.policies).filter((name) => next.policies[name])) {
        expect({ from, to, id, policy: next.policies[id] }).toEqual({ from, to, id, policy: deployed.policies[id] });
      }
    }
  });

  test('take nothing from a live route when a stack of 4.3.0 is updated, whatever changes with it', () => {
    for (const [from, to] of pairs) {
      expect({ from, to, losses: routesThatLose(of430.steps[from], current.steps[to]) }).toEqual({
        from,
        to,
        losses: []
      });
    }
  });

  test('of 4.3.0 did take something, which these checks notice', () => {
    expect(
      routesThatLose(
        of430.steps['an API route, then a bucket route with the same options'],
        of430.steps['without the API route']
      )
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^GatewayCdnDistribution0 \/a\/\* \w+CachePolicy: HeadersConfig, QueryStringsConfig$/)
      ])
    );
  });

  test('are not longer in name than those of 4.3.0', () => {
    const longest = ({ steps: templates }: AllTemplates) =>
      Math.max(
        ...Object.values(templates).flatMap(({ policies }) => Object.keys(policies).map(({ length }) => length))
      );
    expect(longest(current)).toBeLessThanOrEqual(longest(of430));
  });
});

const cachePolicyOf = (template: CloudFormationTemplate, route: string) => {
  const { CachePolicyId } = behaviorOf(template, route);
  return recordAt(template.Resources[(CachePolicyId as { Ref: string }).Ref], 'Properties', 'CachePolicyConfig');
};

const behaviorOf = (template: CloudFormationTemplate, path: string) => {
  const behavior = behaviorsOf(template).find(({ route }) => route === path || route.endsWith(` ${path}`));
  if (!behavior) throw new Error(`No CDN route ${path}.`);
  return behavior;
};

const keyHeadersOf = (template: CloudFormationTemplate, route: string) =>
  at(cachePolicyOf(template, route), 'ParametersInCacheKeyAndForwardedToOrigin', 'HeadersConfig');

describe('a list of headers for the cache key is applied when it is the only option', () => {
  const synthesizeList = (cachingOptions: CdnCachingOptions) =>
    synthesize(() => {
      const files = new Bucket({});
      const handler = newFunction();
      return {
        files,
        handler,
        balancer: newApplicationLoadBalancerWithCdn({ cdn: { enabled: true, cachingOptions } }),
        api: newHttpApiGatewayWithCdn({
          cdn: {
            enabled: true,
            routeRewrites: [
              { path: '/files/*', routeTo: new CdnBucketRoute({ bucketName: files }), cachingOptions },
              { path: '/api/*', cachingOptions },
              { path: '/function/*', routeTo: new CdnLambdaFunctionRoute({ functionName: handler }), cachingOptions },
              { path: '/custom/*', routeTo: new CdnCustomDomainRoute({ domainName: 'example.com' }), cachingOptions }
            ]
          }
        })
      };
    });
  const dynamicRoutes = ['BalancerCdnDistribution0 (default)', '/api/*', '/function/*', '/custom/*'];
  const listOf = (...whitelist: string[]): CdnCachingOptions => ({ cacheKeyParameters: { headers: { whitelist } } });

  test('dynamic routes keep `Authorization` next to it, and only the headers differ from the default policy', async () => {
    const template = await synthesizeList(listOf('accept-language', 'x-tenant'));
    for (const route of dynamicRoutes) {
      expect(cachePolicyOf(template, route)).toMatchObject({
        DefaultTTL: 0,
        MinTTL: 0,
        MaxTTL: 31536000,
        ParametersInCacheKeyAndForwardedToOrigin: {
          CookiesConfig: { CookieBehavior: 'none' },
          EnableAcceptEncodingBrotli: true,
          EnableAcceptEncodingGzip: true,
          HeadersConfig: { HeaderBehavior: 'whitelist', Headers: ['Authorization', 'accept-language', 'x-tenant'] },
          QueryStringsConfig: { QueryStringBehavior: 'all' }
        }
      });
    }
    // The bucket has always had the list as written, now under its own name.
    expect(keyHeadersOf(template, '/files/*')).toEqual({
      HeaderBehavior: 'whitelist',
      Headers: ['accept-language', 'x-tenant']
    });
  });

  test('`Authorization` is in the key once, and `Accept-Encoding` only when CloudFront accepts it', async () => {
    expect(keyHeadersOf(await synthesizeList(listOf('authorization', 'Accept-Encoding', 'rsc')), '/api/*')).toEqual({
      HeaderBehavior: 'whitelist',
      Headers: ['Authorization', 'rsc']
    });
    expect(
      keyHeadersOf(await synthesizeList({ ...listOf('Accept-Encoding'), disableCompression: true }), '/api/*')
    ).toEqual({ HeaderBehavior: 'whitelist', Headers: ['Authorization', 'Accept-Encoding'] });
  });

  test.each([[['AUTHORIZATION']], [['accept-encoding']], [[]]])(
    '%j adds nothing, so the default policy stays',
    async (headers) => {
      const template = await synthesize(() => ({
        api: newHttpApiGatewayWithCdn({
          cdn: { enabled: true, cachingOptions: { cacheKeyParameters: { headers: { whitelist: headers } } } }
        })
      }));
      expect(behaviorOf(template, '(default)').CachePolicyId).toEqual({ Ref: 'StpCdnDefDynamicCachePolicy' });
    }
  );

  test('more than the 10 headers CloudFront allows give a warning, with `Authorization` counted', async () => {
    const warn = spyOn(tuiManager, 'warn').mockImplementation(() => {});
    const warningsFor = async (count: number) => {
      warn.mockClear();
      const headers = Array.from({ length: count }, (_, index) => `x-header-${index}`);
      await synthesize(() => ({
        api: newHttpApiGatewayWithCdn({ cdn: { enabled: true, cachingOptions: listOf(...headers) } })
      }));
      return warn.mock.calls.map(([message]) => message).filter((message) => message.includes('CDN cache key'));
    };
    try {
      expect(await warningsFor(9)).toEqual([]);
      expect(await warningsFor(10)).toEqual([expect.stringContaining('has 11 headers')]);
    } finally {
      warn.mockRestore();
    }
  });

  test('`Host` is refused for HTTP APIs and functions, which reject the domain of the CDN', async () => {
    const withHost = (resource: (cdn: object) => unknown) =>
      synthesize(() => ({ target: resource({ enabled: true, cachingOptions: listOf('Host') }) }));
    for (const resource of [(cdn: object) => newHttpApiGatewayWithCdn({ cdn }), newFunction]) {
      const error = await withHost(resource).catch((caught: Error) => caught);
      expect((error as Error).message).toContain('Remove `Host` from the list');
    }
    const template = await withHost((cdn) => newApplicationLoadBalancerWithCdn({ cdn }));
    expect(keyHeadersOf(template, '(default)')).toMatchObject({ Headers: ['Authorization', 'Host'] });
  });

  test("a list the customer sets for a Next.js web is applied, and Stacktape's own list stays unused", async () => {
    const template = await synthesize(() => ({
      web: new NextjsWeb({
        appDirectory: './web',
        cdn: { pathCachingOverrides: [{ path: 'shop/*', cachingOptions: listOf('x-tenant') }] }
      })
    }));
    expect(keyHeadersOf(template, 'shop/*')).toEqual({
      HeaderBehavior: 'whitelist',
      Headers: ['Authorization', 'x-tenant']
    });
    for (const route of ['(default)', 'api/*', '_next/data/*']) {
      expect(behaviorOf(template, route).CachePolicyId).toEqual({ Ref: 'StpCdnDefDynamicCachePolicy' });
    }
  });
});
