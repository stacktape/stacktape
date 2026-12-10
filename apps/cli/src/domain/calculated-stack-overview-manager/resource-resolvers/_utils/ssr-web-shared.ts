import type { StackInfoMapResource } from '@domain-services/stack-info/types';
import type { StacktapeResourceReferenceableParam } from '@domain-services/config-manager/resolved-types/resources';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type {
  CacheBehavior,
  DistributionConfig,
  FunctionAssociation,
  Origin,
  OriginCustomHeader
} from '@stacktape/cloudformation/resources/aws-cloudfront-distribution';
import type {
  CachePolicyConfig,
  ParametersInCacheKeyAndForwardedToOrigin
} from '@stacktape/cloudformation/resources/aws-cloudfront-cachepolicy';
import { cfnResource, type KnownCloudFormationResource } from '@stacktape/cloudformation/resource';

import { readdir as readdirRecursive } from 'node:fs/promises';
import { join } from 'node:path';
import { tuiManager } from '@application-services/tui-manager';
import { usesVinxiAppConfig } from '@domain-services/config-manager/utils/ssr-webs';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { templateManager } from '@domain-services/template-manager';
import { getAtt } from '@stacktape/cloudformation/intrinsics';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import {
  SSR_ORIGIN_GRACE_UNTIL_ENV,
  SSR_ORIGIN_SECRET_ENV,
  SSR_ORIGIN_VERIFY_HEADER,
  SSR_ORIGINAL_URI_HEADER
} from '@stacktape/packaging/web/constants';
import { PARENT_IDENTIFIER_SHARED_GLOBAL } from 'src/config/constants';
import { readdir, stat, pathExists } from 'fs-extra';
import { getStpServiceCustomResource } from './custom-resource';

export const getStaticAssetCachePathPatterns = async (assetsDirectoryPath: string) => {
  const assetsDirContents = (await readdir(assetsDirectoryPath)).sort();
  return Promise.all(
    assetsDirContents.map(async (item) =>
      stat(join(assetsDirectoryPath, item)).then((info) => (info.isDirectory() ? `${item}/*` : item))
    )
  );
};

/** AWS managed `SecurityHeadersPolicy`. */
export const SECURITY_HEADERS_RESPONSE_POLICY_ID = '67f7725c-6f97-4210-82d7-5512b31e9d03';

/** CloudFront Functions accept at most 10 KB of code. */
const MAX_ROUTING_FUNCTION_BYTES = 10_000;
/** How long a function switching to origin verification accepts requests without the secret. */
const ORIGIN_VERIFY_GRACE_PERIOD_MS = 60 * 60 * 1000;

/**
 * What the bucket holds, as the CDN routing function needs it to turn a URL into a bucket key.
 *
 * - `entries` are the top-level files and directories: only paths under them try the bucket. `'all'` when unknown or
 *   too many to inline; then every GET and HEAD request tries the bucket first.
 * - A page is either `<path>/index.html` or `<path>.html`. `fileFormat` is the format most pages use. `pages` lists the
 *   pages the function can't infer (`true` for `<path>.html`): those built in the other format, and those whose name
 *   contains a dot (`/docs/v1.2`), which would otherwise be taken for files.
 * - `extensionlessFiles` are files whose name has no extension (`/LICENSE`); they are served as they are.
 */
export type SsrWebStaticRouting = {
  entries: string[] | 'all';
  fileFormat: boolean;
  pages: Record<string, boolean>;
  extensionlessFiles: string[];
};

const ERROR_PAGE_FILES = new Set(['/404.html', '/500.html']);

