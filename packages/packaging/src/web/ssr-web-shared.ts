import type { ArchiveItem, CreatePackagingError, ExecuteProcess, PackagingActivity } from '../runtime-contracts';
import { runPartActivity } from '../runtime-contracts';
import { basename, join } from 'node:path';
import { hostBuildEnvironment } from '../runtime-helpers';
import { copy, emptyDir, ensureDir, outputFile, pathExists, readFile, remove, writeFile } from 'fs-extra';
import glob from 'fast-glob';
import {
  SSR_ORIGIN_GRACE_UNTIL_ENV,
  SSR_ORIGIN_SECRET_ENV,
  SSR_ORIGIN_VERIFY_HEADER,
  SSR_ORIGINAL_URI_HEADER
} from './constants';
import { buildUsingCustomArtifact } from '../artifact/custom-artifact';
import type { EnvironmentVar } from '@stacktape/config/shared';
import { runWebBuildExclusive } from './build-coordinator';
import { parseCommand } from '../process/command';
import { copyTracedNodeRuntimeFiles } from './node-runtime-files';
import { resolveInstalledNodePackage } from './node-runtime-files';
import { getLambdaArchitecture, planLambdaDependencies, writeLambdaDependencies } from '../es/native-dependencies';
import { getProductionDependencies } from '../es/installed-packages';
import { findProjectRoot } from '../es/project-root';
import type { DockerBuildOutputArchitecture, RunDocker } from '../runtime-contracts';

/**
 * Framework-specific build configuration
 */
export type SsrWebBuildConfig = {
  /** Actionable adapter configuration shown when the framework did not emit its expected server output. */
  adapterConfigurationHint?: string | undefined;
  /** Build command to execute */
  buildCommand: string;
  /**
   * Packages, or `@scope/*` patterns, the framework needs only to build. They reach the function only when the server
   * output imports them.
   */
  buildOnlyPackages?: string[] | undefined;
  /**
   * Static output files the server itself reads at run time, such as prerendered error pages and the source images
   * of an on-demand image endpoint: copied to `directory` beside the server output. Everything else of the static
   * output is served from the bucket.
   */
  serverStaticFiles?: { directory: string; include: string[] } | undefined;
  /** Prerendered pages the framework writes outside the static output (SvelteKit), uploaded to the bucket too. */
  prerenderedOutputPath?: string | undefined;
  /** Working directory for the build */
  workingDir: string;
  /** Path to server output after build */
  serverOutputPath: string;
  /** Path to static output after build */
  staticOutputPath: string;
  /** Handler file name (e.g., 'index.mjs') */
  handlerFileName: string;
  /** Preserve the server output's final directory name when framework code resolves files relative to it. */
  preserveServerOutputDirectory?: boolean | undefined;
  /** Root used for runtime dependency tracing, normally the Stacktape project directory. */
  traceBasePath?: string | undefined;
  /** Framework runtime adapters which must be declared by the application package. */
  requiredAdapterPackages?: string[] | undefined;
  /** Native runtime packages bundled as JS but loaded dynamically by the framework at runtime. */
  nativeRuntimePackages?: Array<{ name: string; resolveFromPackage?: string | undefined }> | undefined;
  /** Static asset prefix for CDN routing (e.g., '_astro', '_nuxt') */
  staticAssetPrefix: string;
  /** Environment variables to set during build */
  buildEnv?: Record<string, string> | undefined;
  /** Wrapper type: 'passthrough' for Nitro-based, 'node-http' for Node.js HTTP handler, 'web-fetch' for Web Fetch API handler */
  wrapperType: 'passthrough' | 'node-http' | 'web-fetch';
};

export type SsrWebPackagingProps = {
  resourceName: string;
  resourceType: string;
  serverFunctionName: string;
  distFolderPath: string;
  cwd: string;
  activity: PackagingActivity;
  buildConfig: SsrWebBuildConfig;
  environmentVars: EnvironmentVar[];
  existingDigests?: string[] | undefined;
  archiveItem: ArchiveItem;
  createPackagingError: CreatePackagingError;
  executeProcess: ExecuteProcess;
  runDocker?: RunDocker | undefined;
  nativeDependencyInstallationRootPath?: string | undefined;
  dockerBuildOutputArchitecture?: DockerBuildOutputArchitecture | undefined;
  /** Node.js major version of the server function, for native dependencies built in Docker. */
  lambdaRuntimeVersion?: number | undefined;
};

type ApplicationManifest = {
  dependencies?: Record<string, string> | undefined;
  devDependencies?: Record<string, string> | undefined;
  optionalDependencies?: Record<string, string> | undefined;
  peerDependencies?: Record<string, string> | undefined;
};

