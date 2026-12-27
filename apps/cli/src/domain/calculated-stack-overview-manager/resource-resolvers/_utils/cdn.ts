import type {
  CacheBehavior,
  DistributionConfig,
  OriginCustomHeader
} from '@stacktape/cloudformation/resources/aws-cloudfront-distribution';
import type { CachePolicyConfig } from '@stacktape/cloudformation/resources/aws-cloudfront-cachepolicy';
import type {
  CookiesConfig as CacheCookiesConfig,
  HeadersConfig as CacheHeadersConfig,
  QueryStringsConfig as CacheQueryStringsConfig
} from '@stacktape/cloudformation/resources/aws-cloudfront-cachepolicy';
import type {
  CookiesConfig as OriginRequestCookiesConfig,
  HeadersConfig as OriginRequestHeadersConfig,
  OriginRequestPolicyConfig,
  QueryStringsConfig as OriginRequestQueryStringsConfig
} from '@stacktape/cloudformation/resources/aws-cloudfront-originrequestpolicy';
import type {
  FunctionAssociation,
  LambdaFunctionAssociation,
  Origin
} from '@stacktape/cloudformation/resources/aws-cloudfront-distribution';
import type { Intrinsic } from '@stacktape/cloudformation/intrinsics';
import { cfnResource } from '@stacktape/cloudformation/resource';
import { getAtt, join, ref, select, split } from '@stacktape/cloudformation/intrinsics';
import type { Entries } from '@utils/type-helpers';
import type { StpResolvedLoadBalancerReference } from '@domain-services/config-manager/resolved-types/application-load-balancers';
import type {
  StpCdnAttachableResourceType,
  StpCdnCompatibleResource,
  StpCdnOriginTargetableByRouteRewrite,
  StpResourceType
} from '@domain-services/config-manager/resolved-types/resources';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import {
  bucketNeedsOriginRequestLambda,
  isGeneratedCacheKey,
  readCdnSelector
} from '@domain-services/config-manager/utils/cdn';
import { resolveReferenceToApplicationLoadBalancer } from '@domain-services/config-manager/utils/application-load-balancers';
import { resolveReferenceToBucket } from '@domain-services/config-manager/utils/buckets';
import { resolveReferenceToEdgeLambdaFunction } from '@domain-services/config-manager/utils/edge-functions';
import { resolveReferenceToHttpApiGateway } from '@domain-services/config-manager/utils/http-api-gateways';
import { resolveReferenceToLambdaFunction } from '@domain-services/config-manager/utils/lambdas';
import { resolveReferenceToFirewall } from '@domain-services/config-manager/utils/web-app-firewall';
import { domainManager } from '@domain-services/domain-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { SSR_ORIGINAL_URI_HEADER } from '@stacktape/packaging/web/constants';
import { stacktapeCloudfrontHeaders } from '@helper-lambdas/cloudfront/cloudfront-origin-headers';
import { shortHash } from '@stacktape/naming/short-hash';
import { isCompositeWebResourceType } from '@utils/composite-web-resources';
import { getApexDomain } from '@utils/domains';
import { ExpectedError, UnexpectedError } from '@utils/errors';
import objectHash from 'object-hash';
import { getStpServiceCustomResource } from './custom-resource';
import { requirePresent } from './require-present';
import type {
  CdnBucketRoute,
  CdnCachingOptions,
  CdnConfiguration,
  CdnCustomOrigin,
  CdnForwardingOptions,
  CdnHttpApiGatewayRoute,
  CdnLambdaFunctionRoute,
  CdnLoadBalancerRoute,
  EdgeFunctionsConfig
} from '@stacktape/config/cdn';
import type { ApplicationLoadBalancerIntegrationProps } from '@stacktape/config/events';

type EdgeLambdaReferencedUsingArn = {
  edgeLambdaVersionArn: string | Intrinsic;
};

type CloudfrontFunctionReferencedUsingArn = {
  cloudfrontFunctionArn: string | Intrinsic;
};

/**
 * A CDN-compatible resource whose `cdn` block is present.
 *
 * The authored `cdn` is optional on every one of these resources, but the helpers below are reached only from inside a
 * resolver branch that has already tested it. This names that established fact so those helpers can read `cdn`
 * without each dereference having to re-argue it.
 */
export type ResourceWithPresentCdn<TResource extends StpCdnCompatibleResource = StpCdnCompatibleResource> =
  TResource & {
    cdn: NonNullable<TResource['cdn']>;
  };

/**
 * Whether a resource has a CDN that is switched on.
 *
 * The expression is the one the resolvers already branch on — an absent `cdn` and a present-but-disabled `cdn` both
 * mean no distribution is synthesized — written as a predicate so the branch narrows the resource for the helpers it
 * guards instead of only answering the question.
 */
export const hasEnabledCdn = <TResource extends StpCdnCompatibleResource>(
  resource: TResource
): resource is ResourceWithPresentCdn<TResource> => Boolean(resource.cdn?.enabled);

export const getCloudfrontDefaultStaticCachePolicyResource = (stackName: string) =>
  cfnResource('AWS::CloudFront::CachePolicy', {
    CachePolicyConfig: getCloudfrontDefaultStaticCachePolicyConfig(stackName)
  });

export const getCloudfrontDefaultDynamicCachePolicyResource = (stackName: string) =>
  cfnResource('AWS::CloudFront::CachePolicy', {
    CachePolicyConfig: getCloudfrontDefaultDynamicCachePolicyConfig(stackName)
  });

export const getCloudfrontCustomizedCachePolicyResource = (props: CustomCachePolicyProps) => {
  const { ParametersInCacheKeyAndForwardedToOrigin, ...times } = getCustomizedCachePolicyContent(props);
  return cfnResource('AWS::CloudFront::CachePolicy', {
    CachePolicyConfig: {
      ...times,
      Name: awsResourceNames.cloudfrontCachePolicy(props.stpResourceName, props.stackName, getCachePolicyHash(props)),
      ParametersInCacheKeyAndForwardedToOrigin
    }
  });
};

type CustomCachePolicyProps = {
  stpResourceName: string;
  cachingOptions: CdnCachingOptions;
  originType: StpCdnOriginTargetableByRouteRewrite;
  stackName: string;
};

/** Everything of the policy but its name. Nothing may change it later: the name is derived from it. */
const getCustomizedCachePolicyContent = (props: CustomCachePolicyProps): Omit<CachePolicyConfig, 'Name'> => {
  const { Name: _, ...defaultContent } = getCloudfrontDefaultDynamicCachePolicyConfig(props.stackName);
  const content = differsFromDefaultCachePolicy(props) ? getCachePolicyContentOfOptions(props) : defaultContent;
  const addedHeaders = [
    ...getHeadersToAddToDefaultCachePolicy(props),
    ...(isServedBySsrWeb(props) ? [SSR_ORIGINAL_URI_HEADER] : [])
  ];
  if (!addedHeaders.length) return content;
  const { HeadersConfig, ...parameters } = content.ParametersInCacheKeyAndForwardedToOrigin;
  const headers = 'Headers' in HeadersConfig && Array.isArray(HeadersConfig.Headers) ? HeadersConfig.Headers : [];
  return {
    ...content,
    ParametersInCacheKeyAndForwardedToOrigin: {
      ...parameters,
      HeadersConfig: { HeaderBehavior: 'whitelist', Headers: [...new Set([...headers, ...addedHeaders])] }
    }
  };
};

/**
 * The customer's headers for the cache key of a dynamic origin when no other option replaces the default policy. They
 * are added to the default policy, so `Authorization` stays in the key and users who differ in it never share a
 * response.
 */
const getHeadersToAddToDefaultCachePolicy = (props: CustomCachePolicyProps) => {
  const { cachePolicyId, cacheKeyParameters } = props.cachingOptions;
  if (props.originType === 'bucket' || cachePolicyId || !cacheKeyParameters || differsFromDefaultCachePolicy(props)) {
    return [];
  }
  const headers = isGeneratedCacheKey(cacheKeyParameters)
    ? cacheKeyParameters.customerHeaders
    : (cacheKeyParameters.headers?.whitelist ?? []);
  // The default policy has these two already, and CloudFront rejects `Accept-Encoding` in its list.
  return headers.filter((header) => !['authorization', 'accept-encoding'].includes(header.toLowerCase()));
};

/**
 * CloudFront sends the headers of the cache key to the origin, and HTTP APIs and functions reject the domain of the CDN
 * in `Host`. Up to 4.4.0 such a list was ignored, so applying it would break a route that works.
 */
const rejectHostAddedToCacheKey = ({
  cdn,
  configParentResourceType,
  nameChain,
  name,
  type
}: ResourceWithPresentCdn) => {
  const routes = [
    { route: 'the default route', cachingOptions: cdn.cachingOptions, originType: type },
    ...(cdn.routeRewrites ?? []).map(({ path, cachingOptions, routeTo }) => ({
      route: `the route \`${path}\``,
      cachingOptions,
      originType: routeTo?.type ?? type
    }))
  ];
  for (const { route, cachingOptions, originType } of routes) {
    if (!cachingOptions || (originType !== 'http-api-gateway' && originType !== 'function')) continue;
    const headers = getHeadersToAddToDefaultCachePolicy({
      cachingOptions,
      originType,
      stpResourceName: name,
      stackName: calculatedStackOverviewManager.context.stackName
    });
    if (!headers.some((header) => header.toLowerCase() === 'host')) continue;
    throw new ExpectedError(
      'CONFIG_VALIDATION',
      `Error in ${nameChain[0]}: \`cacheKeyParameters.headers\` of ${route} lists \`Host\`. CloudFront sends the headers of the cache key to the origin, and ${originType === 'function' ? 'a Lambda function' : 'an HTTP API'} rejects requests with the domain of the CDN in \`Host\`.`,
      isCompositeWebResourceType(configParentResourceType)
        ? "List `x-forwarded-host` instead. It has the visitor's domain."
        : 'Remove `Host` from the list. Stacktape 4.4.0 and older ignored this list, so `Host` was never in the cache key.'
    );
  }
};