/** Reads the static routing of a built SSR web from its bucket content. Without the build output, routes everything. */
export const getSsrWebStaticRouting = async ({
  bucketContentPath,
  hashedAssetDirectory
}: {
  bucketContentPath: string;
  hashedAssetDirectory: string;
}): Promise<SsrWebStaticRouting> => {
  if (!(await pathExists(bucketContentPath))) {
    return { entries: 'all', fileFormat: false, pages: {}, extensionlessFiles: [] };
  }
  // `about.html` is reached as `/about`.
  const entries = [
    ...new Set(
      (await readdir(bucketContentPath))
        .filter((entry) => entry !== hashedAssetDirectory)
        .flatMap((entry) => (entry.endsWith('.html') ? [entry, entry.slice(0, -'.html'.length)] : [entry]))
    )
  ].sort();
  const files = (await readdirRecursive(bucketContentPath, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name).slice(bucketContentPath.length).replaceAll('\\', '/').replace(/^\/?/, '/')
    )
    .filter((path) => !path.startsWith(`/${hashedAssetDirectory}/`))
    .sort();
  const directoryPages = new Set<string>();
  const filePages = new Set<string>();
  const extensionlessFiles: string[] = [];
  for (const path of files) {
    const fileName = path.slice(path.lastIndexOf('/') + 1);
    if (fileName === 'index.html') {
      if (path !== '/index.html') directoryPages.add(path.slice(0, -'/index.html'.length));
    } else if (fileName.endsWith('.html')) {
      if (!ERROR_PAGE_FILES.has(path)) filePages.add(path.slice(0, -'.html'.length));
    } else if (!fileName.includes('.')) {
      extensionlessFiles.push(path);
    }
  }
  const fileFormat = filePages.size > directoryPages.size;
  const pages: Record<string, boolean> = {};
  // A page built both ways is served in the default format.
  for (const page of new Set([...directoryPages, ...filePages])) {
    const isFilePage = filePages.has(page) && (fileFormat || !directoryPages.has(page));
    if (isFilePage !== fileFormat || page.slice(page.lastIndexOf('/') + 1).includes('.')) {
      pages[page] = isFilePage;
    }
  }
  return { entries, fileFormat, pages, extensionlessFiles };
};

/** A regular expression matching what a CloudFront path pattern (`api/*`, `/images/*.jpg`) matches. */
const pathPatternToRegExp = (pathPattern: string) => {
  const pattern = pathPattern.startsWith('/') ? pathPattern : `/${pathPattern}`;
  const source = pattern
    .split('')
    .map((character) =>
      character === '*' ? '.*' : character === '?' ? '.' : character.replace(/[.+^${}()|[\]\\/]/g, '\\$&')
    )
    .join('');
  return `/^${source}$/`;
};

const toLookup = (values: string[]) => JSON.stringify(Object.fromEntries(values.map((value) => [value, 1])));

/**
 * The viewer-request CloudFront Function of an SSR web.
 *
 * It passes the viewer's host on in `x-forwarded-host`, which the server wrappers use to build the request URL.
 *
 * A GET or HEAD request for a path the bucket may hold (its first segment is a top-level bucket entry) is sent to an
 * origin group: the bucket first, the server function when the bucket answers 403 or 404. Prerendered pages and
 * `public/` files are then served and cached from the bucket, and on-demand routes under the same directory still
 * reach the server. Page paths are rewritten to their bucket keys (`/about` to `/about/index.html` or `/about.html`),
 * and the original path travels in a header the server wrapper restores it from. The header is part of the cache key,
 * so `/about` and `/about/` never share a server response. A viewer cannot set it: the function removes it from every
 * request.
 *
 * Behaviors whose cache policy can't include that header (`filesOnlyPathPatterns`) try the bucket only for files,
 * whose bucket key is their path. Requests other than GET and HEAD, and paths CloudFront would normalize (`//`, `/./`,
 * `/../`), go to the server function, the behavior's own origin, unchanged.
 */
