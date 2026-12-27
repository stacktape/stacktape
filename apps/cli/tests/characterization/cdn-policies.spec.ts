import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { CdnCachingOptions, CdnForwardingOptions, CdnRouteRewrite } from '@stacktape/config/cdn';
import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { join } from 'node:path';
import {
  ApplicationLoadBalancer,
  AstroWeb,
  Bucket,
  CdnBucketRoute,
  CdnCustomDomainRoute,
  CdnHttpApiGatewayRoute,
  CdnLambdaFunctionRoute,
  CdnLoadBalancerRoute,
  HttpApiGateway,
  LambdaFunction,
  NextjsWeb,
  NuxtWeb,
  RemixWeb,
  SolidStartWeb,
  SvelteKitWeb,
  TanStackWeb,
  JsBundleLambdaPackaging,
  defineConfig
} from '@stacktape/config-authoring';
import { isRecord } from '@stacktape/config-inference/scan/probe';
import { ExpectedError } from '@utils/errors';
import { recordAt } from '../../scripts/support/json-path';
import { keepOriginalUriInSharedCachePolicy } from '../../src/domain/template-manager/shared-cache-policy';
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

const synthesize = (
  resources: () => Record<string, unknown>,
  deployedTemplate?: CloudFormationTemplate
): Promise<CloudFormationTemplate> =>
  synthesizeFixture({
    deployedTemplate,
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

/** 4.3.0 left `Authorization` out of the cache key of websites, except for Next.js routes with the default options. */
const withAuthorizationOnWebsites = (cachePolicy: unknown) => {
  if (!isRecord(cachePolicy)) return cachePolicy;
  const content = structuredClone(cachePolicy);
  const config = recordAt(content, 'ParametersInCacheKeyAndForwardedToOrigin', 'HeadersConfig');
  const headers = (config.Headers ?? []) as string[];
  if (headers.includes('next-router-state-tree')) config.Headers = [...headers, 'authorization'];
  if (Bun.deepEquals(headers, ['x-stacktape-original-uri'])) config.Headers = ['Authorization', ...headers];
  return content;
};

const isNamedByContent = (id: string) => /CdnCacheBehaviors[0-9a-z]+(?:CachePolicy|OriginRequestPolicy)$/.test(id);

const customPoliciesOf = ({ policies }: Templates) =>
  Object.keys(policies).filter((id) => !/^StpCdnDef(?:Dynamic|Static)/.test(id));

/** Of these, whether a policy picks one depends on its kind of selector and on the names it lists. */
const requestParts = {
  Headers: ['authorization', 'x-tenant', 'x-team', 'x-stacktape-original-uri'],
  Cookies: ['session', 'team', 'other'],
  QueryStrings: ['page', 'other']
};

/** The parts of a request a policy picks: for the cache key, or to send to the origin. */
const partsPickedBy = (content: unknown) => {
  // Of the managed policies, only `AllViewerExceptHostHeader` is on these routes, and a bucket route can have none.
  if (content === 'b689b0a8-53d0-40ab-baf2-68738e2966ac') {
    return Object.entries(requestParts).flatMap(([kind, names]) => names.map((name) => `${kind} ${name}`));
  }
  if (!isRecord(content)) return [];
  const selectors = (content.ParametersInCacheKeyAndForwardedToOrigin ?? content) as Record<
    string,
    Record<string, unknown> | undefined
  >;
  return (
    [
      ['Headers', selectors.HeadersConfig, 'HeaderBehavior'],
      ['Cookies', selectors.CookiesConfig, 'CookieBehavior'],
      ['QueryStrings', selectors.QueryStringsConfig, 'QueryStringBehavior']
    ] as const
  ).flatMap(([kind, selector, behavior]) => {
    const listed = ((selector?.[kind] ?? []) as string[]).map((name) => name.toLowerCase());
    return requestParts[kind]
      .filter((name) =>
        selector?.[behavior] === 'whitelist'
          ? listed.includes(name)
          : selector?.[behavior] === 'allExcept'
            ? !listed.includes(name)
            : selector?.[behavior] === 'all'
      )
      .map((name) => `${kind} ${name}`);
  });
};

/** What the origin gets without the cache telling it apart: users who differ in it can share a response. */
const sharedDespite = (cachePolicy: unknown, forwardingPolicy: unknown) => {
  const inKey = partsPickedBy(cachePolicy);
  return partsPickedBy(forwardingPolicy).filter((part) => !inKey.includes(part));
};

/**
 * What the live routes of `deployed` risk while CloudFormation updates the policies to `next`, in any order, and the
 * distribution still has its old routes: every pair of a cache policy and a forwarding policy it can meet on the way.
 */
const risksOfUpdate = (deployed: Templates, next: Templates) =>
  deployed.behaviors.flatMap(({ route, CachePolicyId, OriginRequestPolicyId }) => {
    const versionsOf = (reference: unknown) => [
      contentOf(deployed, reference),
      ...(isRecord(reference) && next.policies[String(reference.Ref)] ? [contentOf(next, reference)] : [])
    ];
    const [cacheBefore, forwardingBefore] = [versionsOf(CachePolicyId)[0], versionsOf(OriginRequestPolicyId)[0]];
    const sharedBefore = sharedDespite(cacheBefore, forwardingBefore);
    const risks = versionsOf(CachePolicyId).flatMap((cache) =>
      versionsOf(OriginRequestPolicyId).flatMap((forwarding) => [
        ...sharedDespite(cache, forwarding)
          .filter((part) => !sharedBefore.includes(part))
          .map((part) => `shares a response despite ${part}`),
        ...partsPickedBy(forwardingBefore)
          .filter((part) => ![...partsPickedBy(forwarding), ...partsPickedBy(cache)].includes(part))
          .map((part) => `does not get ${part}`),
        ...['DefaultTTL', 'MinTTL', 'MaxTTL']
          .filter((name) => isRecord(cache) && isRecord(cacheBefore) && Number(cache[name]) > Number(cacheBefore[name]))
          .map((name) => `caches longer by ${name}`)
      ])
    );
    return risks.length ? [`${route}: ${[...new Set(risks)].join(', ')}`] : [];
  });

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
  'another cache time on the API route, and the bucket route first': [
    { path: '/b/*', to: 'bucket', options: shared },
    { path: '/a/*', to: 'api', options: { ...shared, cachingOptions: { defaultTTL: 90 } } }
  ],
  'a maximum below the default cache time of a bucket': [
    { path: '/a/*', to: 'api', options: { cachingOptions: { maxTTL: 3600 } } },
    { path: '/b/*', to: 'bucket', options: { cachingOptions: { maxTTL: 3600 } } }
  ],
  'other options on both routes': [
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

/** An SSR web adds a header to the policies of its own dynamic routes. */
const websiteOptions: ConstructorParameters<typeof AstroWeb>[0]['cdn'] = {
  defaultCachingOptions: {
    defaultTTL: 60,
    cacheKeyParameters: { headers: { whitelist: ['authorization'] }, queryString: { all: true } }
  }
};
const websiteSteps: Record<string, () => unknown> = {
  'an SSR web': () => new AstroWeb({ appDirectory: './web' }),
  'an SSR web with other options': () => new AstroWeb({ appDirectory: './web', cdn: websiteOptions }),
  'an SSR web with a cache time for one path': () =>
    new AstroWeb({
      appDirectory: './web',
      cdn: { pathCachingOverrides: [{ path: 'reports/*', cachingOptions: { defaultTTL: 60 } }] }
    }),
  'a Next.js web of the same name, with the same options': () =>
    new NextjsWeb({ appDirectory: './web', cdn: websiteOptions }),
  'a regional Next.js web with a cache time for one path': () =>
    new NextjsWeb({
      appDirectory: './web',
      cdn: { pathCachingOverrides: [{ path: 'api/*', cachingOptions: { defaultTTL: 60 } }] }
    }),
  'a Next.js web that runs at the edge': () => new NextjsWeb({ appDirectory: './web', useEdgeLambda: true })
};

/** Up to 4.3.0, an SSR web whose options changed only this used the default policy of the stack, and added its header. */
const sharesDefaultPolicy: ConstructorParameters<typeof AstroWeb>[0]['cdn'] = {
  pathCachingOverrides: [
    { path: 'products/*', cachingOptions: { cacheKeyParameters: { queryString: { all: true } } } },
    { path: 'tenants/*', cachingOptions: tenantList }
  ]
};
const neighbors: Record<string, () => Record<string, unknown>> = {
  'an API': () => ({ other: newHttpApiGatewayWithCdn({ cdn: { enabled: true } }) }),
  'a function': () => ({ other: newFunction({ enabled: true }) }),
  'a bucket with a route to an API': () => {
    const api = new HttpApiGateway({});
    const routeRewrites: Route[] = [
      { path: '/b/*', routeTo: new CdnBucketRoute({ bucketName: 'other' }) },
      { path: '/a/*', routeTo: new CdnHttpApiGatewayRoute({ httpApiGatewayName: api }) }
    ];
    return { api, other: newBucketWithCdn({ cdn: { enabled: true, routeRewrites } }) };
  },
  'a regional Next.js web': () => ({ other: new NextjsWeb({ appDirectory: './web' }) })
};
const neighborSteps = Object.fromEntries(
  Object.entries(neighbors).flatMap(([name, neighbor]) => [
    [
      `an SSR web that shares the default policy with ${name}`,
      () => ({ web: new AstroWeb({ appDirectory: './web', cdn: sharesDefaultPolicy }), ...neighbor() })
    ],
    [`only ${name}`, neighbor]
  ])
);

const steps: Record<string, () => Record<string, unknown>> = {
  ...neighborSteps,
  ...Object.fromEntries(Object.keys(routeSteps).map((step) => [step, stackWithRoutes(step)])),
  ...Object.fromEntries(
    Object.entries(websiteSteps).map(([step, website]) => [
      step,
      () => ({ web: website(), api: newHttpApiGatewayWithCdn({ cdn: { enabled: true, ...shared } }) })
    ])
  )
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

  test('have the content of 4.3.0 on every route, and a name of their own', () => {
    expect(current.everyOption.behaviors.length).toBeGreaterThan(100);
    expect(current.everyOption.behaviors.map(({ route }) => route)).toEqual(
      of430.everyOption.behaviors.map(({ route }) => route)
    );
    for (const [index, behavior] of current.everyOption.behaviors.entries()) {
      const before = of430.everyOption.behaviors[index];
      expect(contentOf(current.everyOption, behavior.OriginRequestPolicyId)).toEqual(
        contentOf(of430.everyOption, before.OriginRequestPolicyId)
      );
      const cacheBefore = withAuthorizationOnWebsites(contentOf(of430.everyOption, before.CachePolicyId));
      expect(contentOf(current.everyOption, behavior.CachePolicyId)).toEqual(
        // CloudFront rejects a default cache time above the maximum, which 4.3.0 gave buckets with a lower maximum.
        isRecord(cacheBefore)
          ? { ...cacheBefore, DefaultTTL: Math.min(Number(cacheBefore.DefaultTTL), Number(cacheBefore.MaxTTL)) }
          : cacheBefore
      );
    }
    expect(customPoliciesOf(current.everyOption).filter((id) => !isNamedByContent(id))).toEqual([]);
    expect(customPoliciesOf(of430.everyOption).filter((id) => isNamedByContent(id))).toEqual([]);
    for (const id of Object.keys(current.everyOption.policies).filter((name) => !isNamedByContent(name))) {
      expect(current.everyOption.policies[id]).toEqual(of430.everyOption.policies[id]);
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

  /** `next` as it is deployed over `deployed`, which can decide what the shared default policy keeps. */
  const deployedOver = (deployed: Templates, next: Templates): Templates => {
    const policies = structuredClone(next.policies);
    keepOriginalUriInSharedCachePolicy({
      template: { Resources: policies } as never,
      deployedTemplate: { Resources: deployed.policies } as never
    });
    return { ...next, policies };
  };
  const changedInPlace = (deployed: Templates, next: Templates) =>
    Object.keys(next.policies).filter(
      (id) => deployed.policies[id] && !Bun.deepEquals(deployed.policies[id], next.policies[id])
    );

  test('never change in place, from any configuration to any other, and from 4.3.0', () => {
    for (const [from, to] of pairs) {
      for (const deployed of [current.steps[from], of430.steps[from]]) {
        const next = deployedOver(deployed, current.steps[to]);
        expect({ from, to, changed: changedInPlace(deployed, next) }).toEqual({ from, to, changed: [] });
        expect({ from, to, risks: risksOfUpdate(deployed, next) }).toEqual({ from, to, risks: [] });
      }
    }
  });

  test('never change in place on the way back to 4.3.0, except for the header that 4.3.0 adds to the default one', () => {
    for (const [from, to] of pairs) {
      const next = of430.steps[to];
      for (const deployed of [current.steps[from], deployedOver(of430.steps[from], current.steps[from])]) {
        expect({
          from,
          to,
          changed: changedInPlace(deployed, next).filter((id) => id !== 'StpCdnDefDynamicCachePolicy')
        }).toEqual({ from, to, changed: [] });
        // A CDN without an SSR web never sets the header, so it does not matter to its routes when it goes.
        const risks = risksOfUpdate(deployed, next).filter(
          (risk) => !/^(?!WebCdn).*: shares a response despite Headers x-stacktape-original-uri$/.test(risk)
        );
        expect({ from, to, risks }).toEqual({ from, to, risks: [] });
      }
    }
  });

  test('of 4.3.0 did change in place, and the check of live routes notices what that risks', () => {
    expect(
      risksOfUpdate(
        of430.steps['an API route, then a bucket route with the same options'],
        of430.steps['without the API route']
      )
    ).toContainEqual(
      expect.stringMatching(/^GatewayCdnDistribution0 \/a\/\*: .*shares a response despite Headers authorization/)
    );
    // The API's own cache policy is safe before and after, and only its forwarding policy changes in place.
    const [deployed, next] = [
      of430.steps['the bucket route first'],
      of430.steps['another cache time on the API route, and the bucket route first']
    ];
    const forwarding = deployed.behaviors.find(({ route }) => route === 'GatewayCdnDistribution0 /a/*')
      ?.OriginRequestPolicyId as { Ref: string };
    const forwardsEverything = of430.steps['without the bucket route'].policies[forwarding.Ref];
    expect(
      risksOfUpdate(deployed, { ...next, policies: { ...next.policies, [forwarding.Ref]: forwardsEverything } })
    ).toContainEqual(
      expect.stringMatching(/^GatewayCdnDistribution0 \/a\/\*: .*shares a response despite Headers authorization/)
    );
  });

  test('of a bucket route keep the default cache time within the maximum of the customer', () => {
    const { behaviors, policies } = current.steps['a maximum below the default cache time of a bucket'];
    const route = behaviors.find((behavior) => behavior.route === 'GatewayCdnDistribution0 /b/*');
    expect(contentOf({ policies }, route?.CachePolicyId)).toMatchObject({ DefaultTTL: 3600, MaxTTL: 3600 });
  });

  test('tell the users of a website apart by Authorization wherever its server gets it', async () => {
    const website = {
      appDirectory: './web',
      cdn: { pathCachingOverrides: [{ path: 'reports/*', cachingOptions: { defaultTTL: 60 } }] }
    };
    const synthesized = await synthesize(() => ({
      astro: new AstroWeb(website),
      nuxt: new NuxtWeb(website),
      sveltekit: new SvelteKitWeb(website),
      solidstart: new SolidStartWeb(website),
      tanstack: new TanStackWeb(website),
      remix: new RemixWeb(website),
      nextjs: new NextjsWeb(website),
      edge: new NextjsWeb({ ...website, useEdgeLambda: true })
    }));
    const websites = policiesAndBehaviorsOf(synthesized);
    const picksAuthorization = (reference: unknown) =>
      partsPickedBy(contentOf(websites, reference)).includes('Headers authorization');
    const routesWithIt = websites.behaviors.filter(({ OriginRequestPolicyId }) =>
      picksAuthorization(OriginRequestPolicyId)
    );
    for (const path of ['(default)', 'reports/*']) {
      expect(routesWithIt.filter(({ route }) => route.endsWith(` ${path}`))).toHaveLength(8);
    }
    expect(
      routesWithIt.filter(({ CachePolicyId }) => !picksAuthorization(CachePolicyId)).map(({ route }) => route)
    ).toEqual([]);
  });

  test('of an SSR web are its own, and the default one keeps the header that 4.3.0 added', async () => {
    const step = 'an SSR web that shares the default policy with an API';
    const headersOf = (template: Templates, name: string) => {
      const { CachePolicyId } = template.behaviors.find(({ route }) => route === name) ?? {};
      return recordAt(contentOf(template, CachePolicyId), 'ParametersInCacheKeyAndForwardedToOrigin', 'HeadersConfig')
        .Headers;
    };
    const both = ['Authorization', 'x-stacktape-original-uri'];
    const [web, api] = ['WebCdnDistribution0 products/*', 'OtherCdnDistribution0 (default)'];
    expect([headersOf(of430.steps[step], web), headersOf(of430.steps[step], api)]).toEqual([both, both]);
    expect([headersOf(current.steps[step], web), headersOf(current.steps[step], api)]).toEqual([
      both,
      ['Authorization']
    ]);
    // Without it, the check of live routes notices the loss.
    expect(risksOfUpdate(of430.steps[step], current.steps[step])).toContainEqual(
      expect.stringMatching(/^WebCdnDistribution0 products\/\*: .*despite Headers x-stacktape-original-uri/)
    );

    // The same through a whole deployment, and the one after it.
    let deployed: CloudFormationTemplate = { Resources: of430.steps[step].policies } as never;
    for (const configuration of [step, step, 'only an API']) {
      deployed = await synthesize(steps[configuration], deployed);
      expect(headersOf(policiesAndBehaviorsOf(deployed), api)).toEqual(both);
    }
  });
});

describe('a list of headers for the cache key, as the only caching option', () => {
  const listOf = (...whitelist: string[]): CdnCachingOptions => ({ cacheKeyParameters: { headers: { whitelist } } });
  const cachePolicyOf = (template: CloudFormationTemplate, path: string) => {
    const { policies, behaviors } = policiesAndBehaviorsOf(template);
    const reference = behaviors.find(({ route }) => route.endsWith(` ${path}`))?.CachePolicyId;
    return { id: (reference as { Ref: string }).Ref, content: contentOf({ policies }, reference) };
  };
  const keyHeadersOf = (template: CloudFormationTemplate, path: string) =>
    recordAt(cachePolicyOf(template, path).content, 'ParametersInCacheKeyAndForwardedToOrigin', 'HeadersConfig')
      .Headers;
  /** The same options on a route to each kind of origin. */
  const onEveryOrigin = (cachingOptions: CdnCachingOptions) =>
    synthesize(() => {
      const files = new Bucket({});
      const handler = newFunction();
      const balancer = new ApplicationLoadBalancer({} as never);
      const routes: Route[] = [
        { path: '/api/*' },
        { path: '/function/*', routeTo: new CdnLambdaFunctionRoute({ functionName: handler }) },
        { path: '/balancer/*', routeTo: new CdnLoadBalancerRoute({ loadBalancerName: balancer }) },
        { path: '/custom/*', routeTo: new CdnCustomDomainRoute({ domainName: 'example.com' }) },
        { path: '/files/*', routeTo: new CdnBucketRoute({ bucketName: files }) }
      ];
      const routeRewrites = routes.map((route) => ({ ...route, cachingOptions }));
      return { files, handler, balancer, api: newHttpApiGatewayWithCdn({ cdn: { enabled: true, routeRewrites } }) };
    });
  const dynamicPaths = ['/api/*', '/function/*', '/balancer/*', '/custom/*'];

  test('is added to the default policy of a dynamic origin, which keeps `Authorization` and the cache times', async () => {
    const template = await onEveryOrigin(listOf('X-Tenant', 'authorization', 'Accept-Encoding'));
    const { id } = cachePolicyOf(template, '/api/*');
    expect(isNamedByContent(id)).toBe(true);
    for (const path of dynamicPaths) {
      // One policy for all of them: an account can have only 20.
      expect(cachePolicyOf(template, path)).toEqual({
        id,
        content: {
          DefaultTTL: 0,
          MinTTL: 0,
          MaxTTL: 31536000,
          ParametersInCacheKeyAndForwardedToOrigin: {
            CookiesConfig: { CookieBehavior: 'none' },
            EnableAcceptEncodingBrotli: true,
            EnableAcceptEncodingGzip: true,
            HeadersConfig: { HeaderBehavior: 'whitelist', Headers: ['Authorization', 'X-Tenant'] },
            QueryStringsConfig: { QueryStringBehavior: 'all' }
          }
        }
      });
    }
    expect(keyHeadersOf(template, '/files/*')).toEqual(['X-Tenant', 'authorization', 'Accept-Encoding']);
  });

  test('gives one policy to all routes whose other options change nothing, `maxTTL: 0` included', async () => {
    const sameAsDefault: CdnCachingOptions[] = [
      {},
      { cacheMethods: ['GET', 'HEAD'] },
      { disableCompression: true },
      { defaultTTL: 0, minTTL: 0, maxTTL: 31536000 },
      { maxTTL: 0 }
    ];
    const template = await synthesize(() => ({
      api: newHttpApiGatewayWithCdn({
        cdn: {
          enabled: true,
          cachingOptions: listOf('x-tenant'),
          routeRewrites: sameAsDefault.map((options, index) => ({
            path: `/${index}/*`,
            cachingOptions: {
              ...options,
              cacheKeyParameters: {
                ...listOf('x-tenant').cacheKeyParameters,
                cookies: { none: true },
                queryString: { all: true }
              }
            }
          }))
        }
      })
    }));
    const policy = cachePolicyOf(template, '(default)');
    expect(keyHeadersOf(template, '(default)')).toEqual(['Authorization', 'x-tenant']);
    expect(policy.content).toMatchObject({ DefaultTTL: 0, MinTTL: 0, MaxTTL: 31536000 });
    for (const index of sameAsDefault.keys()) expect(cachePolicyOf(template, `/${index}/*`)).toEqual(policy);
  });

  test('leaves the default policy when it adds nothing', async () => {
    for (const headers of [[], ['AUTHORIZATION'], ['accept-encoding']]) {
      const template = await onEveryOrigin(listOf(...headers));
      for (const path of dynamicPaths) expect(cachePolicyOf(template, path).id).toBe('StpCdnDefDynamicCachePolicy');
    }
  });

  test('is applied on websites, except for the list Stacktape writes for Next.js', async () => {
    const generated = ['next-url', 'rsc', 'next-router-prefetch', 'next-router-state-tree', 'accept', 'authorization'];
    const nextjs = await synthesize(() => ({
      web: new NextjsWeb({
        appDirectory: './web',
        cdn: {
          pathCachingOverrides: [
            { path: 'shop/*', cachingOptions: listOf('x-tenant') },
            { path: 'same/*', cachingOptions: listOf(...generated) },
            { path: 'methods/*', cachingOptions: { cacheMethods: ['GET', 'HEAD'] } },
            { path: 'timed/*', cachingOptions: { defaultTTL: 60 } }
          ]
        }
      })
    }));
    expect(keyHeadersOf(nextjs, 'shop/*')).toEqual(['Authorization', 'x-tenant']);
    expect(keyHeadersOf(nextjs, 'same/*')).toEqual(['Authorization', ...generated.slice(0, -1)]);
    expect(keyHeadersOf(nextjs, 'timed/*')).toEqual(generated);
    for (const path of ['(default)', 'api/*', '_next/data/*', 'methods/*']) {
      expect(cachePolicyOf(nextjs, path).id).toBe('StpCdnDefDynamicCachePolicy');
    }

    const astro = await synthesize(() => ({
      web: new AstroWeb({ appDirectory: './web', cdn: { defaultCachingOptions: listOf('x-tenant') } })
    }));
    expect(keyHeadersOf(astro, '(default)')).toEqual(['Authorization', 'x-tenant', 'x-stacktape-original-uri']);
  });

  test('of the default route of a Next.js web is also on its API and data routes, next to what they have', async () => {
    const generated = ['next-url', 'rsc', 'next-router-prefetch', 'next-router-state-tree', 'accept', 'authorization'];
    const template = await synthesize(() => ({
      web: new NextjsWeb({
        appDirectory: './web',
        cdn: {
          defaultCachingOptions: { ...listOf('X-Tenant', 'Authorization'), defaultTTL: 60 },
          pathCachingOverrides: [{ path: '_next/data/*', cachingOptions: { defaultTTL: 30 } }]
        }
      })
    }));
    expect(cachePolicyOf(template, 'api/*').content).toMatchObject({ DefaultTTL: 0, MaxTTL: 31536000 });
    expect(keyHeadersOf(template, 'api/*')).toEqual(['Authorization', 'X-Tenant']);
    expect(keyHeadersOf(template, '_next/data/*')).toEqual([...generated, 'X-Tenant']);
    expect(keyHeadersOf(template, '_next/image*')).toEqual(['accept']);
  });

  test('cannot add `Host` on a route to an HTTP API or a function, whatever the other routes have', async () => {
    const cachingOptions = listOf('Host');
    const custom = { path: '/custom/*', routeTo: new CdnCustomDomainRoute({ domainName: 'example.com' }) };
    const messageFor = async (resources: () => Record<string, unknown>) => {
      const error = await synthesize(resources).catch((caught: unknown) => caught);
      return error instanceof ExpectedError ? `${error.message} ${[error.hints].flat().join(' ')}` : undefined;
    };
    const api = (cdn: object) => () => ({ api: newHttpApiGatewayWithCdn({ cdn: { enabled: true, ...cdn } }) });

    expect(await messageFor(api({ cachingOptions }))).toMatch(/of the default route .*Remove `Host` from the list/);
    expect(
      await messageFor(
        api({
          routeRewrites: [
            { ...custom, cachingOptions },
            { path: '/api/*', cachingOptions }
          ]
        })
      )
    ).toMatch(/of the route `\/api\/\*` .*an HTTP API rejects/);
    expect(
      await messageFor(() => {
        const handler = newFunction();
        const routeTo = new CdnLambdaFunctionRoute({ functionName: handler });
        const routeRewrites: Route[] = [{ path: '/f/*', routeTo, cachingOptions }];
        return { handler, site: newBucketWithCdn({ cdn: { enabled: true, routeRewrites } }) };
      })
    ).toMatch(/of the route `\/f\/\*` .*a Lambda function rejects/);
    for (const Web of [AstroWeb, NextjsWeb]) {
      expect(
        await messageFor(() => ({
          web: new Web({ appDirectory: './web', cdn: { defaultCachingOptions: cachingOptions } })
        }))
      ).toMatch(/Error in web: .*List `x-forwarded-host` instead/);
    }

    const allowed = await synthesize(api({ routeRewrites: [{ ...custom, cachingOptions }, { path: '/api/*' }] }));
    expect(keyHeadersOf(allowed, '/custom/*')).toEqual(['Authorization', 'Host']);
    // Next to another option the list has always been applied as written.
    const asBefore = await synthesize(api({ cachingOptions: { ...cachingOptions, defaultTTL: 60 } }));
    expect(keyHeadersOf(asBefore, '(default)')).toEqual(['Host']);
  });
});