/**
 * Whether the server function of a single-function SSR web answers the route. `/about` and `/about/` share a bucket key,
 * so these routes keep the original path in the cache key; otherwise the two would share a server response.
 */
const isServedBySsrWeb = ({
  originType,
  stpResourceName
}: Pick<CustomCachePolicyProps, 'originType' | 'stpResourceName'>) =>
  originType !== 'bucket' && configManager.allSsrWebLambdaFunctions.some(({ name }) => name === stpResourceName);

const getCachePolicyContentOfOptions = ({
  cachingOptions,
  originType,
  stpResourceName,
  stackName
}: CustomCachePolicyProps) => {
  const defaultOptions =
    originType === 'bucket'
      ? getCloudfrontDefaultStaticCachePolicyConfig(stackName)
      : // http-api-gateway application-load-balancer and custom-origin all use dynamic cache policy
        // when using dynamic cache policy nothing is cached by default - it is up to origin to set caching through headers
        getCloudfrontDefaultDynamicCachePolicyConfig(stackName);

  const defaultTTL =
    cachingOptions?.defaultTTL !== undefined
      ? cachingOptions?.defaultTTL
      : Math.min(
          Math.max(
            ...[defaultOptions.DefaultTTL as number, cachingOptions?.minTTL].filter((value) => value !== undefined)
          ),
          cachingOptions?.maxTTL ?? defaultOptions.MaxTTL
        );
  const minTTL =
    cachingOptions?.minTTL !== undefined
      ? cachingOptions?.minTTL
      : Math.min(
          ...[defaultOptions.MinTTL as number, cachingOptions?.defaultTTL, cachingOptions?.maxTTL].filter(
            (value) => value !== undefined
          )
        );
  const maxTTL =
    cachingOptions?.maxTTL !== undefined
      ? cachingOptions?.maxTTL
      : Math.max(
          ...[defaultOptions.MaxTTL as number, cachingOptions?.minTTL, cachingOptions?.defaultTTL].filter(
            (value) => value !== undefined
          )
        );
  return {
    DefaultTTL: defaultTTL,
    MaxTTL: maxTTL,
    MinTTL: minTTL,
    ParametersInCacheKeyAndForwardedToOrigin: {
      CookiesConfig: cachingOptions?.cacheKeyParameters?.cookies
        ? formatCacheCookiesConfig(cachingOptions?.cacheKeyParameters?.cookies, stpResourceName)
        : defaultOptions.ParametersInCacheKeyAndForwardedToOrigin.CookiesConfig,
      EnableAcceptEncodingGzip: !cachingOptions.disableCompression,
      EnableAcceptEncodingBrotli: !cachingOptions.disableCompression,
      HeadersConfig: cachingOptions?.cacheKeyParameters?.headers
        ? formatCacheHeadersConfig(cachingOptions?.cacheKeyParameters?.headers, stpResourceName)
        : defaultOptions.ParametersInCacheKeyAndForwardedToOrigin.HeadersConfig,
      QueryStringsConfig: cachingOptions?.cacheKeyParameters?.queryString
        ? formatCacheQueryStringConfig(cachingOptions?.cacheKeyParameters?.queryString, stpResourceName)
        : defaultOptions.ParametersInCacheKeyAndForwardedToOrigin.QueryStringsConfig
    }
  } satisfies Omit<CachePolicyConfig, 'Name'>;
};

export const isCustomCachePolicyNeeded = (props: CustomCachePolicyProps) =>
  differsFromDefaultCachePolicy(props) ||
  getHeadersToAddToDefaultCachePolicy(props).length > 0 ||
  (!props.cachingOptions.cachePolicyId && isServedBySsrWeb(props));

/** Compares only the kind of each selector, so any list of headers looks like the default one, `Authorization`. */
const differsFromDefaultCachePolicy = ({ cachingOptions, originType, stackName }: CustomCachePolicyProps) => {
  const defaultOptions =
    originType === 'bucket'
      ? getCloudfrontDefaultStaticCachePolicyConfig(stackName)
      : // http-api-gateway application-load-balancer and custom-origin all use dynamic cache policy
        // when using dynamic cache policy nothing is cached by default - it is up to origin to set caching through headers
        getCloudfrontDefaultDynamicCachePolicyConfig(stackName);
  return (
    (!cachingOptions?.cachePolicyId &&
      cachingOptions?.cacheKeyParameters?.cookies &&
      getConfigBehaviour(cachingOptions.cacheKeyParameters.cookies) !==
        defaultOptions.ParametersInCacheKeyAndForwardedToOrigin.CookiesConfig.CookieBehavior) ||
    (cachingOptions?.cacheKeyParameters?.headers &&
      getConfigBehaviour(cachingOptions.cacheKeyParameters.headers) !==
        defaultOptions.ParametersInCacheKeyAndForwardedToOrigin.HeadersConfig.HeaderBehavior) ||
    (cachingOptions?.cacheKeyParameters?.queryString &&
      getConfigBehaviour(cachingOptions.cacheKeyParameters.queryString) !==
        defaultOptions.ParametersInCacheKeyAndForwardedToOrigin.QueryStringsConfig.QueryStringBehavior) ||
    (cachingOptions?.defaultTTL && cachingOptions.defaultTTL !== defaultOptions.DefaultTTL) ||
    (cachingOptions?.maxTTL && cachingOptions.maxTTL !== defaultOptions.MaxTTL) ||
    (cachingOptions?.minTTL && cachingOptions.minTTL !== defaultOptions.MinTTL)
  );
};

/**
 * The part of a policy's logical ID and name that says what is in it.
 *
 * CloudFormation changes a policy in place before it updates the distribution, so a policy must never change: a live API
 * could get the headers of its viewers before it has them in its cache key, and share one user's response with another.
 * Every policy that comes from the options of a route is therefore named by its content, and other content is another
 * policy. The `s` keeps these names apart from those of 4.3.0 and older, a hexadecimal hash of the options, which could
 * mean different contents. The name is at most as long as theirs can be.
 */
const getPolicyContentHash = (content: object) =>
  `s${Number.parseInt(shortHash(objectHash(content)), 16).toString(36)}`;

export const getCachePolicyHash = (props: CustomCachePolicyProps) =>
  getPolicyContentHash(getCustomizedCachePolicyContent(props));

const getCloudfrontDefaultStaticCachePolicyConfig = (stackName: string) =>
  ({
    DefaultTTL: 15768000,
    MaxTTL: 31536000,
    MinTTL: 0,
    Name: awsResourceNames.cloudfrontDefaultCachePolicy('DefStatic', stackName),
    ParametersInCacheKeyAndForwardedToOrigin: {
      CookiesConfig: { CookieBehavior: 'none' },
      EnableAcceptEncodingGzip: true,
      EnableAcceptEncodingBrotli: true,
      HeadersConfig: { HeaderBehavior: 'none' },
      QueryStringsConfig: { QueryStringBehavior: 'none' }
    }
  }) satisfies CachePolicyConfig;

const getCloudfrontDefaultDynamicCachePolicyConfig = (stackName: string) =>
  ({
    DefaultTTL: 0,
    MaxTTL: 31536000,
    MinTTL: 0,
    Name: awsResourceNames.cloudfrontDefaultCachePolicy('DefDynamic', stackName),
    ParametersInCacheKeyAndForwardedToOrigin: {
      CookiesConfig: { CookieBehavior: 'none' },
      EnableAcceptEncodingGzip: true,
      EnableAcceptEncodingBrotli: true,
      HeadersConfig: { HeaderBehavior: 'whitelist', Headers: ['Authorization'] },
      QueryStringsConfig: { QueryStringBehavior: 'all' }
    }
  }) satisfies CachePolicyConfig;

export const getCloudfrontDefaultStaticOriginRequestPolicyResource = (stackName: string) =>
  cfnResource('AWS::CloudFront::OriginRequestPolicy', {
    OriginRequestPolicyConfig: getCloudfrontDefaultStaticOriginRequestPolicyConfig(stackName)
  });

export const getCloudfrontDefaultDynamicOriginRequestPolicyResource = (stackName: string) =>
  cfnResource('AWS::CloudFront::OriginRequestPolicy', {
    OriginRequestPolicyConfig: getCloudfrontDefaultDynamicOriginRequestPolicyConfig(stackName)
  });

type CustomOriginRequestPolicyProps = {
  stpResourceName: string;
  forwardingOptions: CdnForwardingOptions;
  originType: StpCdnOriginTargetableByRouteRewrite;
  stackName: string;
};

export const getCloudfrontCustomizedOriginRequestPolicyResource = (props: CustomOriginRequestPolicyProps) =>
  cfnResource('AWS::CloudFront::OriginRequestPolicy', {
    OriginRequestPolicyConfig: {
      ...getCustomizedOriginRequestPolicyContent(props),
      Name: awsResourceNames.cloudfrontOriginRequestPolicy(
        props.stpResourceName,
        props.stackName,
        getOriginRequestPolicyHash(props)
      )
    }
  });

const getCustomizedOriginRequestPolicyContent = ({
  forwardingOptions,
  originType,
  stackName,
  stpResourceName
}: CustomOriginRequestPolicyProps): Omit<OriginRequestPolicyConfig, 'Name'> => {
  const defaultOptions =
    originType === 'bucket'
      ? getCloudfrontDefaultStaticOriginRequestPolicyConfig(stackName)
      : // http-api-gateway application-load-balancer and custom-origin all use dynamic origin request policy
        // when using dynamic origin request policy everything is forwarded to the origin by default
        getCloudfrontDefaultDynamicOriginRequestPolicyConfig(stackName);
  return {
    CookiesConfig: forwardingOptions.cookies
      ? formatOriginRequestCookiesConfig(forwardingOptions.cookies, stpResourceName)
      : defaultOptions.CookiesConfig,
    HeadersConfig: forwardingOptions.headers
      ? formatOriginRequestHeadersConfig(forwardingOptions.headers, stpResourceName)
      : defaultOptions.HeadersConfig,
    QueryStringsConfig: forwardingOptions.queryString
      ? formatOriginRequestQueryStringConfig(forwardingOptions.queryString, stpResourceName)
      : defaultOptions.QueryStringsConfig
  };
};