export const getSsrWebRoutingFunctionCode = ({
  routing,
  bucketOriginId,
  serverOriginId,
  filesOnlyPathPatterns = []
}: {
  routing: SsrWebStaticRouting | undefined;
  bucketOriginId?: string;
  serverOriginId?: string;
  filesOnlyPathPatterns?: string[];
}) => {
  const forwardHost = `  request.headers['x-forwarded-host'] = { value: request.headers.host.value };
  delete request.headers['${SSR_ORIGINAL_URI_HEADER}'];`;
  if (!routing || !bucketOriginId || !serverOriginId) {
    return `function handler(event) {
  var request = event.request;
${forwardHost}
  return request;
}
`;
  }
  return `import cf from 'cloudfront';

var ALL_STATIC = ${routing.entries === 'all'};
var STATIC_ENTRIES = ${routing.entries === 'all' ? '{}' : toLookup(routing.entries)};
var FILE_FORMAT = ${routing.fileFormat};
var PAGES = ${JSON.stringify(routing.pages)};
var EXTENSIONLESS_FILES = ${toLookup(routing.extensionlessFiles)};
var FILES_ONLY = [${filesOnlyPathPatterns.map(pathPatternToRegExp).join(', ')}];
var BUCKET_ORIGIN_ID = ${JSON.stringify(bucketOriginId)};
var SERVER_ORIGIN_ID = ${JSON.stringify(serverOriginId)};
var NORMALIZED_BY_CLOUDFRONT = /\\/\\/|\\\\|(^|\\/)\\.\\.?(\\/|$)/;

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch (e) {
    return undefined;
  }
}

function mayBeStatic(path) {
  if (ALL_STATIC || path === '/') return true;
  var end = path.indexOf('/', 1);
  return STATIC_ENTRIES[end === -1 ? path.substring(1) : path.substring(1, end)] === 1;
}

function filesOnly(uri, path) {
  for (var i = 0; i < FILES_ONLY.length; i++) {
    if (FILES_ONLY[i].test(uri) || FILES_ONLY[i].test(path)) return true;
  }
  return false;
}

function trimSlash(value) {
  return value.length > 1 && value.endsWith('/') ? value.substring(0, value.length - 1) : value;
}

// The bucket key of a path, or undefined when it is a page and only files may be rewritten.
function bucketKey(uri, path, onlyFiles) {
  if (EXTENSIONLESS_FILES[path] === 1) return uri;
  var listedFormat = PAGES[trimSlash(path)];
  if (listedFormat === undefined && !uri.endsWith('/') && uri.substring(uri.lastIndexOf('/') + 1).indexOf('.') !== -1) {
    return uri;
  }
  if (onlyFiles) return undefined;
  var page = trimSlash(uri);
  if (page === '/') return '/index.html';
  var fileFormat = listedFormat === undefined ? FILE_FORMAT : listedFormat;
  return fileFormat ? page + '.html' : page + '/index.html';
}

function handler(event) {
  var request = event.request;
${forwardHost}
  var uri = request.uri;
  var path = decode(uri);
  if (
    (request.method !== 'GET' && request.method !== 'HEAD') ||
    path === undefined ||
    NORMALIZED_BY_CLOUDFRONT.test(uri) ||
    NORMALIZED_BY_CLOUDFRONT.test(path) ||
    !mayBeStatic(path)
  ) {
    return request;
  }
  var key = bucketKey(uri, path, filesOnly(uri, path));
  if (key === undefined) return request;
  if (key !== uri) request.headers['${SSR_ORIGINAL_URI_HEADER}'] = { value: uri };
  request.uri = key;
  cf.createRequestOriginGroup({
    originIds: [{ originId: BUCKET_ORIGIN_ID }, { originId: SERVER_ORIGIN_ID }],
    failoverCriteria: { statusCodes: [403, 404] }
  });
  return request;
}
`;
};

/**
 * The routing function's code, within CloudFront Functions' size limit. When the bucket's routes don't fit, the
 * function routes every path under the bucket, then leaves out listed pages and extensionless files; `dropped` lists
 * the paths the server function then answers instead of the bucket.
 */
export const fitSsrWebRoutingFunctionCode = (props: Parameters<typeof getSsrWebRoutingFunctionCode>[0]) => {
  const routing = props.routing && { ...props.routing, pages: { ...props.routing.pages } };
  const dropped: string[] = [];
  const size = () => Buffer.byteLength(getSsrWebRoutingFunctionCode({ ...props, routing }));
  if (!routing || size() <= MAX_ROUTING_FUNCTION_BYTES) {
    return { code: getSsrWebRoutingFunctionCode({ ...props, routing }), dropped };
  }
  routing.entries = 'all';
  const hasDottedName = (page: string) => page.slice(page.lastIndexOf('/') + 1).includes('.');
  // Pages in the minority format go first: the rest of their format still works.
  const removable = [
    ...Object.keys(routing.pages).filter((page) => !hasDottedName(page)),
    ...Object.keys(routing.pages).filter(hasDottedName),
    ...routing.extensionlessFiles
  ].reverse();
  const extensionlessFiles = new Set(routing.extensionlessFiles);
  let excess = size() - MAX_ROUTING_FUNCTION_BYTES;
  while (excess > 0 && removable.length) {
    // Remove about as many entries as the excess, then measure again.
    while (excess > 0 && removable.length) {
      const path = removable.pop()!;
      if (extensionlessFiles.has(path)) extensionlessFiles.delete(path);
      else delete routing.pages[path];
      dropped.push(path);
      excess -= Buffer.byteLength(JSON.stringify(path)) + 3;
    }
    routing.extensionlessFiles = [...extensionlessFiles];
    excess = size() - MAX_ROUTING_FUNCTION_BYTES;
  }
  if (excess > 0) {
    return { code: getSsrWebRoutingFunctionCode({ ...props, routing: undefined }), dropped: ['/*'] };
  }
  return { code: getSsrWebRoutingFunctionCode({ ...props, routing }), dropped };
};