export const getMissingRequiredAdapterPackages = async ({
  requiredAdapterPackages = [],
  workingDir
}: Pick<SsrWebBuildConfig, 'requiredAdapterPackages' | 'workingDir'>) => {
  if (requiredAdapterPackages.length === 0) return [];
  const manifestPath = join(workingDir, 'package.json');
  if (!(await pathExists(manifestPath))) return requiredAdapterPackages;
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as ApplicationManifest;
  const declaredPackages = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {})
  ]);
  return requiredAdapterPackages.filter((packageName) => !declaredPackages.has(packageName));
};

/**
 * Code shared by every wrapper. `stpAcceptRequest` lets a request through only when it carries the stack's origin
 * secret, which CloudFront adds to every request it sends to the function, so a request sent straight to the function
 * URL skips neither the CDN nor its firewall. While a deployed stack switches to verification, CloudFront edges still
 * running the previous configuration send no secret; until the grace period ends, a request without one is let
 * through. A request with a wrong secret never is. Without a configured secret (a local test) every request is let
 * through.
 *
 * When CloudFront tried the request against the bucket first, it rewrote the path to the bucket key (`/about/` became
 * `/about/index.html`) and kept the original path in a header; the original path is restored here.
 */
const requestGuardSource = `
import { timingSafeEqual as stpTimingSafeEqual } from "node:crypto";

const STP_ORIGIN_SECRET = process.env.${SSR_ORIGIN_SECRET_ENV} || "";
const STP_ORIGIN_GRACE_UNTIL = Number(process.env.${SSR_ORIGIN_GRACE_UNTIL_ENV} || 0);

const stpTakeHeader = (event, name) => {
  let value;
  for (const headers of [event.headers, event.multiValueHeaders]) {
    if (!headers) continue;
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() !== name) continue;
      const headerValue = headers[key];
      if (value === undefined) value = Array.isArray(headerValue) ? headerValue[0] : headerValue;
      delete headers[key];
    }
  }
  return value;
};

const stpIsSecretValid = (provided) => {
  const expected = Buffer.from(STP_ORIGIN_SECRET);
  const actual = Buffer.from(String(provided));
  return actual.length === expected.length && stpTimingSafeEqual(actual, expected);
};

export const stpAcceptRequest = (event) => {
  // Only function URL requests carry HTTP headers. Other invocations, such as OpenNext's warmer, need IAM permission to
  // invoke the function and are let through.
  if (!event?.headers && !event?.multiValueHeaders && !event?.requestContext) return true;
  const provided = stpTakeHeader(event, "${SSR_ORIGIN_VERIFY_HEADER}");
  const originalUri = stpTakeHeader(event, "${SSR_ORIGINAL_URI_HEADER}");
  if (STP_ORIGIN_SECRET) {
    if (provided === undefined ? Date.now() >= STP_ORIGIN_GRACE_UNTIL : !stpIsSecretValid(provided)) return false;
  }
  if (typeof originalUri === "string" && originalUri.startsWith("/")) {
    event.rawPath = originalUri;
    if (event.requestContext?.http) event.requestContext.http.path = originalUri;
    if (event.path !== undefined) event.path = originalUri;
  }
  return true;
};

const STP_FORBIDDEN = {
  statusCode: 403,
  headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  body: "Forbidden: requests must come through the site's CDN.\\n"
};
`;

/**
 * Turns a framework's answer into the function URL's answer. With response streaming (`awslambda.streamifyResponse`,
 * present in the Lambda runtime) the body is passed on as the framework writes it, so HTML streaming keeps working and
 * a response may exceed the 6 MB buffered limit. Elsewhere, such as in tests, the whole body is buffered.
 */