export const isCustomOriginRequestPolicyNeeded = ({
  forwardingOptions,
  originType,
  stackName
}: {
  forwardingOptions: CdnForwardingOptions;
  originType: StpCdnOriginTargetableByRouteRewrite;
  stackName: string;
}) => {
  const defaultOptions =
    originType === 'bucket'
      ? getCloudfrontDefaultStaticOriginRequestPolicyConfig(stackName)
      : // http-api-gateway application-load-balancer and custom-origin all use dynamic origin request policy
        // when using dynamic origin request policy everything is forwarded to the origin by default
        getCloudfrontDefaultDynamicOriginRequestPolicyConfig(stackName);
  return (
    (!forwardingOptions?.originRequestPolicyId &&
      forwardingOptions?.cookies &&
      getConfigBehaviour(forwardingOptions.cookies) !== defaultOptions.CookiesConfig.CookieBehavior) ||
    (forwardingOptions?.headers &&
      getConfigBehaviour(forwardingOptions.headers) !== defaultOptions.HeadersConfig.HeaderBehavior) ||
    (forwardingOptions?.queryString &&
      getConfigBehaviour(forwardingOptions.queryString) !== defaultOptions.QueryStringsConfig.QueryStringBehavior)
  );
};

export const getOriginRequestPolicyHash = (props: CustomOriginRequestPolicyProps) =>
  getPolicyContentHash(getCustomizedOriginRequestPolicyContent(props));

const getCloudfrontDefaultDynamicOriginRequestPolicyConfig = (stackName: string) =>
  ({
    Name: awsResourceNames.cloudfrontDefaultOriginRequestPolicy('DefDynamic', stackName),
    CookiesConfig: { CookieBehavior: 'all' },
    HeadersConfig: { HeaderBehavior: 'allExcept', Headers: ['host'] },
    QueryStringsConfig: { QueryStringBehavior: 'all' }
  }) satisfies OriginRequestPolicyConfig;

const getCloudfrontDefaultStaticOriginRequestPolicyConfig = (stackName: string) =>
  ({
    Name: awsResourceNames.cloudfrontDefaultOriginRequestPolicy('DefStatic', stackName),
    CookiesConfig: { CookieBehavior: 'none' },
    HeadersConfig: { HeaderBehavior: 'whitelist', Headers: ['if-match', 'if-none-match', 'if-modified-since'] },
    QueryStringsConfig: { QueryStringBehavior: 'none' }
  }) satisfies OriginRequestPolicyConfig;

const getConfigBehaviour = (
  config:
    | NonNullable<CdnCachingOptions['cacheKeyParameters']>['cookies']
    | NonNullable<CdnCachingOptions['cacheKeyParameters']>['headers']
    | NonNullable<CdnCachingOptions['cacheKeyParameters']>['queryString']
    | CdnForwardingOptions['cookies']
    | CdnForwardingOptions['headers']
    | CdnForwardingOptions['queryString']
) => {
  return Object.keys(config || {})[0];
};

// goes through cdn configuration and constructs all origins for distribution
const getOriginsForDistribution = (
  cdnCompatibleResource: ResourceWithPresentCdn
  // defaultOriginType: StpCdnAttachableResourceType
): Origin[] => {
  const finalOrigins: Origin[] = [];
  // dealing with default origins
  if (cdnCompatibleResource.type === 'bucket') {
    finalOrigins.push(
      buildBucketOrigin({
        stpResourceNameOfReferencer: cdnCompatibleResource.name,
        stpBucketReference: cdnCompatibleResource.nameChain.join('.'),
        routePrefix: cdnCompatibleResource.cdn.defaultRoutePrefix,
        rewriteRoutesForSinglePageApp: cdnCompatibleResource.cdn.rewriteRoutesForSinglePageApp,
        disableUrlOptimization: cdnCompatibleResource.cdn.disableUrlNormalization,
        cacheBehaviourIndex: 0,
        forwardingOptions: cdnCompatibleResource.cdn.forwardingOptions
      })
    );
  } else if (cdnCompatibleResource.type === 'http-api-gateway') {
    finalOrigins.push(
      buildHttpApiOrigin({
        stpResourceNameOfReferencer: cdnCompatibleResource.name,
        stpHttpApiGatewayReference: cdnCompatibleResource.nameChain.join('.'),
        routePrefix: cdnCompatibleResource.cdn.defaultRoutePrefix,
        cacheBehaviourIndex: 0,
        cachingOptions: cdnCompatibleResource.cdn.cachingOptions,
        forwardingOptions: cdnCompatibleResource.cdn.forwardingOptions
      })
    );
  } else if (cdnCompatibleResource.type === 'function') {
    finalOrigins.push(
      buildLambdaFunctionOrigin({
        stpResourceNameOfReferencer: cdnCompatibleResource.name,
        stpFunctionReference: cdnCompatibleResource.nameChain.join('.'),
        routePrefix: cdnCompatibleResource.cdn.defaultRoutePrefix,
        cacheBehaviourIndex: 0,
        cachingOptions: cdnCompatibleResource.cdn.cachingOptions,
        forwardingOptions: cdnCompatibleResource.cdn.forwardingOptions
      })
    );
  } else if (cdnCompatibleResource.type === 'application-load-balancer') {
    finalOrigins.push(
      buildLoadBalancerOrigin({
        stpResourceNameOfReferencer: cdnCompatibleResource.name,
        targetLoadBalancerReference: {
          loadBalancerName: cdnCompatibleResource.nameChain.join('.'),
          listenerPort: cdnCompatibleResource.cdn.listenerPort
        } as ApplicationLoadBalancerIntegrationProps,

        explicitOriginDomainName: cdnCompatibleResource.cdn.originDomainName,
        routePrefix: cdnCompatibleResource.cdn.defaultRoutePrefix,
        cacheBehaviourIndex: 0,
        cachingOptions: cdnCompatibleResource.cdn.cachingOptions,
        forwardingOptions: cdnCompatibleResource.cdn.forwardingOptions
      })
    );
  }
  // here we need to deal with route rewrites
  cdnCompatibleResource.cdn.routeRewrites?.forEach((routeRewrite, index) => {
    const cacheBehaviourIndex = index + 1;
    if (routeRewrite.routeTo?.type === 'bucket' || (!routeRewrite.routeTo && cdnCompatibleResource.type === 'bucket')) {
      finalOrigins.push(
        buildBucketOrigin({
          stpResourceNameOfReferencer: cdnCompatibleResource.name,
          stpBucketReference: !routeRewrite.routeTo?.type
            ? cdnCompatibleResource.nameChain.join('.')
            : (routeRewrite.routeTo as CdnBucketRoute).properties.bucketName,
          routePrefix: routeRewrite.routePrefix,
          cacheBehaviourIndex,
          forwardingOptions: routeRewrite.forwardingOptions,
          disableUrlOptimization: (routeRewrite.routeTo as CdnBucketRoute)?.properties.disableUrlNormalization,
          rewriteRoutesForSinglePageApp: false
        })
      );
    } else if (
      routeRewrite.routeTo?.type === 'http-api-gateway' ||
      (!routeRewrite.routeTo && cdnCompatibleResource.type === 'http-api-gateway')
    ) {
      finalOrigins.push(
        buildHttpApiOrigin({
          stpResourceNameOfReferencer: cdnCompatibleResource.name,
          stpHttpApiGatewayReference: !routeRewrite.routeTo
            ? cdnCompatibleResource.nameChain.join('.')
            : (routeRewrite.routeTo as CdnHttpApiGatewayRoute).properties.httpApiGatewayName,
          routePrefix: routeRewrite.routePrefix,
          cacheBehaviourIndex,
          forwardingOptions: routeRewrite.forwardingOptions,
          cachingOptions: routeRewrite.cachingOptions
        })
      );
    } else if (
      routeRewrite.routeTo?.type === 'function' ||
      (!routeRewrite.routeTo && cdnCompatibleResource.type === 'function')
    ) {
      finalOrigins.push(
        buildLambdaFunctionOrigin({
          stpResourceNameOfReferencer: cdnCompatibleResource.name,
          stpFunctionReference: !routeRewrite.routeTo
            ? cdnCompatibleResource.nameChain.join('.')
            : (routeRewrite.routeTo as CdnLambdaFunctionRoute).properties.functionName,
          routePrefix: routeRewrite.routePrefix,
          cacheBehaviourIndex,
          forwardingOptions: routeRewrite.forwardingOptions,
          cachingOptions: routeRewrite.cachingOptions
        })
      );
    } else if (
      routeRewrite.routeTo?.type === 'application-load-balancer' ||
      (!routeRewrite.routeTo && cdnCompatibleResource.type === 'application-load-balancer')
    ) {
      finalOrigins.push(
        buildLoadBalancerOrigin({
          stpResourceNameOfReferencer: cdnCompatibleResource.name,
          targetLoadBalancerReference: (!routeRewrite.routeTo &&
          cdnCompatibleResource.type === 'application-load-balancer'
            ? {
                loadBalancerName: cdnCompatibleResource.nameChain.join('.'),
                listenerPort: cdnCompatibleResource.cdn.listenerPort
              }
            : {
                loadBalancerName: (routeRewrite.routeTo as CdnLoadBalancerRoute).properties.loadBalancerName,
                listenerPort: (routeRewrite.routeTo as CdnLoadBalancerRoute).properties.listenerPort
              }) as ApplicationLoadBalancerIntegrationProps,

          explicitOriginDomainName:
            !routeRewrite.routeTo && cdnCompatibleResource.type === 'application-load-balancer'
              ? cdnCompatibleResource.cdn.originDomainName
              : (routeRewrite.routeTo as CdnLoadBalancerRoute).properties.originDomainName,
          routePrefix: !routeRewrite.routeTo
            ? routeRewrite.routePrefix || cdnCompatibleResource.cdn.defaultRoutePrefix
            : routeRewrite.routePrefix,
          cacheBehaviourIndex,
          cachingOptions: routeRewrite.cachingOptions,
          forwardingOptions: routeRewrite.forwardingOptions
        })
      );
    } else if (routeRewrite.routeTo?.type === 'custom-origin') {
      finalOrigins.push(
        buildCustomDomainOrigin({
          targetCustomOriginProperties: routeRewrite.routeTo.properties,
          routePrefix: routeRewrite.routePrefix,
          cacheBehaviourIndex,
          forwardingOptions: routeRewrite.forwardingOptions,
          cachingOptions: routeRewrite.cachingOptions
        })
      );
    }
  });

  return finalOrigins;
};