/**
 * Creates the viewer-request CloudFront Function of an SSR web. Its code is finished by
 * {@link getSsrWebDistributionTemplateOverride} once the distribution's origins and the build output are known.
 */
export const getSsrWebRoutingCloudfrontFunction = (resourceName: string, awsResourceName: string) => {
  return cfnResource('AWS::CloudFront::Function', {
    Name: awsResourceName,
    AutoPublish: true,
    FunctionCode: getSsrWebRoutingFunctionCode({ routing: undefined }),
    FunctionConfig: {
      Comment: resourceName,
      Runtime: 'cloudfront-js-2.0'
    }
  });
};

/**
 * Adds the stack's CDN origin secret once. CloudFront sends it to every server function origin, and the functions
 * reject requests without it, so the function URLs can't be used to skip the CDN. The value is generated at the first
 * deployment and never shown.
 */
export const ensureCdnOriginSecret = () => {
  const cfLogicalName = cfLogicalNames.customResourceCdnOriginSecret();
  if (!templateManager.getCfResourceFromTemplate(cfLogicalName)) {
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName,
      nameChain: [PARENT_IDENTIFIER_SHARED_GLOBAL],
      resource: getStpServiceCustomResource<'generatedSecret'>({ generatedSecret: { purpose: 'cdn-origin' } })
    });
  }
};

const getCdnOriginSecret = () => getAtt(cfLogicalNames.customResourceCdnOriginSecret(), 'value');

/**
 * Makes a server function require the CDN origin secret. A function deployed before verification existed keeps
 * accepting requests without the secret for an hour, while CloudFront edges switch to the new origin configuration.
 */
export const addOriginVerificationToFunction = ({
  template,
  lambdaCfLogicalName
}: {
  template: CloudFormationTemplate;
  lambdaCfLogicalName: string;
}) => {
  const lambda = template.Resources[lambdaCfLogicalName] as KnownCloudFormationResource<'AWS::Lambda::Function'>;
  const environment = (lambda.Properties.Environment ??= {}) as { Variables?: Record<string, unknown> };
  const variables = (environment.Variables ??= {});
  variables[SSR_ORIGIN_SECRET_ENV] = getCdnOriginSecret();
  const deployedLambda = templateManager.oldTemplate.Resources[lambdaCfLogicalName] as
    | KnownCloudFormationResource<'AWS::Lambda::Function'>
    | undefined;
  const deployedVariables = (deployedLambda?.Properties?.Environment as { Variables?: Record<string, unknown> })
    ?.Variables;
  if (deployedLambda && !deployedVariables?.[SSR_ORIGIN_SECRET_ENV]) {
    variables[SSR_ORIGIN_GRACE_UNTIL_ENV] = String(Date.now() + ORIGIN_VERIFY_GRACE_PERIOD_MS);
  } else {
    delete variables[SSR_ORIGIN_GRACE_UNTIL_ENV];
  }
};

/** Returns the CloudFront distributions a resource's CDN synthesized, in order. */
export const getResourceDistributions = (template: CloudFormationTemplate, resourceName: string) => {
  const distributions: DistributionConfig[] = [];
  for (let distributionIndex = 0; ; distributionIndex += 1) {
    const distribution = template.Resources[cfLogicalNames.cloudfrontDistribution(resourceName, distributionIndex)] as
      | KnownCloudFormationResource<'AWS::CloudFront::Distribution'>
      | undefined;
    if (!distribution) {
      return distributions;
    }
    distributions.push(distribution.Properties.DistributionConfig as DistributionConfig);
  }
};