const streamingHandlerSource = `
import { Readable as StpReadable } from "node:stream";
import { pipeline as stpPipeline } from "node:stream/promises";
import stpZlib from "node:zlib";

// CloudFront compresses only responses with a known length, so streamed responses are compressed here. Each chunk is
// flushed, so the browser still receives HTML as it renders. The CDN's cache policy keys on the normalized
// Accept-Encoding header, so compressed and uncompressed responses are cached apart.
const stpCompressor = (event, statusCode, headers) => {
  if (statusCode === 204 || statusCode === 304 || headers["content-encoding"]) return undefined;
  if (!/^(text\\/|application\\/(json|javascript|xml|[a-z.+-]+\\+(json|xml))|image\\/svg\\+xml)/i.test(headers["content-type"] || "")) {
    return undefined;
  }
  const acceptEncoding = String(event.headers?.["accept-encoding"] || "");
  if (/\\bbr\\b/.test(acceptEncoding)) {
    return {
      encoding: "br",
      stream: stpZlib.createBrotliCompress({
        flush: stpZlib.constants.BROTLI_OPERATION_FLUSH,
        params: { [stpZlib.constants.BROTLI_PARAM_QUALITY]: 4 }
      })
    };
  }
  if (/\\bgzip\\b/.test(acceptEncoding)) {
    return { encoding: "gzip", stream: stpZlib.createGzip({ flush: stpZlib.constants.Z_SYNC_FLUSH }) };
  }
  return undefined;
};

const stpIsText = (contentType, contentEncoding) =>
  !contentEncoding && /text\\/|application\\/json|application\\/xml|application\\/javascript|charset=/i.test(contentType || "");

const stpBufferedHandler = async (event) => {
  if (!stpAcceptRequest(event)) return STP_FORBIDDEN;
  const { statusCode, headers, cookies, body } = await stpRespond(event);
  const buffer = body ? Buffer.from(await new Response(body).arrayBuffer()) : Buffer.alloc(0);
  const isText = stpIsText(headers["content-type"], headers["content-encoding"]);
  return {
    statusCode,
    headers,
    ...(cookies.length > 0
      ? event.requestContext?.http || event.version === "2.0"
        ? { cookies }
        : { multiValueHeaders: { "set-cookie": cookies } }
      : {}),
    body: isText ? buffer.toString("utf-8") : buffer.toString("base64"),
    isBase64Encoded: !isText
  };
};

const stpStreamingHandler = async (event, responseStream) => {
  if (!stpAcceptRequest(event)) {
    const stream = awslambda.HttpResponseStream.from(responseStream, {
      statusCode: STP_FORBIDDEN.statusCode,
      headers: STP_FORBIDDEN.headers
    });
    stream.write(STP_FORBIDDEN.body);
    stream.end();
    return;
  }
  const { statusCode, headers, cookies, body } = await stpRespond(event);
  const isRedirect = statusCode >= 300 && statusCode < 400;
  const compressor = body && !isRedirect ? stpCompressor(event, statusCode, headers) : undefined;
  if (compressor) {
    headers["content-encoding"] = compressor.encoding;
    const vary = Object.keys(headers).find((name) => name.toLowerCase() === "vary");
    if (!vary) headers.vary = "accept-encoding";
    else if (!/accept-encoding|\\*/i.test(headers[vary])) headers[vary] += ", accept-encoding";
  }
  const stream = awslambda.HttpResponseStream.from(responseStream, { statusCode, headers, cookies });
  // Lambda sends the status and headers with the first write. A body can be present yet empty (a redirect), so an
  // empty write goes first; without it such a response arrives as an empty 200, or as a 502 when nothing is written.
  stream.write("");
  if (compressor) {
    await stpPipeline(StpReadable.fromWeb(body), compressor.stream, stream);
  } else if (body) {
    await stpPipeline(StpReadable.fromWeb(body), stream);
  } else {
    stream.end();
  }
};

export const handler =
  typeof globalThis.awslambda?.streamifyResponse === "function"
    ? globalThis.awslambda.streamifyResponse(stpStreamingHandler)
    : stpBufferedHandler;
`;

/** Rebuilds the request of an HTTP API or function URL event, in both payload versions. */
const requestPartsSource = `
const stpRequestParts = (event) => {
  const {
    requestContext,
    headers: eventHeaders = {},
    rawPath,
    rawQueryString,
    path: requestPath,
    queryStringParameters,
    multiValueQueryStringParameters = {},
    multiValueHeaders = {},
    body: eventBody,
    isBase64Encoded,
    cookies
  } = event;
  const method = requestContext?.http?.method || event.httpMethod || "GET";
  const query = rawQueryString !== undefined
    ? rawQueryString
    : (() => {
        const params = new URLSearchParams();
        const multiValueKeys = new Set(Object.keys(multiValueQueryStringParameters));
        for (const [key, values] of Object.entries(multiValueQueryStringParameters)) {
          for (const value of values || []) params.append(key, String(value));
        }
        for (const [key, value] of Object.entries(queryStringParameters || {})) {
          if (!multiValueKeys.has(key) && value !== undefined) params.append(key, String(value));
        }
        return params.toString();
      })();
  const pathWithQuery = (rawPath || requestPath || "/") + (query ? "?" + query : "");
  const headers = new Headers();
  const multiValueHeaderNames = new Set(Object.keys(multiValueHeaders).map((key) => key.toLowerCase()));
  for (const [key, value] of Object.entries(eventHeaders)) {
    if (value !== undefined && !multiValueHeaderNames.has(key.toLowerCase())) headers.set(key, String(value));
  }
  for (const [key, values] of Object.entries(multiValueHeaders)) {
    for (const value of values || []) headers.append(key, String(value));
  }
  if (cookies && cookies.length > 0) {
    headers.set("cookie", cookies.join("; "));
  }
  const firstHeader = (name) => {
    for (const [key, value] of Object.entries(eventHeaders)) {
      if (key.toLowerCase() === name && value !== undefined) return value;
    }
    for (const [key, values] of Object.entries(multiValueHeaders)) {
      if (key.toLowerCase() === name && values?.length) return values[0];
    }
    return undefined;
  };
  const body = eventBody && method !== "GET" && method !== "HEAD"
    ? isBase64Encoded ? Buffer.from(eventBody, "base64") : eventBody
    : undefined;
  return { method, pathWithQuery, headers, firstHeader, body };
};

const STP_DROPPED_RESPONSE_HEADERS = new Set([
  "connection", "content-length", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade"
]);

const stpResponseParts = (response, { dropContentEncoding }) => {
  const headers = {};
  const cookies = typeof response.headers.getSetCookie === "function" ? [...response.headers.getSetCookie()] : [];
  response.headers.forEach((value, key) => {
    const name = key.toLowerCase();
    if (name === "set-cookie") {
      if (cookies.length === 0) cookies.push(value);
    } else if (!STP_DROPPED_RESPONSE_HEADERS.has(name) && !(dropContentEncoding && name === "content-encoding")) {
      headers[key] = value;
    }
  });
  return { statusCode: response.status, headers, cookies, body: response.body };
};
`;