// const isHostHeaderNeeded = ({
//   originType,
//   forwardingOptions,
//   cachingOptions,
//   originProtocol
// }: {
//   originType: StpCdnOriginTargetableByRouteRewrite;
//   forwardingOptions: CdnForwardingOptions | undefined;
//   cachingOptions: CdnCachingOptions | undefined;
//   originProtocol?: 'HTTP' | 'HTTPS';
// }): boolean => {
//   if (
//     (((originType === 'application-load-balancer' || originType === 'custom-origin') && originProtocol === 'HTTPS') ||
//       originType === 'http-api-gateway') &&
//     (forwardingOptions?.headers?.allViewer ||
//       forwardingOptions?.headers?.allViewerAndWhitelistCloudFront ||
//       forwardingOptions?.headers?.whitelist?.some((headerName) => headerName.toLowerCase() === 'host') ||
//       (forwardingOptions?.headers?.allExcept &&
//         !forwardingOptions?.headers?.allExcept.some((headerName) => headerName.toLowerCase() === 'host')) ||
//       cachingOptions?.cacheKeyParameters?.headers?.whitelist?.some((headerName) => headerName.toLowerCase() === 'host'))
//   ) {
//     return true;
//   }

//   return false;
// };

const buildBucketOrigin = ({
  stpResourceNameOfReferencer,
  stpBucketReference,
  routePrefix,
  cacheBehaviourIndex,
  rewriteRoutesForSinglePageApp,
  forwardingOptions,
  disableUrlOptimization
}: {
  stpResourceNameOfReferencer: string;
  stpBucketReference: string;
  routePrefix: string | undefined;
  cacheBehaviourIndex: number;
  rewriteRoutesForSinglePageApp: boolean | undefined;
  disableUrlOptimization: boolean | undefined;
  forwardingOptions: CdnForwardingOptions | undefined;
}): Origin => {
  const { name: bucketStpName } = resolveReferenceToBucket({
    activeConfig: configManager,
    stpResourceReference: stpBucketReference,
    referencedFrom: stpResourceNameOfReferencer
  });
  return {
    DomainName: getAtt(cfLogicalNames.bucket(bucketStpName), 'RegionalDomainName'),
    Id: awsResourceNames.cloudfrontOriginId(bucketStpName, cacheBehaviourIndex),
    S3OriginConfig: {
      OriginAccessIdentity: join('', [
        'origin-access-identity/cloudfront/',
        ref(cfLogicalNames.cloudfrontOriginAccessIdentity(stpResourceNameOfReferencer))
      ])
    },
    OriginPath: routePrefix,
    OriginCustomHeaders: (forwardingOptions?.customRequestHeaders || [])
      .map(({ headerName: HeaderName, value: HeaderValue }) => ({ HeaderName, HeaderValue }))
      .concat({ HeaderName: stacktapeCloudfrontHeaders.originType(), HeaderValue: 'bucket' })
      .concat({
        HeaderName: stacktapeCloudfrontHeaders.spaHeader(),
        HeaderValue: rewriteRoutesForSinglePageApp ? 'true' : 'false'
      })
      .concat({
        HeaderName: stacktapeCloudfrontHeaders.urlOptimization(),
        HeaderValue: disableUrlOptimization ? 'false' : 'true'
      })
  };
};

const buildHttpApiOrigin = ({
  stpResourceNameOfReferencer,
  stpHttpApiGatewayReference,
  routePrefix,
  cacheBehaviourIndex,
  forwardingOptions,
  cachingOptions: _
}: {
  stpResourceNameOfReferencer: string;
  stpHttpApiGatewayReference: string;
  routePrefix: string | undefined;
  cacheBehaviourIndex: number;
  forwardingOptions: CdnForwardingOptions | undefined;
  cachingOptions: CdnCachingOptions | undefined;
}): Origin => {
  // we do not need to save result
  // we are only checking if referenced http api gateway really exists
  const { name: httpApiGatewayStpName } = resolveReferenceToHttpApiGateway({
    activeConfig: configManager,
    stpResourceReference: stpHttpApiGatewayReference,
    referencedFrom: stpResourceNameOfReferencer
  });
  return {
    DomainName: select(1, split('//', getAtt(cfLogicalNames.httpApi(httpApiGatewayStpName), 'ApiEndpoint'))),
    Id: awsResourceNames.cloudfrontOriginId(httpApiGatewayStpName, cacheBehaviourIndex),
    CustomOriginConfig: {
      OriginProtocolPolicy: 'https-only',
      OriginSSLProtocols: ['TLSv1.2'],
      HTTPSPort: 443
    },
    OriginPath: routePrefix,
    OriginCustomHeaders: (forwardingOptions?.customRequestHeaders || [])
      .map(({ headerName: HeaderName, value: HeaderValue }) => ({ HeaderName, HeaderValue }) as OriginCustomHeader)
      .concat([{ HeaderName: stacktapeCloudfrontHeaders.originType(), HeaderValue: 'http-api-gateway' }])
  };
};

const buildLambdaFunctionOrigin = ({
  stpResourceNameOfReferencer,
  stpFunctionReference,
  routePrefix,
  cacheBehaviourIndex,
  forwardingOptions,
  cachingOptions: _
}: {
  stpResourceNameOfReferencer: string;
  stpFunctionReference: string;
  routePrefix: string | undefined;
  cacheBehaviourIndex: number;
  forwardingOptions: CdnForwardingOptions | undefined;
  cachingOptions: CdnCachingOptions | undefined;
}): Origin => {
  // we do not need to save result
  // we are only checking if referenced http api gateway really exists
  const { name: stpFunctionName } = resolveReferenceToLambdaFunction({
    activeConfig: configManager,
    stpResourceReference: stpFunctionReference,
    referencedFrom: stpResourceNameOfReferencer
  });
  return {
    DomainName: select(2, split('/', getAtt(cfLogicalNames.lambdaUrl(stpFunctionName), 'FunctionUrl'))),
    Id: awsResourceNames.cloudfrontOriginId(stpFunctionName, cacheBehaviourIndex),
    CustomOriginConfig: {
      OriginProtocolPolicy: 'https-only',
      OriginSSLProtocols: ['TLSv1.2'],
      HTTPSPort: 443
    },
    OriginPath: routePrefix,
    OriginCustomHeaders: (forwardingOptions?.customRequestHeaders || [])
      .map(({ headerName: HeaderName, value: HeaderValue }) => ({ HeaderName, HeaderValue }) as OriginCustomHeader)
      .concat([{ HeaderName: stacktapeCloudfrontHeaders.originType(), HeaderValue: 'function' }])
  };
};

const buildCustomDomainOrigin = ({
  targetCustomOriginProperties,
  routePrefix,
  cacheBehaviourIndex,
  forwardingOptions,
  cachingOptions: _
}: {
  targetCustomOriginProperties: CdnCustomOrigin;
  routePrefix: string | undefined;
  cacheBehaviourIndex: number;
  forwardingOptions: CdnForwardingOptions | undefined;
  cachingOptions: CdnCachingOptions | undefined;
}): Origin => {
  const protocol = targetCustomOriginProperties.protocol || 'HTTPS';

  return {
    DomainName: targetCustomOriginProperties.domainName,
    Id: awsResourceNames.cloudfrontOriginId(targetCustomOriginProperties.domainName, cacheBehaviourIndex),
    CustomOriginConfig: {
      OriginProtocolPolicy: protocol === 'HTTP' ? 'http-only' : 'https-only',
      OriginSSLProtocols: protocol === 'HTTPS' ? ['TLSv1.2'] : undefined,
      HTTPPort: protocol === 'HTTP' ? targetCustomOriginProperties.port || 80 : undefined,
      HTTPSPort: protocol === 'HTTPS' ? targetCustomOriginProperties.port || 443 : undefined
    },
    OriginPath: routePrefix,
    OriginCustomHeaders: (forwardingOptions?.customRequestHeaders || [])
      .map(({ headerName: HeaderName, value: HeaderValue }) => ({ HeaderName, HeaderValue }) as OriginCustomHeader)
      .concat([{ HeaderName: stacktapeCloudfrontHeaders.originType(), HeaderValue: 'custom-origin' }])
  };
};