const getBehaviors = (distribution: DistributionConfig) => [
  distribution.DefaultCacheBehavior as CacheBehavior,
  ...((distribution.CacheBehaviors as CacheBehavior[] | undefined) ?? [])
];

/**
 * Sends the origin secret to the function URL origins of the given functions in every distribution, and attaches a
 * response headers policy to every behavior when one is configured.
 */
export const applyWebDistributionSettings = ({
  distributions,
  verifiedFunctionNames,
  responseHeadersPolicyId
}: {
  distributions: DistributionConfig[];
  verifiedFunctionNames: string[];
  responseHeadersPolicyId: string | undefined;
}) => {
  const functionUrlReferences = verifiedFunctionNames.map((name) => `"${cfLogicalNames.lambdaUrl(name)}"`);
  for (const distribution of distributions) {
    for (const origin of distribution.Origins as Origin[]) {
      const domainName = JSON.stringify(origin.DomainName);
      if (!functionUrlReferences.some((reference) => domainName.includes(reference))) {
        continue;
      }
      const headers = (origin.OriginCustomHeaders ?? []) as OriginCustomHeader[];
      origin.OriginCustomHeaders = [
        ...headers.filter(({ HeaderName }) => HeaderName !== SSR_ORIGIN_VERIFY_HEADER),
        { HeaderName: SSR_ORIGIN_VERIFY_HEADER, HeaderValue: getCdnOriginSecret() as unknown as string }
      ];
    }
    if (responseHeadersPolicyId) {
      for (const behavior of getBehaviors(distribution)) {
        behavior.ResponseHeadersPolicyId = responseHeadersPolicyId;
      }
    }
  }
};

/** The response headers policy a web's `cdn` settings ask for. */
export const getResponseHeadersPolicyId = (cdn: { securityHeaders?: boolean; responseHeadersPolicyId?: string } = {}) =>
  cdn.responseHeadersPolicyId ?? (cdn.securityHeaders ? SECURITY_HEADERS_RESPONSE_POLICY_ID : undefined);

/**
 * Adds a header to the cache key of a cache policy this template defines. Managed policies are left as they are.
 * Returns whether the policy keys on the header.
 */
const addHeaderToCachePolicy = ({
  template,
  cachePolicyId,
  headerName
}: {
  template: CloudFormationTemplate;
  cachePolicyId: unknown;
  headerName: string;
}) => {
  const policyLogicalName = (cachePolicyId as { Ref?: string } | undefined)?.Ref;
  const policy = policyLogicalName
    ? (template.Resources[policyLogicalName] as KnownCloudFormationResource<'AWS::CloudFront::CachePolicy'> | undefined)
    : undefined;
  if (policy?.Type !== 'AWS::CloudFront::CachePolicy') {
    return false;
  }
  const parameters = (policy.Properties.CachePolicyConfig as CachePolicyConfig)
    .ParametersInCacheKeyAndForwardedToOrigin as ParametersInCacheKeyAndForwardedToOrigin;
  const headersConfig = parameters.HeadersConfig as { HeaderBehavior: string; Headers?: string[] };
  if (headersConfig.HeaderBehavior === 'none') {
    parameters.HeadersConfig = { HeaderBehavior: 'whitelist', Headers: [headerName] };
  } else if (headersConfig.HeaderBehavior === 'whitelist' && !headersConfig.Headers?.includes(headerName)) {
    headersConfig.Headers = [...(headersConfig.Headers ?? []), headerName];
  }
  return true;
};

/**
 * Finishes the CDN of an SSR web: the routing function's code, the original-path header in the cache key of the
 * behaviors it routes (so `/about` and `/about/`, which share a bucket key, don't share a server response), the origin
 * secret and the response headers policy.
 */
