/**
 * Something in the repository that runs.
 *
 * Every field here answers a question about *observed code*, never about desired infrastructure.
 * There is deliberately no "kind" saying web-service or function or static site: that is a
 * classification, classification is the composer's job, and an enum handed to the agent would both
 * re-import the variance we are trying to remove and fail to express the distinctions Stacktape
 * actually makes.
 *
 * The test for adding a field: could a careful person confirm or refute it by reading the
 * repository? If not, it does not belong — a field describing what infrastructure *should* be is
 * "the agent writes the config" wearing a different hat.
 */

import { z } from 'zod';
import { citationSchema, factSourceSchema } from './citation';

/**
 * What a variable is *for*, which decides where its value has to come from and when.
 *
 * This is the highest-value classification in the whole schema, because it is the difference
 * between infrastructure that deploys and an application that works:
 *
 * - `build-time` values are compiled into an artifact. Supply one only at runtime and a front-end
 *   ships with an empty string where its API URL should be — and the deploy goes green.
 * - `cross-service-reference` values must resolve to another service's generated address, which
 *   nobody can hardcode because it does not exist until the stack is created.
 * - `infra-dependency` values come from something we are provisioning.
 * - `third-party-secret` values we cannot know and must never guess; the user supplies them and
 *   they go straight to secret storage.
 * - `runtime-config` is the ordinary remainder: log levels, feature flags, ports.
 */
export const environmentVariableRoleSchema = z.enum([
  'infra-dependency',
  'third-party-secret',
  'build-time',
  'runtime-config',
  'cross-service-reference'
]);

export type EnvironmentVariableRole = z.infer<typeof environmentVariableRoleSchema>;

export const environmentVariableUseSchema = z.object({
  name: z.string().min(1),
  role: environmentVariableRoleSchema,
  /** Which dependency supplies it, when the role is `infra-dependency`. */
  dependencyName: z.string().min(1).optional(),
  /**
   * Which service it addresses, when the role is `cross-service-reference`, or when a `build-time` value is another
   * service's address (a frontend's `VITE_API_URL`).
   */
  targetServiceName: z.string().min(1).optional(),
  /**
   * Which part of that service's address the source manifest requests.
   *
   * Render distinguishes a hostname, port and `host:port`, while Stacktape's portable service
   * reference is a complete URL. Keeping the observed shape lets the composer refuse a lossy
   * conversion instead of quietly putting `https://...` where an application expects a bare host.
   * `arn` is a function's name or ARN, which code passes to the Lambda `Invoke` API (`TAX_FUNCTION_NAME`).
   */
  targetServiceProperty: z.enum(['url', 'host', 'port', 'hostport', 'arn']).optional(),
  /** A deployment manifest gives the variable a value. `safeLiteralValue` holds it when it is a plain setting. */
  hasDeclaredValue: z.boolean().optional(),
  /**
   * The value a committed deployment manifest gives the variable, kept when it is an ordinary setting
   * (`LOG_CHANNEL=stderr`), so nobody has to create a secret for it. A credential, a placeholder and an address that
   * only exists locally are left out: see `safeDeclaredLiteral`.
   */
  safeLiteralValue: z.string().max(200).optional(),
  /** False when the code has a working fallback for its absence. */
  required: z.boolean().default(true),
  /**
   * The code sends HTTP requests to the address the variable holds: `fetch(process.env.API_URL + '/me')`,
   * `` `${process.env.API_URL}/orders` ``, `requests.get(os.environ['API_URL'])`. Left unset, every one of them fails.
   */
  requestedOverHttp: z.literal(true).optional(),
  evidence: z.array(citationSchema).default([])
});

export type EnvironmentVariableUse = z.infer<typeof environmentVariableUseSchema>;

/**
 * How often and for how long the process runs.
 *
 * Together with `exposesHttp` and `longLivedConnections` this is what the composer classifies from.
 * A per-request HTTP service can be a function; the same service holding websockets cannot.
 */
export const executionModelSchema = z.enum(['per-request', 'long-running', 'scheduled', 'one-shot']);
export type ExecutionModel = z.infer<typeof executionModelSchema>;