const buildLoadBalancerOrigin = ({
  stpResourceNameOfReferencer,
  targetLoadBalancerReference,
  routePrefix,
  explicitOriginDomainName,
  cacheBehaviourIndex,
  forwardingOptions,
  cachingOptions: _
}: {
  stpResourceNameOfReferencer: string;
  targetLoadBalancerReference: ApplicationLoadBalancerIntegrationProps;
  routePrefix: string | undefined;
  explicitOriginDomainName: string | undefined;
  cacheBehaviourIndex: number;
  forwardingOptions: CdnForwardingOptions | undefined;
  cachingOptions: CdnCachingOptions | undefined;
}): Origin => {
  const resolvedReference = resolveReferenceToApplicationLoadBalancer(
    targetLoadBalancerReference,
    stpResourceNameOfReferencer,
    undefined,
    true,
    configManager
  );
  const lbOriginProps = determineLoadBalancerOriginProperties(resolvedReference, explicitOriginDomainName);

  return {
    DomainName: lbOriginProps.originDomainName,
    Id: awsResourceNames.cloudfrontOriginId(resolvedReference.loadBalancer.name, cacheBehaviourIndex),
    CustomOriginConfig: {
      OriginProtocolPolicy: lbOriginProps.originProtocol === 'HTTP' ? 'http-only' : 'https-only',
      OriginSSLProtocols: lbOriginProps.originProtocol === 'HTTPS' ? ['TLSv1.2'] : undefined,
      HTTPPort: lbOriginProps.originProtocol === 'HTTP' ? lbOriginProps.originPort : undefined,
      HTTPSPort: lbOriginProps.originProtocol === 'HTTPS' ? lbOriginProps.originPort : undefined
    },
    OriginPath: routePrefix,
    OriginCustomHeaders: (forwardingOptions?.customRequestHeaders || [])
      .map(({ headerName: HeaderName, value: HeaderValue }) => ({ HeaderName, HeaderValue }) as OriginCustomHeader)
      .concat([{ HeaderName: stacktapeCloudfrontHeaders.originType(), HeaderValue: 'application-load-balancer' }])
  };
};

const determineLoadBalancerOriginProperties = (
  listenerReference: StpResolvedLoadBalancerReference,
  originDomainName: string | undefined
): { originDomainName: string | Intrinsic; originProtocol: 'HTTP' | 'HTTPS'; originPort: number } => {
  return {
    originDomainName:
      originDomainName ||
      listenerReference.loadBalancer.customDomains?.[0]?.domainName ||
      domainManager.getDefaultDomainForResource({ stpResourceName: listenerReference.loadBalancer.name }),
    originProtocol: listenerReference.protocol,
    originPort: listenerReference.listenerPort
  };
};

// The config schema and `findInvalidCdnSelector` reject invalid selectors earlier; this guards configs that bypass them.
const resolveCdnSelector = (
  selector: object,
  kind: Parameters<typeof readCdnSelector>[1],
  property: Parameters<typeof readCdnSelector>[2],
  stpResourceName: string
) => {
  const result = readCdnSelector(selector, kind, property);
  if ('error' in result) {
    throw new ExpectedError('CONFIG_VALIDATION', `Error in ${stpResourceName}: ${kind}.${property} ${result.error}`);
  }
  return result;
};

const formatCacheCookiesConfig = (
  cookiesConfig: NonNullable<NonNullable<CdnCachingOptions['cacheKeyParameters']>['cookies']>,
  stpResourceName: string
): CacheCookiesConfig => {
  const { behaviour, names } = resolveCdnSelector(cookiesConfig, 'cacheKeyParameters', 'cookies', stpResourceName);
  return { CookieBehavior: behaviour, Cookies: names };
};

const formatCacheHeadersConfig = (
  headersConfig: NonNullable<NonNullable<CdnCachingOptions['cacheKeyParameters']>['headers']>,
  stpResourceName: string
): CacheHeadersConfig => {
  const { behaviour, names } = resolveCdnSelector(headersConfig, 'cacheKeyParameters', 'headers', stpResourceName);
  return { HeaderBehavior: behaviour, Headers: names };
};

const formatCacheQueryStringConfig = (
  queryStringsConfig: NonNullable<NonNullable<CdnCachingOptions['cacheKeyParameters']>['queryString']>,
  stpResourceName: string
): CacheQueryStringsConfig => {
  const { behaviour, names } = resolveCdnSelector(
    queryStringsConfig,
    'cacheKeyParameters',
    'queryString',
    stpResourceName
  );
  return { QueryStringBehavior: behaviour, QueryStrings: names };
};

const formatOriginRequestCookiesConfig = (
  cookiesConfig: NonNullable<CdnForwardingOptions['cookies']>,
  stpResourceName: string
): OriginRequestCookiesConfig => {
  const { behaviour, names } = resolveCdnSelector(cookiesConfig, 'forwardingOptions', 'cookies', stpResourceName);
  return { CookieBehavior: behaviour, Cookies: names };
};

const formatOriginRequestHeadersConfig = (
  headersConfig: NonNullable<CdnForwardingOptions['headers']>,
  stpResourceName: string
): OriginRequestHeadersConfig => {
  const { behaviour, names } = resolveCdnSelector(headersConfig, 'forwardingOptions', 'headers', stpResourceName);
  return { HeaderBehavior: behaviour, Headers: names };
};

const formatOriginRequestQueryStringConfig = (
  queryStringsConfig: NonNullable<CdnForwardingOptions['queryString']>,
  stpResourceName: string
): OriginRequestQueryStringsConfig => {
  const { behaviour, names } = resolveCdnSelector(
    queryStringsConfig,
    'forwardingOptions',
    'queryString',
    stpResourceName
  );
  return { QueryStringBehavior: behaviour, QueryStrings: names };
};

export const getCloudfrontOriginAccessIdentityResource = (stpResourceNameName: string) =>
  cfnResource('AWS::CloudFront::CloudFrontOriginAccessIdentity', {
    CloudFrontOriginAccessIdentityConfig: { Comment: `${stpResourceNameName} attached distros - Access Identity` }
  });

/**
 * One distribution per apex domain, as in v3: a distribution's index is part of its logical ID, so grouping differently
 * moves aliases between existing distributions, which CloudFront refuses (CNAMEAlreadyExists). Within an apex domain,
 * a different certificate or DNS setting still gets its own distribution.
 */
export const getCloudfrontDistributionConfigs = (cdnCompatibleResource: ResourceWithPresentCdn) => {
  const cloudfrontDistributions: {
    [distributionKey: string]: {
      domains: Set<string>;
      certificateArn: string | undefined;
      disableDns: boolean | undefined;
    };
  } = {};
  // Callers reach this only when the CDN has custom domains; without them they build one default-domain distribution.
  requirePresent(
    cdnCompatibleResource.cdn.customDomains,
    `CDN custom domains of ${cdnCompatibleResource.name}`
  ).forEach((domainConfig) => {
    const certificateArn =
      domainConfig.customCertificateArn || domainManager.getCertificateForDomain(domainConfig.domainName, 'cdn');
    const distributionKey = [
      getApexDomain(domainConfig.domainName),
      certificateArn,
      domainConfig.disableDnsRecordCreation ? 'disable-dns' : 'create-dns'
    ].join('|');
    if (distributionKey in cloudfrontDistributions) {
      cloudfrontDistributions[distributionKey].domains.add(domainConfig.domainName);
    } else {
      cloudfrontDistributions[distributionKey] = {
        disableDns: domainConfig.disableDnsRecordCreation,
        certificateArn,
        domains: new Set([domainConfig.domainName])
      };
    }
  });
  return cloudfrontDistributions;
};