export const getSsrWebDistributionTemplateOverride =
  ({
    resourceName,
    routingFunctionCfLogicalName,
    serverFunctionName,
    hashedAssetDirectory,
    bucketContentPath,
    responseHeadersPolicyId
  }: {
    resourceName: string;
    routingFunctionCfLogicalName: string;
    serverFunctionName: string;
    hashedAssetDirectory: string;
    bucketContentPath: string;
    responseHeadersPolicyId: string | undefined;
  }) =>
  async (template: CloudFormationTemplate) => {
    const distributions = getResourceDistributions(template, resourceName);
    if (!distributions.length) {
      return;
    }
    const serverOriginId = (distributions[0].DefaultCacheBehavior as CacheBehavior).TargetOriginId as string;
    const bucketOriginId = getBehaviors(distributions[0]).find(
      ({ PathPattern }) => PathPattern === `${hashedAssetDirectory}/*`
    )?.TargetOriginId as string | undefined;

    // Behaviors whose cache policy can't key on the original path (managed or user-supplied policies) only serve files
    // from the bucket: rewriting their page paths would let `/about` and `/about/` share one cached server response.
    const filesOnlyPathPatterns: string[] = [];
    for (const distribution of distributions) {
      for (const behavior of getBehaviors(distribution)) {
        const routesThroughFunction = ((behavior.FunctionAssociations ?? []) as FunctionAssociation[]).some(
          ({ FunctionARN }) => JSON.stringify(FunctionARN).includes(`"${routingFunctionCfLogicalName}"`)
        );
        if (
          routesThroughFunction &&
          !addHeaderToCachePolicy({
            template,
            cachePolicyId: behavior.CachePolicyId,
            headerName: SSR_ORIGINAL_URI_HEADER
          })
        ) {
          filesOnlyPathPatterns.push((behavior.PathPattern as string | undefined) ?? '*');
        }
      }
    }

    const { code, dropped } = fitSsrWebRoutingFunctionCode({
      routing: await getSsrWebStaticRouting({ bucketContentPath, hashedAssetDirectory }),
      bucketOriginId,
      serverOriginId,
      filesOnlyPathPatterns
    });
    if (dropped.length) {
      tuiManager.warn(
        `${resourceName}: the bucket holds too many paths to list in the CDN routing function. The server function answers these instead of the bucket: ${dropped.slice(0, 5).join(', ')}${dropped.length > 5 ? ` and ${dropped.length - 5} more` : ''}.`
      );
    }
    const routingFunction = template.Resources[
      routingFunctionCfLogicalName
    ] as KnownCloudFormationResource<'AWS::CloudFront::Function'>;
    routingFunction.Properties.FunctionCode = code;
    // CloudFormation publishes a CloudFront function in place, before the distribution changes. The routing function
    // can send a server path to the bucket first, and the server then gets the bucket key and the original path in a
    // header. Only the current server code reads that header, so the function changes after the server does: when a
    // stack upgrades, an older server would otherwise answer these paths, `/` among them, with 404.
    const serverDependencies = [
      cfLogicalNames.lambda(serverFunctionName),
      cfLogicalNames.lambdaUrl(serverFunctionName)
    ];
    const existingDependencies = [routingFunction.DependsOn ?? []].flat();
    routingFunction.DependsOn = [...new Set([...existingDependencies, ...serverDependencies])];

    applyWebDistributionSettings({
      distributions,
      verifiedFunctionNames: [serverFunctionName],
      responseHeadersPolicyId
    });
    addOriginVerificationToFunction({ template, lambdaCfLogicalName: cfLogicalNames.lambda(serverFunctionName) });
  };

/**
 * SSR Web resource types that use the same infrastructure pattern:
 * Lambda (server) + S3 (static) + CloudFront CDN
 */
const SSR_WEB_RESOURCE_TYPES = [
  'astro-web',
  'nuxt-web',
  'sveltekit-web',
  'solidstart-web',
  'tanstack-web',
  'remix-web'
] as const;

export type SsrWebResourceType = (typeof SSR_WEB_RESOURCE_TYPES)[number];

/**
 * Framework-specific configuration for SSR web resources
 */