/**
 * Every wrapper loads the application once while Lambda initialises the function, where it gets a full CPU, instead of
 * in the first request, where it gets the function's share: about 0.6 of a CPU at 1024 MB. The first request reports a
 * failed load (`stpThrowLoadError`), as it did when it loaded the application itself; later ones load it again.
 */
const loadDuringInit = (load: string) => `
let stpLoadFailure;
const stpThrowLoadError = () => {
  const failure = stpLoadFailure;
  stpLoadFailure = undefined;
  if (failure) throw failure.error;
};
try {
  await ${load};
} catch (error) {
  stpLoadFailure = { error };
}
`;

/**
 * The source of a wrapper that checks the request and then calls a Lambda handler that already speaks the function URL
 * protocol. With `streaming`, the wrapped handler is a response-streaming handler (`awslambda.streamifyResponse`) and
 * the wrapper is one too. `prelude` runs before the wrapped handler is imported.
 */
export const getPassthroughWrapperSource = ({
  handlerFileName,
  streaming = false,
  prelude = ''
}: {
  handlerFileName: string;
  streaming?: boolean;
  prelude?: string;
}) => {
  const head = `${prelude}
import { Buffer } from "node:buffer";
${requestGuardSource}
// The function URL's own host arrives in Host; CloudFront's viewer-request function puts the site's host in
// x-forwarded-host. The wrapped handler builds request URLs from Host, so it gets the site's host.
const stpUsePublicHost = (event) => {
  const publicHost = event?.headers?.["x-forwarded-host"];
  if (publicHost) event.headers.host = publicHost;
};
`;
  const loadApplication = loadDuringInit(`import("./${handlerFileName}")`);
  if (!streaming) {
    return `${head}
export const handler = async (event, context) => {
  if (!stpAcceptRequest(event)) return STP_FORBIDDEN;
  stpThrowLoadError();
  stpUsePublicHost(event);
  const { handler: rawHandler } = await import("./${handlerFileName}");
  return rawHandler(event, context);
};
${loadApplication}`;
  }
  return `${head}
const stpStreamingPassthrough = async (event, responseStream, context) => {
  if (!stpAcceptRequest(event)) {
    const stream = awslambda.HttpResponseStream.from(responseStream, {
      statusCode: STP_FORBIDDEN.statusCode,
      headers: STP_FORBIDDEN.headers
    });
    stream.write(STP_FORBIDDEN.body);
    stream.end();
    return;
  }
  stpThrowLoadError();
  stpUsePublicHost(event);
  const { handler: rawHandler } = await import("./${handlerFileName}");
  return rawHandler(event, responseStream, context);
};

export const handler =
  typeof globalThis.awslambda?.streamifyResponse === "function"
    ? globalThis.awslambda.streamifyResponse(stpStreamingPassthrough)
    : stpStreamingPassthrough;
${loadApplication}`;
};