export const getCloudfrontDistributionResource = ({
  cdnCompatibleResource,
  certificateArn,
  defaultOriginType,
  customDomains,
  stpResourceName
}: {
  stpResourceName: string;
  cdnCompatibleResource: ResourceWithPresentCdn;
  defaultOriginType: StpCdnAttachableResourceType;
  customDomains: string[] | undefined;
  certificateArn: string | Intrinsic | undefined;
}) => {
  rejectHostAddedToCacheKey(cdnCompatibleResource);
  let defaultCacheBehaviour;
  switch (defaultOriginType) {
    case 'bucket': {
      defaultCacheBehaviour = buildBucketCacheBehaviour({
        cachingOptions: cdnCompatibleResource.cdn.cachingOptions,
        forwardingOptions: cdnCompatibleResource.cdn.forwardingOptions,
        stpResourceName,
        stpTargetBucketReference: cdnCompatibleResource.nameChain.join('.'),
        disableUrlNormalization:
          cdnCompatibleResource.type === 'bucket' ? cdnCompatibleResource.cdn.disableUrlNormalization : undefined,
        rewriteRoutesForSinglePageApp:
          cdnCompatibleResource.type === 'bucket' ? cdnCompatibleResource.cdn.rewriteRoutesForSinglePageApp : undefined,
        edgeFunctions: cdnCompatibleResource.cdn.edgeFunctions,
        cacheBehaviourIndex: 0
      });
      break;
    }
    case 'http-api-gateway': {
      defaultCacheBehaviour = buildHttpApiGatewayCacheBehaviour({
        cachingOptions: cdnCompatibleResource.cdn.cachingOptions,
        forwardingOptions: cdnCompatibleResource.cdn.forwardingOptions,
        stpResourceName,
        stpHttpApiGatewayReference: cdnCompatibleResource.nameChain.join('.'),
        edgeFunctions: cdnCompatibleResource.cdn.edgeFunctions,
        cacheBehaviourIndex: 0
      });
      break;
    }
    case 'function': {
      defaultCacheBehaviour = buildLambdaFunctionCacheBehaviour({
        cachingOptions: cdnCompatibleResource.cdn.cachingOptions,
        forwardingOptions: cdnCompatibleResource.cdn.forwardingOptions,
        stpResourceName,
        stpLambdaFunctionReference: cdnCompatibleResource.nameChain.join('.'),
        edgeFunctions: cdnCompatibleResource.cdn.edgeFunctions,
        cacheBehaviourIndex: 0
      });
      break;
    }
    case 'application-load-balancer': {
      defaultCacheBehaviour = buildLoadBalancerCacheBehaviour({
        cachingOptions: cdnCompatibleResource.cdn.cachingOptions,
        forwardingOptions: cdnCompatibleResource.cdn.forwardingOptions,
        stpResourceName,
        targetLoadBalancerReference: {
          loadBalancerName: cdnCompatibleResource.nameChain.join('.'),
          listenerPort:
            cdnCompatibleResource.type === 'application-load-balancer'
              ? cdnCompatibleResource.cdn.listenerPort
              : undefined
        } as ApplicationLoadBalancerIntegrationProps,

        edgeFunctions: cdnCompatibleResource.cdn.edgeFunctions,
        cacheBehaviourIndex: 0
      });
      break;
    }
    default: {
      const _originType: never = defaultOriginType;
    }
  }
  const distributionConfig: DistributionConfig = {
    Aliases: customDomains,
    DefaultCacheBehavior: defaultCacheBehaviour,
    CustomErrorResponses: getCustomErrorResponses(cdnCompatibleResource),
    DefaultRootObject:
      cdnCompatibleResource.cdn.indexDocument || defaultOriginType === 'bucket'
        ? normalizePathForCloudfrontDistribution(
            'rootDocument',
            cdnCompatibleResource.cdn.indexDocument || 'index.html'
          )
        : undefined,
    Enabled: true,
    HttpVersion: 'http2and3',
    IPV6Enabled: true,
    CacheBehaviors: getCacheBehavioursForRouteRewrites({
      cdnCompatibleResource
    }),
    Origins: getOriginsForDistribution(cdnCompatibleResource),
    PriceClass: cdnCompatibleResource.cdn.cloudfrontPriceClass,
    ViewerCertificate: {
      MinimumProtocolVersion: certificateArn && 'TLSv1.2_2021',
      AcmCertificateArn: certificateArn,
      CloudFrontDefaultCertificate: !certificateArn ? true : undefined,
      SslSupportMethod: certificateArn && 'sni-only'
    }
  };

  if (cdnCompatibleResource.cdn?.useFirewall) {
    resolveReferenceToFirewall({
      referencedFrom: cdnCompatibleResource.name,
      referencedFromType: cdnCompatibleResource.configParentResourceType as StpCdnAttachableResourceType,
      stpResourceReference: cdnCompatibleResource.cdn.useFirewall
    });
    // although it's called WebACLId, it actually needs the ARN of the firewall
    distributionConfig.WebACLId = getAtt(
      cfLogicalNames.webAppFirewallCustomResource(cdnCompatibleResource.cdn.useFirewall),
      'Arn'
    );
  }

  const resource = cfnResource('AWS::CloudFront::Distribution', {
    DistributionConfig: distributionConfig
  });

  return resource;
};

const getCustomErrorResponses = (cdnCompatibleResource: ResourceWithPresentCdn) => {
  return cdnCompatibleResource.cdn.errorDocument || cdnCompatibleResource.type === 'bucket'
    ? [
        // {
        //   ErrorCode: 403,
        //   ResponseCode: 403,
        //   ResponsePagePath: normalizePathForCloudfrontDistribution(
        //     'errorDocument',
        //     cdnCompatibleResource.cdn.errorDocument || cdnCompatibleResource.cdn.indexDocument || 'index.html'
        //   )
        // },
        {
          ErrorCode: 404,
          ResponseCode: 404,
          ResponsePagePath: normalizePathForCloudfrontDistribution(
            'errorDocument',
            cdnCompatibleResource.type === 'bucket' && cdnCompatibleResource.cdn.rewriteRoutesForSinglePageApp
              ? 'index.html'
              : cdnCompatibleResource.cdn.errorDocument || '404.html'
          )
        }
        // {
        //   ErrorCode: 500,
        //   ResponseCode: 500,
        //   ResponsePagePath: normalizePathForCloudfrontDistribution(
        //     'errorDocument',
        //     cdnCompatibleResource.cdn.errorDocument || cdnCompatibleResource.cdn.indexDocument || 'index.html'
        //   )
        // }
      ]
    : undefined;
};

const resolveCdnAttachableFunction = ({
  stpResourceReferenceOrArn,
  referencedFromType,
  referencedFrom
}: {
  stpResourceReferenceOrArn: string;
  referencedFromType?: StpResourceType;
  referencedFrom: string;
}) => {
  if (
    // if it is a string that is in arn shape
    typeof stpResourceReferenceOrArn === 'string' &&
    stpResourceReferenceOrArn.startsWith('arn:')
  ) {
    if (stpResourceReferenceOrArn.startsWith('arn:aws:lambda')) {
      // @todo add some validation that this is indeed correct arn
      return { edgeLambdaVersionArn: stpResourceReferenceOrArn } as EdgeLambdaReferencedUsingArn;
    }
    return { cloudfrontFunctionArn: stpResourceReferenceOrArn } as CloudfrontFunctionReferencedUsingArn;
  }
  // If it is not a string, we assume it is a structural CloudFormation intrinsic.
  // further we assume we are trying to reference Arn of Cloudfront Function
  // this can change in future, but should not be a breaking change
  if (typeof stpResourceReferenceOrArn !== 'string') {
    return { cloudfrontFunctionArn: stpResourceReferenceOrArn } as CloudfrontFunctionReferencedUsingArn;
  }
  return resolveReferenceToEdgeLambdaFunction({
    stpResourceReference: stpResourceReferenceOrArn,
    referencedFrom,
    referencedFromType
  });
};

const getCustomEdgeFunctionsAssociations = ({
  edgeFunctions,
  stpResourceName
}: {
  edgeFunctions: CdnConfiguration['edgeFunctions'];
  stpResourceName: string;
}) => {
  const edgeLambdaFunctions: LambdaFunctionAssociation[] = [];
  const cloudfrontFunctions: FunctionAssociation[] = [];
  (Object.entries(edgeFunctions || {}) as Entries<EdgeFunctionsConfig>)
    .filter((entry): entry is [keyof EdgeFunctionsConfig, string] => Boolean(entry[1]))
    .forEach(([triggerType, stpFunctionNameOrArn]) => {
      // resolving reference only to check the existence of the function
      const resolvedReference = resolveCdnAttachableFunction({
        stpResourceReferenceOrArn: stpFunctionNameOrArn,
        referencedFrom: stpResourceName
      });
      // @todo add some validations that the cloudfront functions are not used with "origin" event types
      let eventType: 'viewer-request' | 'viewer-response' | 'origin-request' | 'origin-response';
      switch (triggerType) {
        case 'onRequest': {
          eventType = 'viewer-request';
          break;
        }
        case 'onResponse': {
          eventType = 'viewer-response';
          break;
        }
        case 'onOriginRequest': {
          eventType = 'origin-request';
          break;
        }
        case 'onOriginResponse': {
          eventType = 'origin-response';
          break;
        }
        default: {
          const _exhaustiveCheck: never = triggerType;
          throw new UnexpectedError({
            customMessage: `Error in ${stpResourceName}: unknown CDN edge function trigger "${String(triggerType)}".`
          });
        }
      }
      if ((resolvedReference as CloudfrontFunctionReferencedUsingArn).cloudfrontFunctionArn) {
        cloudfrontFunctions.push({
          EventType: eventType,
          FunctionARN: (resolvedReference as CloudfrontFunctionReferencedUsingArn).cloudfrontFunctionArn
        });
      } else {
        edgeLambdaFunctions.push({
          EventType: eventType,
          IncludeBody: eventType === 'viewer-request' || eventType === 'origin-request',
          LambdaFunctionARN:
            (resolvedReference as EdgeLambdaReferencedUsingArn).edgeLambdaVersionArn ||
            getAtt(cfLogicalNames.customResourceEdgeLambda(stpFunctionNameOrArn), 'versionArn')
        });
      }
    });
  return { edgeLambdaFunctions, cloudfrontFunctions };
};

const determineEdgeFunctionAssociationsForBucketCacheBehaviour = ({
  disableUrlNormalization,
  rewriteRoutesForSinglePageApp,
  needsOriginResponseLambda,
  edgeFunctions,
  stpResourceName
}: {
  disableUrlNormalization: boolean | undefined;
  rewriteRoutesForSinglePageApp: boolean | undefined;
  needsOriginResponseLambda: boolean;
  edgeFunctions: CdnConfiguration['edgeFunctions'];
  stpResourceName: string;
}): {
  edgeLambdaFunctions: CacheBehavior['LambdaFunctionAssociations'];
  cloudfrontFunctions: CacheBehavior['FunctionAssociations'];
} => {
  const { cloudfrontFunctions, edgeLambdaFunctions } = getCustomEdgeFunctionsAssociations({
    stpResourceName,
    edgeFunctions
  });
  const filteredPredefinedAssociations: LambdaFunctionAssociation[] = Array.of<LambdaFunctionAssociation>()
    .concat(
      bucketNeedsOriginRequestLambda({ disableUrlNormalization, rewriteRoutesForSinglePageApp, edgeFunctions })
        ? {
            EventType: 'origin-request',
            IncludeBody: false,
            LambdaFunctionARN: getAtt(
              cfLogicalNames.customResourceEdgeLambda(configManager.stacktapeOriginRequestLambdaProps.name),
              'versionArn'
            )
          }
        : []
    )
    .concat(
      needsOriginResponseLambda
        ? [
            {
              EventType: 'origin-response',
              IncludeBody: false,
              LambdaFunctionARN: getAtt(
                cfLogicalNames.customResourceEdgeLambda(configManager.stacktapeOriginResponseLambdaProps.name),
                'versionArn'
              )
            }
          ]
        : []
    )
    .filter(
      ({ EventType }) =>
        ![...cloudfrontFunctions, ...edgeLambdaFunctions].some(
          ({ EventType: AlreadyUsedEventType }) => AlreadyUsedEventType === EventType
        )
    );
  return { cloudfrontFunctions, edgeLambdaFunctions: [...edgeLambdaFunctions, ...filteredPredefinedAssociations] };
};