/**
 * Constraints a service must satisfy however it was produced.
 *
 * Stated once and applied by both this schema and the agent submission schema. A submission schema
 * looser than its target lets `submit_facts` answer "accepted" to something that then fails when it
 * is merged: the model is told it succeeded, the run crashes afterwards, and the one opportunity to
 * have it fix the problem has already gone. That happened on a live run, and the fix was a second
 * copy of these rules — which is exactly how the two drift apart again.
 *
 * The messages are written for the agent, because it is the only reader that can act on them.
 *
 * Only the rules that hold for *any* producer live here. A cross-service reference with no target,
 * for instance, is a hard error for the agent — it is told to report an unknown instead — but an
 * ordinary gap in a probe-built document, which `checkFactsCompleteness` turns into a decision. That
 * rule therefore stays on the submission schema.
 */
export const checkServiceConsistency = (
  service: {
    executionModel: ExecutionModel;
    schedule?: string | undefined;
    exposesHttp: boolean;
    functionEntrypoint?: string | undefined;
    functionTriggers?: readonly FunctionTrigger[] | undefined;
    environmentVariables: readonly Pick<
      EnvironmentVariableUse,
      'name' | 'role' | 'dependencyName' | 'targetServiceName'
    >[];
  },
  ctx: z.RefinementCtx
): void => {
  // A scheduled service with no schedule is the clearest case: the composer cannot emit anything for
  // it, so catching it at the boundary turns a broken config into something we can still decide.
  if (service.executionModel === 'scheduled' && service.schedule === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['schedule'],
      message: 'A scheduled service must state its schedule, or report a `schedule-unknown` unknown instead.'
    });
  }
  if (service.exposesHttp && service.executionModel === 'one-shot') {
    ctx.addIssue({
      code: 'custom',
      path: ['executionModel'],
      message: 'A service cannot both serve HTTP and run once to completion.'
    });
  }
  // A job that runs once per message is started by its queue too, without a handler.
  if (
    (service.functionTriggers?.length ?? 0) > 0 &&
    service.functionEntrypoint === undefined &&
    service.executionModel !== 'one-shot'
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['functionTriggers'],
      message: 'Function triggers require a `functionEntrypoint`, or a `one-shot` service that each event starts.'
    });
  }
  for (const variable of service.environmentVariables) {
    if (variable.role === 'infra-dependency' && variable.dependencyName === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['environmentVariables'],
        message: `"${variable.name}" is an infrastructure dependency, so it must name the dependency that supplies it (use the name from the project brief, for example "mainDatabase").`
      });
    }
  }
};

/**
 * A repository-relative POSIX path, and nothing that could escape the repository.
 *
 * These strings become build contexts and Dockerfile paths further down, so a `../../..` — from an
 * agent, or from a probe reading a malformed manifest — would make packaging read outside the
 * project. Rejecting the shape here is cheap; the filesystem boundary checks again before opening
 * anything.
 */
export const repositoryPathSchema = z
  .string()
  .min(1)
  .refine((value) => !value.startsWith('/') && !/^[A-Za-z]:/.test(value), 'must be repository-relative')
  .refine((value) => !value.split('/').includes('..'), 'must not contain ".."')
  // POSIX separators only, and no empty segment. Both keep the string comparable to the file listing
  // the probes work from, where `apps\web` and `a//b` are simply not names anything has.
  .refine((value) => !value.includes('\\'), 'must use forward slashes')
  .refine((value) => !value.includes('//'), 'must not contain an empty path segment');

/**
 * An event that invokes a handler-shaped service.
 *
 * These are observations from deployment descriptors such as AWS SAM, not infrastructure choices:
 * the composer still decides which Stacktape integration represents each trigger.
 */