export type SsrWebFrameworkConfig = {
  /** Display name for TUI */
  displayName: string;
  /** Default dev command */
  defaultDevCommand: string;
  /** Default build command */
  defaultBuildCommand: string;
  /**
   * Commands for an app that still builds with Vinxi from an `app.config.*` file (SolidStart 1, TanStack Start before
   * its move to Vite). Current versions configure Vite directly and use the defaults above.
   */
  vinxiCommands?: { dev: string; build: string };
  /**
   * Packages, or `@scope/*` patterns, the framework needs only to build. They reach the server function only when the
   * server output imports them, whoever else depends on them.
   */
  buildOnlyPackages?: string[];
  /** Static output files the server reads at run time, copied to `directory` beside the server output. */
  serverStaticFiles?: { directory: string; include: string[] };
  /** Prerendered pages written outside `staticOutputPath`, relative to the app directory; uploaded to the bucket too. */
  prerenderedOutputPath?: string;
  /** Path to server output relative to app directory */
  serverOutputPath: string;
  /** Path to static assets relative to app directory */
  staticOutputPath: string;
  /** Prefix for static assets in the bucket (e.g., '_astro', '_nuxt') */
  staticAssetPrefix: string;
  /** Handler file path after build */
  handlerPath: string;
  /** Keep the final server output directory because framework code resolves sibling files from it. */
  preserveServerOutputDirectory?: boolean;
  /** Environment variable to set the Nitro/Vinxi preset */
  presetEnvVar?: string;
  /** Preset value for Lambda deployment */
  presetValue?: string;
  /** Wrapper type: 'passthrough' for Nitro-based, 'node-http' for Node.js HTTP handler, 'web-fetch' for Web Fetch API handler */
  wrapperType: 'passthrough' | 'node-http' | 'web-fetch';
  /** Required npm packages for the adapter (installed in user's project before build) */
  requiredAdapterPackages?: string[];
  /** Native dependencies loaded dynamically by otherwise bundled framework runtime code. */
  nativeRuntimePackages?: Array<{ name: string; resolveFromPackage?: string }>;
  /** Exact framework configuration required for the server adapter. */
  adapterConfigurationHint?: string;
};

/** Bundlers and compilers of Vite-based frameworks. Their dependency graphs alone can exceed Lambda's size limit. */
const VITE_TOOLCHAIN_PACKAGES = [
  'vite',
  '@vitejs/*',
  'rolldown',
  '@rolldown/*',
  'rollup',
  '@rollup/*',
  'esbuild',
  '@esbuild/*',
  'lightningcss',
  'typescript',
  '@types/*'
];