// const determineLambdaAssociationsForCustomOriginCacheBehaviour = ({
//   cachingOptions,
//   forwardingOptions,
//   targetCustomOriginProperties,
//   edgeFunctions,
//   stpResourceName
// }: {
//   cachingOptions: CdnConfiguration['cachingOptions'] | undefined;
//   forwardingOptions: CdnConfiguration['forwardingOptions'] | undefined;
//   targetCustomOriginProperties: CdnCustomOrigin;
//   edgeFunctions: CdnConfiguration['edgeFunctions'];
//   stpResourceName: string;
// }): CacheBehavior['LambdaFunctionAssociations'] => {
//   const protocol = targetCustomOriginProperties.protocol || 'HTTPS';
//   const customAssociations = getCustomLambdaAssociations({ stpResourceName, edgeFunctions });
//   const filteredPredefinedAssociations: LambdaFunctionAssociation[] = []
//     .concat(
//       isHostHeaderRewriteNeeded({
//         originType: 'custom-origin',
//         cachingOptions,
//         forwardingOptions,
//         originProtocol: protocol
//       })
//         ? {
//             EventType: 'origin-request',
//             IncludeBody: false,
//             LambdaFunctionARN: GetAtt(
//               cfLogicalNames.customResourceEdgeLambda(configManager.stacktapeOriginRequestLambdaProps.name),
//               'versionArn'
//             )
//           }
//         : []
//     )
//     .filter(
//       ({ EventType }) =>
//         !customAssociations.some(({ EventType: AlreadyUsedEventType }) => AlreadyUsedEventType === EventType)
//     );
//   return [...customAssociations, ...filteredPredefinedAssociations];
// };

const buildBucketCacheBehaviour = ({
  cachingOptions,
  forwardingOptions,
  edgeFunctions,
  stpResourceName,
  stpTargetBucketReference,
  disableUrlNormalization,
  rewriteRoutesForSinglePageApp,
  cacheBehaviourIndex
}: {
  cachingOptions: CdnConfiguration['cachingOptions'] | undefined;
  forwardingOptions: CdnConfiguration['forwardingOptions'] | undefined;
  edgeFunctions: CdnConfiguration['edgeFunctions'] | undefined;
  stpResourceName: string;
  stpTargetBucketReference: string;
  disableUrlNormalization: boolean | undefined;
  rewriteRoutesForSinglePageApp: boolean | undefined;
  cacheBehaviourIndex: number;
}) => {
  const { name: stpBucketName } = resolveReferenceToBucket({
    activeConfig: configManager,
    stpResourceReference: stpTargetBucketReference,
    referencedFrom: stpResourceName
  });
  const { cloudfrontFunctions, edgeLambdaFunctions } = determineEdgeFunctionAssociationsForBucketCacheBehaviour({
    disableUrlNormalization,
    rewriteRoutesForSinglePageApp,
    needsOriginResponseLambda: configManager.allBucketsUsingCustomMetadataHeaders.includes(stpBucketName),
    edgeFunctions,
    stpResourceName
  });
  return getCacheBehaviour({
    cachingOptions,
    forwardingOptions,
    stpResourceName,
    stpTargetOriginName: stpBucketName,
    targetOriginType: 'bucket',
    viewerProtocolPolicy: 'redirect-to-https',
    lambdaAssociations: edgeLambdaFunctions,
    functionAssociations: cloudfrontFunctions,
    cacheBehaviourIndex,
    stackName: calculatedStackOverviewManager.context.stackName
  });
};

const buildHttpApiGatewayCacheBehaviour = ({
  cachingOptions,
  forwardingOptions,
  edgeFunctions,
  stpResourceName,
  stpHttpApiGatewayReference,
  cacheBehaviourIndex
}: {
  cachingOptions: CdnConfiguration['cachingOptions'] | undefined;
  forwardingOptions: CdnConfiguration['forwardingOptions'] | undefined;
  edgeFunctions: CdnConfiguration['edgeFunctions'] | undefined;
  stpResourceName: string;
  stpHttpApiGatewayReference: string;
  cacheBehaviourIndex: number;
}) => {
  const { name: stpHttpApiGatewayName } = resolveReferenceToHttpApiGateway({
    activeConfig: configManager,
    stpResourceReference: stpHttpApiGatewayReference,
    referencedFrom: stpResourceName
  });
  const { cloudfrontFunctions, edgeLambdaFunctions } = getCustomEdgeFunctionsAssociations({
    stpResourceName,
    edgeFunctions
  });
  return getCacheBehaviour({
    cachingOptions,
    forwardingOptions,
    stpResourceName,
    stpTargetOriginName: stpHttpApiGatewayName,
    lambdaAssociations: edgeLambdaFunctions,
    functionAssociations: cloudfrontFunctions,
    targetOriginType: 'http-api-gateway',
    viewerProtocolPolicy: 'redirect-to-https',
    cacheBehaviourIndex,
    stackName: calculatedStackOverviewManager.context.stackName
  });
};

const buildLambdaFunctionCacheBehaviour = ({
  cachingOptions,
  forwardingOptions,
  edgeFunctions,
  stpResourceName,
  stpLambdaFunctionReference,
  cacheBehaviourIndex
}: {
  cachingOptions: CdnConfiguration['cachingOptions'] | undefined;
  forwardingOptions: CdnConfiguration['forwardingOptions'] | undefined;
  edgeFunctions: CdnConfiguration['edgeFunctions'] | undefined;
  stpResourceName: string;
  stpLambdaFunctionReference: string;
  cacheBehaviourIndex: number;
}) => {
  const { name: stpLambdaFunctionName } = resolveReferenceToLambdaFunction({
    activeConfig: configManager,
    stpResourceReference: stpLambdaFunctionReference,
    referencedFrom: stpResourceName
  });
  const { cloudfrontFunctions, edgeLambdaFunctions } = getCustomEdgeFunctionsAssociations({
    stpResourceName,
    edgeFunctions
  });

  return getCacheBehaviour({
    cachingOptions,
    forwardingOptions,
    stpResourceName,
    stpTargetOriginName: stpLambdaFunctionName,
    lambdaAssociations: edgeLambdaFunctions,
    functionAssociations: cloudfrontFunctions,
    targetOriginType: 'function',
    viewerProtocolPolicy: 'redirect-to-https',
    cacheBehaviourIndex,
    stackName: calculatedStackOverviewManager.context.stackName
  });
};

const buildLoadBalancerCacheBehaviour = ({
  cachingOptions,
  forwardingOptions,
  edgeFunctions,
  stpResourceName,
  targetLoadBalancerReference,
  cacheBehaviourIndex
}: {
  cachingOptions: CdnConfiguration['cachingOptions'] | undefined;
  forwardingOptions: CdnConfiguration['forwardingOptions'] | undefined;
  edgeFunctions: CdnConfiguration['edgeFunctions'] | undefined;
  stpResourceName: string;
  targetLoadBalancerReference: ApplicationLoadBalancerIntegrationProps;
  cacheBehaviourIndex: number;
}) => {
  const resolvedLbReference = resolveReferenceToApplicationLoadBalancer(
    targetLoadBalancerReference,
    stpResourceName,
    undefined,
    true,
    configManager
  );

  const { cloudfrontFunctions, edgeLambdaFunctions } = getCustomEdgeFunctionsAssociations({
    stpResourceName,
    edgeFunctions
  });

  return getCacheBehaviour({
    cachingOptions,
    forwardingOptions,
    stpResourceName,
    stpTargetOriginName: resolvedLbReference.loadBalancer.name,
    lambdaAssociations: edgeLambdaFunctions,
    functionAssociations: cloudfrontFunctions,
    targetOriginType: 'application-load-balancer',
    viewerProtocolPolicy: 'redirect-to-https',
    cacheBehaviourIndex,
    stackName: calculatedStackOverviewManager.context.stackName
  });
};

const buildCustomOriginCacheBehaviour = ({
  cachingOptions,
  forwardingOptions,
  edgeFunctions,
  stpResourceName,
  targetCustomOriginProperties,
  cacheBehaviourIndex
}: {
  cachingOptions: CdnConfiguration['cachingOptions'] | undefined;
  forwardingOptions: CdnConfiguration['forwardingOptions'] | undefined;
  edgeFunctions: CdnConfiguration['edgeFunctions'] | undefined;
  stpResourceName: string;
  targetCustomOriginProperties: CdnCustomOrigin;
  cacheBehaviourIndex: number;
}) => {
  const { cloudfrontFunctions, edgeLambdaFunctions } = getCustomEdgeFunctionsAssociations({
    stpResourceName,
    edgeFunctions
  });
  return getCacheBehaviour({
    cachingOptions,
    forwardingOptions,
    stpResourceName,
    stpTargetOriginName: targetCustomOriginProperties.domainName,
    lambdaAssociations: edgeLambdaFunctions,
    functionAssociations: cloudfrontFunctions,
    targetOriginType: 'custom-origin',
    viewerProtocolPolicy: 'redirect-to-https',
    cacheBehaviourIndex,
    stackName: calculatedStackOverviewManager.context.stackName
  });
};