export const functionTriggerSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('http'),
    method: z.string().min(1),
    path: z.string().min(1),
    /**
     * The API Gateway event shape the handler is written for. `2.0` when it reads `APIGatewayProxyEventV2`
     * (`event.requestContext.http.method`, `event.rawPath`); Stacktape's HTTP API defaults to `1.0`.
     */
    payloadFormat: z.enum(['1.0', '2.0']).optional(),
    /** Path parameters the handler reads by name (`event.pathParameters.sku`), which its route has to define. */
    pathParameters: z.array(z.string().min(1)).optional(),
    /**
     * `aws-iam`: the route accepts only requests signed with AWS credentials (an `aws_iam`/`AWS_IAM` authorizer).
     * `jwt`: the handler reads the claims a JWT authorizer puts on the request, so the route has to sit behind one.
     */
    authorization: z.enum(['aws-iam', 'jwt']).optional()
  }),
  z.object({
    type: z.literal('queue'),
    dependencyName: z.string().min(1),
    batchSize: z.number().int().positive().optional(),
    /** How long the event source gathers messages before it invokes the handler. Lambda requires one above 10 messages. */
    maxBatchWindowSeconds: z.number().int().min(0).max(300).optional(),
    /** The most function instances the queue may run at once (`ScalingConfig.MaximumConcurrency`). */
    maximumConcurrency: z.number().int().min(2).max(1000).optional(),
    /**
     * The handler returns `batchItemFailures` and the event source is told to read them
     * (`ReportBatchItemFailures`). Without that setting a handler that reports failures acknowledges the whole batch.
     */
    reportBatchItemFailures: z.literal(true).optional()
  }),
  z.object({
    type: z.literal('topic'),
    dependencyName: z.string().min(1),
    /** The subscription's attribute filter policy, in SNS syntax. Without it the handler receives every message. */
    filterPolicy: z.record(z.string(), z.unknown()).optional()
  }),
  z.object({
    type: z.literal('object-storage'),
    dependencyName: z.string().min(1),
    eventType: z.string().min(1).optional(),
    /** Object-key prefix and suffix the notification is limited to. */
    keyPrefix: z.string().min(1).optional(),
    keySuffix: z.string().min(1).optional()
  }),
  z.object({
    type: z.literal('schedule'),
    rate: z.string().min(1),
    /** The descriptor deploys the schedule switched off. */
    enabled: z.literal(false).optional(),
    /** The fixed event payload the schedule sends instead of the default scheduled event. */
    input: z.union([z.record(z.string(), z.unknown()), z.string().min(1)]).optional(),
    /** A JSONPath selecting the part of the scheduled event that is sent. */
    inputPath: z.string().min(1).optional()
  }),
  /** The function's own HTTPS endpoint (a Lambda function URL), for a handler written for `LambdaFunctionURLEvent`. */
  z.object({ type: z.literal('url') }),
  z.object({
    type: z.literal('websocket'),
    /** The `websocket-api` dependency whose routes invoke the handler. */
    dependencyName: z.string().min(1),
    /** The route keys the handler compares `requestContext.routeKey` against: `$connect`, `$disconnect`, `sendMessage`. */
    routeKeys: z.array(z.string().min(1)).min(1)
  }),
  z.object({
    type: z.literal('dynamodb-stream'),
    /** The table whose stream invokes the handler. */
    dependencyName: z.string().min(1),
    /** The item images the handler reads from each record, which the table's stream has to carry. */
    streamType: z.enum(['NEW_IMAGE', 'OLD_IMAGE', 'NEW_AND_OLD_IMAGES'])
  }),
  z.object({
    type: z.literal('event-bus'),
    dependencyName: z.string().min(1),
    /** The `detail-type` values the handler is written for, each of which some code in the repository publishes. */
    detailTypes: z.array(z.string().min(1)).min(1),
    /** The `Source` values that code publishes them with. */
    sources: z.array(z.string().min(1)).optional()
  }),
  z.object({
    type: z.literal('unmapped'),
    /** Human-readable event kind read from a descriptor that composition cannot represent yet. */
    sourceType: z.string().min(1),
    /**
     * Why it was left out, when the event was translatable but leaving it out is the safe choice: a route behind an
     * authorizer init cannot reproduce would otherwise become public, and a disabled event would start running.
     * `import-gap`: the event declares a setting init did not carry; an import gap names it.
     */
    reason: z.enum(['protected-route', 'disabled', 'import-gap']).optional()
  })
]);

export type FunctionTrigger = z.infer<typeof functionTriggerSchema>;

/** The source proved the process serves no HTTP: a NestJS microservice bootstrap without an HTTP application. */
export const hasNonHttpListener = (service: { listenerNotes?: ReadonlyArray<{ kind: string }> | undefined }): boolean =>
  service.listenerNotes?.some((note) => note.kind === 'tcp-microservice' || note.kind === 'broker-microservice') ??
  false;