/** The source of `index-wrap.mjs`, the server function's handler. */
export const getServerWrapperSource = ({
  handlerFileName,
  wrapperType
}: {
  handlerFileName: string;
  wrapperType: 'passthrough' | 'node-http' | 'web-fetch';
}) => {
  if (wrapperType === 'passthrough') {
    return getPassthroughWrapperSource({ handlerFileName });
  }
  if (wrapperType === 'node-http') {
    // The framework's Node.js request listener runs on a local HTTP server; each Lambda event is sent to it with fetch.
    // Astro's standalone mode starts its own server when imported unless told not to.
    return `import { Buffer } from "node:buffer";
import { createServer } from "node:http";
${requestGuardSource}${requestPartsSource}
process.env.ASTRO_NODE_AUTOSTART ??= "disabled";

let stpBaseUrl;

const stpEnsureServer = async () => {
  if (stpBaseUrl) return stpBaseUrl;
  const mod = await import("./${handlerFileName}");
  const listener = mod.handler || mod.default?.handler || mod.default;
  if (typeof listener !== "function") {
    throw new Error("Could not find request handler in ${handlerFileName}. Expected a (req, res) function export.");
  }
  stpBaseUrl = await new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const publicHost = request.headers["x-stacktape-public-host"];
      if (typeof publicHost === "string" && publicHost) {
        request.headers.host = publicHost;
      }
      const publicProtocol = request.headers["x-stacktape-public-protocol"];
      if (publicProtocol === "https") {
        Object.defineProperty(request.socket, "encrypted", { configurable: true, value: true });
      }
      delete request.headers["x-stacktape-public-host"];
      delete request.headers["x-stacktape-public-protocol"];
      return listener(request, response);
    });
    server.listen(0, "127.0.0.1", () => {
      server.unref?.();
      resolve("http://127.0.0.1:" + server.address().port);
    });
    server.on("error", reject);
  });
  return stpBaseUrl;
};

const stpRespond = async (event) => {
  stpThrowLoadError();
  const baseUrl = await stpEnsureServer();
  const { method, pathWithQuery, headers, firstHeader, body } = stpRequestParts(event);
  // CloudFront's viewer-request function copies the viewer's Host into x-forwarded-host.
  const publicHost = firstHeader("x-forwarded-host") || firstHeader("host");
  if (publicHost) headers.set("x-stacktape-public-host", String(publicHost));
  headers.set(
    "x-stacktape-public-protocol",
    String(firstHeader("x-forwarded-proto") || "https").split(",", 1)[0].trim().toLowerCase()
  );
  const response = await fetch(baseUrl + pathWithQuery, { method, headers, body, redirect: "manual" });
  // fetch decodes compressed bodies, so their content-encoding no longer applies.
  return stpResponseParts(response, { dropContentEncoding: Boolean(response.headers.get("content-encoding")) });
};
${streamingHandlerSource}${loadDuringInit('stpEnsureServer()')}`;
  }
  // web-fetch: the server build exports a Web Fetch API handler (Remix), served through createRequestHandler.
  return `import { Buffer } from "node:buffer";
import { createRequestHandler } from "@remix-run/node";
${requestGuardSource}${requestPartsSource}
let stpRequestHandler;

const stpEnsureRequestHandler = async () => {
  stpRequestHandler ??= createRequestHandler(await import("./${handlerFileName}"), "production");
};

const stpRespond = async (event) => {
  stpThrowLoadError();
  await stpEnsureRequestHandler();
  const { method, pathWithQuery, headers, firstHeader, body } = stpRequestParts(event);
  const host = firstHeader("x-forwarded-host") || firstHeader("host") || "localhost";
  const protocol = firstHeader("x-forwarded-proto") || "https";
  const request = new Request(protocol + "://" + host + pathWithQuery, { method, headers, body });
  return stpResponseParts(await stpRequestHandler(request), { dropContentEncoding: false });
};
${streamingHandlerSource}${loadDuringInit('stpEnsureRequestHandler()')}`;
};

/**
 * Creates the Lambda handler wrapper for SSR web resources.
 * Three types:
 * - 'passthrough': for Nitro-based frameworks that already output a Lambda handler
 * - 'node-http': for frameworks that output a Node.js HTTP handler (Astro, SvelteKit)
 * - 'web-fetch': for frameworks that export a Web Fetch API handler (Remix)
 */
export const createServerWrapper = async ({
  distFolderPath,
  handlerFileName,
  wrapperType
}: {
  distFolderPath: string;
  handlerFileName: string;
  wrapperType: 'passthrough' | 'node-http' | 'web-fetch';
}) => {
  await outputFile(
    join(distFolderPath, 'server-function', 'index-wrap.mjs'),
    getServerWrapperSource({ handlerFileName, wrapperType })
  );
};

/**
 * Reorganizes the build output for Stacktape deployment.
 * Moves server code to server-function/ and static assets to bucket-content/
 */