const getCacheBehaviour = ({
  cachingOptions,
  forwardingOptions,
  stpResourceName,
  stpTargetOriginName,
  targetOriginType,
  viewerProtocolPolicy,
  lambdaAssociations,
  functionAssociations,
  // default cache behaviour has index 0. route rewrite behaviours start with 1.
  cacheBehaviourIndex,
  stackName
}: {
  cachingOptions: CdnConfiguration['cachingOptions'];
  forwardingOptions: CdnConfiguration['forwardingOptions'];
  stpResourceName: string;
  stpTargetOriginName: string;
  targetOriginType: StpCdnOriginTargetableByRouteRewrite;
  viewerProtocolPolicy: CacheBehavior['ViewerProtocolPolicy'];
  lambdaAssociations?: CacheBehavior['LambdaFunctionAssociations'];
  functionAssociations?: CacheBehavior['FunctionAssociations'];
  cacheBehaviourIndex: number;
  stackName: string;
}) => {
  return {
    AllowedMethods:
      forwardingOptions?.allowedMethods ||
      (targetOriginType === 'bucket'
        ? ['GET', 'HEAD', 'OPTIONS']
        : ['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'POST', 'DELETE']),
    CachedMethods: cachingOptions?.cacheMethods ||
      forwardingOptions?.allowedMethods?.filter((method) => ['GET', 'HEAD', 'OPTIONS'].includes(method)) || [
        'GET',
        'HEAD',
        'OPTIONS'
      ],
    CachePolicyId:
      cachingOptions?.cachePolicyId ||
      ref(
        cachingOptions &&
          isCustomCachePolicyNeeded({ cachingOptions, originType: targetOriginType, stpResourceName, stackName })
          ? cfLogicalNames.cloudfrontCustomCachePolicy(
              stpResourceName,
              getCachePolicyHash({ cachingOptions, originType: targetOriginType, stpResourceName, stackName })
            )
          : cfLogicalNames.cloudfrontDefaultCachePolicy(targetOriginType === 'bucket' ? 'DefStatic' : 'DefDynamic')
      ),
    Compress: !cachingOptions?.disableCompression,
    OriginRequestPolicyId:
      forwardingOptions?.originRequestPolicyId ||
      ref(
        forwardingOptions &&
          isCustomOriginRequestPolicyNeeded({
            forwardingOptions,
            originType: targetOriginType,
            stackName
          })
          ? cfLogicalNames.cloudfrontCustomOriginRequestPolicy(
              stpResourceName,
              getOriginRequestPolicyHash({
                forwardingOptions,
                originType: targetOriginType,
                stpResourceName,
                stackName
              })
            )
          : cfLogicalNames.cloudfrontDefaultOriginRequestPolicy(
              targetOriginType === 'bucket' ? 'DefStatic' : 'DefDynamic'
            )
      ),
    TargetOriginId: awsResourceNames.cloudfrontOriginId(stpTargetOriginName, cacheBehaviourIndex),
    ViewerProtocolPolicy: viewerProtocolPolicy,
    LambdaFunctionAssociations: lambdaAssociations,
    FunctionAssociations: functionAssociations
  };
};

const getCacheBehavioursForRouteRewrites = ({
  cdnCompatibleResource
}: {
  cdnCompatibleResource: ResourceWithPresentCdn;
}): CacheBehavior[] | undefined => {
  return cdnCompatibleResource.cdn.routeRewrites?.map((routeRewrite, index) => {
    // const routeRewriteType = determineTypeOfRouteRewrite(routeRewrite, stpResourceName);
    const cacheBehaviourIndex = index + 1;
    if (routeRewrite.routeTo?.type === 'bucket' || (!routeRewrite.routeTo && cdnCompatibleResource.type === 'bucket')) {
      return {
        ...buildBucketCacheBehaviour({
          cachingOptions: routeRewrite.cachingOptions,
          forwardingOptions: routeRewrite.forwardingOptions,
          stpResourceName: cdnCompatibleResource.name,
          stpTargetBucketReference: !routeRewrite.routeTo
            ? cdnCompatibleResource.nameChain.join('.')
            : (routeRewrite.routeTo as CdnBucketRoute).properties.bucketName,
          disableUrlNormalization: (routeRewrite.routeTo as CdnBucketRoute)?.properties.disableUrlNormalization,
          rewriteRoutesForSinglePageApp: false,
          edgeFunctions: routeRewrite.edgeFunctions,
          cacheBehaviourIndex
        }),
        PathPattern: routeRewrite.path
      };
    }
    if (
      routeRewrite.routeTo?.type === 'application-load-balancer' ||
      (!routeRewrite.routeTo && cdnCompatibleResource.type === 'application-load-balancer')
    ) {
      return {
        ...buildLoadBalancerCacheBehaviour({
          cachingOptions: routeRewrite.cachingOptions,
          forwardingOptions: routeRewrite.forwardingOptions,
          stpResourceName: cdnCompatibleResource.name,
          targetLoadBalancerReference: (!routeRewrite.routeTo &&
          cdnCompatibleResource.type === 'application-load-balancer'
            ? {
                loadBalancerName: cdnCompatibleResource.nameChain.join('.'),
                listenerPort: cdnCompatibleResource.cdn.listenerPort
              }
            : {
                loadBalancerName: (routeRewrite.routeTo as CdnLoadBalancerRoute).properties.loadBalancerName,
                listenerPort: (routeRewrite.routeTo as CdnLoadBalancerRoute).properties.listenerPort
              }) as ApplicationLoadBalancerIntegrationProps,
          edgeFunctions: routeRewrite.edgeFunctions,
          cacheBehaviourIndex
        }),
        PathPattern: routeRewrite.path
      };
    }
    if (
      routeRewrite.routeTo?.type === 'http-api-gateway' ||
      (!routeRewrite.routeTo && cdnCompatibleResource.type === 'http-api-gateway')
    ) {
      return {
        ...buildHttpApiGatewayCacheBehaviour({
          cachingOptions: routeRewrite.cachingOptions,
          forwardingOptions: routeRewrite.forwardingOptions,
          stpResourceName: cdnCompatibleResource.name,
          stpHttpApiGatewayReference: !routeRewrite.routeTo
            ? cdnCompatibleResource.nameChain.join('.')
            : (routeRewrite.routeTo as CdnHttpApiGatewayRoute).properties.httpApiGatewayName,
          edgeFunctions: routeRewrite.edgeFunctions,
          cacheBehaviourIndex
        }),
        PathPattern: routeRewrite.path
      };
    }
    if (
      routeRewrite.routeTo?.type === 'function' ||
      (!routeRewrite.routeTo && cdnCompatibleResource.type === 'function')
    ) {
      return {
        ...buildLambdaFunctionCacheBehaviour({
          cachingOptions: routeRewrite.cachingOptions,
          forwardingOptions: routeRewrite.forwardingOptions,
          stpResourceName: cdnCompatibleResource.name,
          stpLambdaFunctionReference: !routeRewrite.routeTo
            ? cdnCompatibleResource.nameChain.join('.')
            : (routeRewrite.routeTo as CdnLambdaFunctionRoute).properties.functionName,
          edgeFunctions: routeRewrite.edgeFunctions,
          cacheBehaviourIndex
        }),
        PathPattern: routeRewrite.path
      };
    }
    if (routeRewrite.routeTo?.type === 'custom-origin') {
      return {
        ...buildCustomOriginCacheBehaviour({
          cachingOptions: routeRewrite.cachingOptions,
          forwardingOptions: routeRewrite.forwardingOptions,
          stpResourceName: cdnCompatibleResource.name,
          targetCustomOriginProperties: routeRewrite.routeTo.properties,
          edgeFunctions: routeRewrite.edgeFunctions,
          cacheBehaviourIndex
        }),
        PathPattern: routeRewrite.path
      };
    }
    throw new Error(
      `Invalid cdn route rewrite shape in "${cdnCompatibleResource.nameChain.join('.')}".\n${JSON.stringify(
        routeRewrite,
        null,
        2
      )}`
    );
  });
};

const normalizePathForCloudfrontDistribution = (type: 'rootDocument' | 'errorDocument', path: string) => {
  if (type === 'rootDocument') {
    if (path.startsWith('/')) {
      return path.slice(1);
    }
    return path;
  }
  if (type === 'errorDocument') {
    if (!path.startsWith('/')) {
      return `/${path}`;
    }
    return path;
  }
};

export const getCloudfrontDnsRecord = (
  domainName: string,
  resource: StpCdnCompatibleResource,
  cloudfrontDistributionIndex: number
) =>
  cfnResource('AWS::Route53::RecordSet', {
    Name: domainName,
    Type: 'A',
    AliasTarget: {
      DNSName: getAtt(
        cfLogicalNames.cloudfrontDistribution(
          (isCompositeWebResourceType(resource.configParentResourceType)
            ? configManager.findImmediateParent({ nameChain: resource.nameChain })
            : resource
          ).name,
          cloudfrontDistributionIndex
        ),
        'DomainName'
      ),
      EvaluateTargetHealth: false,
      HostedZoneId: 'Z2FDTNDATAQYW2'
    },
    HostedZoneId: requirePresent(
      domainManager.getDomainStatus(domainName).hostedZoneInfo?.HostedZone?.Id,
      `hosted zone ID of ${domainName}`
    )
  });

// const getSimplifiedDomainName = (fullDomainName: string) => {
//   const splittedDomainName = fullDomainName.split('.');
//   if (splittedDomainName.length === 2) {
//     return fullDomainName;
//   }
//   return ['*', ...splittedDomainName.slice(-2)].join('.');
// };

export const getCdnDefaultDomainCustomResource = ({
  resource,
  domainName
}: {
  resource: StpCdnCompatibleResource;
  domainName: string;
}) => {
  return getStpServiceCustomResource<'defaultDomain'>({
    defaultDomain: {
      domainName:
        domainName ||
        domainManager.getDefaultDomainForResource({
          stpResourceName: resource.name,
          cdn: true
        }),
      targetInfo: {
        domainName: getAtt(
          cfLogicalNames.cloudfrontDistribution(
            (isCompositeWebResourceType(resource.configParentResourceType)
              ? configManager.findImmediateParent({ nameChain: resource.nameChain })
              : resource
            ).name,
            0
          ),
          'DomainName'
        ),
        hostedZoneId: 'Z2FDTNDATAQYW2'
      },
      version: domainManager.defaultDomainsInfo.version
    }
  });
};