export const SSR_WEB_FRAMEWORK_CONFIGS: Record<SsrWebResourceType, SsrWebFrameworkConfig> = {
  'astro-web': {
    displayName: 'Astro',
    defaultDevCommand: 'astro dev',
    defaultBuildCommand: 'astro build',
    serverOutputPath: 'dist/server',
    staticOutputPath: 'dist/client',
    staticAssetPrefix: '_astro',
    handlerPath: 'entry.mjs',
    preserveServerOutputDirectory: true,
    buildOnlyPackages: [...VITE_TOOLCHAIN_PACKAGES, 'astro', '@astrojs/*'],
    // Astro's Node adapter reads prerendered error pages, and its on-demand `/_image` endpoint reads source images,
    // from the client directory. JavaScript, CSS, fonts, prerendered pages and public files are served from the bucket.
    serverStaticFiles: {
      directory: 'client',
      include: [
        '404.html',
        '404/index.html',
        '500.html',
        '500/index.html',
        '_astro/**/*.{png,jpg,jpeg,jfif,pjpeg,pjp,gif,webp,avif,svg,tif,tiff,heic,heif,bmp,ico}'
      ]
    },
    nativeRuntimePackages: [{ name: 'sharp', resolveFromPackage: 'astro' }],
    wrapperType: 'node-http',
    requiredAdapterPackages: ['@astrojs/node'],
    adapterConfigurationHint: 'Configure astro.config with the @astrojs/node adapter, in middleware or standalone mode.'
  },
  'nuxt-web': {
    displayName: 'Nuxt',
    defaultDevCommand: 'nuxt dev',
    defaultBuildCommand: 'nuxt build',
    serverOutputPath: '.output/server',
    staticOutputPath: '.output/public',
    staticAssetPrefix: '_nuxt',
    handlerPath: 'index.mjs',
    presetEnvVar: 'NITRO_PRESET',
    presetValue: 'aws-lambda',
    wrapperType: 'passthrough'
  },
  'solidstart-web': {
    displayName: 'SolidStart',
    defaultDevCommand: 'vite dev',
    defaultBuildCommand: 'vite build',
    vinxiCommands: { dev: 'vinxi dev', build: 'vinxi build' },
    serverOutputPath: '.output/server',
    staticOutputPath: '.output/public',
    staticAssetPrefix: '_build',
    handlerPath: 'index.mjs',
    presetEnvVar: 'NITRO_PRESET',
    presetValue: 'aws-lambda',
    wrapperType: 'passthrough'
  },
  'tanstack-web': {
    displayName: 'TanStack Start',
    defaultDevCommand: 'vite dev',
    defaultBuildCommand: 'vite build',
    vinxiCommands: { dev: 'vinxi dev', build: 'vinxi build' },
    serverOutputPath: '.output/server',
    staticOutputPath: '.output/public',
    staticAssetPrefix: 'assets',
    handlerPath: 'index.mjs',
    presetEnvVar: 'NITRO_PRESET',
    presetValue: 'aws-lambda',
    wrapperType: 'passthrough'
  },
  'sveltekit-web': {
    displayName: 'SvelteKit',
    defaultDevCommand: 'vite dev',
    defaultBuildCommand: 'vite build',
    serverOutputPath: 'build',
    staticOutputPath: 'build/client',
    staticAssetPrefix: '_app',
    handlerPath: 'handler.js',
    wrapperType: 'node-http',
    buildOnlyPackages: [...VITE_TOOLCHAIN_PACKAGES, '@sveltejs/*', 'svelte'],
    prerenderedOutputPath: 'build/prerendered',
    requiredAdapterPackages: ['@sveltejs/adapter-node'],
    adapterConfigurationHint:
      'Use @sveltejs/adapter-node instead of @sveltejs/adapter-auto: pass adapter() to sveltekit() in vite.config.js (SvelteKit 3) or set kit.adapter in svelte.config.js (SvelteKit 2).'
  },
  'remix-web': {
    displayName: 'Remix',
    defaultDevCommand: 'remix vite:dev',
    defaultBuildCommand: '@remix-run/dev vite:build',
    serverOutputPath: 'build/server',
    staticOutputPath: 'build/client',
    staticAssetPrefix: 'assets',
    handlerPath: 'index.js',
    // `@remix-run/serve` is the template's Express server; the Lambda wrapper calls the build directly.
    buildOnlyPackages: [...VITE_TOOLCHAIN_PACKAGES, '@remix-run/dev', '@remix-run/serve'],
    wrapperType: 'web-fetch'
  }
};

type WebsiteReferenceableParam = NonNullable<
  StackInfoMapResource['referencableParams'][StacktapeResourceReferenceableParam]
>;

/**
 * The URL parameters of a website resource. `url` is one URL: the first custom domain in the order they are configured,
 * or the CDN URL without custom domains. `customDomainUrls` lists every custom domain URL, comma-separated.
 */
export const getWebsiteUrlParams = ({
  customDomains,
  cdnUrl
}: {
  customDomains: { domainName: string }[] | undefined;
  cdnUrl: WebsiteReferenceableParam;
}): StackInfoMapResource['referencableParams'] => {
  const domainNames = [...new Set((customDomains || []).map(({ domainName }) => domainName))];
  if (!domainNames.length) {
    return { url: cdnUrl };
  }
  const urls = domainNames.map((domainName) => `https://${domainName}`);
  return {
    url: { showDuringPrint: true, value: urls[0] },
    customDomainUrls: { showDuringPrint: urls.length > 1, value: urls.join(', ') }
  };
};

/** The command a framework builds or runs its dev server with when the user sets none. */
export const getSsrWebDefaultCommand = ({
  resourceType,
  appDirectoryPath,
  kind
}: {
  resourceType: SsrWebResourceType;
  appDirectoryPath: string;
  kind: 'build' | 'dev';
}) => {
  const { vinxiCommands, defaultBuildCommand, defaultDevCommand } = SSR_WEB_FRAMEWORK_CONFIGS[resourceType];
  if (vinxiCommands && usesVinxiAppConfig(appDirectoryPath)) return vinxiCommands[kind];
  return kind === 'build' ? defaultBuildCommand : defaultDevCommand;
};