export const reorganizeBuildOutput = async ({
  distFolderPath,
  buildConfig
}: {
  distFolderPath: string;
  buildConfig: SsrWebBuildConfig;
}) => {
  const serverFunctionPath = join(distFolderPath, 'server-function');
  const bucketContentPath = join(distFolderPath, 'bucket-content');

  await ensureDir(serverFunctionPath);
  await ensureDir(bucketContentPath);

  const normalizedServer = buildConfig.serverOutputPath.replace(/\\/g, '/');
  const normalizedStatic = buildConfig.staticOutputPath.replace(/\\/g, '/');
  const staticIsInsideServer = normalizedStatic.startsWith(`${normalizedServer}/`);
  const serverIsInsideStatic = normalizedServer.startsWith(`${normalizedStatic}/`);
  const serverCopyDestination = buildConfig.preserveServerOutputDirectory
    ? join(serverFunctionPath, basename(normalizedServer))
    : serverFunctionPath;

  // Use dereference: true so symlinks (e.g. Nitro's .nitro/ node_modules symlinks)
  // are resolved to actual files - Lambda zip archives don't support symlinks
  const copyOpts = { dereference: true };

  if (staticIsInsideServer) {
    // Static output is nested inside server output (e.g. SvelteKit: server='build', static='build/client').
    // Copy the server output to server-function, then remove the static subdirectory from it.
    const serverSourcePath = join(distFolderPath, 'build-output', buildConfig.serverOutputPath);
    if (await pathExists(serverSourcePath)) {
      await copy(serverSourcePath, serverCopyDestination, copyOpts);
    }
    // Remove the static assets subdirectory from server-function to avoid bloating Lambda
    const staticRelative = normalizedStatic.slice(normalizedServer.length + 1);
    const staticInServerFunction = join(serverCopyDestination, staticRelative);
    if (await pathExists(staticInServerFunction)) {
      await remove(staticInServerFunction);
    }
    // Copy static assets from __static-assets (created during move phase) to bucket-content
    const staticAssetsPath = join(distFolderPath, 'build-output', '__static-assets');
    if (await pathExists(staticAssetsPath)) {
      await copy(staticAssetsPath, bucketContentPath, copyOpts);
    }
  } else if (serverIsInsideStatic) {
    const serverSourcePath = join(distFolderPath, 'build-output', '__server-output');
    if (await pathExists(serverSourcePath)) {
      await copy(serverSourcePath, serverCopyDestination, copyOpts);
    }
    const staticSourcePath = join(distFolderPath, 'build-output', buildConfig.staticOutputPath);
    if (await pathExists(staticSourcePath)) {
      await copy(staticSourcePath, bucketContentPath, copyOpts);
    }
  } else {
    // Independent paths - copy server and static separately
    const serverSourcePath = join(distFolderPath, 'build-output', buildConfig.serverOutputPath);
    if (await pathExists(serverSourcePath)) {
      await copy(serverSourcePath, serverCopyDestination, copyOpts);
    }
    const staticSourcePath = join(distFolderPath, 'build-output', buildConfig.staticOutputPath);
    if (await pathExists(staticSourcePath)) {
      await copy(staticSourcePath, bucketContentPath, copyOpts);
    }
  }

  // For non-passthrough wrappers, trace and materialize only reachable runtime dependencies. Copying a whole pnpm
  // graph both duplicates symlink targets and can make even a trivial framework app exceed Lambda's ZIP limit.
  if (buildConfig.wrapperType !== 'passthrough') {
    const originalEntrypointPath = join(
      buildConfig.workingDir,
      buildConfig.serverOutputPath,
      buildConfig.handlerFileName
    );
    if (await pathExists(originalEntrypointPath)) {
      await copyTracedNodeRuntimeFiles({
        buildOnlyPackages: buildConfig.buildOnlyPackages,
        entrypointPath: originalEntrypointPath,
        serverFunctionPath,
        traceBasePath: buildConfig.traceBasePath ?? buildConfig.workingDir,
        processCwd: buildConfig.workingDir
      });
    }
    // Add package.json with "type": "module" so Lambda treats framework-generated .js files as ESM, while keeping
    // application metadata used by runtime libraries.
    const applicationManifestPath = join(buildConfig.workingDir, 'package.json');
    const applicationManifest = (await pathExists(applicationManifestPath))
      ? (JSON.parse(await readFile(applicationManifestPath, 'utf8')) as Record<string, unknown>)
      : {};
    await writeFile(
      join(serverFunctionPath, 'package.json'),
      JSON.stringify({ ...applicationManifest, type: 'module' }, null, 2)
    );
  }

  if (buildConfig.prerenderedOutputPath) {
    const prerenderedSourcePath = join(distFolderPath, 'build-output', buildConfig.prerenderedOutputPath);
    if (await pathExists(prerenderedSourcePath)) {
      await copy(prerenderedSourcePath, bucketContentPath, { ...copyOpts, overwrite: false });
    }
  }

  if (buildConfig.serverStaticFiles) {
    const staticSourcePath = join(distFolderPath, 'build-output', buildConfig.staticOutputPath);
    if (await pathExists(staticSourcePath)) {
      const files = await glob(buildConfig.serverStaticFiles.include, {
        cwd: staticSourcePath,
        onlyFiles: true,
        dot: true,
        caseSensitiveMatch: false
      });
      await Promise.all(
        files.map((file) =>
          copy(
            join(staticSourcePath, file),
            join(serverFunctionPath, buildConfig.serverStaticFiles!.directory, file),
            copyOpts
          )
        )
      );
    }
  }
};