/**
 * The dependency whose writes invoke the handler: a queue it sends to, a bucket it puts into, a table it updates. Its
 * own output pointed there would invoke it again with every write. A WebSocket handler replying through the API that
 * invokes it is the normal pattern, so a WebSocket route does not count.
 */
export const invokingDependencyName = (trigger: FunctionTrigger): string | undefined =>
  'dependencyName' in trigger && trigger.type !== 'websocket' ? trigger.dependencyName : undefined;

/**
 * The `unmapped` source of an HTTP handler whose route the code does not state, when several handlers serve HTTP and
 * none of them can take the catch-all route alone.
 */
export const UNROUTED_HTTP_SOURCE = 'HTTP requests on a route the code does not name';

/** The `unmapped` source of a function the repository's own code invokes with the Lambda `Invoke` API. */
export const DIRECT_INVOCATION_SOURCE = 'a direct Lambda invocation from your code';

const containerEntrypointSchema = z
  .string()
  .min(1)
  .refine((value) => {
    const file = value.split(':')[0];
    return file !== undefined && repositoryPathSchema.safeParse(file).success;
  }, 'must begin with a repository-relative source file');

/**
 * Everything a service is, apart from where the claim came from.
 *
 * Shared verbatim with the agent submission schema, which is this shape minus `source` — the agent
 * is not allowed to stamp its own provenance. Keeping one copy is not tidiness: a submission schema
 * that has drifted looser than the facts schema accepts a submission that then fails on merge, and
 * the model is told it succeeded after the last chance to have it fix anything.
 */