/**
 * Main packaging function for SSR web resources.
 * Handles building the framework, reorganizing output, and creating deployment packages.
 */
export const createSsrWebArtifacts = async ({
  resourceName,
  resourceType,
  serverFunctionName,
  distFolderPath,
  cwd,
  activity,
  buildConfig,
  environmentVars,
  existingDigests = [],
  archiveItem,
  createPackagingError,
  executeProcess,
  runDocker,
  nativeDependencyInstallationRootPath,
  dockerBuildOutputArchitecture,
  lambdaRuntimeVersion = 24
}: SsrWebPackagingProps) => {
  const missingAdapterPackages = await getMissingRequiredAdapterPackages(buildConfig);
  if (missingAdapterPackages.length > 0) {
    throw createPackagingError({
      type: 'PACKAGING',
      message: `The ${resourceType} application must declare the required server adapter ${missingAdapterPackages.join(', ')} in its package.json.${buildConfig.adapterConfigurationHint ? ` ${buildConfig.adapterConfigurationHint}` : ''}`
    });
  }

  const copyEnv = hostBuildEnvironment(process.env);

  // Add environment variables
  environmentVars.forEach((env) => {
    copyEnv[env.name] = String(env.value);
  });

  // Add build-specific env vars (like NITRO_PRESET)
  if (buildConfig.buildEnv) {
    Object.entries(buildConfig.buildEnv).forEach(([key, value]) => {
      copyEnv[key] = value;
    });
  }

  // The path can be reused by retries and dev repackaging. Never let removed build output leak into a new artifact.
  await emptyDir(distFolderPath);
  const buildOutputPath = join(distFolderPath, 'build-output');
  await ensureDir(buildOutputPath);

  await runWebBuildExclusive({
    workingDirectory: buildConfig.workingDir,
    build: async () => {
      const buildSsrWebProjectStep = activity.child({
        kind: 'BUILD_SSR_WEB_PROJECT',
        title: `Building ${resourceType} project`
      });
      try {
        // Run the build command via npx to ensure local binaries are found
        await executeProcess('npx', ['--yes', ...parseCommand(buildConfig.buildCommand)], {
          cwd: buildConfig.workingDir,
          env: { ...copyEnv },
          disableStderr: true,
          disableStdout: true,
          inheritEnvVarsExcept: []
        });

        // Copy build output to our dist folder, dereferencing symlinks so they become real files.
        // Nitro-based frameworks (Nuxt, SolidStart, TanStack Start) create symlinks in node_modules
        // that point back to the build directory - these break when moved and don't work in Lambda zips.
        // Handle the case where one output path is nested inside the other (e.g. SvelteKit:
        // serverOutputPath='build', staticOutputPath='build/client') by copying the parent first,
        // then resolving the child from within the already-copied parent.
        const serverOutputFullPath = join(buildConfig.workingDir, buildConfig.serverOutputPath);
        const staticOutputFullPath = join(buildConfig.workingDir, buildConfig.staticOutputPath);
        const deref = { dereference: true };

        if (!(await pathExists(serverOutputFullPath))) {
          throw new Error(
            `The ${resourceType} build completed without creating the configured server output at ${buildConfig.serverOutputPath}.${buildConfig.adapterConfigurationHint ? ` ${buildConfig.adapterConfigurationHint}` : ''}`
          );
        }

        const normalizedServer = buildConfig.serverOutputPath.replace(/\\/g, '/');
        const normalizedStatic = buildConfig.staticOutputPath.replace(/\\/g, '/');
        const staticIsInsideServer = normalizedStatic.startsWith(`${normalizedServer}/`);
        const serverIsInsideStatic = normalizedServer.startsWith(`${normalizedStatic}/`);

        if (staticIsInsideServer) {
          // Static is nested inside server (e.g. server='build', static='build/client')
          // Copy the parent (server) first, then the child (static) is already inside
          if (await pathExists(serverOutputFullPath)) {
            await copy(serverOutputFullPath, join(buildOutputPath, buildConfig.serverOutputPath), deref);
          }
          // Static output is now at its relative position inside the copied server output
          const staticWithinCopied = join(buildOutputPath, buildConfig.staticOutputPath);
          if (await pathExists(staticWithinCopied)) {
            await ensureDir(join(buildOutputPath, normalizedStatic, '..'));
            await copy(staticWithinCopied, join(buildOutputPath, '__static-assets'));
          }
        } else if (serverIsInsideStatic) {
          // Server is nested inside static - copy parent (static) first
          if (await pathExists(staticOutputFullPath)) {
            await copy(staticOutputFullPath, join(buildOutputPath, buildConfig.staticOutputPath), deref);
          }
          const serverWithinCopied = join(buildOutputPath, buildConfig.serverOutputPath);
          if (await pathExists(serverWithinCopied)) {
            await copy(serverWithinCopied, join(buildOutputPath, '__server-output'));
            // The parent is published to S3. Keep the private server output only in the Lambda artifact.
            await remove(serverWithinCopied);
          }
        } else {
          // Independent paths - copy both
          if (await pathExists(serverOutputFullPath)) {
            await copy(serverOutputFullPath, join(buildOutputPath, buildConfig.serverOutputPath), deref);
          }
          if (await pathExists(staticOutputFullPath)) {
            await copy(staticOutputFullPath, join(buildOutputPath, buildConfig.staticOutputPath), deref);
          }
        }
      } catch (error) {
        // The CLI prints the message, not the cause: without the cause's text the user sees only the resource name.
        throw createPackagingError({
          type: 'PACKAGING',
          message: `Error when packaging ${resourceType} "${resourceName}".\n${error instanceof Error ? error.message : String(error)}`,
          cause: error
        });
      }

      buildSsrWebProjectStep.succeed();
    }
  });

  // Reorganize build output
  const bundlingSsrWebFunctionsStep = activity.child({
    kind: 'BUNDLING_SSR_WEB_FUNCTIONS',
    title: `Bundling ${resourceType} functions`
  });

  await reorganizeBuildOutput({ distFolderPath, buildConfig });
  if (buildConfig.nativeRuntimePackages?.length) {
    const resolvedPackages = await Promise.all(
      buildConfig.nativeRuntimePackages.map(async (runtimePackage) => {
        const resolvedPackage = await resolveInstalledNodePackage({
          applicationRoot: buildConfig.workingDir,
          packageName: runtimePackage.name,
          resolveFromPackage: runtimePackage.resolveFromPackage,
          traceBasePath: buildConfig.traceBasePath ?? buildConfig.workingDir
        });
        if (!resolvedPackage) {
          throw createPackagingError({
            type: 'PACKAGING',
            message: `Could not resolve native runtime package ${runtimePackage.name}${runtimePackage.resolveFromPackage ? ` from ${runtimePackage.resolveFromPackage}` : ''} for ${resourceType}.`
          });
        }
        return { ...resolvedPackage, note: 'FRAMEWORK_NATIVE_RUNTIME' };
      })
    );
    const plan = await planLambdaDependencies({
      dependencies: resolvedPackages,
      productionDependencies: await getProductionDependencies({
        projectRoot: (await findProjectRoot(buildConfig.workingDir)) ?? buildConfig.workingDir,
        sourcePaths: [join(buildConfig.workingDir, 'package.json')]
      }),
      architecture: getLambdaArchitecture(dockerBuildOutputArchitecture)
    });
    if (plan.packagesToInstallForLambda.length > 0 && (!runDocker || !nativeDependencyInstallationRootPath)) {
      throw createPackagingError({
        type: 'PACKAGING',
        message: `The ${resourceType} runtime requires Docker-built native dependencies, but no Docker build action was configured.`
      });
    }
    await writeLambdaDependencies({
      plan,
      nodeModulesPath: join(distFolderPath, 'server-function', 'node_modules'),
      installationRootPath: nativeDependencyInstallationRootPath ?? '',
      lambdaRuntimeVersion,
      runDocker: (commands) => runDocker!(commands),
      // The framework bundle may inline the package's JavaScript, which then loads its dependencies from the bundle.
      linkDependenciesAtTopLevel: true
    });
  }
  await createServerWrapper({
    distFolderPath,
    handlerFileName: buildConfig.preserveServerOutputDirectory
      ? `${basename(buildConfig.serverOutputPath)}/${buildConfig.handlerFileName}`
      : buildConfig.handlerFileName,
    wrapperType: buildConfig.wrapperType
  });

  // Clean up build output
  await remove(join(distFolderPath, 'build-output'));

  // Build the server function package
  const serverFunction = await runPartActivity(activity, 'serverFunction', (partActivity) =>
    buildUsingCustomArtifact({
      distFolderPath: join(distFolderPath, 'serverFunction'),
      cwd,
      existingDigests,
      name: serverFunctionName,
      packagePath: join(distFolderPath, 'server-function'),
      activity: partActivity,
      handler: 'index-wrap.handler',
      archiveItem,
      createPackagingError
    })
  );

  bundlingSsrWebFunctionsStep.succeed();

  return [serverFunction].filter(Boolean);
};