export const serviceShape = {
  name: z.string().min(1),
  /** Repository-relative directory this service is built and run from. */
  path: repositoryPathSchema,
  /**
   * Which process within that directory this is, when a directory holds more than one.
   *
   * A `Procfile` with `web:` and `worker:` in it is one codebase and two deployable things, sharing
   * a build and differing only in how they start. Services are otherwise folded together by
   * directory, which is right for the usual case — a manifest and a Procfile describing the same
   * application — and would silently discard the worker without this.
   *
   * Absent means "the main process here", which is what folds with what the other probes found.
   */
  processType: z.string().min(1).optional(),
  language: z.string().min(1),
  /** Declared runtime version, e.g. `22` or `3.12`. Decides buildpack and runtime selection. */
  runtimeVersion: z.string().min(1).optional(),
  /**
   * The JavaScript runtime the code is written for, when it is not Node.js. A Bun server (`export default app`,
   * `Bun.serve`) or a Deno one (`Deno.serve`) starts nothing under Node, so the container must run it with its own
   * runtime.
   */
  javascriptRuntime: z.enum(['bun', 'deno']).optional(),
  framework: z.string().min(1).optional(),

  // ── Observations the composer classifies from ────────────────────────────────────────────────
  exposesHttp: z.boolean(),
  /**
   * Only other backend services of this repository call it: one that serves HTTP itself reads its address, and no
   * frontend does. Such a service needs no public address.
   */
  internalOnly: z.boolean().optional(),
  port: z.number().int().positive().optional(),
  /**
   * What the source says about how the process takes traffic that the fields above cannot carry, each cited by the
   * file that shows it. Composition turns them into review items.
   *
   * - `unread-port`: the listener fixes a port with an expression init could not read (`listen(4000 + 1)`).
   * - `tcp-microservice`: a NestJS microservice that accepts TCP or gRPC connections instead of HTTP.
   * - `broker-microservice`: a NestJS microservice that consumes a message broker and accepts no connections.
   * - `no-http-server`: an HTTP framework is installed, but the file the start script runs starts no server.
   * - `port-variable`: the code reads `PORT`, which Stacktape sets, so the port it listens on is not a number to find.
   *
   * The two microservice notes come from the program's own bootstrap, so they outrank an HTTP framework dependency.
   */
  listenerNotes: z
    .array(
      z.object({
        kind: z.enum(['unread-port', 'tcp-microservice', 'broker-microservice', 'no-http-server', 'port-variable']),
        path: repositoryPathSchema
      })
    )
    .optional(),
  /**
   * Connections held open beyond a single request.
   *
   * Rules out a per-request execution target regardless of anything else, and decides whether the
   * generated load balancer needs a longer idle timeout and whether the application needs a shared
   * adapter to work across more than one instance.
   */
  longLivedConnections: z.enum(['websocket', 'sse', 'none']).default('none'),
  executionModel: executionModelSchema,
  /** Cron or rate expression, when `executionModel` is `scheduled`. */
  schedule: z.string().min(1).optional(),
  /** A directory of built assets this service serves itself, rather than from a CDN. */
  servesStaticAssets: z
    .object({
      path: repositoryPathSchema,
      /**
       * A build config that sets the output directory in a way init could not read (a computed `outDir`, a moved Vite
       * `root`). `path` is then the framework default, not a proven location.
       */
      unreadOutputConfig: repositoryPathSchema.optional(),
      /** Every route is the one page the client renders (`ssr: false`), so unknown paths must fall back to it. */
      singlePageApp: z.literal(true).optional()
    })
    .optional(),
  /**
   * Paths the application writes to on local disk.
   *
   * The most common silent containerisation failure there is. A container's filesystem does not
   * survive a restart, so a SQLite file or an uploads directory works perfectly until the first
   * redeploy and then quietly loses everything written since launch.
   */
  writesLocalFilesystem: z
    .object({
      paths: z.array(z.string().min(1)).min(1),
      purpose: z.enum(['sqlite', 'uploads', 'cache', 'logs', 'unknown'])
    })
    .optional(),

  /**
   * Named volumes a deployment manifest mounts into the container (Compose `uploads:/app/uploads`). What the process
   * writes there must survive restarts and redeploys, which the container's own filesystem does not.
   */
  persistentVolumes: z
    .array(
      z.object({
        name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/),
        mountPath: z.string().startsWith('/'),
        /** The container may read the volume but not write it (`:ro`, `read_only: true`). */
        readOnly: z.literal(true).optional(),
        /** The directory inside the volume the mount exposes (`volume.subpath`), as the manifest states it. */
        subpath: z.string().min(1).optional()
      })
    )
    .optional(),

  /**
   * The HTTP methods of the presigned S3 upload URLs the service hands out: PUT for `getSignedUrl` with a
   * `PutObjectCommand` or boto3's `generate_presigned_url('put_object', ...)`, POST for a presigned POST form. A browser uploading with one needs CORS on the bucket; without
   * it the upload fails in the browser while the same request works from curl.
   */
  presignedUploadMethods: z.array(z.enum(['PUT', 'POST'])).optional(),

  // ── How it is built and started ──────────────────────────────────────────────────────────────
  buildCommand: z.string().min(1).optional(),
  startCommand: z.string().min(1).optional(),
  /**
   * `startCommand` replaces the image's own command because a deployment manifest says so (a Compose `command` or
   * `entrypoint`). It then decides what runs, over the Dockerfile's `CMD` and over an entry file found by convention.
   */
  commandOverridesImage: z.literal(true).optional(),
  /** The package's own local development server command (its `dev` script), which `stacktape dev` runs. */
  devCommand: z.string().min(1).optional(),
  /**
   * Repository directory from which packaging/build commands run when it differs from the source
   * directory that owns the service. Deployment manifests commonly build a child app from the
   * monorepo root; keeping the two paths separate prevents root-level env files from being assigned
   * to every app while preserving the declared Docker/build context.
   */
  buildRoot: repositoryPathSchema.optional(),
  /** Source entrypoint for Stacktape's container buildpack, optionally followed by `:app` for Python. */
  containerEntrypoint: containerEntrypointSchema.optional(),
  /** Source file exporting a Lambda-compatible handler. Its presence proves this is per-invocation compute. */
  functionEntrypoint: repositoryPathSchema.optional(),
  /**
   * The handler as the platform names it, when the entry file alone does not identify it. A .NET function is
   * `Assembly::Namespace.Class::Method`; nothing in `LambdaEntryPoint.cs` says which method the runtime calls. For
   * JavaScript, TypeScript, Python and Ruby it is the exported function's name (`main` for `handler.main`), present
   * only when it is not the runtime's default `handler`.
   */
  functionHandler: z.string().min(1).optional(),
  /** The function timeout a deployment manifest declares, in seconds. */
  functionTimeoutSeconds: z.number().int().positive().max(1800).optional(),
  /** The function memory a deployment manifest declares, in MB. */
  functionMemoryMb: z.number().int().min(128).max(10240).optional(),
  /** Lambda layer ARNs a deployment manifest attaches; the handler may load code from them (`/opt/nodejs/...`). */
  functionLayers: z
    .array(z.string().regex(/^arn:aws[a-z-]*:lambda:[a-z0-9-]+:\d{12}:layer:[A-Za-z0-9_-]+:\d+$/))
    .max(5)
    .optional(),
  /** The instruction set a deployment manifest builds the function for. */
  functionArchitecture: z.enum(['x86_64', 'arm64']).optional(),
  /** The concurrency a deployment manifest reserves for the function, which also caps it. */
  functionReservedConcurrency: z.number().int().min(0).optional(),
  /**
   * The IAM permissions a deployment manifest gives the function, translated statement by statement. When present,
   * the function gets exactly these instead of the access `connectTo` grants: a read-only policy or an explicit Deny
   * must not become full read-write access.
   */
  functionIamStatements: z
    .array(
      z.object({
        effect: z.enum(['Allow', 'Deny']),
        actions: z.array(z.string().regex(/^(?:\*|[a-zA-Z0-9-]+:[A-Za-z0-9*]+)$/)).min(1),
        resources: z
          .array(
            z.union([
              z.literal('*'),
              z.string().regex(/^arn:aws[a-z-]*:[A-Za-z0-9:/*_.+=,@-]+$/),
              z.object({
                dependencyName: z.string().min(1),
                /** What follows the resource's ARN: `/*` for a bucket's objects, `/index/*` for a table's indexes. */
                suffix: z
                  .string()
                  .regex(/^[A-Za-z0-9/*_.:-]+$/)
                  .optional()
              })
            ])
          )
          .min(1)
      })
    )
    .max(50)
    .optional(),
  /** Repository-declared events that invoke `functionEntrypoint`, or that start a `one-shot` service. */
  functionTriggers: z.array(functionTriggerSchema).default([]),
  /** Repository-relative path to a Dockerfile, when the service ships one. */
  dockerfile: repositoryPathSchema.optional(),
  /**
   * A prebuilt image the service runs from, when the deployment manifest declares one instead of a build (a Render
   * `image` service, for example). Nothing in the repository is built for it.
   */
  containerImage: z.string().min(1).optional(),
  healthCheckPath: z.string().min(1).optional(),
  /**
   * The readiness command a deployment manifest declares for the container (Compose `healthcheck.test`), in exec form:
   * `['CMD', 'node', 'health.js']` or `['CMD-SHELL', 'pg_isready']`.
   */
  containerHealthCheck: z
    .object({
      command: z.array(z.string().min(1)).min(2),
      intervalSeconds: z.number().int().positive().optional(),
      timeoutSeconds: z.number().int().positive().optional(),
      retries: z.number().int().positive().optional(),
      startPeriodSeconds: z.number().int().min(0).optional()
    })
    .optional(),

  /**
   * Where this service sits in a workspace, when the repository is a monorepo.
   *
   * Monorepos are the most breakage-dense shape this pipeline meets, and almost all of it is
   * packaging rather than infrastructure: shared packages that must be built first, a generated
   * database client, a build that only works from the repository root. A path and a build command
   * cannot express any of that.
   */
  workspace: z
    .object({
      packageName: z.string().min(1).optional(),
      /** Workspace packages this service imports and therefore needs built and included. */
      internalDependencies: z.array(z.string().min(1)).default([]),
      /** True when the build command must run from the repository root, not the service directory. */
      buildsFromRoot: z.boolean().default(false)
    })
    .optional(),

  environmentVariables: z.array(environmentVariableUseSchema).default([]),
  evidence: z.array(citationSchema).default([])
} as const;

export const serviceFactSchema = z
  .object({ ...serviceShape, source: factSourceSchema })
  .superRefine(checkServiceConsistency);

export type ServiceFact = z.infer<typeof serviceFactSchema>;
/** A service as written by a producer, before schema defaults are applied. */
export type ServiceFactInput = z.input<typeof serviceFactSchema>;
