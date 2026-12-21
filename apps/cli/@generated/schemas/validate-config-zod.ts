// @ts-nocheck
import { z } from "zod"

// Expressions used more than once are defined once, before their first use.
const __stacktapeSharedZod0 = z.string()
const __stacktapeSharedZod1 = __stacktapeSharedZod0.optional()
const __stacktapeSharedZod2 = z.enum(["af-south-1","ap-east-1","ap-northeast-1","ap-northeast-2","ap-northeast-3","ap-south-1","ap-southeast-1","ap-southeast-2","ca-central-1","eu-central-1","eu-north-1","eu-south-1","eu-west-1","eu-west-2","eu-west-3","me-south-1","sa-east-1","us-east-1","us-east-2","us-west-1","us-west-2"])
const __stacktapeSharedZod3 = z.enum(["internet","scoping-workloads-in-vpc","vpc","whitelisted-ips-only"])
const __stacktapeSharedZod4 = z.array(__stacktapeSharedZod0)
const __stacktapeSharedZod5 = __stacktapeSharedZod4.optional()
const __stacktapeSharedZod6 = z.any()
const __stacktapeSharedZod7 = z.record(__stacktapeSharedZod0, __stacktapeSharedZod6)
const __stacktapeSharedZod8 = __stacktapeSharedZod7.optional()
const __stacktapeSharedZod9 = __stacktapeSharedZod0.describe("#### Script Name\n\n---\n\nThe name of the script to execute. The script must be defined in the `scripts` section of your configuration.")
const __stacktapeSharedZod10 = z.preprocess((val) => typeof val === "boolean" ? val : val === "true" ? true : val === "false" ? false : val, z.boolean())
const __stacktapeSharedZod11 = __stacktapeSharedZod10.optional()
const __stacktapeSharedZod12 = __stacktapeSharedZod11.describe("#### Skip this hook in CI/CD environments (GitHub Actions, GitLab CI, and similar systems).\n\n---\n\nUseful for hooks that only make sense locally (e.g., opening a browser, interactive prompts).").default(false)
const __stacktapeSharedZod13 = __stacktapeSharedZod11.describe("#### Skip this hook when running locally; only run in CI/CD.\n\n---\n\nUseful for CI-only tasks (e.g., uploading test reports, notifying Slack).").default(false)
const __stacktapeSharedZod14 = z.enum(["continue","fail"]).optional().describe("#### What happens when the script fails.\n\n---\n\n- `fail`: the command stops and exits with an error, and the hooks listed after this one don't run. When an\n  `afterDeploy` hook fails, the deployment has already finished and stays live. The command still exits with an\n  error, so a CI job fails.\n- `continue`: the failure is printed as a warning and the command carries on.\n\nUse `continue` for work that must not fail a deploy, such as sending a notification.")
const __stacktapeSharedZod15 = z.array(z.object({
  "scriptName": __stacktapeSharedZod9,
  "skipOnCI": __stacktapeSharedZod12,
  "skipOnLocal": __stacktapeSharedZod13,
  "onFailure": __stacktapeSharedZod14.default("fail") }).strict()
).optional()
const __stacktapeSharedZod16 = __stacktapeSharedZod1.describe("#### Execute Script\n\n---\n\nThe path to a script file to execute. The script can be written in JavaScript, TypeScript, or Python and runs in a separate process.\n\nJavaScript and TypeScript files run with `bun` when it is on `PATH`, and otherwise with the runtime built into Stacktape, so they need nothing installed. Python files run with `python` or `python3`, or with the executable set by `stacktape defaults set`. You can only use one of `executeScript`, `executeScripts`, `executeCommand`, or `executeCommands`.").optional()
const __stacktapeSharedZod17 = __stacktapeSharedZod1.describe("#### Execute Command\n\n---\n\nA single terminal command to execute in a separate shell process.\n\nThe command runs on the machine executing the Stacktape command. Be aware of potential differences between local and CI environments (e.g., OS, shell). You can only use one of `executeScript`, `executeScripts`, `executeCommand`, or `executeCommands`.").optional()
const __stacktapeSharedZod18 = __stacktapeSharedZod5.describe("#### Execute Scripts\n\n---\n\nA list of script files to execute sequentially. Each script runs in a separate process.\n\nThe scripts can be written in JavaScript, TypeScript, or Python, and run as described for `executeScript`. You can only use one of `executeScript`, `executeScripts`, `executeCommand`, or `executeCommands`.").optional()
const __stacktapeSharedZod19 = __stacktapeSharedZod5.describe("#### Execute Commands\n\n---\n\nA list of terminal commands to execute sequentially. Each command runs in a separate shell process.\n\nThe commands run on the machine executing the Stacktape command. Be aware of potential differences between environments. You can only use one of `executeScript`, `executeScripts`, `executeCommand`, or `executeCommands`.").optional()
const __stacktapeSharedZod20 = __stacktapeSharedZod1.describe("#### Working Directory\n\n---\n\nThe directory where the script or command will be executed.")
const __stacktapeSharedZod21 = z.enum(["capture","ignore","inherit"]).optional().describe("#### Standard I/O Mode\n\n---\n\nControls how Stacktape connects the script process to the terminal.\n\n- `capture` streams stdout and stderr through Stacktape's progress UI and does not give the script terminal input.\n- `inherit` temporarily hands the terminal to the script, including stdin. Use this for interactive programs.\n- `ignore` suppresses all script standard I/O.\n\n`inherit` temporarily hides the dashboard and restores it after the script exits.").default("capture")
const __stacktapeSharedZod22 = __stacktapeSharedZod5.describe("#### Connect To\n\n---\n\nA list of resources the script needs to interact with. Stacktape automatically injects environment variables with connection details for each specified resource.\n\nEnvironment variable names are in the format `STP_[RESOURCE_NAME]_[VARIABLE_NAME]` (e.g., `STP_MY_DATABASE_CONNECTION_STRING`).\n\n**Injected Variables by Resource Type:**\n- **`Bucket`**: `NAME`, `ARN`\n- **`DynamoDbTable`**: `NAME`, `ARN`, `STREAM_ARN`\n- **`MongoDbAtlasCluster`**: `CONNECTION_STRING`\n- **`RelationalDatabase`**: `CONNECTION_STRING`, `JDBC_CONNECTION_STRING`, `HOST`, `PORT`. For Aurora clusters, `READER_CONNECTION_STRING`, `READER_JDBC_CONNECTION_STRING`, and `READER_HOST` are also included.\n- **`Redis`**: `HOST`, `READER_HOST`, `PORT`\n- **`EventBus`**: `ARN`\n- **`Function`**: `ARN`\n- **`BatchJob`**: `JOB_DEFINITION_ARN`, `STATE_MACHINE_ARN`\n- **`UserAuthPool`**: `ID`, `CLIENT_ID`, `ARN`\n- **`SnsTopic`**: `ARN`, `NAME`\n- **`SqsQueue`**: `ARN`, `NAME`, `URL`\n- **`UpstashKafkaTopic`**: `TOPIC_NAME`, `TOPIC_ID`, `USERNAME`, `PASSWORD`, `TCP_ENDPOINT`, `REST_URL`\n- **`UpstashRedis`**: `HOST`, `PORT`, `PASSWORD`, `REST_TOKEN`, `REST_URL`, `REDIS_URL`\n- **`PrivateService`**: `ADDRESS`\n- **`WebService`**: `URL`").optional()
const __stacktapeSharedZod23 = z.preprocess((val) => typeof val === "number" ? val : typeof val === "string" ? Number(val) : val, z.number())
const __stacktapeSharedZod24 = z.array(z.object({
  "name": __stacktapeSharedZod0.describe("#### Environment variable name (e.g., `DATABASE_URL`, `API_KEY`)."),
  "value": z.union([__stacktapeSharedZod0.describe("#### Environment variable value. Numbers and booleans are converted to strings."), __stacktapeSharedZod23.describe("#### Environment variable value. Numbers and booleans are converted to strings."), __stacktapeSharedZod10.describe("#### Environment variable value. Numbers and booleans are converted to strings.")]).describe("#### Environment variable value. Numbers and booleans are converted to strings.") }).strict()
).optional()
const __stacktapeSharedZod25 = __stacktapeSharedZod24.describe("#### Environment Variables\n\n---\n\nA list of environment variables to pass to the script or command.\n\nValues can be:\n- A static string, number, or boolean.\n- The result of a [custom directive](https://docs.stacktape.com/configuration/variables-and-reuse/#custom-directives).\n- A reference to another resource's parameter using the [`$ResourceParam` directive](https://docs.stacktape.com/configuration/referenceable-parameters/).\n- A value from a [secret](https://docs.stacktape.com/configuration/secrets/) using the [`$Secret` directive](https://docs.stacktape.com/configuration/directives/#secret).").optional()
const __stacktapeSharedZod26 = __stacktapeSharedZod1.describe("#### Assume Role of Resource\n\n---\n\nThe name of a deployed resource whose IAM role the script should assume. This grants the script the same permissions as the specified resource.\n\nThe resource must be deployed before the script is executed. Stacktape injects temporary AWS credentials as environment variables, which are automatically used by most AWS SDKs and CLIs.\n\n**Supported Resource Types:**\n- `function`\n- `batch-job`\n- `worker-service`\n- `web-service`\n- `private-service`\n- `multi-container-workload`\n- `nextjs-web`\n- `astro-web`\n- `nuxt-web`\n- `sveltekit-web`\n- `solidstart-web`\n- `tanstack-web`\n- `remix-web`").optional()
const __stacktapeSharedZod27 = __stacktapeSharedZod23.optional()
const __stacktapeSharedZod28 = z.array(z.object({
  "name": __stacktapeSharedZod0.describe("#### Tag name (1-128 characters)."),
  "value": __stacktapeSharedZod0.describe("#### Tag value (1-256 characters).") }).strict()
).optional()
const __stacktapeSharedZod29 = z.enum(["ec2","gateway","ha-ec2"])
const __stacktapeSharedZod30 = z.literal(2)
const __stacktapeSharedZod31 = z.literal(3)
const __stacktapeSharedZod32 = z.object({
  "enabled": __stacktapeSharedZod11.describe("#### Turn distributed tracing on or off.\n\n---\n\nWhen enabled, Stacktape instruments supported resources with OpenTelemetry automatically: every\nrequest produces a trace — a timeline of the work it caused (handler execution, SQL queries,\nHTTP calls to other services) — viewable in the Console. Traces are stored in your AWS account\nusing X-Ray Transaction Search, priced at ~$0.35 per GB of span data.\n\nEnabling tracing in any stack turns on X-Ray Transaction Search for the **whole AWS account and\nregion**: spans from all X-Ray-instrumented workloads (Stacktape-managed or not) are then stored\nin the `aws/spans` CloudWatch Logs log group. When Stacktape itself performs this switch, it sets\nthe log group's retention to 30 days (only when no retention was set before); an already-enabled\nsetup is left exactly as found. Deleting\nthe stack does not switch Transaction Search back off, because other workloads may rely on it.\n\nNode.js functions get a slim OpenTelemetry runtime bundled directly into their code (ESM and\nCJS alike; HTTP and `fetch` calls are instrumented automatically). Python 3.10–3.13,\nJava 11/17/21 and .NET 8 functions are instrumented with the AWS-managed OpenTelemetry layer;\nfunctions on other runtimes are\nskipped with a warning. Container services run an OpenTelemetry collector sidecar (256 MB hard\nmemory cap and a low CPU weight within the task's allocation); the application itself needs the\nOpenTelemetry SDK — spans it emits reach the collector without further configuration. The\n`OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG` and the `stacktape.*` keys of\n`OTEL_RESOURCE_ATTRIBUTES` environment variables are managed by Stacktape; other OpenTelemetry\nvariables (like `OTEL_SERVICE_NAME`) can be overridden per resource.").optional(),
  "samplingRate": __stacktapeSharedZod27.describe("#### Fraction of requests to trace, between 0 and 1.\n\n---\n\n`1` records every request — ideal while traffic is small, because the interesting request is\nalways captured. Lower it as traffic grows to control span-storage cost (~$0.35/GB). Sampling\nis parent-based: once a request is sampled, every service it touches records its part of the\ntrace, so distributed traces stay complete.").default(1) }).strict()

const __stacktapeSharedZod33 = z.literal(false)
const __stacktapeSharedZod34 = z.literal("application-load-balancer")
const __stacktapeSharedZod35 = z.enum(["internal","internet"]).optional()
const __stacktapeSharedZod36 = z.object({
  "domainName": __stacktapeSharedZod0.describe("#### Your domain name (e.g., `mydomain.com` or `api.mydomain.com`), or a name under `stacktape-app.com`.\n\n---\n\nDon't include the protocol (`https://`). Your own domain must have a Route53 hosted zone\nin your AWS account, with your registrar's nameservers pointing to it.\n\nStacktape automatically creates a DNS record and provisions a free TLS certificate.\n\nA name such as `myshop.stacktape-app.com` replaces the resource's automatic Stacktape address and needs no\ndomain of your own. It needs the Stacktape Console, belongs to whichever stack claims it first, and can't share\nthe list with your own domains."),
  "customCertificateArn": __stacktapeSharedZod1.describe("#### Use your own TLS certificate instead of the auto-generated one.\n\n---\n\nProvide the ARN of an ACM certificate from your AWS account.\nOnly needed if you have specific certificate requirements (e.g., EV/OV certs).\nBy default, Stacktape provisions and renews free certificates automatically.").optional(),
  "disableDnsRecordCreation": __stacktapeSharedZod11.describe("#### Skip DNS record creation for this domain.\n\n---\n\nSet to `true` if you manage DNS records yourself (e.g., through Cloudflare or another DNS provider).\nStacktape will still provision the TLS certificate but won't touch your DNS.").default(false) }).strict()

const __stacktapeSharedZod37 = z.array(__stacktapeSharedZod36)
const __stacktapeSharedZod38 = z.union([__stacktapeSharedZod4, __stacktapeSharedZod37]).optional().describe("#### Custom domains.\n\n---\n\nBy default, Stacktape creates DNS records and TLS certificates for each domain.\nIf you manage DNS yourself, set `disableDnsRecordCreation` and provide `customCertificateArn`.\n\nBackward compatible format `string[]` is still supported.").optional()
const __stacktapeSharedZod39 = z.enum(["HTTP","HTTPS"])
const __stacktapeSharedZod40 = __stacktapeSharedZod5.describe("#### Restrict access to specific IP addresses/CIDRs. Default: all IPs allowed.").optional()
const __stacktapeSharedZod41 = __stacktapeSharedZod39.optional()
const __stacktapeSharedZod42 = __stacktapeSharedZod1.describe("#### Explicit origin domain. Only needed if the ALB has no `customDomains` and uses `customCertificateArns`.").optional()
const __stacktapeSharedZod43 = __stacktapeSharedZod10.describe("#### Enable CDN (CloudFront) for faster global delivery and lower bandwidth costs.\n\n---\n\nCaches responses at edge locations worldwide so users get content from the nearest server.\nThe CDN itself has no monthly fee — you pay per request (~$0.01/10k) and per GB transferred.").default(false)
const __stacktapeSharedZod44 = z.literal(true)
const __stacktapeSharedZod45 = z.object({
  "cacheMethods": z.array(z.enum(["GET","HEAD","OPTIONS"])).optional().describe("#### HTTP methods to cache. Use `['GET', 'HEAD', 'OPTIONS']` if your API uses CORS preflight.").optional(),
  "minTTL": __stacktapeSharedZod27.describe("#### Minimum cache time (seconds). Overrides `Cache-Control: max-age` if the origin sets a lower value.").optional(),
  "maxTTL": __stacktapeSharedZod27.describe("#### Maximum cache time (seconds). Caps how long the CDN caches content, even if the origin says longer.").optional(),
  "defaultTTL": __stacktapeSharedZod27.describe("#### Default cache time (seconds). Used when the origin response has no `Cache-Control` or `Expires` header.").optional(),
  "disableCompression": __stacktapeSharedZod11.describe("#### Disable automatic Gzip/Brotli compression. Compression is on by default and reduces transfer size/cost.").default(false),
  "cacheKeyParameters": z.object({
    "cookies": z.union([z.object({
        "none": __stacktapeSharedZod44.describe("#### No cookies are included in the cache key.") }).strict()
      , z.object({
        "whitelist": __stacktapeSharedZod4.describe("#### Only the listed cookies are included in the cache key.") }).strict()
      , z.object({
        "allExcept": __stacktapeSharedZod4.describe("#### All cookies except the listed ones are included in the cache key.") }).strict()
      , z.object({
        "all": __stacktapeSharedZod44.describe("#### All cookies are included in the cache key.") }).strict()
    ]).optional().describe("#### Which cookies to include in the cache key. Different cookie values = different cached responses.").optional(),
    "headers": z.union([z.object({
        "none": __stacktapeSharedZod44.describe("#### No headers are included in the cache key.") }).strict()
      , z.object({
        "whitelist": __stacktapeSharedZod4.describe("#### Only the listed headers are included in the cache key.") }).strict()
    ]).optional().describe("#### Which headers to include in the cache key. Different header values = different cached responses.").optional(),
    "queryString": z.union([z.object({
        "all": __stacktapeSharedZod44.describe("#### All query parameters are included in the cache key.") }).strict()
      , z.object({
        "none": __stacktapeSharedZod44.describe("#### No query parameters are included in the cache key.") }).strict()
      , z.object({
        "whitelist": __stacktapeSharedZod4.describe("#### Only the listed query parameters are included in the cache key.") }).strict()
    ]).optional().describe("#### Which query params to include in the cache key. Different param values = different cached responses.").optional() }).strict()
  .optional().describe("#### Which headers, cookies, and query params make responses unique in the cache.\n\n---\n\nDefaults: **Bucket** = URL path only. **API/ALB** = URL path + query string.\nValues included in the cache key are always forwarded to the origin.\n\nFor a product catalog that varies by language, include `lang` in the cache key so\n`/products?lang=en` and `/products?lang=fr` can be cached separately.").optional(),
  "cachePolicyId": __stacktapeSharedZod1.describe("#### Use a pre-existing AWS cache policy ID instead of configuring TTL and cache key options here.").optional() }).strict()

const __stacktapeSharedZod46 = __stacktapeSharedZod45.optional()
const __stacktapeSharedZod47 = __stacktapeSharedZod46.describe("#### Control how long and what gets cached at the CDN edge.\n\n---\n\nWhen the origin response has no `Cache-Control` header, defaults apply:\n- **Bucket origins**: cached for 6 months (or until invalidated on deploy).\n- **API Gateway / Load Balancer origins**: not cached.").optional()
const __stacktapeSharedZod48 = z.object({
  "customRequestHeaders": z.array(z.object({
    "headerName": __stacktapeSharedZod0.describe("#### Name of the header"),
    "value": __stacktapeSharedZod0.describe("#### Value of the header") }).strict()
  ).optional().describe("#### Static headers the CDN adds to every request sent to the origin (e.g., API keys, custom identifiers).").optional(),
  "allowedMethods": z.array(z.enum(["DELETE","GET","HEAD","OPTIONS","PATCH","POST","PUT"])).optional().describe("#### HTTP methods forwarded to the origin. Default: all methods.").optional(),
  "cookies": z.union([z.object({
      "none": __stacktapeSharedZod44.describe("#### No cookies are forwarded to the origin.") }).strict()
    , z.object({
      "whitelist": __stacktapeSharedZod4.describe("#### Only the listed cookies are forwarded to the origin.") }).strict()
    , z.object({
      "all": __stacktapeSharedZod44.describe("#### All cookies are forwarded to the origin.") }).strict()
  ]).optional().describe("#### Which cookies to forward to the origin. Default: all cookies.\n\n---\n\nCookies in the cache key (see `cachingOptions`) are always forwarded regardless of this setting.").optional(),
  "headers": z.union([z.object({
      "none": __stacktapeSharedZod44.describe("#### No headers are forwarded to the origin.") }).strict()
    , z.object({
      "whitelist": __stacktapeSharedZod4.describe("#### Only the listed headers are forwarded to the origin.") }).strict()
    , z.object({
      "allViewer": __stacktapeSharedZod44.describe("#### Forward all headers from the viewer's request.") }).strict()
    , z.object({
      "allViewerAndWhitelistCloudFront": __stacktapeSharedZod4.describe("#### Forward all viewer headers plus the listed CloudFront-specific headers (e.g., `CloudFront-Viewer-Country`).") }).strict()
    , z.object({
      "allExcept": __stacktapeSharedZod4.describe("#### Forward all viewer headers except the listed ones.") }).strict()
  ]).optional().describe("#### Which headers to forward to the origin. Default: all headers.\n\n---\n\n> The `Authorization` header must be added to `cachingOptions.cacheKeyParameters` to be forwarded.").optional(),
  "queryString": z.union([z.object({
      "all": __stacktapeSharedZod44.describe("#### All query parameters are forwarded to the origin.") }).strict()
    , z.object({
      "none": __stacktapeSharedZod44.describe("#### No query parameters are forwarded to the origin.") }).strict()
    , z.object({
      "whitelist": __stacktapeSharedZod4.describe("#### Only the listed query parameters are forwarded to the origin.") }).strict()
  ]).optional().describe("#### Which query params to forward to the origin. Default: all query params.").optional(),
  "originRequestPolicyId": __stacktapeSharedZod1.describe("#### Use a pre-existing AWS origin request policy ID instead of configuring forwarding options here.").optional() }).strict()
.optional()
const __stacktapeSharedZod49 = __stacktapeSharedZod48.describe("#### Control which headers, cookies, and query params are forwarded to your origin.\n\n---\n\nBy default, all headers/cookies/query params are forwarded. Use this to restrict\nwhat reaches your app (e.g., strip cookies for static content).").optional()
const __stacktapeSharedZod50 = __stacktapeSharedZod0.describe("#### URL path pattern to match (e.g., `/api/*`, `*.jpg`, `/docs/v2/*`). Wildcards supported.")
const __stacktapeSharedZod51 = __stacktapeSharedZod1.describe("#### Prepend a path prefix to requests before forwarding to the origin.\n\n---\n\nE.g., with prefix `/v2`, a request for `/users` is forwarded as `/v2/users`.").optional()
const __stacktapeSharedZod52 = z.object({
  "type": __stacktapeSharedZod34,
  "properties": z.object({
    "loadBalancerName": __stacktapeSharedZod0.describe("#### Name of the `application-load-balancer` resource to route to."),
    "listenerPort": __stacktapeSharedZod27.describe("#### Listener port on the load balancer. Only needed if using custom listeners.").optional(),
    "originDomainName": __stacktapeSharedZod42 }).strict()
}).strict()
.describe("#### Serve the matching requests from an Application Load Balancer.")
const __stacktapeSharedZod53 = z.literal("http-api-gateway")
const __stacktapeSharedZod54 = z.object({
  "type": __stacktapeSharedZod53,
  "properties": z.object({
    "httpApiGatewayName": __stacktapeSharedZod0.describe("#### Name of the `http-api-gateway` resource to route to.") }).strict()
}).strict()
.describe("#### Serve the matching requests from an HTTP API Gateway.")
const __stacktapeSharedZod55 = z.literal("function")
const __stacktapeSharedZod56 = z.object({
  "type": __stacktapeSharedZod55,
  "properties": z.object({
    "functionName": __stacktapeSharedZod0.describe("#### Name of the `function` resource to route to. The function must have `url.enabled: true`.") }).strict()
}).strict()
.describe("#### Serve the matching requests from a Lambda function with an enabled function URL.")
const __stacktapeSharedZod57 = z.literal("custom-origin")
const __stacktapeSharedZod58 = __stacktapeSharedZod0.describe("#### Domain name of the external origin (e.g., `api.example.com`).")
const __stacktapeSharedZod59 = __stacktapeSharedZod41.describe("#### Protocol for connecting to the origin.")
const __stacktapeSharedZod60 = __stacktapeSharedZod27.describe("#### Port on the origin. Defaults to 443 for HTTPS, 80 for HTTP.").optional()
const __stacktapeSharedZod61 = z.literal("bucket")
const __stacktapeSharedZod62 = __stacktapeSharedZod11.describe("#### Disable clean URL normalization (e.g., `/about` → `/about.html`).").default(false)
const __stacktapeSharedZod63 = z.object({
  "type": __stacktapeSharedZod61,
  "properties": z.object({
    "bucketName": __stacktapeSharedZod0.describe("#### Name of the `bucket` resource to route to."),
    "disableUrlNormalization": __stacktapeSharedZod62 }).strict()
}).strict()
.describe("#### Serve the matching requests from an S3 bucket.")
const __stacktapeSharedZod64 = __stacktapeSharedZod46.describe("#### Override caching behavior for requests matching this route.").optional()
const __stacktapeSharedZod65 = __stacktapeSharedZod48.describe("#### Override which headers, cookies, and query params are forwarded for this route.").optional()
const __stacktapeSharedZod66 = z.object({
  "onRequest": __stacktapeSharedZod1.describe("#### Name of an `edge-lambda-function` to run when the CDN receives a request (before cache lookup).\n\n---\n\nUse to modify the request, add auth checks, or return an immediate response without hitting the origin.").optional(),
  "onResponse": __stacktapeSharedZod1.describe("#### Name of an `edge-lambda-function` to run before returning the response to the client.\n\n---\n\nUse to modify response headers, add security headers, or set cookies.\nDoes not run if the origin returned a 400+ error or if `onRequest` already generated a response.").optional(),
  "onOriginRequest": __stacktapeSharedZod1.describe("#### Name of an `edge-lambda-function` to run before forwarding to the origin (after cache miss).\n\n---\n\nOnly runs on cache misses. Use to modify the request before it reaches your origin.\n\n> **Warning:** Stacktape uses this trigger internally for bucket/web-service/API Gateway CDN setups.\n> Overriding it may break default behavior. Only use if you know what you're doing.").optional(),
  "onOriginResponse": __stacktapeSharedZod1.describe("#### Name of an `edge-lambda-function` to run after the origin responds (before caching).\n\n---\n\nModify the response before it's cached and returned. Changes are cached as if they came from the origin.").optional() }).strict()
.optional()
const __stacktapeSharedZod67 = __stacktapeSharedZod66.describe("#### Run edge functions on requests/responses matching this route.").optional()
const __stacktapeSharedZod68 = z.array(z.object({
  "path": __stacktapeSharedZod50,
  "routePrefix": __stacktapeSharedZod51,
  "routeTo": z.union([__stacktapeSharedZod52, __stacktapeSharedZod54, __stacktapeSharedZod56, z.object({
      "type": __stacktapeSharedZod57,
      "properties": z.object({
        "domainName": __stacktapeSharedZod58,
        "protocol": __stacktapeSharedZod59,
        "port": __stacktapeSharedZod60 }).strict()
    }).strict()
    .describe("#### Serve the matching requests from any other domain."), __stacktapeSharedZod63]).optional().describe("#### Where to send matching requests. Can be a bucket, API Gateway, load balancer, Lambda, or external domain.\n\n---\n\nIf not set, requests go to the default origin (the resource this CDN is attached to).").optional(),
  "cachingOptions": __stacktapeSharedZod64,
  "forwardingOptions": __stacktapeSharedZod65,
  "edgeFunctions": __stacktapeSharedZod67 }).strict()
).optional().describe("#### Route specific URL patterns to different origins (e.g., `/api/*` → Lambda, `/assets/*` → S3).\n\n---\n\nEvaluated in order; first match wins. Unmatched requests go to the default origin.\nEach route can have its own caching and forwarding settings.").optional()
const __stacktapeSharedZod69 = __stacktapeSharedZod37.optional()
const __stacktapeSharedZod70 = __stacktapeSharedZod69.describe("#### Custom domains (e.g., `cdn.example.com`). Stacktape auto-creates DNS records and TLS certificates.\n\n---\n\nYour domain must be added as a Route53 hosted zone in your AWS account first.").optional()
const __stacktapeSharedZod71 = __stacktapeSharedZod66.describe("#### Run edge functions on CDN requests/responses (URL rewrites, auth, A/B testing).\n\n---\n\n- `onRequest`: Before cache lookup — modify the request, add auth, or return early.\n- `onResponse`: Before returning to the client — modify headers, add cookies.").optional()
const __stacktapeSharedZod72 = z.enum(["PriceClass_100","PriceClass_200","PriceClass_All"]).optional().describe("#### Which regions the CDN serves from. Fewer regions = lower cost, but slower for distant users.\n\n---\n\n- **`PriceClass_100`**: North America + Europe. Cheapest option. Good if your users are in the US/EU.\n- **`PriceClass_200`**: Adds Asia, Middle East, Africa.\n- **`PriceClass_All`** (default): All regions worldwide, including South America and Oceania.\n\nThe CDN itself has no monthly base cost - you only pay per request and per GB transferred.\nThe price class controls which edge locations are used, and some regions cost more per request.")
const __stacktapeSharedZod73 = __stacktapeSharedZod1.describe("#### Prepend a path prefix to all requests forwarded to the origin.\n\n---\n\nE.g., with prefix `/v2`, a request for `/users` is forwarded to the origin as `/v2/users`.").optional()
const __stacktapeSharedZod74 = __stacktapeSharedZod1.describe("#### Page to show for 404 errors (e.g., `/error.html`).")
const __stacktapeSharedZod75 = __stacktapeSharedZod74.default("/404.html")
const __stacktapeSharedZod76 = __stacktapeSharedZod1.describe("#### Page served for requests to `/`.").default("/index.html")
const __stacktapeSharedZod77 = __stacktapeSharedZod11.describe("#### Skip clearing the CDN cache after each deploy.\n\n---\n\nBy default, all cached content is flushed on every deploy so users see the latest version.\nSet to `true` if you manage cache invalidation yourself or want to keep cached content between deploys.").default(false)
const __stacktapeSharedZod78 = __stacktapeSharedZod1.describe("#### Name of a `web-app-firewall` resource to protect this CDN from common web exploits.").optional()
const __stacktapeSharedZod79 = z.enum(["avg","max","min","p90","p95","p99","sum"]).optional().describe("#### How to aggregate metric values within each period: `avg`, `sum`, `min`, `max`, `p90`, `p95`, `p99`.").default("avg")
const __stacktapeSharedZod80 = z.enum(["GreaterThanOrEqualToThreshold","GreaterThanThreshold","LessThanOrEqualToThreshold","LessThanThreshold"]).optional().describe("#### How to compare the metric value against the threshold.")
const __stacktapeSharedZod81 = __stacktapeSharedZod80.default("GreaterThanThreshold")
const __stacktapeSharedZod82 = z.object({
  "period": __stacktapeSharedZod27.describe("#### Duration of one evaluation period in seconds. Must be a multiple of 60.").default(60),
  "evaluationPeriods": __stacktapeSharedZod27.describe("#### How many recent periods to evaluate. Prevents alarms from firing on short spikes.\n\n---\n\nExample: set to `5` with `breachedPeriods: 3` — the alarm fires only if the threshold is breached\nin at least 3 of the last 5 periods.").default(1),
  "breachedPeriods": __stacktapeSharedZod27.describe("#### How many periods (within `evaluationPeriods`) must breach the threshold to fire the alarm.\n\n---\n\nMust be ≤ `evaluationPeriods`.").default(1) }).strict()
.optional().describe("#### How long and how often to evaluate the metric before triggering.\n\n---\n\nControls the evaluation window (period), how many periods to look at, and how many must breach\nthe threshold to fire the alarm. Useful for filtering out short spikes.").optional()
const __stacktapeSharedZod83 = z.object({
  "type": z.literal("slack-app"),
  "properties": z.object({
    "channel": __stacktapeSharedZod0.describe("#### The Slack channel to notify, in the workspace connected to your organization through the Stacktape Slack app.\n\n---\n\nWrite the channel name (`#alerts` or `alerts`) or its ID. The name is resolved to the channel ID when you deploy,\nso renaming the channel in Slack later does not break delivery. Public channels are joined by the app\nautomatically; invite the app to a private channel first (`/invite") }).strict()
}).strict()
.describe("#### Notify a Slack channel through the Stacktape Slack app. No bot token in your config.")
const __stacktapeSharedZod84 = z.object({
  "type": z.literal("email"),
  "properties": z.object({
    "sender": __stacktapeSharedZod0.describe("#### The email address of the sender."),
    "recipient": __stacktapeSharedZod0.describe("#### The email address of the recipient.") }).strict()
}).strict()
.describe("#### Send the notification by email.")
const __stacktapeSharedZod85 = z.record(__stacktapeSharedZod0, __stacktapeSharedZod0).optional()
const __stacktapeSharedZod86 = z.object({
  "type": z.literal("console-channel"),
  "properties": z.object({
    "channelName": __stacktapeSharedZod0.describe("#### Name of a notification channel configured in the Stacktape Console.\n\n---\n\nChannels are created once per organization in the Console (**Monitoring** → **Channels**) and hold the\ndelivery credentials (Slack tokens, webhook URLs, ...). Referencing a channel by name lets many alarms and\nuptime checks share one destination without repeating credentials in the config.\n\nThe referenced channel must exist in your organization — the deployment fails with a clear error if it\ndoesn't. Delivery happens through the Stacktape Console, so events routed to a console channel always\nappear in the alert history.") }).strict()
}).strict()
.describe("#### Notify a channel configured in the Stacktape Console, referenced by its name.")
const __stacktapeSharedZod87 = z.array(z.union([z.object({
    "type": z.literal("slack"),
    "properties": z.object({
      "conversationId": __stacktapeSharedZod0.describe("#### The Slack channel or DM ID to send notifications to.\n\n---\n\nTo find the ID: open the channel, click its name, and look at the bottom of the **About** tab."),
      "accessToken": __stacktapeSharedZod0.describe("#### Bot User OAuth Token for your Slack app. Store as `$Secret()` for security.\n\n---\n\nCreate a Slack app, add the `chat:write` scope, install it to your workspace, then copy the Bot User OAuth Token.") }).strict()
  }).strict()
  .describe("#### Notify a Slack channel with the bot token of your own Slack app."), __stacktapeSharedZod83, z.object({
    "type": z.literal("ms-teams"),
    "properties": z.object({
      "webhookUrl": __stacktapeSharedZod0.describe("#### Incoming Webhook URL for the MS Teams channel. Store as `$Secret()` for security.\n\n---\n\nCreate an Incoming Webhook connector in your Teams channel settings to get this URL.") }).strict()
  }).strict()
  .describe("#### Notify a Microsoft Teams channel through an incoming webhook."), __stacktapeSharedZod84, z.object({
    "type": z.literal("discord"),
    "properties": z.object({
      "webhookUrl": __stacktapeSharedZod0.describe("#### Discord Webhook URL for the channel. Store as `$Secret()` for security.\n\n---\n\nCreate a webhook in your Discord channel settings (Edit Channel → Integrations → Webhooks).") }).strict()
  }).strict()
  .describe("#### Notify a Discord channel through a webhook."), z.object({
    "type": z.literal("webhook"),
    "properties": z.object({
      "url": __stacktapeSharedZod0.describe("#### The URL to send webhook POST requests to."),
      "secret": __stacktapeSharedZod1.describe("#### Optional signing secret for HMAC-SHA256 payload verification.\n\n---\n\nIf provided, each request includes an `X-Stacktape-Signature` header.").optional(),
      "headers": __stacktapeSharedZod85.describe("#### Optional custom headers to include in each request.").optional() }).strict()
  }).strict()
  .describe("#### Send the notification to your own URL as an HTTP POST request."), __stacktapeSharedZod86]).describe("#### Where to deliver a notification.\n\n---\n\nEither an inline destination with its own credentials (`slack`, `ms-teams`, `discord`, `email`, `webhook`),\na channel of the Slack workspace connected through the Stacktape Slack app (`slack-app`),\nor a reference to a channel configured once in the Stacktape Console (`console-channel`).\n\nFor alarms and synthetic tests, inline destinations are delivered from your AWS account and their credentials are\nnever sent to Stacktape. `slack-app` and `console-channel` are delivered by the Stacktape Console.")).optional()
const __stacktapeSharedZod88 = __stacktapeSharedZod87.describe("#### Where to send notifications when the alarm fires and when it recovers.\n\n---\n\nInline channels (`slack`, `ms-teams`, `discord`, `email`, `webhook`) are delivered by the stack's own service\nLambda, from your AWS account. Their tokens, webhook URLs, signing secrets and headers, including values from\n`$Secret` and secure SSM parameters, are read there and never sent to Stacktape. `console-channel` and `slack-app`\nchannels are delivered by the Stacktape Console, which keeps their credentials.").optional()
const __stacktapeSharedZod89 = __stacktapeSharedZod11.describe("#### Whether alarm state changes should appear in monitoring history.\n\n---\n\nWhen `false`, the alarm's state changes are not reported to the Stacktape Console, so they open no incident and\nappear in no history. Inline notification channels are still delivered from your account. `console-channel` and\n`slack-app` channels are delivered by the Console, so they need this to stay `true`.").default(true)
const __stacktapeSharedZod90 = __stacktapeSharedZod1.describe("#### Custom alarm description used in notification messages and the AWS console.").optional()
const __stacktapeSharedZod91 = z.object({
  "trigger": z.union([z.object({
      "type": z.literal("application-load-balancer-custom"),
      "properties": z.object({
        "metric": z.enum(["ActiveConnectionCount","AnomalousHostCount","ClientTLSNegotiationErrorCount","ConsumedLCUs","DesyncMitigationMode_NonCompliant_Request_Count","DroppedInvalidHeaderRequestCount","ELBAuthError","ELBAuthFailure","ELBAuthLatency","ELBAuthRefreshTokenSuccess","ELBAuthSuccess","ELBAuthUserClaimsSizeExceeded","ForwardedInvalidHeaderRequestCount","GrpcRequestCount","HTTPCode_ELB_3XX_Count","HTTPCode_ELB_4XX_Count","HTTPCode_ELB_500_Count","HTTPCode_ELB_502_Count","HTTPCode_ELB_503_Count","HTTPCode_ELB_504_Count","HTTPCode_ELB_5XX_Count","HTTPCode_Target_2XX_Count","HTTPCode_Target_3XX_Count","HTTPCode_Target_4XX_Count","HTTPCode_Target_5XX_Count","HTTP_Fixed_Response_Count","HTTP_Redirect_Count","HTTP_Redirect_Url_Limit_Exceeded_Count","HealthyHostCount","HealthyStateDNS","HealthyStateRouting","IPv6ProcessedBytes","IPv6RequestCount","LambdaInternalError","LambdaTargetProcessedBytes","LambdaUserError","MitigatedHostCount","NewConnectionCount","NonStickyRequestCount","ProcessedBytes","RejectedConnectionCount","RequestCount","RequestCountPerTarget","RuleEvaluations","TargetConnectionErrorCount","TargetResponseTime","TargetTLSNegotiationErrorCount","UnHealthyHostCount","UnhealthyRoutingRequestCount","UnhealthyStateDNS","UnhealthyStateRouting"]).describe("#### The metric to monitor on the Load Balancer.\n\n---\n\nThe threshold will be compared against the calculated value of `statistic(METRIC)`, where:\n- `statistic` is the function applied to the metric values collected during the evaluation period (default: `avg`).\n- `METRIC` is the chosen metric.\n\n**Available Metrics:**\n\n- `ActiveConnectionCount`: The total number of concurrent TCP connections active from clients to the load balancer and from the load balancer to targets.\n- `AnomalousHostCount`: The number of hosts detected with anomalies.\n- `ClientTLSNegotiationErrorCount`: The number of TLS connections initiated by the client that did not establish a session with the load balancer due to a TLS error.\n- `ConsumedLCUs`: The number of load balancer capacity units (LCU) used by your load balancer.\n- `DesyncMitigationMode_NonCompliant_Request_Count`: The number of requests that do not comply with RFC 7230.\n- `DroppedInvalidHeaderRequestCount`: The number of requests where the load balancer removed HTTP headers with invalid fields before routing the request.\n- `MitigatedHostCount`: The number of targets under mitigation.\n- `ForwardedInvalidHeaderRequestCount`: The number of requests routed by the load balancer that had HTTP headers with invalid fields.\n- `GrpcRequestCount`: The number of gRPC requests processed over IPv4 and IPv6.\n- `HTTP_Fixed_Response_Count`: The number of successful fixed-response actions.\n- `HTTP_Redirect_Count`: The number of successful redirect actions.\n- `HTTP_Redirect_Url_Limit_Exceeded_Count`: The number of redirect actions that failed because the URL in the response location header exceeded 8K.\n- `HTTPCode_ELB_3XX_Count`: The number of HTTP 3XX redirection codes originating from the load balancer.\n- `HTTPCode_ELB_4XX_Count`: The number of HTTP 4XX client error codes originating from the load balancer.\n- `HTTPCode_ELB_5XX_Count`: The number of HTTP 5XX server error codes originating from the load balancer.\n- `HTTPCode_ELB_500_Count`: The number of HTTP 500 error codes originating from the load balancer.\n- `HTTPCode_ELB_502_Count`: The number of HTTP 502 error codes originating from the load balancer.\n- `HTTPCode_ELB_503_Count`: The number of HTTP 503 error codes originating from the load balancer.\n- `HTTPCode_ELB_504_Count`: The number of HTTP 504 error codes originating from the load balancer.\n- `IPv6ProcessedBytes`: The total number of bytes processed by the load balancer over IPv6.\n- `IPv6RequestCount`: The number of IPv6 requests received by the load balancer.\n- `NewConnectionCount`: The total number of new TCP connections established from clients to the load balancer and from the load balancer to targets.\n- `NonStickyRequestCount`: The number of requests where the load balancer chose a new target because it could not use an existing sticky session.\n- `ProcessedBytes`: The total number of bytes processed by the load balancer over IPv4 and IPv6.\n- `RejectedConnectionCount`: The number of connections rejected because the load balancer reached its maximum number of connections.\n- `RequestCount`: The number of requests processed over IPv4 and IPv6.\n- `RuleEvaluations`: The number of rules processed by the load balancer, averaged over an hour.\n- `HealthyHostCount`: The number of targets that are considered healthy.\n- `HTTPCode_Target_2XX_Count`: The number of HTTP 2XX response codes generated by the targets.\n- `HTTPCode_Target_3XX_Count`: The number of HTTP 3XX response codes generated by the targets.\n- `HTTPCode_Target_4XX_Count`: The number of HTTP 4XX response codes generated by the targets.\n- `HTTPCode_Target_5XX_Count`: The number of HTTP 5XX response codes generated by the targets.\n- `RequestCountPerTarget`: The average number of requests per target in a target group.\n- `TargetConnectionErrorCount`: The number of connections that were not successfully established between the load balancer and a target.\n- `TargetResponseTime`: The time elapsed (in seconds) from when a request leaves the load balancer until the target starts sending response headers.\n- `TargetTLSNegotiationErrorCount`: The number of TLS connections initiated by the load balancer that did not establish a session with the target.\n- `UnHealthyHostCount`: The number of targets that are considered unhealthy.\n- `HealthyStateDNS`: The number of zones that meet the DNS healthy state requirements.\n- `HealthyStateRouting`: The number of zones that meet the routing healthy state requirements.\n- `UnhealthyRoutingRequestCount`: The number of requests routed using the routing failover action (fail open).\n- `UnhealthyStateDNS`: The number of zones that do not meet the DNS healthy state requirements.\n- `UnhealthyStateRouting`: The number of zones that do not meet the routing healthy state requirements.\n- `LambdaInternalError`: The number of requests to a Lambda function that failed due to an issue internal to the load balancer or AWS Lambda.\n- `LambdaTargetProcessedBytes`: The total number of bytes processed by the load balancer for requests to and responses from a Lambda function.\n- `LambdaUserError`: The number of requests to a Lambda function that failed due to an issue with the Lambda function itself.\n- `ELBAuthError`: The number of user authentications that could not be completed due to an internal error.\n- `ELBAuthFailure`: The number of user authentications that could not be completed because the IdP denied access.\n- `ELBAuthLatency`: The time elapsed (in milliseconds) to query the IdP for the ID token and user info.\n- `ELBAuthRefreshTokenSuccess`: The number of times the load balancer successfully refreshed user claims using a refresh token.\n- `ELBAuthSuccess`: The number of successful authentication actions.\n- `ELBAuthUserClaimsSizeExceeded`: The number of times a configured IdP returned user claims that exceeded 11K bytes in size."),
        "threshold": __stacktapeSharedZod23.describe("#### The threshold that triggers the alarm.\n\n---\n\nThe threshold is compared against the calculated value of `statistic(METRIC)`, where:\n- `statistic` is the function applied to the metric values collected during the evaluation period (default: `avg`).\n- `METRIC` is the chosen metric."),
        "statistic": __stacktapeSharedZod79,
        "comparisonOperator": __stacktapeSharedZod81 }).strict()
    }).strict()
    .describe("#### Triggers an alarm based on any Application Load Balancer CloudWatch metric.\n\n---\n\nFor example connection counts, request counts or target response times."), z.object({
      "type": z.literal("application-load-balancer-error-rate"),
      "properties": z.object({
        "thresholdPercent": __stacktapeSharedZod23.describe("#### Fires when 4xx/5xx error rate exceeds this percentage.\n\n---\n\nExample: `5` fires the alarm if more than 5% of requests return errors."),
        "comparisonOperator": __stacktapeSharedZod81 }).strict()
    }).strict()
    .describe("#### Triggers an alarm when the share of 4xx/5xx responses from the load balancer exceeds the threshold."), z.object({
      "type": z.literal("application-load-balancer-unhealthy-targets"),
      "properties": z.object({
        "thresholdPercent": __stacktapeSharedZod23.describe("#### Fires when the percentage of unhealthy targets exceeds this value.\n\n---\n\nIf the load balancer has multiple target groups, the alarm fires if *any* group breaches the threshold."),
        "onlyIncludeTargets": __stacktapeSharedZod5.describe("#### Only monitor health of these target container services. If omitted, monitors all targets.\n\n---\n\nOnly services actually targeted by the load balancer can be listed.").optional(),
        "comparisonOperator": __stacktapeSharedZod80 }).strict()
    }).strict()
    .describe("#### Triggers an alarm when the percentage of unhealthy targets behind the load balancer exceeds the threshold.")]),
  "evaluation": __stacktapeSharedZod82,
  "notificationChannels": __stacktapeSharedZod88,
  "includeInHistory": __stacktapeSharedZod89,
  "description": __stacktapeSharedZod90 }).strict()

const __stacktapeSharedZod92 = z.record(__stacktapeSharedZod0, __stacktapeSharedZod7).optional().describe("#### Escape hatch to modify the underlying CloudFormation resources Stacktape creates.\n\n---\n\nEach key is the logical ID of one of the resource's CloudFormation child resources, as it appears in the template\n(`stacktape synth` writes it). Each path inside it is relative to that child resource's `Properties`: write\n`StorageEncrypted`, not `Properties.StorageEncrypted`. Use dot-notation for nested properties.\n\nFor example, to reach `Resources.MainTableGlobalTable.Properties.TimeToLiveSpecification.Enabled` in the\nsynthesized template, use the logical ID `MainTableGlobalTable` and the path `TimeToLiveSpecification.Enabled`.").optional()
const __stacktapeSharedZod93 = z.literal("appsync-api")
const __stacktapeSharedZod94 = z.literal("aws-iam")
const __stacktapeSharedZod95 = z.literal("user-auth-pool")
const __stacktapeSharedZod96 = z.literal(1)
const __stacktapeSharedZod97 = z.literal(30)
const __stacktapeSharedZod98 = z.literal(5)
const __stacktapeSharedZod99 = z.literal(60)
const __stacktapeSharedZod100 = z.literal(7)
const __stacktapeSharedZod101 = z.union([__stacktapeSharedZod96, z.literal(120), z.literal(14), z.literal(150), z.literal(180), z.literal(1827), __stacktapeSharedZod31, __stacktapeSharedZod97, z.literal(365), z.literal(3653), z.literal(400), __stacktapeSharedZod98, z.literal(545), __stacktapeSharedZod99, __stacktapeSharedZod100, z.literal(731), z.literal(90)]).optional()
const __stacktapeSharedZod102 = z.object({
  "type": z.literal("http-endpoint"),
  "properties": z.object({
    "endpointUrl": __stacktapeSharedZod0.describe("#### HTTPS endpoint URL where logs are sent."),
    "gzipEncodingEnabled": __stacktapeSharedZod11.describe("#### Compress request body with GZIP to reduce transfer costs.").default(false),
    "parameters": __stacktapeSharedZod85.describe("#### Extra metadata sent in the `X-Amz-Firehose-Common-Attributes` header.").optional(),
    "retryDuration": __stacktapeSharedZod27.describe("#### Total retry time (seconds) before sending failed logs to a backup S3 bucket.").default(300),
    "accessKey": __stacktapeSharedZod1.describe("#### Auth credential sent in `X-Amz-Firehose-Access-Key` header. Store as `$Secret()` for security.").optional() }).strict()
}).strict()
.describe("#### Forward logs to your own HTTPS endpoint.")
const __stacktapeSharedZod103 = z.literal("highlight")
const __stacktapeSharedZod104 = __stacktapeSharedZod0.describe("#### Your Highlight.io project ID (from the Highlight console).")
const __stacktapeSharedZod105 = __stacktapeSharedZod1.describe("#### Highlight.io endpoint. Override for self-hosted or regional endpoints.")
const __stacktapeSharedZod106 = z.object({
  "type": z.literal("datadog"),
  "properties": z.object({
    "apiKey": __stacktapeSharedZod0.describe("#### Your Datadog API key. Store as `$Secret()` for security."),
    "endpointUrl": __stacktapeSharedZod1.describe("#### Datadog endpoint. Use the EU URL if your account is in the EU region.").default("https://aws-kinesis-http-intake.logs.datadoghq.com/v1/input") }).strict()
}).strict()
.describe("#### Forward logs to Datadog.")
const __stacktapeSharedZod107 = z.union([__stacktapeSharedZod102, z.object({
    "type": __stacktapeSharedZod103,
    "properties": z.object({
      "projectId": __stacktapeSharedZod104,
      "endpointUrl": __stacktapeSharedZod105.default("https://pub.highlight.io/v1/logs/firehose") }).strict()
  }).strict()
  .describe("#### Forward logs to Highlight.io."), __stacktapeSharedZod106]).optional().describe("#### Forward logs to an external service (Datadog, Highlight.io, or any HTTP endpoint).\n\n---\n\nUses Kinesis Data Firehose (~$0.03/GB). Failed deliveries go to a backup S3 bucket.").optional()
const __stacktapeSharedZod108 = z.enum(["infrequent-access","standard"]).optional().describe("#### Choose the lower-ingestion-cost CloudWatch Logs class for logs that you inspect only occasionally.\n\n`infrequent-access` still supports Logs Insights, but it does not support live tail, metric or subscription\nfilters, embedded metrics, or Stacktape log forwarding. A log group's class cannot be changed after it is\ncreated, so use this for new resources or stages.").default("standard")
const __stacktapeSharedZod109 = __stacktapeSharedZod36.optional()
const __stacktapeSharedZod110 = z.array(z.object({
  "key": __stacktapeSharedZod0.describe("#### Key"),
  "value": __stacktapeSharedZod0.describe("#### Value") }).strict()
).optional()
const __stacktapeSharedZod111 = z.array(z.object({
  "includePattern": __stacktapeSharedZod0.describe("#### Glob pattern for files this rule applies to (e.g., `*.html`, `assets/**`)."),
  "excludePattern": __stacktapeSharedZod1.describe("#### Glob pattern for files to exclude even if they match `includePattern`.").optional(),
  "headers": __stacktapeSharedZod110.describe("#### HTTP headers (e.g., `Cache-Control`) for matching files. Forwarded through CDN to the browser.").optional(),
  "tags": __stacktapeSharedZod110.describe("#### Tags for matching files. Can be used to target files with `lifecycleRules`.").optional() }).strict()
).optional()
const __stacktapeSharedZod112 = z.enum(["astro-static-website","gatsby-static-website","nuxt-static-website","single-page-app","static-website","sveltekit-static-website"]).optional()
const __stacktapeSharedZod113 = __stacktapeSharedZod1.describe("#### Optional identifier for this statement (for readability).").optional()
const __stacktapeSharedZod114 = __stacktapeSharedZod1.describe("#### Whether to allow or deny the specified actions.")
const __stacktapeSharedZod115 = __stacktapeSharedZod5.describe("#### AWS actions to allow or deny (e.g., `s3:GetObject`, `sqs:SendMessage`).").optional()
const __stacktapeSharedZod116 = __stacktapeSharedZod6.optional()
const __stacktapeSharedZod117 = __stacktapeSharedZod116.describe("#### Conditions under which this statement applies (e.g., IP restrictions, tag-based access).").optional()
const __stacktapeSharedZod118 = __stacktapeSharedZod4.describe("#### ARNs of the AWS resources this statement applies to. Use `\"*\"` for all resources.")
const __stacktapeSharedZod119 = __stacktapeSharedZod5.describe("#### Response headers accessible to browser JavaScript.").optional()
const __stacktapeSharedZod120 = __stacktapeSharedZod27.describe("#### How long (seconds) browsers can cache preflight responses.").optional()
const __stacktapeSharedZod121 = __stacktapeSharedZod11.describe("#### Encrypt stored objects at rest (AES-256).")
const __stacktapeSharedZod122 = __stacktapeSharedZod1.describe("#### Only apply this rule to objects with this key prefix (e.g., `logs/`, `uploads/`).").optional()
const __stacktapeSharedZod123 = __stacktapeSharedZod110.describe("#### Only apply this rule to objects with these tags.").optional()
const __stacktapeSharedZod124 = z.enum(["DEEP_ARCHIVE","GLACIER","INTELLIGENT_TIERING","ONEZONE_IA","STANDARD_IA"])
const __stacktapeSharedZod125 = z.array(z.union([z.object({
    "type": z.literal("expiration"),
    "properties": z.object({
      "daysAfterUpload": __stacktapeSharedZod23.describe("#### Delete objects this many days after upload."),
      "prefix": __stacktapeSharedZod122,
      "tags": __stacktapeSharedZod123 }).strict()
  }).strict()
  .describe("#### Delete objects a number of days after upload."), z.object({
    "type": z.literal("non-current-version-expiration"),
    "properties": z.object({
      "daysAfterVersioned": __stacktapeSharedZod23.describe("#### Delete old versions this many days after they become non-current. Requires `versioning: true`."),
      "prefix": __stacktapeSharedZod122,
      "tags": __stacktapeSharedZod123 }).strict()
  }).strict()
  .describe("#### Delete old object versions a number of days after they become non-current."), z.object({
    "type": z.literal("class-transition"),
    "properties": z.object({
      "daysAfterUpload": __stacktapeSharedZod23.describe("#### Move objects to a cheaper storage class this many days after upload."),
      "storageClass": __stacktapeSharedZod124.describe("#### Target storage class. Cheaper classes have higher retrieval costs/latency.\n\n---\n\n- `STANDARD_IA` / `ONEZONE_IA`: Infrequent access, instant retrieval.\n- `INTELLIGENT_TIERING`: AWS auto-moves between tiers based on access patterns.\n- `GLACIER`: Archive, minutes to hours for retrieval.\n- `DEEP_ARCHIVE`: Cheapest, 12+ hours for retrieval."),
      "prefix": __stacktapeSharedZod122,
      "tags": __stacktapeSharedZod123 }).strict()
  }).strict()
  .describe("#### Move objects to a cheaper storage class a number of days after upload."), z.object({
    "type": z.literal("non-current-version-class-transition"),
    "properties": z.object({
      "daysAfterVersioned": __stacktapeSharedZod23.describe("#### Move old versions to a cheaper storage class this many days after becoming non-current."),
      "storageClass": __stacktapeSharedZod124.describe("#### Target storage class for non-current versions."),
      "prefix": __stacktapeSharedZod122,
      "tags": __stacktapeSharedZod123 }).strict()
  }).strict()
  .describe("#### Move old object versions to a cheaper storage class after they become non-current."), z.object({
    "type": z.literal("abort-incomplete-multipart-upload"),
    "properties": z.object({
      "daysAfterInitiation": __stacktapeSharedZod23.describe("#### Clean up incomplete multipart uploads after this many days. Prevents storage waste."),
      "prefix": __stacktapeSharedZod122,
      "tags": __stacktapeSharedZod123 }).strict()
  }).strict()
  .describe("#### Clean up multipart uploads that were never finished.")])).optional()
const __stacktapeSharedZod126 = z.enum(["1.0","2.0"]).optional()
const __stacktapeSharedZod127 = __stacktapeSharedZod10.describe("#### Enable CORS. With no other options, uses permissive defaults (`*` origins, common headers).").default(false)
const __stacktapeSharedZod128 = __stacktapeSharedZod5.describe("#### Allowed origins (e.g., `https://myapp.com`). Use `*` for any origin.")
const __stacktapeSharedZod129 = __stacktapeSharedZod5.describe("#### Allowed request headers in CORS preflight.").optional()
const __stacktapeSharedZod130 = z.enum(["*","DELETE","GET","HEAD","OPTIONS","PATCH","POST","PUT"])
const __stacktapeSharedZod131 = z.array(__stacktapeSharedZod130).optional()
const __stacktapeSharedZod132 = __stacktapeSharedZod131.describe("#### Allowed HTTP methods. Auto-detected from integrations if not set.").optional()
const __stacktapeSharedZod133 = __stacktapeSharedZod11.describe("#### Allow cookies/auth headers in cross-origin requests.").optional()
const __stacktapeSharedZod134 = __stacktapeSharedZod101.describe("#### How many days to keep logs.")
const __stacktapeSharedZod135 = __stacktapeSharedZod134.default(30)
const __stacktapeSharedZod136 = __stacktapeSharedZod69.describe("#### Custom domains (e.g., `api.example.com`). Stacktape auto-creates DNS records and TLS certificates.\n\n---\n\nYour domain must be added as a Route53 hosted zone in your AWS account first.").optional()
const __stacktapeSharedZod137 = z.object({
  "enabled": __stacktapeSharedZod43,
  "cachingOptions": __stacktapeSharedZod47,
  "forwardingOptions": __stacktapeSharedZod49,
  "routeRewrites": __stacktapeSharedZod68,
  "customDomains": __stacktapeSharedZod70,
  "edgeFunctions": __stacktapeSharedZod71,
  "cloudfrontPriceClass": __stacktapeSharedZod72,
  "defaultRoutePrefix": __stacktapeSharedZod73,
  "errorDocument": __stacktapeSharedZod75,
  "indexDocument": __stacktapeSharedZod76,
  "disableInvalidationAfterDeploy": __stacktapeSharedZod77,
  "useFirewall": __stacktapeSharedZod78 }).strict()
.optional()
const __stacktapeSharedZod138 = z.object({
  "trigger": z.union([z.object({
      "type": z.literal("http-api-gateway-error-rate"),
      "properties": z.object({
        "thresholdPercent": __stacktapeSharedZod23.describe("#### Fires when 4xx/5xx error rate exceeds this percentage."),
        "comparisonOperator": __stacktapeSharedZod81 }).strict()
    }).strict()
    .describe("#### Triggers an alarm when the share of 4xx/5xx responses from the HTTP API Gateway exceeds the threshold."), z.object({
      "type": z.literal("http-api-gateway-latency"),
      "properties": z.object({
        "thresholdMilliseconds": __stacktapeSharedZod23.describe("#### Fires when request-to-response latency exceeds this value (ms).\n\n---\n\nDefault: fires if **average** latency > threshold. Customize with `statistic` and `comparisonOperator`."),
        "comparisonOperator": __stacktapeSharedZod81,
        "statistic": __stacktapeSharedZod79 }).strict()
    }).strict()
    .describe("#### Triggers an alarm when HTTP API Gateway latency exceeds the threshold.\n\n---\n\nLatency is measured from receiving the request to sending the response.")]),
  "evaluation": __stacktapeSharedZod82,
  "notificationChannels": __stacktapeSharedZod88,
  "includeInHistory": __stacktapeSharedZod89,
  "description": __stacktapeSharedZod90 }).strict()

const __stacktapeSharedZod139 = z.literal("js-bundle")
const __stacktapeSharedZod140 = __stacktapeSharedZod0.describe("#### Path to your app's entry point, relative to the Stacktape config file.\n\n---\n\nThe file and everything it imports are bundled into a single file. Dependencies with native binaries are\ninstalled separately into the artifact.")
const __stacktapeSharedZod141 = __stacktapeSharedZod5.describe("#### A glob pattern of files to explicitly include in the deployment package.\n\n---\n\nThe path is relative to your Stacktape configuration file.").optional()
const __stacktapeSharedZod142 = __stacktapeSharedZod5.describe("#### A glob pattern of files to explicitly exclude from the deployment package.").optional()
const __stacktapeSharedZod143 = __stacktapeSharedZod5.describe("#### A list of dependencies to exclude from the deployment package.").optional()
const __stacktapeSharedZod144 = __stacktapeSharedZod1.describe("#### The path to the `tsconfig.json` file.\n\n---\n\nThis is primarily used to resolve path aliases during the build process.").optional()
const __stacktapeSharedZod145 = __stacktapeSharedZod11.describe("#### Emit TypeScript decorator metadata. Required by NestJS, TypeORM, and similar frameworks.\n\nSource maps are disabled for this artifact because the decorator transform and bundler cannot yet compose their\nmappings accurately. Emitting a map would give production stack traces incorrect line numbers.").optional()
const __stacktapeSharedZod146 = __stacktapeSharedZod5.describe("#### A list of dependencies to exclude from the main bundle.\n\n---\n\nThese dependencies will be treated as \"external\" and will not be bundled directly into your application's code.\nInstead, they will be installed separately in the deployment package.\nUse `*` to exclude all dependencies from the bundle.").optional()
const __stacktapeSharedZod147 = __stacktapeSharedZod5.describe("#### A list of dependencies to exclude from the deployment package.\n\n---\n\nThis only applies to dependencies that are not statically bundled.\nTo exclude a dependency from the static bundle, use `dependenciesToExcludeFromBundle`.\nUse `*` to exclude all non-bundled dependencies.").optional()
const __stacktapeSharedZod148 = z.enum(["cjs","esm"]).optional().describe("#### Output module format: `cjs` (CommonJS) or `esm` (ES Modules, enables top-level `await`).\n\n---\n\n**Note:** Some npm packages don't support ESM. ESM may also produce less readable stack traces.\n\nWhen omitted, Node.js 23 and earlier use CommonJS output, while Node.js 24 and later use ESM output.\nThe default is selected by the packaging runtime after resolving `nodeVersion`.").optional()
const __stacktapeSharedZod149 = z.literal(16)
const __stacktapeSharedZod150 = z.union([__stacktapeSharedZod149, z.literal(17), z.literal(18), z.literal(19), z.literal(20), z.literal(21), z.literal(22), z.literal(23), z.literal(24), z.literal(25), z.literal(26)]).optional().describe("#### The major version of Node.js the buildpack uses to create the artifact. For Lambda packaging, keep the function's `runtime` aligned with this value.\n\n\n---\n\nWhen omitted, image buildpacks use Node.js 24. Lambda buildpacks use the function's `runtime`, falling back to\nNode.js 24 when neither setting is present. An explicit `nodeVersion` takes precedence over both.").optional()
const __stacktapeSharedZod151 = __stacktapeSharedZod11.describe("#### Skip generating source maps.\n\n---\n\nWithout source maps, error locations in the Stacktape Console and in your logs point into the bundled code\ninstead of your source files.").optional()
const __stacktapeSharedZod152 = __stacktapeSharedZod1.describe("#### Also save complete source maps to a local directory.\n\n---\n\nUseful for uploading to external error tracking (Sentry, Datadog, etc.). The saved maps include your original\nsource code (`sourcesContent`); the maps Stacktape deploys never do. A Lambda function's maps still go to the\nstack's deployment bucket for the Stacktape Console. A container image ships without maps, so its logged stack\ntraces point into the bundled code.").optional()
const __stacktapeSharedZod153 = __stacktapeSharedZod11.describe("#### Minify the bundled code. Local names are kept, so stack traces stay readable.\n\n---\n\nWhitespace is removed and syntax is shortened. Local variable and function names are kept, so stack traces and\nerror messages read as your source does. Shortening the names as well is a separate opt-in, `minifyIdentifiers`.\nSet `minify: false` to deploy the bundle as written.").default(true)
const __stacktapeSharedZod154 = __stacktapeSharedZod11.describe("#### Also shorten local variable and function names when minifying.\n\n---\n\nProduces a slightly smaller bundle, but local names disappear from stack traces and from error messages\n(`TypeError: Ln is not a function`), and the short names change with every build. Stacktape Console groups\nruntime errors by message and function name, so the same error would open a new issue after each deployment.\nHas no effect when `minify` is `false`.").default(false)
const __stacktapeSharedZod155 = __stacktapeSharedZod11.describe("#### Bundle the AWS SDK from your `node_modules` instead of using the copy the Lambda runtime provides.\n\n---\n\nThe Node.js 18+ Lambda runtimes ship the AWS SDK v3. By default, imports of `@aws-sdk/client-*` and\n`@aws-sdk/lib-*` packages are left out of the deployment package and resolved from the runtime, which keeps the\npackage smaller. The runtime's copy can be older than the version in your `package.json`. Enable this when your\ncode needs a newer SDK than the runtime ships. Container workloads have no runtime-provided SDK and always\nbundle it.").default(false)
const __stacktapeSharedZod156 = z.literal("buildpack")
const __stacktapeSharedZod157 = z.union([z.object({
    "type": __stacktapeSharedZod139,
    "properties": z.object({
      "handlerFunction": __stacktapeSharedZod1.describe("#### The name of the handler function to be executed when the Lambda is invoked.\n\n---\n\nFor example, if your entry file declares `export async function processOrder(event)`, use the export name\n`processOrder` as the handler.").optional(),
      "keepSourceMapsInPackage": __stacktapeSharedZod11.describe("#### Keep source maps inside the deployment package.\n\n---\n\nBy default, Stacktape stores a function's source maps in the stack's deployment bucket, outside the package. The\nStacktape Console uses them to show each error at the original file, line and function, while stack traces in\nCloudWatch logs point into the bundled code. Set this to `true` to ship the maps in the package and turn on\nNode.js `--enable-source-maps`, so logged stack traces are mapped too. The package gets larger, and Node.js reads\nthe maps on every cold start.").default(false),
      "entryfilePath": __stacktapeSharedZod140,
      "includeFiles": __stacktapeSharedZod141,
      "excludeFiles": __stacktapeSharedZod142,
      "excludeDependencies": __stacktapeSharedZod143,
      "tsConfigPath": __stacktapeSharedZod144,
      "emitTsDecoratorMetadata": __stacktapeSharedZod145,
      "dependenciesToExcludeFromBundle": __stacktapeSharedZod146,
      "dependenciesToExcludeFromDeploymentPackage": __stacktapeSharedZod147,
      "outputModuleFormat": __stacktapeSharedZod148,
      "nodeVersion": __stacktapeSharedZod150,
      "disableSourceMaps": __stacktapeSharedZod151,
      "outputSourceMapsTo": __stacktapeSharedZod152,
      "minify": __stacktapeSharedZod153,
      "minifyIdentifiers": __stacktapeSharedZod154,
      "bundleAwsSdk": __stacktapeSharedZod155 }).strict()
  }).strict()
  .describe("#### Bundles a JavaScript or TypeScript Lambda function with Stacktape's bundler.\n\n---\n\nThe entry file is bundled into a single file. Its source maps are stored in the stack's deployment bucket, outside\nthe package. Shared code of several functions can become a Lambda layer automatically."), z.object({
    "type": __stacktapeSharedZod156,
    "properties": z.object({
      "entryfilePath": __stacktapeSharedZod0.describe("#### Path to your app's entry point, relative to the Stacktape config file.\n\n---\n\nThe file extension selects the language: `.py`, `.java`, `.go`, `.rb`, `.cs` or `.rs`. Dependencies are\ninstalled from the nearest dependency file (`pyproject.toml`, `requirements.txt`, `pom.xml`, `build.gradle`,\n`go.mod`, `Gemfile`, `*.csproj`, `Cargo.toml`) and the build runs in Docker on the Lambda build image of the\nfunction's `runtime`."),
      "handlerFunction": __stacktapeSharedZod1.describe("#### The name of the handler function to be executed when the Lambda is invoked.").optional(),
      "includeFiles": __stacktapeSharedZod141,
      "excludeFiles": __stacktapeSharedZod142,
      "python": z.object({
        "packageManagerFile": __stacktapeSharedZod1.describe("#### The path to your project's dependency file.\n\n---\n\nThis can be a `requirements.txt`, `Pipfile`, `pyproject.toml`, or `uv.lock` file. When both\n`pyproject.toml` and `uv.lock` exist, Stacktape uses the lock file by default.").optional(),
        "uvOptionalDependencies": __stacktapeSharedZod5.describe("#### Optional dependency extras to include from `pyproject.toml`.\n\n---\n\nEach value is passed to `uv pip compile` as `--extra <name>`.").optional(),
        "uvWithGroups": __stacktapeSharedZod5.describe("#### Dependency groups to include from `pyproject.toml`.\n\n---\n\nEach value is passed to `uv pip compile` as `--group <name>`.").optional(),
        "uvWithoutGroups": __stacktapeSharedZod5.describe("#### Dependency groups to exclude from `pyproject.toml`.\n\n---\n\nEach value is passed to `uv pip compile` as `--no-group <name>`.").optional(),
        "uvOnlyGroups": __stacktapeSharedZod5.describe("#### Only include these dependency groups from `pyproject.toml`.\n\n---\n\nEach value is passed to `uv pip compile` as `--only-group <name>`.\nThis omits the project dependencies and default groups, matching `uv` behavior.").optional() }).strict()
      .optional().describe("#### Python options. Applies when `entryfilePath` is a `.py` file.").optional(),
      "java": z.object({
        "useMaven": __stacktapeSharedZod11.describe("#### Specifies whether to use Maven instead of Gradle.\n\n---\n\nBy default, Stacktape uses Maven when the project's nearest build file is a `pom.xml`, and Gradle otherwise.").optional(),
        "packageManagerFile": __stacktapeSharedZod1.describe("#### The path to your project's build file (`pom.xml` for Maven or `build.gradle` for Gradle).").optional() }).strict()
      .optional().describe("#### Java options. Applies when `entryfilePath` is a `.java` file.").optional(),
      "dotnet": z.object({
        "projectFile": __stacktapeSharedZod1.describe("#### The path to your .NET project file (.csproj).").optional() }).strict()
      .optional().describe("#### .NET options. Applies when `entryfilePath` is a `.cs` file.").optional() }).strict()
    .describe("#### Builds a Python, Java, Go, Ruby, .NET or Rust Lambda function from its source.\n\n---\n\nThe language is chosen from the entry file's extension and the toolchain version from the function's `runtime`.\nDependencies are installed and the code is compiled in Docker, then zipped into the deployment package.") }).strict()
  .describe("#### Builds a Python, Java, Go, Ruby, .NET or Rust Lambda function from its source.\n\n---\n\nThe language is chosen from the entry file's extension and the toolchain version from the function's `runtime`.\nDependencies are installed and the code is compiled in Docker, then zipped into the deployment package."), z.object({
    "type": z.literal("custom-artifact"),
    "properties": z.object({
      "packagePath": __stacktapeSharedZod0.describe("#### The path to a pre-built deployment package.\n\n---\n\nIf the path points to a directory or a non-zip file, Stacktape will automatically zip it for you."),
      "handler": __stacktapeSharedZod0.describe("#### The handler function to be executed when the Lambda is invoked.\n\n---\n\nRequired, like `runtime` on the Lambda resource.\n\nThe syntax is `{{filepath}}:{{functionName}}`, with the file's path inside the artifact: `handlers/process.js:main`\ninvokes `main` from `handlers/process.js`. Java and .NET handlers use Lambda's own format and are used as written:\n`com.example.Handler::handleRequest` or `Assembly::Namespace.Class::Method`.\n\nExample: `index.js:default`") }).strict()
  }).strict()
  .describe("#### Uses a pre-built artifact for Lambda deployment.\n\n---\n\nWith `custom-artifact`, you provide a path to your own pre-built deployment package.\nIf the specified path is a directory or an unzipped file, Stacktape will automatically zip it.\n\nThis is useful when you have custom build processes or need full control over the packaging.")])
const __stacktapeSharedZod158 = __stacktapeSharedZod0.describe("#### The name of the Application Load Balancer.\n\n---\n\nThis must reference a load balancer defined in your Stacktape configuration.")
const __stacktapeSharedZod159 = __stacktapeSharedZod27.describe("#### The port of the load balancer listener to attach to.\n\n---\n\nYou only need to specify this if the load balancer uses custom listeners.").optional()
const __stacktapeSharedZod160 = __stacktapeSharedZod23.describe("#### The priority of this integration rule.\n\n---\n\nLoad balancer rules are evaluated in order from the lowest priority to the highest.\nThe first rule that matches an incoming request will handle it.")
const __stacktapeSharedZod161 = __stacktapeSharedZod5.describe("#### A list of URL paths that will trigger this integration.\n\n---\n\nThe request will be routed if its path matches any of the paths in this list.\nThe comparison is case-sensitive and supports `*` and `?` wildcards.\n\nExample: `/users`, `/articles/*`").optional()
const __stacktapeSharedZod162 = __stacktapeSharedZod5.describe("#### A list of HTTP methods that will trigger this integration.\n\n---\n\nExample: `GET`, `POST`, `DELETE`").optional()
const __stacktapeSharedZod163 = __stacktapeSharedZod5.describe("#### A list of hostnames that will trigger this integration.\n\n---\n\nThe hostname is parsed from the `Host` header of the request.\nWildcards (`*` and `?`) are supported.\n\nExample: `api.example.com`, `*.myapp.com`").optional()
const __stacktapeSharedZod164 = z.array(z.object({
  "headerName": __stacktapeSharedZod0.describe("#### The name of the HTTP header."),
  "values": __stacktapeSharedZod4.describe("#### A list of allowed values for the header.\n\n---\n\nThe condition is met if the header's value in the incoming request matches any of the values in this list. The comparison is case-insensitive.") }).strict()
).optional().describe("#### A list of header conditions that the request must match.\n\n---\n\nAll header conditions must be met for the request to be routed.").optional()
const __stacktapeSharedZod165 = z.array(z.object({
  "paramName": __stacktapeSharedZod0.describe("#### The name of the query parameter."),
  "values": __stacktapeSharedZod4.describe("#### A list of allowed values for the query parameter.\n\n---\n\nThe condition is met if the query parameter's value in the incoming request matches any of the values in this list. The comparison is case-insensitive.") }).strict()
).optional().describe("#### A list of query parameter conditions that the request must match.\n\n---\n\nAll query parameter conditions must be met for the request to be routed.").optional()
const __stacktapeSharedZod166 = __stacktapeSharedZod5.describe("#### A list of source IP addresses (in CIDR format) that are allowed to trigger this integration.\n\n---\n\n> **Note:** If the client is behind a proxy, this will be the IP address of the proxy.").optional()
const __stacktapeSharedZod167 = z.object({
  "type": __stacktapeSharedZod34.describe("#### Triggers a function when an Application Load Balancer receives a matching HTTP request.\n\n---\n\nYou can route requests based on HTTP method, path, headers, query parameters, and source IP address."),
  "properties": z.object({
    "loadBalancerName": __stacktapeSharedZod158,
    "listenerPort": __stacktapeSharedZod159,
    "priority": __stacktapeSharedZod160,
    "paths": __stacktapeSharedZod161,
    "methods": __stacktapeSharedZod162,
    "hosts": __stacktapeSharedZod163,
    "headers": __stacktapeSharedZod164,
    "queryParams": __stacktapeSharedZod165,
    "sourceIps": __stacktapeSharedZod166 }).strict()
}).strict()
.describe("#### Triggers a function when an Application Load Balancer receives a matching HTTP request.\n\n---\n\nYou can route requests based on HTTP method, path, headers, query parameters, and source IP address.")
const __stacktapeSharedZod168 = __stacktapeSharedZod0.describe("#### Kafka topic name to consume.")
const __stacktapeSharedZod169 = z.enum(["earliest","latest"]).describe("#### Which records to consume when the event source is created.\n\n---\n\n- `latest` starts with records arriving after the event source becomes active.\n- `earliest` replays retained records from the beginning and can cause a large initial invocation burst.\n\nThis choice is required because silently choosing one can either miss retained records or unexpectedly replay\nthem. Changing it later does not reset an existing consumer's offsets.")
const __stacktapeSharedZod170 = __stacktapeSharedZod27.describe("#### The maximum number of records to process in a single batch.\n\n---\n\nThe function will be invoked with up to this many records. Maximum is 10,000.").default(100)
const __stacktapeSharedZod171 = __stacktapeSharedZod27.describe("#### The maximum time (in seconds) to wait before invoking the function with a batch of records.\n\n---\n\nThe function will be triggered when either the `batchSize` is reached or this time window expires.\nMaximum is 300 seconds.\n\nOmit this to keep AWS Lambda's 500 ms Kafka default.").optional()
const __stacktapeSharedZod172 = __stacktapeSharedZod1.describe("#### Stable Kafka consumer-group identifier.\n\n---\n\nOmit this unless the consumer must retain a pre-existing group identity. AWS otherwise assigns a group for the\n event source. This value is immutable after the event source is created. Existing committed offsets take\n precedence over `startFrom`, and sharing an ID with another active consumer splits topic partitions between them.\n Replacing a mapping that uses an explicit ID can require removing the old mapping in a separate deployment first,\n because AWS will not create two event-source mappings with the same consumer group at once.").optional()
const __stacktapeSharedZod173 = z.object({
  "type": z.literal("kafka-topic"),
  "properties": z.union([z.object({
      "kafkaClusterName": __stacktapeSharedZod0.describe("#### Stacktape Kafka cluster to consume from.\n\n---\n\nReferences a `kafka-cluster` resource in this stack. Stacktape configures IAM access, broker networking, and the\nLambda event-source connection. This does not create the topic; create it once with a Kafka AdminClient."),
      "topicName": __stacktapeSharedZod168,
      "startFrom": __stacktapeSharedZod169,
      "batchSize": __stacktapeSharedZod170,
      "maxBatchWindowSeconds": __stacktapeSharedZod171,
      "consumerGroupId": __stacktapeSharedZod172 }).strict()
    , z.object({
      "mskClusterArn": __stacktapeSharedZod0.describe("#### ARN of an existing Amazon MSK cluster in the deployment account and region.\n\n---\n\n The cluster VPC must already allow Lambda event-source mappings and, for on-demand pollers, must provide NAT or\n Lambda and STS interface endpoints. Stacktape cannot safely infer or modify another stack's network.\n This v1 source is specifically for IAM-authenticated MSK. Use `customKafkaConfiguration` for secret-based\n SCRAM or mTLS broker authentication."),
      "topicName": __stacktapeSharedZod168,
      "startFrom": __stacktapeSharedZod169,
      "batchSize": __stacktapeSharedZod170,
      "maxBatchWindowSeconds": __stacktapeSharedZod171,
      "consumerGroupId": __stacktapeSharedZod172 }).strict()
    , z.object({
      "customKafkaConfiguration": z.object({
        "bootstrapServers": __stacktapeSharedZod4.describe("#### A list of `host:port` addresses for your Kafka brokers."),
        "topicName": __stacktapeSharedZod0.describe("#### The name of the Kafka topic to consume messages from."),
        "authentication": z.union([z.object({
            "type": z.enum(["BASIC_AUTH","SASL_SCRAM_256_AUTH","SASL_SCRAM_512_AUTH"]).describe("#### The SASL authentication protocol.\n\n---\n\n- `BASIC_AUTH`: SASL/PLAIN\n- `SASL_SCRAM_256_AUTH`: SASL SCRAM-256\n- `SASL_SCRAM_512_AUTH`: SASL SCRAM-512"),
            "properties": z.object({
              "authenticationSecretArn": __stacktapeSharedZod0.describe("#### The ARN of a secret containing the Kafka credentials.\n\n---\n\nThe secret must be a JSON object with `username` and `password` keys.\nYou can create secrets using the `stacktape secret set` command.") }).strict()
            .describe("#### Properties of authentication method") }).strict()
          .describe("#### Authenticate to the Kafka cluster with a username and password."), z.object({
            "type": z.literal("MTLS").describe("#### The authentication protocol.\n\n---\n\n`MTLS`: Mutual TLS authentication."),
            "properties": z.object({
              "clientCertificate": __stacktapeSharedZod0.describe("#### The ARN of a secret containing the client certificate.\n\n---\n\nThis secret should contain the certificate chain (X.509 PEM), private key (PKCS#8 PEM), and an optional private key password.\nYou can create secrets using the `stacktape secret set` command."),
              "serverRootCaCertificate": __stacktapeSharedZod1.describe("#### The ARN of a secret containing the server's root CA certificate.\n\n---\n\nYou can create secrets using the `stacktape secret set` command.").optional() }).strict()
            .describe("#### Properties of authentication method") }).strict()
          .describe("#### Authenticate to the Kafka cluster with a client TLS certificate.")]).describe("#### The authentication method for connecting to the Kafka cluster.\n\n---\n\n- `SASL`: Authenticate using a username and password (PLAIN or SCRAM).\n- `MTLS`: Authenticate using a client-side TLS certificate.") }).strict()
      .describe("#### Connection details for a self-managed Kafka cluster.\n\n---\n\n Use this for Kafka outside Amazon MSK. Authentication secrets stay in AWS Secrets Manager and are granted only to\n the Lambda event-source mapping role.\n If a secret uses a customer-managed KMS key, add `kms:Decrypt` for that key with `iamRoleStatements`; the KMS key\n ARN cannot be inferred safely from a secret ARN."),
      "vpc": z.object({
        "subnetIds": __stacktapeSharedZod4.describe("#### Subnet IDs through which Lambda's poller can reach the brokers. Multi-AZ placement is recommended."),
        "securityGroupIds": __stacktapeSharedZod4.describe("#### Security-group IDs attached to Lambda's Kafka poller network interfaces.") }).strict()
      .optional().describe("#### VPC connection used by the Lambda event-source poller.\n\n---\n\nRequired when brokers are reachable only inside a VPC. These are the poller's subnets and security groups; they\nare independent of the Lambda function's own `joinDefaultVpc` setting.").optional(),
      "startFrom": __stacktapeSharedZod169,
      "batchSize": __stacktapeSharedZod170,
      "maxBatchWindowSeconds": __stacktapeSharedZod171,
      "consumerGroupId": __stacktapeSharedZod172 }).strict()
  ]) }).strict()
.describe("#### Triggers a function when new messages are available in a Kafka topic.")
const __stacktapeSharedZod174 = z.object({
  "type": z.literal("sns"),
  "properties": z.object({
    "snsTopicName": __stacktapeSharedZod1.describe("#### The name of an SNS topic defined in your stack's resources.\n\n---\n\nYou must specify either `snsTopicName` or `snsTopicArn`.").optional(),
    "snsTopicArn": __stacktapeSharedZod1.describe("#### The ARN of an existing SNS topic.\n\n---\n\nUse this to subscribe to a topic that is not managed by your stack.\nYou must specify either `snsTopicName` or `snsTopicArn`.").optional(),
    "filterPolicy": __stacktapeSharedZod116.describe("#### Filter messages by attributes so only relevant ones trigger the function.\n\n---\n\nUses SNS subscription filter policy syntax. For content-based filtering, use EventBridge instead.").optional(),
    "onDeliveryFailure": z.object({
      "sqsQueueArn": __stacktapeSharedZod1.describe("#### The ARN of the SQS queue for failed messages.\n\nSpecify exactly one of `sqsQueueArn` or `sqsQueueName`.").optional(),
      "sqsQueueName": __stacktapeSharedZod1.describe("#### The name of an SQS queue (defined in your Stacktape configuration) for failed messages.\n\nSpecify exactly one of `sqsQueueArn` or `sqsQueueName`.").optional() }).strict()
    .optional().describe("#### A destination for messages that fail to be delivered to the target.\n\n---\n\nIn rare cases (e.g., if the target function cannot scale fast enough), a message might fail to be delivered.\nThis property specifies an SQS queue where failed messages will be sent.").optional() }).strict()
}).strict()
.describe("#### Triggers a function when a new message is published to an SNS topic.\n\n---\n\nSNS is a pub/sub messaging service. Reference a topic from your stack's `snsTopics` or use an external ARN.")
const __stacktapeSharedZod175 = z.object({
  "type": z.literal("sqs"),
  "properties": z.object({
    "sqsQueueName": __stacktapeSharedZod1.describe("#### The name of an SQS queue defined in your stack's resources.\n\n---\n\nYou must specify either `sqsQueueName` or `sqsQueueArn`.").optional(),
    "sqsQueueArn": __stacktapeSharedZod1.describe("#### The ARN of an existing SQS queue.\n\n---\n\nUse this to consume messages from a queue that is not managed by your stack.\nYou must specify either `sqsQueueName` or `sqsQueueArn`.").optional(),
    "batchSize": __stacktapeSharedZod27.describe("#### The maximum number of records to process in a single batch.\n\n---\n\nThe maximum is 10,000 for standard queues and 10 for FIFO queues. Above 10, set `maxBatchWindowSeconds` to at least 1.").default(10),
    "maxBatchWindowSeconds": __stacktapeSharedZod27.describe("#### The maximum time (in seconds) to wait before invoking the function with a batch of records.\n\n---\n\nMaximum is 300 seconds. If not set, the function is invoked as soon as messages are available.").optional(),
    "reportBatchItemFailures": __stacktapeSharedZod11.describe("#### Lets the function report which records of a batch failed, so only those are retried.\n\n---\n\nWithout it, a batch succeeds or fails as a whole. With it, the function returns\n`{ batchItemFailures: [{ itemIdentifier }] }` with the IDs of the messages it could not process, and only those\nreturn to the queue. Turn it on only when the handler returns that shape: a handler that returns nothing is treated\nas having processed every message. For batch jobs, the trigger Lambda finishes once the state machine starts.\nA later job failure cannot return individual messages to the queue.\n\nIf only the message with ID `job-2` fails in a standard queue, return\n`{ \"batchItemFailures\": [{ \"itemIdentifier\": \"job-2\" }] }`. The other messages in the batch are acknowledged.").default(false),
    "maximumConcurrency": __stacktapeSharedZod27.describe("#### The most function instances this queue may run at the same time.\n\n---\n\nWithout it, Lambda scales the function up to its concurrency limit as messages arrive. Set it to protect a\ndatabase or a third-party API from too many parallel consumers. Messages wait in the queue while the limit is\nreached. Between 2 and 1000. For batch jobs, this limits concurrent invocations of the Lambda that starts jobs.\nJobs can keep running after those invocations finish.").optional() }).strict()
}).strict()
.describe("#### Triggers a function when new messages are available in an SQS queue.\n\n---\n\nMessages are processed in batches. The function fires when `batchSize` is reached,\n`maxBatchWindowSeconds` expires, or the 6 MB payload limit is hit.\n\n**Important:** A single SQS queue should only have one consumer function. For fan-out (multiple\nconsumers for the same message), use an SNS topic or EventBridge event bus instead.")
const __stacktapeSharedZod176 = z.literal("kinesis-stream")
const __stacktapeSharedZod177 = __stacktapeSharedZod27.describe("#### The maximum time (in seconds) to wait before invoking the function with a batch of records.\n\n---\n\nMaximum is 300 seconds.").optional()
const __stacktapeSharedZod178 = __stacktapeSharedZod27.describe("#### The maximum number of records to process in a single batch.\n\n---\n\nThe maximum is 10,000. If you explicitly set a size above 10, set `maxBatchWindowSeconds` to at least 1.").default(100)
const __stacktapeSharedZod179 = __stacktapeSharedZod27.describe("#### The number of times to retry a failed batch of records.\n\n---\n\nIf the handler throws, the whole batch fails. Keep the handler idempotent because retries can repeat successful work.").optional()
const __stacktapeSharedZod180 = z.object({
  "arn": __stacktapeSharedZod0.describe("#### The ARN of the SNS topic or SQS queue that receives failure metadata."),
  "type": z.enum(["sns","sqs"]).describe("#### The type of the destination.") }).strict()
.optional().describe("#### SQS queue or SNS topic that receives metadata about discarded batches. The original records stay in the stream until they expire.").optional()
const __stacktapeSharedZod181 = __stacktapeSharedZod27.describe("#### The number of batches to process concurrently from the same shard.").optional()
const __stacktapeSharedZod182 = __stacktapeSharedZod11.describe("#### Splits a failed batch in two before retrying.\n\n---\n\nThis can be useful if a failure is caused by a batch being too large.").optional()
const __stacktapeSharedZod183 = __stacktapeSharedZod11.describe("#### Retry from the lowest sequence number the function reports as failed.\n\n---\n\nWithout it, a batch succeeds or fails as a whole. With it, the function returns\n`{ batchItemFailures: [{ itemIdentifier }] }` with the sequence numbers of failed records.\nLambda retries every record from the lowest reported sequence number onward, including later successes.\nReturning nothing marks the batch as successful. Throwing an error fails the whole batch.").default(false)
const __stacktapeSharedZod184 = z.object({
  "type": __stacktapeSharedZod176,
  "properties": z.object({
    "kinesisStreamName": __stacktapeSharedZod1.describe("#### The name of a Kinesis stream defined in your stack's resources.\n\n---\n\nYou must specify either `kinesisStreamName` or `streamArn`.").optional(),
    "streamArn": __stacktapeSharedZod1.describe("#### The ARN of an existing Kinesis stream to consume records from.\n\n---\n\nUse this to consume from a stream that is not managed by your stack.\nYou must specify either `kinesisStreamName` or `streamArn`.").optional(),
    "consumerArn": __stacktapeSharedZod1.describe("#### The ARN of a specific stream consumer to use.\n\n---\n\nThis cannot be used with `autoCreateConsumer`.").optional(),
    "autoCreateConsumer": __stacktapeSharedZod11.describe("#### Automatically creates a dedicated stream consumer for this integration.\n\n---\n\nThis is recommended for minimizing latency and maximizing throughput.\nFor more details, see the [AWS documentation on stream consumers](https://docs.aws.amazon.com/streams/latest/dev/amazon-kinesis-consumers.html).\nThis cannot be used with `consumerArn`.").optional(),
    "maxBatchWindowSeconds": __stacktapeSharedZod177,
    "batchSize": __stacktapeSharedZod178,
    "startingPosition": z.enum(["LATEST","TRIM_HORIZON"]).optional().describe("#### The position in the stream from which to start reading records.\n\n---\n\n- `LATEST`: Read only new records.\n- `TRIM_HORIZON`: Read all available records from the beginning of the stream."),
    "maximumRetryAttempts": __stacktapeSharedZod179,
    "onFailure": __stacktapeSharedZod180,
    "parallelizationFactor": __stacktapeSharedZod181,
    "bisectBatchOnFunctionError": __stacktapeSharedZod182,
    "reportBatchItemFailures": __stacktapeSharedZod183 }).strict()
}).strict()
.describe("#### Triggers a function when new records are available in a Kinesis Data Stream.\n\n---\n\nRecords are processed in batches. Two consumption modes:\n- **Direct**: Polls each shard ~1/sec, throughput shared with other consumers.\n- **Stream Consumer** (`autoCreateConsumer`): Dedicated connection per shard — higher throughput, lower latency.")
const __stacktapeSharedZod185 = z.object({
  "type": z.literal("dynamo-db-stream"),
  "properties": z.object({
    "streamArn": __stacktapeSharedZod0.describe("#### The ARN of the DynamoDB table stream."),
    "maxBatchWindowSeconds": __stacktapeSharedZod177,
    "batchSize": __stacktapeSharedZod178,
    "startingPosition": __stacktapeSharedZod1.describe("#### The position in the stream from which to start reading records.\n\n---\n\n- `LATEST`: Read only new records.\n- `TRIM_HORIZON`: Read all available records from the beginning of the stream.").default("TRIM_HORIZON"),
    "maximumRetryAttempts": __stacktapeSharedZod179,
    "onFailure": __stacktapeSharedZod180,
    "parallelizationFactor": __stacktapeSharedZod181,
    "bisectBatchOnFunctionError": __stacktapeSharedZod182,
    "reportBatchItemFailures": __stacktapeSharedZod183 }).strict()
}).strict()
.describe("#### Triggers a function when items are created, updated, or deleted in a DynamoDB table.\n\n---\n\nRecords are processed in batches. You must enable streams on the DynamoDB table first\n(set `streaming` in your `dynamoDbTables` config).")
const __stacktapeSharedZod186 = z.object({
  "type": z.literal("s3"),
  "properties": z.object({
    "bucketArn": __stacktapeSharedZod0.describe("#### The ARN of the S3 bucket to monitor for events."),
    "s3EventType": z.enum(["s3:ObjectCreated:*","s3:ObjectCreated:CompleteMultipartUpload","s3:ObjectCreated:Copy","s3:ObjectCreated:Post","s3:ObjectCreated:Put","s3:ObjectRemoved:*","s3:ObjectRemoved:Delete","s3:ObjectRemoved:DeleteMarkerCreated","s3:ObjectRestore:*","s3:ObjectRestore:Completed","s3:ObjectRestore:Post","s3:ReducedRedundancyLostObject","s3:Replication:*","s3:Replication:OperationFailedReplication","s3:Replication:OperationMissedThreshold","s3:Replication:OperationNotTracked","s3:Replication:OperationReplicatedAfterThreshold"]).describe("#### The type of S3 event that will trigger the function."),
    "filterRule": z.object({
      "prefix": __stacktapeSharedZod1.describe("#### The prefix that an object's key must have to trigger the function.").optional(),
      "suffix": __stacktapeSharedZod1.describe("#### The suffix that an object's key must have to trigger the function.").optional() }).strict()
    .optional().describe("#### A filter to apply to objects, so the function is only triggered for relevant objects.").optional() }).strict()
}).strict()
.describe("#### Triggers a function when files are created, deleted, or restored in an S3 bucket.")
const __stacktapeSharedZod187 = __stacktapeSharedZod116.describe("#### A fixed JSON object to be passed as the event payload.\n\n---\n\nIf you need to customize the payload based on the event, use `inputTransformer` instead.\nYou can only use one of `input`, `inputPath`, or `inputTransformer`.").optional()
const __stacktapeSharedZod188 = __stacktapeSharedZod1.describe("#### A JSONPath expression to extract a portion of the event to pass to the target.\n\n---\n\nThis is useful for forwarding only a specific part of the event payload.\nYou can only use one of `input`, `inputPath`, or `inputTransformer`.").optional()
const __stacktapeSharedZod189 = z.object({
  "inputPathsMap": __stacktapeSharedZod116.describe("#### A map of key-value pairs to extract from the event payload.\n\n---\n\nEach value is a JSONPath expression that extracts data from the event. These extracted values can then be used in the `inputTemplate`.").optional(),
  "inputTemplate": __stacktapeSharedZod6.describe("#### A template for constructing a new event payload.\n\n---\n\nUse placeholders (`<placeholder>`) to insert the values extracted with `inputPathsMap`.\n\nFor example, extract `$.detail.recordId` as `recordId` and use the template `{ \"recordId\": \"<recordId>\" }`.\nAn event whose `detail.recordId` is `order-42` then reaches your handler as `{ \"recordId\": \"order-42\" }`.") }).strict()
.optional().describe("#### Customizes the event payload sent to the target.\n\n---\n\nThis allows you to extract values from the original event and use them to construct a new payload.\nYou can only use one of `input`, `inputPath`, or `inputTransformer`.").optional()
const __stacktapeSharedZod190 = z.object({
  "type": z.literal("schedule"),
  "properties": z.object({
    "scheduleRate": __stacktapeSharedZod0.describe("#### The schedule rate or cron expression.\n\n---\n\nExamples: `rate(2 hours)`, `cron(0 10 * * ? *)`"),
    "enabled": __stacktapeSharedZod11.describe("#### Whether the schedule runs.\n\n---\n\nSet to `false` to deploy the schedule without running it, for example to pause a job while keeping its\nconfiguration. Setting it back to `true` resumes it from the next scheduled time.").default(true),
    "input": __stacktapeSharedZod187,
    "inputPath": __stacktapeSharedZod188,
    "inputTransformer": __stacktapeSharedZod189 }).strict()
}).strict()
.describe("#### Triggers a function on a recurring schedule (cron jobs, periodic tasks).\n\n---\n\nTwo formats:\n- **Rate**: `rate(5 minutes)`, `rate(1 hour)`, `rate(7 days)`\n- **Cron**: `cron(0 18 ? * MON-FRI *)` (6-field AWS cron, all times UTC)")
const __stacktapeSharedZod191 = z.object({
  "type": z.literal("cloudwatch-alarm"),
  "properties": z.object({
    "alarmName": __stacktapeSharedZod0.describe("#### The alarm path in this stack. Use `api.alarms.0` for the first inline alarm on `api`.\n\n---\n\nInclude the child resource for nested alarms, for example `api.loadBalancer.alarms.0`.\nFor an organization-wide alarm, replace the index with its name. For a built-in workflow alarm,\nuse `workflowName.alarms.built-in.triggerType`.") }).strict()
}).strict()
.describe("#### Triggers the function when an alarm from the `alarms` section goes off.")
const __stacktapeSharedZod192 = z.object({
  "type": z.literal("cloudwatch-log"),
  "properties": z.object({
    "logGroupArn": __stacktapeSharedZod0.describe("#### The ARN of the log group to watch for new records."),
    "filter": __stacktapeSharedZod1.describe("#### A filter pattern to apply to the log records.\n\n---\n\nOnly logs that match this pattern will trigger the function.\nFor details on the syntax, see the [AWS documentation on filter and pattern syntax](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html).").optional() }).strict()
}).strict()
.describe("#### Triggers a function when new log records appear in a CloudWatch log group.\n\n---\n\n**Note:** The event payload is base64-encoded and gzipped — you must decode and decompress it in your handler.")
const __stacktapeSharedZod193 = __stacktapeSharedZod0.describe("#### The name of the HTTP API Gateway.")
const __stacktapeSharedZod194 = __stacktapeSharedZod130.describe("#### The HTTP method that will trigger this integration.\n\n---\n\nYou can specify an exact method (e.g., `GET`) or use `*` to match any method.")
const __stacktapeSharedZod195 = __stacktapeSharedZod0.describe("#### The URL path that will trigger this integration.\n\n---\n\n- **Exact path**: `/users`\n- **Path with parameter**: `/users/{id}`. The `id` will be available in `event.pathParameters.id`.\n- **Greedy path**: `/files/{proxy+}`. This will match any path starting with `/files/`.")
const __stacktapeSharedZod196 = z.literal("lambda")
const __stacktapeSharedZod197 = z.union([z.object({
    "type": z.literal("cognito").describe("#### Cognito JWT authorizer\n\n---\n\nConfigures an HTTP API authorizer that validates JSON Web Tokens (JWTs) issued by a Cognito user pool.\nThis is the simplest way to protect routes when your users sign in via `user-auth-pool`.\n\nStacktape turns this into an API Gateway v2 authorizer of type `JWT` that checks the token's issuer and audience."),
    "properties": z.object({
      "userPoolName": __stacktapeSharedZod0.describe("#### Name of the user pool to protect the API\n\n---\n\nThe Stacktape name of the `user-auth-pool` resource whose tokens should be accepted by this HTTP API authorizer.\nStacktape uses this to:\n\n- Set the expected **audience** to the user pool client ID.\n- Build the expected **issuer** URL based on the user pool and AWS region.\n\nIn practice this means only JWTs issued by this pool (and its client) will be considered valid."),
      "identitySources": __stacktapeSharedZod5.describe("#### Where to read the JWT from in the request\n\n---\n\nA list of identity sources that tell API Gateway where to look for the bearer token, using the\n`$request.*` syntax from API Gateway (for example `'$request.header.Authorization'`).\n\nIf you omit this, Stacktape defaults to reading the token from the `Authorization` HTTP header,\nusing a JWT authorizer as described in the API Gateway v2 authorizer docs\n([AWS::ApiGatewayV2::Authorizer](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-apigatewayv2-authorizer)).").optional() }).strict()
  }).strict()
  , z.object({
    "type": __stacktapeSharedZod196.describe("#### Lambda-based HTTP API authorizer\n\n---\n\nConfigures an API Gateway **request** authorizer that runs a Lambda function to decide whether a request is allowed.\nThis is useful when your authorization logic can't be expressed as simple JWT validation – for example when you\ncheck API keys, look up permissions in a database, or integrate with a non-JWT identity system.\n\nStacktape creates an `AWS::ApiGatewayV2::Authorizer` of type `REQUEST` and wires it up to your Lambda."),
    "properties": z.object({
      "functionName": __stacktapeSharedZod0.describe("#### Name of the authorizer function\n\n---\n\nThe Stacktape name of a `function` resource that should run for each authorized request.\nAPI Gateway calls this Lambda, passes request details, and uses its response to allow or deny access."),
      "iamResponse": __stacktapeSharedZod11.describe("#### Use IAM-style (v1) authorizer responses\n\n---\n\n- If `true`, your Lambda must return a full IAM policy document (the \"v1\" format).\n- If `false` or omitted, Stacktape enables **simple responses** (the HTTP API v2 payload format)\n  so your Lambda can return a small JSON object with an `isAuthorized` flag and optional context.\n\nThis flag is wired to `EnableSimpleResponses` on the underlying `AWS::ApiGatewayV2::Authorizer`.").optional(),
      "identitySources": __stacktapeSharedZod5.describe("#### Where to read identity data from\n\n---\n\nA list of request fields API Gateway should pass into your Lambda authorizer (for example headers, query parameters,\nor stage variables) using the `$request.*` syntax.\n\nWhen left empty, no specific identity sources are configured and your Lambda must inspect the incoming event directly.").optional(),
      "cacheResultSeconds": __stacktapeSharedZod27.describe("#### Cache authorizer results\n\n---\n\nNumber of seconds API Gateway should cache the result of the Lambda authorizer for a given identity.\nWhile cached, repeated requests skip calling your authorizer function and reuse the previous result.\n\nThis value is applied to `AuthorizerResultTtlInSeconds`. If omitted, Stacktape sets it to `0` (no caching).").optional() }).strict()
  }).strict()
  , z.object({
    "type": __stacktapeSharedZod94.describe("#### AWS IAM authorization\n\n---\n\nRequires callers to sign each request with AWS Signature Version 4, using credentials whose IAM policy allows\n`execute-api:Invoke` on the route. API Gateway rejects unsigned requests and requests whose credentials lack that\npermission with `403 Forbidden`. No authorizer resource is created.\n\nUse this for routes that other AWS workloads or internal tools call, rather than browsers.") }).strict()
  .describe("#### Allow only requests signed with AWS credentials that may call the route.")]).optional().describe("#### An authorizer to protect this route.\n\n---\n\nCognito and Lambda authorizers reject unauthorized requests with `401 Unauthorized`. With `aws-iam`, callers sign\nrequests with AWS credentials allowed to call `execute-api:Invoke`, and API Gateway rejects the rest with\n`403 Forbidden`.").optional()
const __stacktapeSharedZod198 = __stacktapeSharedZod126.describe("#### The payload format version for the Lambda integration.\n\n---\n\nFor details on the differences between formats, see the [AWS documentation](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html).")
const __stacktapeSharedZod199 = z.object({
  "type": __stacktapeSharedZod53,
  "properties": z.object({
    "httpApiGatewayName": __stacktapeSharedZod193,
    "method": __stacktapeSharedZod194,
    "path": __stacktapeSharedZod195,
    "authorizer": __stacktapeSharedZod197,
    "payloadFormat": __stacktapeSharedZod198 }).strict()
}).strict()
.describe("#### Triggers a function when an HTTP API Gateway receives a matching request.\n\n---\n\nRoutes are matched by specificity — exact paths take priority over wildcard paths.")
const __stacktapeSharedZod200 = z.literal("websocket-api-gateway")
const __stacktapeSharedZod201 = z.literal("event-bus")
const __stacktapeSharedZod202 = __stacktapeSharedZod1.describe("#### The ARN of an existing event bus.\n\n---\n\nUse this to subscribe to an event bus that is not managed by your stack.\nYou must specify only one of `eventBusArn`, `eventBusName`, or `useDefaultBus`.").optional()
const __stacktapeSharedZod203 = __stacktapeSharedZod1.describe("#### The name of an event bus defined in your stack's resources.\n\n---\n\nYou must specify only one of `eventBusArn`, `eventBusName`, or `useDefaultBus`.").optional()
const __stacktapeSharedZod204 = __stacktapeSharedZod11.describe("#### Uses the default AWS event bus.\n\n---\n\nYou must specify only one of `eventBusArn`, `eventBusName`, or `useDefaultBus`.").optional()
const __stacktapeSharedZod205 = z.object({
  "version": __stacktapeSharedZod116.describe("#### Filter by event version.").optional(), "detail-type": __stacktapeSharedZod116.describe("#### Filter by event detail-type (e.g., `[\"OrderPlaced\"]`). This is the primary field for routing custom events.").optional(),
  "source": __stacktapeSharedZod116.describe("#### Filter by event source (e.g., `[\"my-app\"]` or `[\"aws.ec2\"]` for AWS service events).").optional(),
  "account": __stacktapeSharedZod116.describe("#### Filter by AWS account ID.").optional(),
  "region": __stacktapeSharedZod116.describe("#### Filter by AWS region.").optional(),
  "resources": __stacktapeSharedZod116.describe("#### Filter by resource ARNs.").optional(),
  "detail": __stacktapeSharedZod116.describe("#### Filter by event payload content. Supports nested matching, prefix/suffix, numeric comparisons.").optional(), "replay-name": __stacktapeSharedZod116.describe("#### Filter by replay name (only present on replayed events).").optional() }).strict()
.describe("#### A pattern to filter events from the event bus.\n\n---\n\nOnly events that match this pattern will trigger the target.\nFor details on the syntax, see the [AWS EventBridge documentation on event patterns](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-event-patterns.html).")
const __stacktapeSharedZod206 = z.object({
  "sqsQueueArn": __stacktapeSharedZod1.describe("#### The ARN of the SQS queue for failed events.").optional(),
  "sqsQueueName": __stacktapeSharedZod1.describe("#### The name of an SQS queue (defined in your Stacktape configuration) for failed events.").optional() }).strict()
.optional().describe("#### A destination for events that fail to be delivered to the target.\n\n---\n\nIn rare cases, an event might fail to be delivered. This property specifies an SQS queue where failed events will be sent.").optional()
const __stacktapeSharedZod207 = z.object({
  "type": __stacktapeSharedZod201,
  "properties": z.object({
    "eventBusArn": __stacktapeSharedZod202,
    "eventBusName": __stacktapeSharedZod203,
    "useDefaultBus": __stacktapeSharedZod204,
    "eventPattern": __stacktapeSharedZod205,
    "onDeliveryFailure": __stacktapeSharedZod206,
    "input": __stacktapeSharedZod187,
    "inputPath": __stacktapeSharedZod188,
    "inputTransformer": __stacktapeSharedZod189 }).strict()
}).strict()
.describe("#### Triggers a batch job when an event matching a specified pattern is received by an event bus.\n\n---\n\nYou can use a custom event bus or the default AWS event bus.")
const __stacktapeSharedZod208 = z.enum(["dotnet10","dotnet6","dotnet7","dotnet8","java11","java17","java21","java25","java8","java8.al2","nodejs18.x","nodejs20.x","nodejs22.x","nodejs24.x","nodejs26.x","provided.al2","provided.al2023","python3.10","python3.11","python3.12","python3.13","python3.14","python3.8","python3.9","ruby3.3","ruby3.4","ruby4.0"]).optional()
const __stacktapeSharedZod209 = z.enum(["arm64","x86_64"]).optional()
const __stacktapeSharedZod210 = z.union([z.object({
    "command": __stacktapeSharedZod0.describe("#### The shell command to run, for example `npx prisma migrate deploy`.\n\n---\n\nIt runs through `/bin/sh -c` in place of the image's entry point. If the image needs its entry point, call it in the\ncommand. An image without a shell cannot run a release command."),
    "runWhenChanged": __stacktapeSharedZod5.describe("#### Run the command only when these files or directories changed.\n\n---\n\nPaths are relative to the project root and must exist. A deploy that changes none of them skips the command and can\nstay on the fast path. Without this option, the command runs on each deploy that changes the image.\n\nIf your release command runs `npx prisma migrate deploy` and watches `prisma/migrations`, adding a migration\nruns it. An edit to an application route leaves that directory unchanged and skips the command.").optional(),
    "timeout": __stacktapeSharedZod27.describe("#### How long the command can run, in seconds. The deploy fails and the task stops when it runs longer.").default(3300),
    "container": __stacktapeSharedZod1.describe("#### The container to run the command in.\n\n---\n\nRequired for a `multi-container-workload` with several containers. On other services, it runs in the main container.").optional() }).strict()
  .describe("#### A command that runs once on each deploy, before any workload gets the new code."), __stacktapeSharedZod0]).optional()
const __stacktapeSharedZod211 = __stacktapeSharedZod11.describe("#### Disable CloudWatch logging entirely.").default(false)
const __stacktapeSharedZod212 = __stacktapeSharedZod101.describe("#### How many days to keep logs. Longer retention = higher storage cost.").default(90)
const __stacktapeSharedZod213 = z.union([__stacktapeSharedZod102, z.object({
    "type": __stacktapeSharedZod103,
    "properties": z.object({
      "projectId": __stacktapeSharedZod104,
      "endpointUrl": __stacktapeSharedZod105 }).strict()
  }).strict()
  .describe("#### Forward logs to Highlight.io."), __stacktapeSharedZod106]).optional().describe("#### Forward logs to an external service (Datadog, Highlight.io, or any HTTP endpoint).\n\n---\n\nUses Kinesis Data Firehose (~$0.03/GB). Failed deliveries go to a backup S3 bucket.").optional()
const __stacktapeSharedZod214 = z.object({
  "disabled": __stacktapeSharedZod211,
  "retentionDays": __stacktapeSharedZod212,
  "logForwarding": __stacktapeSharedZod213,
  "logClass": __stacktapeSharedZod108 }).strict()
.optional()
const __stacktapeSharedZod215 = z.object({
  "type": z.literal("lambda-error-rate"),
  "properties": z.object({
    "thresholdPercent": __stacktapeSharedZod23.describe("#### Fires when the percentage of failed Lambda invocations exceeds this value."),
    "comparisonOperator": __stacktapeSharedZod80 }).strict()
}).strict()
.describe("#### Triggers an alarm when the percentage of failed function invocations exceeds the threshold.")
const __stacktapeSharedZod216 = z.object({
  "type": z.literal("lambda-duration"),
  "properties": z.object({
    "thresholdMilliseconds": __stacktapeSharedZod23.describe("#### Fires when Lambda execution time exceeds this value (ms).\n\n---\n\nDefault: fires if **average** duration > threshold. Customize with `statistic` and `comparisonOperator`."),
    "comparisonOperator": __stacktapeSharedZod81,
    "statistic": __stacktapeSharedZod79 }).strict()
}).strict()
.describe("#### Triggers an alarm when function execution time exceeds the threshold (in milliseconds).")
const __stacktapeSharedZod217 = z.union([__stacktapeSharedZod32, __stacktapeSharedZod10]).optional()
const __stacktapeSharedZod218 = z.literal("efs").describe("#### The type of the volume mount.")
const __stacktapeSharedZod219 = __stacktapeSharedZod0.describe("#### Name of the `efs-filesystem` resource defined in your config.")
const __stacktapeSharedZod220 = __stacktapeSharedZod1.describe("#### Subdirectory within the EFS filesystem to mount. Omit for full access.")
const __stacktapeSharedZod221 = __stacktapeSharedZod0.describe("#### Path inside the function where the volume appears. Must start with `/mnt/` (e.g., `/mnt/data`).")
const __stacktapeSharedZod222 = __stacktapeSharedZod116.describe("").optional()
const __stacktapeSharedZod223 = z.object({
  "type": z.literal("s3files").describe("#### The type of the volume mount."),
  "properties": z.object({
    "accessPointArn": z.union([__stacktapeSharedZod0, z.object({
        "Ref": __stacktapeSharedZod222,
        "Condition": __stacktapeSharedZod222, "Fn::And": __stacktapeSharedZod222, "Fn::Base64": __stacktapeSharedZod222, "Fn::Equals": __stacktapeSharedZod222, "Fn::FindInMap": __stacktapeSharedZod222, "Fn::GetAtt": __stacktapeSharedZod222, "Fn::GetAZs": __stacktapeSharedZod222, "Fn::If": __stacktapeSharedZod222, "Fn::ImportValue": __stacktapeSharedZod222, "Fn::Join": __stacktapeSharedZod222, "Fn::Not": __stacktapeSharedZod222, "Fn::Or": __stacktapeSharedZod222, "Fn::Select": __stacktapeSharedZod222, "Fn::Split": __stacktapeSharedZod222, "Fn::Sub": __stacktapeSharedZod222 }).strict()
    ]).describe("#### ARN of an existing S3 Files access point."),
    "mountPath": __stacktapeSharedZod0.describe("#### Path inside the function where the volume appears. Must start with `/mnt/` (e.g., `/mnt/s3data`).") }).strict()
  .describe("#### Properties for the S3 Files volume mount.") }).strict()

const __stacktapeSharedZod224 = __stacktapeSharedZod5.describe("#### Give this resource access to other resources in your stack.\n\n---\n\nList the names of resources this workload needs to communicate with. Stacktape automatically:\n- **Grants IAM permissions** (e.g., S3 read/write, SQS send/receive)\n- **Opens network access** (security group rules for databases, Redis)\n- **Injects environment variables** with connection details: `STP_[RESOURCE_NAME]_[PARAM]`\n\nExample: `connectTo: [\"myDatabase\", \"myBucket\"]` gives this workload full access to both\nresources and injects `STP_MY_DATABASE_CONNECTION_STRING`, `STP_MY_BUCKET_NAME`, etc.\n\n---\n\n#### What each resource type provides:\n\n**`Bucket`** — read/write/delete objects → `NAME`, `ARN`\n\n**`DynamoDbTable`** — CRUD + scan/query → `NAME`, `ARN`, `STREAM_ARN`\n\n**`RelationalDatabase`** — network access + connection details → `CONNECTION_STRING`, `HOST`, `PORT`.\nAurora also gets `READER_CONNECTION_STRING`, `READER_HOST`.\n\n**`MongoDbAtlasCluster`** — temporary credential-less access → `CONNECTION_STRING`\n\n**`Redis`** — network access → `HOST`, `READER_HOST`, `PORT`\n\n**`Function`** — invoke permission → `ARN`\n\n**`BatchJob`** — submit/list/terminate → `JOB_DEFINITION_ARN`, `STATE_MACHINE_ARN`\n\n**`EventBus`** — publish events → `ARN`\n\n**`UserAuthPool`** — full control → `ID`, `CLIENT_ID`, `ARN`\n\n**`SqsQueue`** — send/receive/delete → `ARN`, `NAME`, `URL`\n\n**`SnsTopic`** — publish/subscribe → `ARN`, `NAME`\n\n**`UpstashRedis`** → `HOST`, `PORT`, `PASSWORD`, `REST_TOKEN`, `REST_URL`, `REDIS_URL`\n\n**`PrivateService`** → `ADDRESS`\n\n**`EmailSender`** — scoped SES sending permission → `IDENTITY`, `IDENTITY_ARN`, `REGION`, `CONFIGURATION_SET_NAME`").optional()
const __stacktapeSharedZod225 = z.array(z.object({
  "Sid": __stacktapeSharedZod113,
  "Effect": __stacktapeSharedZod114,
  "Action": __stacktapeSharedZod115,
  "Condition": __stacktapeSharedZod117,
  "Resource": __stacktapeSharedZod118 }).strict()
).optional()
const __stacktapeSharedZod226 = __stacktapeSharedZod225.describe("#### Raw IAM policy statements for permissions not covered by `connectTo`.\n\n---\n\nAdded as a separate policy alongside auto-generated permissions. Use this for\naccessing AWS services directly (e.g., Rekognition, Textract, Bedrock).").optional()
const __stacktapeSharedZod227 = __stacktapeSharedZod24.describe("#### Environment variables for the SSR function. Use `$ResourceParam()` or `$Secret()` for dynamic values.").optional()
const __stacktapeSharedZod228 = __stacktapeSharedZod210.describe("#### Run a command once on each deploy, inside the VPC, before any workload gets the new code.\n\n---\n\nUse it for database migrations. The site's server functions hold only bundled code, so Stacktape builds an image of\nthe whole project and runs the command in a one-off ECS task, with this resource's environment variables and its\naccess to the resources in `connectTo`. The command runs from the project root. The deploy waits for the task,\nprints its logs, and stops if the command fails, so the running version keeps serving.\n\nSet `runWhenChanged` to your migration folder. Without it, each change of the project builds the image and runs the\ncommand. Building the image needs Docker on the machine that deploys.\n\nThe old code keeps running against the new schema until the deploy finishes, so migrations must stay compatible\nwith it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`\nreverses what the command changed.").optional()
const __stacktapeSharedZod229 = __stacktapeSharedZod69.describe("#### Attach custom domains with auto-managed DNS records and TLS certificates.\n\n---\n\n**Prerequisite:** A Route 53 hosted zone for your domain must exist in your AWS account.").optional()
const __stacktapeSharedZod230 = __stacktapeSharedZod27.describe("#### Memory in MB (128–10,240). CPU scales proportionally — 1,769 MB = 1 vCPU.")
const __stacktapeSharedZod231 = __stacktapeSharedZod230.default(1024)
const __stacktapeSharedZod232 = __stacktapeSharedZod27.describe("#### Max execution time in seconds. Max: 30.").default(30)
const __stacktapeSharedZod233 = __stacktapeSharedZod11.describe("#### Connect to VPC resources (databases, Redis). **Warning:** function loses direct internet access.").optional()
const __stacktapeSharedZod234 = __stacktapeSharedZod214.describe("#### Logging config. Logs are sent to CloudWatch. View with `stacktape logs` or in the AWS console.").optional()
const __stacktapeSharedZod235 = z.enum(["nodejs22.x","nodejs24.x","nodejs26.x"]).optional().describe("#### Node.js version of the server function.").default("nodejs24.x")
const __stacktapeSharedZod236 = __stacktapeSharedZod27.describe("#### Maximum number of server function instances that can run at the same time.\n\n---\n\nRequests above the limit fail with HTTP 429 (CloudFront returns 502 or 503) instead of scaling further. The limit\nalso reserves that many instances from the account's concurrency quota, so other functions can't use them.\nLeave it unset to scale up to the account limit.").optional()
const __stacktapeSharedZod237 = z.object({
  "memory": __stacktapeSharedZod231,
  "timeout": __stacktapeSharedZod232,
  "joinDefaultVpc": __stacktapeSharedZod233,
  "logging": __stacktapeSharedZod234,
  "runtime": __stacktapeSharedZod235,
  "reservedConcurrency": __stacktapeSharedZod236 }).strict()
.optional().describe("#### Customize the SSR Lambda function (memory, timeout, VPC, logging).").optional()
const __stacktapeSharedZod238 = __stacktapeSharedZod1.describe("#### Name of a `web-app-firewall` resource to protect this app. Firewall `scope` must be `cdn`.").optional()
const __stacktapeSharedZod239 = z.object({
  "command": __stacktapeSharedZod1.describe("#### Override the default dev server command (e.g., `npm run dev`).").optional(),
  "workingDirectory": __stacktapeSharedZod1.describe("#### Stacktape runs the SSR dev command in `appDirectory` and ignores `dev.workingDirectory`.").optional() }).strict()
.optional()
const __stacktapeSharedZod240 = __stacktapeSharedZod111.describe("#### Set custom headers (e.g., `Cache-Control`) for static files matching a pattern.").optional()
const __stacktapeSharedZod241 = z.object({
  "disableInvalidationAfterDeploy": __stacktapeSharedZod77,
  "defaultCachingOptions": __stacktapeSharedZod46.describe("#### Override default SSR caching behavior for all routes handled by the server.\n\n---\n\nUseful when you want to cache SSR responses longer than the framework defaults.").optional(),
  "pathCachingOverrides": z.array(z.object({
    "path": __stacktapeSharedZod0.describe("#### URL path pattern to match (e.g., `/api/*`, `/_server-islands/*`)."),
    "cachingOptions": __stacktapeSharedZod45.describe("#### Caching behavior override for this path pattern.") }).strict()
  ).optional().describe("#### Override caching for specific CDN path patterns.\n\n---\n\nMatches existing framework-managed paths (e.g. `_astro/*`, `_next/data/*`) or adds\nnew server-path caching rules (e.g. `/_server-islands/*`) while preserving managed routing.").optional(),
  "securityHeaders": __stacktapeSharedZod11.describe("#### Add common security headers to every response.\n\n---\n\nAttaches the AWS managed `SecurityHeadersPolicy` to the CDN: `Strict-Transport-Security` (one year),\n`X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`\nand `X-XSS-Protection: 1; mode=block`. Headers your app already sets are kept. `X-Frame-Options` stops other sites\nfrom embedding your pages in a frame. Use `responseHeadersPolicyId` instead for your own policy, for example one\nwith a `Content-Security-Policy`.").default(false),
  "responseHeadersPolicyId": __stacktapeSharedZod1.describe("#### ID of a CloudFront response headers policy to attach to every response.\n\n---\n\nUse a policy you created, or an AWS managed policy such as `e61eb60c-9c35-4d20-a928-2b84e02af89c`\n(`CORS-and-SecurityHeadersPolicy`). Can't be combined with `securityHeaders`.").optional() }).strict()
.optional().describe("#### CDN cache controls for SSR routes and specific path patterns.").optional()
const __stacktapeSharedZod242 = __stacktapeSharedZod11.describe("#### Disable this log type. Stops sending to CloudWatch.").default(false)
const __stacktapeSharedZod243 = __stacktapeSharedZod101.describe("#### Any explicit value sets CloudWatch retention to 365 days. Omit it for the log type’s default.").optional()
const __stacktapeSharedZod244 = z.object({
  "disabled": __stacktapeSharedZod242,
  "retentionDays": __stacktapeSharedZod243,
  "logForwarding": __stacktapeSharedZod107,
  "logClass": __stacktapeSharedZod108 }).strict()
.optional()
const __stacktapeSharedZod245 = z.object({
  "type": __stacktapeSharedZod139,
  "properties": z.object({
    "requiresGlibcBinaries": __stacktapeSharedZod11.describe("#### Use glibc instead of musl (Alpine default). Enable if native dependencies require glibc.\n\n---\n\nResults in a larger image. Common packages needing this: `sharp`, `canvas`, `bcrypt`, `puppeteer`.").optional(),
    "customDockerBuildCommands": __stacktapeSharedZod5.describe("#### A list of commands to be executed during the `docker build` process.\n\n---\n\nThese commands are executed using the `RUN` directive in the Dockerfile.\nThis is useful for installing additional system dependencies in your container.").optional(),
    "runtime": z.enum(["bun","deno","node"]).optional().describe("#### The JavaScript runtime the container runs the bundle with: `node` (default), `bun` or `deno`.\n\n---\n\nWith `bun`, the bundle targets Bun and runs on the official `oven/bun:1` image; with `deno`, the bundle runs on\nthe pinned `denoland/deno` 2.9 image. Dependencies that cannot be bundled are installed with the same runtime's package manager.\n`nodeVersion` applies only to `node`.").optional(),
    "entryfilePath": __stacktapeSharedZod140,
    "includeFiles": __stacktapeSharedZod141,
    "excludeFiles": __stacktapeSharedZod142,
    "excludeDependencies": __stacktapeSharedZod143,
    "tsConfigPath": __stacktapeSharedZod144,
    "emitTsDecoratorMetadata": __stacktapeSharedZod145,
    "dependenciesToExcludeFromBundle": __stacktapeSharedZod146,
    "dependenciesToExcludeFromDeploymentPackage": __stacktapeSharedZod147,
    "outputModuleFormat": __stacktapeSharedZod148,
    "nodeVersion": __stacktapeSharedZod150,
    "disableSourceMaps": __stacktapeSharedZod151,
    "outputSourceMapsTo": __stacktapeSharedZod152,
    "minify": __stacktapeSharedZod153,
    "minifyIdentifiers": __stacktapeSharedZod154,
    "bundleAwsSdk": __stacktapeSharedZod155 }).strict()
  .describe("#### Bundles a JavaScript or TypeScript entry file and builds a container image from it.") }).strict()
.describe("#### Builds a container image from a bundled JavaScript or TypeScript entry file.\n\n---\n\nThe entry file is bundled into a single file with source maps. Only dependencies that cannot be bundled are installed\nin the image. The resulting image is uploaded to a managed ECR repository.")
const __stacktapeSharedZod246 = z.literal("prebuilt-image")
const __stacktapeSharedZod247 = __stacktapeSharedZod0.describe("#### The name or URL of the container image.")
const __stacktapeSharedZod248 = __stacktapeSharedZod5.describe("#### A command to be executed when the container starts.\n\n---\n\nThis overrides the `CMD` instruction in the Dockerfile.\n\nExample: `['/app/start.sh']`").optional()
const __stacktapeSharedZod249 = z.literal("dockerfile")
const __stacktapeSharedZod250 = __stacktapeSharedZod1.describe("#### The path to the Dockerfile, relative to `buildContextPath`.").optional()
const __stacktapeSharedZod251 = __stacktapeSharedZod0.describe("#### The path to the build context directory, relative to your Stacktape configuration file.")
const __stacktapeSharedZod252 = z.array(z.object({
  "argName": __stacktapeSharedZod0.describe("#### Argument name"),
  "value": __stacktapeSharedZod0.describe("#### Argument value") }).strict()
).optional().describe("#### A list of arguments to pass to the `docker build` command.").optional()
const __stacktapeSharedZod253 = z.object({
  "sourceDirectoryPath": __stacktapeSharedZod1.describe("#### The directory to build, relative to the Stacktape config file. Defaults to the config file's directory.\n\n---\n\nFiles matched by the directory's `.dockerignore` are left out of the build.").optional(),
  "startCommand": __stacktapeSharedZod1.describe("#### The command that starts the application. Overrides the detected start command.\n\n---\n\nRuns through `bash -c` in the image's `/app` directory. Web services must listen on `$PORT`.").optional(),
  "buildCommand": __stacktapeSharedZod1.describe("#### The command that builds the application after dependencies are installed. Overrides the detected build command.\n\n---\n\nFor Node.js projects the default is the `build` script of `package.json` when one exists.").optional(),
  "installCommand": __stacktapeSharedZod1.describe("#### The command that installs dependencies. Overrides the detected install command.\n\n---\n\nThe default is the package manager's locked install, for example `npm ci`, `pnpm install --frozen-lockfile`\nor `uv sync --locked`.").optional(),
  "packages": __stacktapeSharedZod8.describe("#### Versions of language runtimes and tools to install, by [mise](https://mise.jdx.dev) tool name.\n\n---\n\nUse it when the project has no version file of its own. Keys are tool names such as `node`, `python`,\n`go`, `rust`, `ruby`, `php`, `java` or `pnpm`; values are versions such as `22` or `3.12`.").optional(),
  "aptPackages": __stacktapeSharedZod5.describe("#### Debian packages to install with `apt`, available both during the build and at runtime.\n\n---\n\nCommon libraries such as `libpq` for PostgreSQL clients are installed automatically when the dependency\nthat needs them is detected.").optional(),
  "buildEnvironment": __stacktapeSharedZod24.describe("#### Environment variables available to the install and build commands.\n\n---\n\nThey are passed as Docker build secrets: their values never appear in the image or in the build log, and a\nchanged value rebuilds the image. Runtime variables come from the resource's `environment` instead.").optional(),
  "railpackConfig": __stacktapeSharedZod8.describe("#### Advanced: a [railpack.json](https://railpack.com/config/file) configuration merged over the detected build.\n\n---\n\nUse it for build steps, caches or deploy settings the properties above do not cover. It takes precedence\nover a `railpack.json` file in the source directory.").optional() }).strict()

const __stacktapeSharedZod254 = z.array(z.object({
  "name": __stacktapeSharedZod0.describe("#### Environment variable name exposed to the container (e.g., `DATABASE_PASSWORD`, `API_KEY`)."),
  "valueFrom": __stacktapeSharedZod0.describe("#### Secret source injected by the container runtime.\n\nUse an exact `$SsmParam(...)` or `$Secret(...)` directive. Unlike `environment`, Stacktape passes only the\nparameter or secret ARN to the container orchestrator; the sensitive value is never stored in the task\ndefinition.") }).strict()
).optional()
const __stacktapeSharedZod255 = __stacktapeSharedZod11.describe("#### Disable logging to CloudWatch.").default(false)
const __stacktapeSharedZod256 = __stacktapeSharedZod134.default(90)
const __stacktapeSharedZod257 = z.object({
  "disabled": __stacktapeSharedZod255,
  "retentionDays": __stacktapeSharedZod256,
  "logForwarding": __stacktapeSharedZod213,
  "logClass": __stacktapeSharedZod108 }).strict()
.optional()
const __stacktapeSharedZod258 = __stacktapeSharedZod257.describe("#### Container logging (stdout/stderr). Sent to CloudWatch, viewable with `stacktape logs`.").optional()
const __stacktapeSharedZod259 = __stacktapeSharedZod23.describe("#### The container port that will receive traffic from the load balancer.")
const __stacktapeSharedZod260 = z.enum(["grpc","http","http2"]).optional()
const __stacktapeSharedZod261 = z.literal("network-load-balancer")
const __stacktapeSharedZod262 = __stacktapeSharedZod1.describe("#### Path the load balancer pings to check container health.")
const __stacktapeSharedZod263 = __stacktapeSharedZod27.describe("#### Seconds between health checks.").default(5)
const __stacktapeSharedZod264 = __stacktapeSharedZod27.describe("#### Seconds before a health check is considered failed.").default(4)
const __stacktapeSharedZod265 = z.enum(["HTTP","TCP"]).optional()
const __stacktapeSharedZod266 = __stacktapeSharedZod27.describe("#### Health check port. Defaults to the traffic port.").optional()
const __stacktapeSharedZod267 = __stacktapeSharedZod0.describe("#### Unique container name within this workload.")
const __stacktapeSharedZod268 = __stacktapeSharedZod5.describe("#### A script to be executed when the container starts.\n\n---\n\nThis overrides the `ENTRYPOINT` instruction in the Dockerfile.").optional()
const __stacktapeSharedZod269 = z.union([__stacktapeSharedZod245, z.object({
    "type": __stacktapeSharedZod246,
    "properties": z.object({
      "repositoryCredentialsSecretArn": __stacktapeSharedZod1.describe("#### The ARN of a secret containing credentials for a private container registry.\n\n---\n\nThe secret must be a JSON object with `username` and `password` keys.\nYou can create secrets using the `stacktape secret set` command.").optional(),
      "entryPoint": __stacktapeSharedZod268,
      "image": __stacktapeSharedZod247,
      "command": __stacktapeSharedZod248 }).strict()
    .describe("#### Configures a pre-built container image.") }).strict()
  .describe("#### Uses a pre-built container image.\n\n---\n\nWith `prebuilt-image`, you provide a reference to an existing container image.\nThis can be a public image from Docker Hub or a private image from any container registry.\n\nFor private registries, configure `repositoryCredentialsSecretArn` with credentials stored in AWS Secrets Manager."), z.object({
    "type": __stacktapeSharedZod249,
    "properties": z.object({
      "entryPoint": __stacktapeSharedZod268,
      "dockerfilePath": __stacktapeSharedZod250,
      "buildContextPath": __stacktapeSharedZod251,
      "buildArgs": __stacktapeSharedZod252,
      "command": __stacktapeSharedZod248 }).strict()
    .describe("#### Configures an image to be built by Stacktape from a specified Dockerfile.") }).strict()
  .describe("#### Builds a container image from your own Dockerfile.\n\n---\n\nWith `dockerfile`, you provide a path to your Dockerfile and build context.\nStacktape builds the image and uploads it to a managed ECR repository.\n\nThis gives you full control over the container environment and is ideal for complex setups."), z.object({
    "type": __stacktapeSharedZod156,
    "properties": __stacktapeSharedZod253.describe("#### Builds a container image from a project directory without a Dockerfile.") }).strict()
  .describe("#### Builds a container image from a project directory without a Dockerfile.\n\n---\n\nPowered by [Railpack](https://railpack.com). Detects the language, framework, package manager and start command\nfrom the project's own files. The resulting image is uploaded to a managed ECR repository.")])
const __stacktapeSharedZod270 = __stacktapeSharedZod269.describe("#### How to build or specify the container image.")
const __stacktapeSharedZod271 = __stacktapeSharedZod11.describe("#### If `true` (default), the entire workload restarts when this container fails.").optional()
const __stacktapeSharedZod272 = z.array(z.object({
  "containerName": __stacktapeSharedZod0.describe("The name of the container that this container depends on."),
  "condition": z.enum(["COMPLETE","HEALTHY","START","SUCCESS"]).describe("#### The condition that the dependency container must meet.\n---\nAvailable conditions:\n- `START`: The dependency has started.\n- `COMPLETE`: The dependency has finished executing (regardless of success).\n- `SUCCESS`: The dependency has finished with an exit code of `0`.\n- `HEALTHY`: The dependency has passed its first health check.") }).strict()
).optional().describe("#### Start this container only after the listed containers reach a specific state.\n\n---\n\nE.g., wait for a database sidecar to be `HEALTHY` before starting the app container.").optional()
const __stacktapeSharedZod273 = __stacktapeSharedZod24.describe("#### Environment variables injected at runtime. Use `$ResourceParam()` or `$Secret()` for dynamic values.").optional()
const __stacktapeSharedZod274 = __stacktapeSharedZod254.describe("#### Sensitive environment variables fetched by ECS instead of stored in the task definition.\n\nEach `valueFrom` must be an exact `$SsmParam(...)` or `$Secret(...)` directive.").optional()
const __stacktapeSharedZod275 = __stacktapeSharedZod27.describe("#### Seconds between health checks (5-300).")
const __stacktapeSharedZod276 = z.object({
  "healthCheckCommand": __stacktapeSharedZod4.describe("#### Command to check health. E.g., `[\"CMD-SHELL\", \"curl -f http://localhost/ || exit 1\"]`. Exit 0 = healthy."),
  "intervalSeconds": __stacktapeSharedZod275.default(30),
  "timeoutSeconds": __stacktapeSharedZod27.describe("#### Seconds before a check is considered failed (2-60).").default(5),
  "retries": __stacktapeSharedZod27.describe("#### Consecutive failures before marking unhealthy (1-10).").default(3),
  "startPeriodSeconds": __stacktapeSharedZod27.describe("#### Grace period (seconds) before counting failures. Gives the container time to start (0-300).").optional() }).strict()
.optional()
const __stacktapeSharedZod277 = __stacktapeSharedZod276.describe("#### Command-based health check. If it fails on an essential container, the workload instance is replaced.").optional()
const __stacktapeSharedZod278 = __stacktapeSharedZod27.describe("#### Seconds to wait after SIGTERM before SIGKILL (2-120).\n\n---\n\nA full deploy waits until the old containers have stopped, so an app that ignores `SIGTERM` makes every deploy\nup to this much slower. Exit once in-flight work is done. A hot-swap deploy lets old containers stop in the\nbackground. Services with a gradual `deployment` (blue/green) default to 2 seconds.").default(30)
const __stacktapeSharedZod279 = z.array(z.object({
  "type": __stacktapeSharedZod218,
  "properties": z.object({
    "efsFilesystemName": __stacktapeSharedZod219,
    "rootDirectory": __stacktapeSharedZod1.describe("#### Subdirectory within the EFS filesystem to mount. Restricts access to that directory."),
    "mountPath": __stacktapeSharedZod0.describe("#### Absolute path inside the container where the volume is mounted (e.g., `/data`)."),
    "readOnly": __stacktapeSharedZod11.describe("#### Mount the volume read-only, so the container can read its files but not change them.\n\n---\n\nUse it for a container that only consumes files another workload writes to the same filesystem.").default(false) }).strict()
  .describe("#### Properties for the EFS volume mount.") }).strict()
).optional()
const __stacktapeSharedZod280 = __stacktapeSharedZod279.describe("#### Mount EFS volumes for persistent, shared storage across containers.").optional()
const __stacktapeSharedZod281 = z.object({
  "cpu": z.union([z.literal(0.25), z.literal(0.5), __stacktapeSharedZod96, __stacktapeSharedZod149, __stacktapeSharedZod30, z.literal(4), z.literal(8)]).optional().describe("#### vCPUs for the workload (Fargate). Ignored when using `instanceTypes`.").optional(),
  "memory": __stacktapeSharedZod27.describe("#### Memory in MB. Must be compatible with the vCPU count on Fargate.\n\n---\n\nFargate valid combos: 0.25 vCPU → 512-2048 MB, 0.5 → 1024-4096, 1 → 2048-8192, 2 → 4096-16384,\n4 → 8192-30720, 8 → 16384-61440, 16 → 32768-122880.\nFor EC2: auto-detected from instance type if omitted.").optional(),
  "instanceTypes": __stacktapeSharedZod5.describe("#### EC2 instance types for the workload (e.g., `t3.medium`, `c6g.large`). Use instead of `cpu`/`memory`.\n\n---\n\nFirst type in the list is preferred. Instances auto-scale and are refreshed weekly for patching.\nTip: specify a single type and omit `cpu`/`memory` for optimal sizing.").optional(),
  "enableWarmPool": __stacktapeSharedZod11.describe("#### Keep pre-initialized EC2 instances ready for faster scaling. Only works with a single instance type.").optional(),
  "architecture": __stacktapeSharedZod209.describe("#### CPU architecture for Fargate. `arm64` is ~20% cheaper. Ignored when using `instanceTypes`."),
  "useSpotInstances": z.union([z.object({
      "onDemandInstances": __stacktapeSharedZod23.describe("#### How many instances ECS places on normal (on-demand) capacity first. The rest run on Spot.\n\nAt least 1, and not more than `scaling.minInstances`.") }).strict()
    , __stacktapeSharedZod10]).optional().describe("#### Run instances on Fargate Spot: spare AWS capacity at a lower price, which AWS can take back at any time.\n\n---\n\nAWS stops a Spot instance with a two-minute warning when it needs the capacity back, and ECS starts a replacement\non Spot. Nothing falls back to normal capacity: while no Spot capacity is free, the service runs with fewer\ninstances, and a deploy can stall or fail. Use it for development, staging and preview stages, or for services\nthat can wait.\n\n- `true`: every instance runs on Spot. Allowed only on a stage that is known to be non-production:\n  `stackConfig.stageType: non-production`, a stage name such as `dev`, `staging` or `preview`, or a non-production\n  type chosen for the stage in the Stacktape Console. The CLI sees the Console's type only when it deploys with a\n  Stacktape account; `stacktape validate` and deploys without an account go by the stage name. Set\n  `stackConfig.stageType` in the config to make the stage type certain everywhere.\n- `{ onDemandInstances: 1 }`: ECS places this many instances on normal capacity first and the rest on Spot.\n  Allowed on every stage. The number must be at least 1 and not more than `scaling.minInstances`.\n\nWorks with Fargate only: not with `instanceTypes`, and not with `deployment` (gradual traffic shifting). Turning\nit on or off keeps the same service. ECS replaces the instances with a rolling deployment and tries to keep\nhealthy instances running, but a Spot instance can still be taken back during the switch.\n\nA preview deploy (`stacktape deploy --preview`, and every pull-request deploy of the Stacktape Console) uses\n`true` when the config does not set this option. Set `false` to keep a preview on normal capacity.").default(false) }).strict()

const __stacktapeSharedZod282 = z.object({
  "minInstances": __stacktapeSharedZod27.describe("#### Minimum running instances. Set to 0 is not supported — minimum is 1.").default(1),
  "maxInstances": __stacktapeSharedZod27.describe("#### Maximum running instances. Traffic is distributed across all instances.").default(1),
  "scalingPolicy": z.object({
    "keepAvgCpuUtilizationUnder": __stacktapeSharedZod27.describe("#### Scale out when avg CPU exceeds this %, scale in when it drops below.").default(80),
    "keepAvgMemoryUtilizationUnder": __stacktapeSharedZod27.describe("#### Scale out when avg memory exceeds this %, scale in when it drops below.").default(80) }).strict()
  .optional().describe("#### When to scale: CPU and/or memory utilization targets.").optional() }).strict()
.optional()
const __stacktapeSharedZod283 = z.object({
  "strategy": z.enum(["AllAtOnce","Canary10Percent15Minutes","Canary10Percent5Minutes","Linear10PercentEvery1Minutes","Linear10PercentEvery3Minutes"]).describe("#### How traffic shifts to the new version during deployment.\n\n---\n\n- `Canary10Percent5Minutes`: 10% first, then all after 5 min.\n- `Canary10Percent15Minutes`: 10% first, then all after 15 min.\n- `Linear10PercentEvery1Minutes`: 10% more every minute.\n- `Linear10PercentEvery3Minutes`: 10% more every 3 minutes.\n- `AllAtOnce`: Instant switch."),
  "beforeAllowTrafficFunction": __stacktapeSharedZod1.describe("#### Lambda function to run before traffic shifts to the new version (for validation/smoke tests).").optional(),
  "afterTrafficShiftFunction": __stacktapeSharedZod1.describe("#### Lambda function to run after all traffic has shifted (for post-deployment checks).").optional(),
  "testListenerPort": __stacktapeSharedZod27.describe("#### ALB listener port for test traffic. Only needed with `beforeAllowTrafficFunction` and custom listeners.").optional() }).strict()
.optional()
const __stacktapeSharedZod284 = __stacktapeSharedZod11.describe("#### Run the workload in the private subnets, without a public IP, with outbound traffic through the stack's NAT.\n\n---\n\nWhat you get: the container has no public IP, and all of its outbound internet traffic leaves through the stack's\nNAT with one static Elastic IP per availability zone (useful when a third party allowlists your IPs).\n\nRequires `stackConfig.nat` (`ec2`, `ha-ec2` or `gateway`); the cost depends on that choice, and `gateway` adds a\nper-GB processing fee on top. Workloads that only talk to AWS services and other stack resources do not need it.").default(false)
const __stacktapeSharedZod285 = __stacktapeSharedZod1.describe("#### Name of the initial database.").default("defdb")
const __stacktapeSharedZod286 = __stacktapeSharedZod0.describe("#### Engine version: a release line such as `17` (PostgreSQL) or `8.4` (MySQL), or a full version such as `17.9`.\n\n---\n\nName the release line unless you need one exact minor version. AWS then runs a current minor version of that line\nand applies new ones in the maintenance window. A full version pins the minor version, and AWS retires old minor\nversions, after which a new database can no longer be created with it. PostgreSQL, MySQL, MariaDB and Aurora accept\na release line; Oracle and SQL Server need a full version.\n\nA database that is already deployed keeps the version it has when you switch its config to the release line.")
const __stacktapeSharedZod287 = __stacktapeSharedZod11.describe("#### Skip automatic minor version upgrades (e.g., 16.4 → 16.5).").default(false)
const __stacktapeSharedZod288 = z.object({
  "instanceSize": __stacktapeSharedZod0.describe("#### Instance size (e.g., `db.t4g.micro`, `db.r6g.large`).\n\n---\n\nDetermines CPU, memory, and network capacity. Quick guide:\n- **db.t4g.micro** (~$12/mo): Dev/testing, 2 vCPU, 1 GB RAM\n- **db.t4g.medium** (~$50/mo): Small production, 2 vCPU, 4 GB RAM\n- **db.r6g.large** (~$180/mo): Production, 2 vCPU, 16 GB RAM\n\n`t` family instances are burstable (fine for low/variable load). Use `r` family for steady workloads."),
  "multiAz": __stacktapeSharedZod11.describe("#### Create a standby replica in another availability zone for automatic failover.\n\n---\n\nIf the primary goes down, traffic fails over to the standby automatically.\nAlso reduces downtime during maintenance. Doubles the instance cost.").optional() }).strict()

const __stacktapeSharedZod289 = z.union([z.object({
    "type": z.enum(["aurora-mysql","aurora-postgresql"]),
    "properties": z.object({
      "dbName": __stacktapeSharedZod285,
      "port": __stacktapeSharedZod27.describe("#### Port. Defaults: aurora-mysql 3306, aurora-postgresql 5432.").optional(),
      "instances": z.array(z.object({
        "instanceSize": __stacktapeSharedZod0.describe("#### Instance size (e.g., `db.t4g.medium`, `db.r6g.large`).\n\n---\n\n`t` family = burstable (dev/low-traffic). `r` family = memory-optimized (production).") }).strict()
      ).describe("#### Cluster instances. First = primary (writer), rest = read replicas.\n\n---\n\nReads are load-balanced across all instances. If the primary fails,\na replica is automatically promoted (usually within 30 seconds)."),
      "version": __stacktapeSharedZod286,
      "disableAutoMinorVersionUpgrade": __stacktapeSharedZod287 }).strict()
  }).strict()
  .describe("#### Aurora: high-performance clustered database with auto-failover.\n\n---\n\nUp to 5x faster than MySQL, 3x faster than PostgreSQL. Data is replicated across 3 AZs\nautomatically. If the primary instance fails, a read replica is promoted in seconds."), z.object({
    "type": z.enum(["aurora-mysql-serverless-v2","aurora-postgresql-serverless-v2"]),
    "properties": z.object({
      "dbName": __stacktapeSharedZod285,
      "minCapacity": __stacktapeSharedZod27.describe("#### Minimum ACUs (0-128 in 0.5 increments). 0 pauses the database when it is idle. ~1 ACU ≈ 2 GB RAM.\n\n---\n\nWith the default 0, the database pauses after about 5 idle minutes and costs nothing for compute while paused; the\nfirst connection after a pause waits about 15 seconds for it to resume. Set 0.5 or more to keep it running. The\ndatabase scales up instantly under load.").default(0),
      "maxCapacity": __stacktapeSharedZod27.describe("#### Maximum ACUs (0.5-128 in 0.5 increments). Caps your scaling and cost.").default(10),
      "serverlessReadersCount": __stacktapeSharedZod27.describe("#### Number of reader instances in the Aurora Serverless v2 cluster.\n\n---\n\nAurora Serverless v2 always has one writer instance. This value adds additional readers\n(`0` means writer only, `2` means writer + 2 readers).").default(0),
      "version": __stacktapeSharedZod286,
      "disableAutoMinorVersionUpgrade": __stacktapeSharedZod287 }).strict()
  }).strict()
  .describe("#### Aurora Serverless v2: recommended for most new projects.\n\n---\n\nScales instantly from 0.5 to 128 ACUs in 0.5-ACU increments (~1 ACU ≈ 2 GB RAM).\nYou pay only for the capacity used, making it cost-effective for variable workloads."), z.object({
    "type": z.enum(["mariadb","mysql","oracle-ee","oracle-se2","postgres","sqlserver-ee","sqlserver-ex","sqlserver-se","sqlserver-web"]),
    "properties": z.object({
      "dbName": __stacktapeSharedZod1.describe("#### Name of the database created on initialization. For Oracle, this is the SID. Not applicable to SQL Server.").optional(),
      "port": __stacktapeSharedZod27.describe("#### Port the database listens on. Defaults: PostgreSQL 5432, MySQL/MariaDB 3306, Oracle 1521, SQL Server 1433.").optional(),
      "storage": z.object({
        "initialSize": __stacktapeSharedZod27.describe("#### Initial storage in GB. Auto-scales up when free space is low.").default(20),
        "maxSize": __stacktapeSharedZod27.describe("#### Max storage in GB. The database won't auto-scale beyond this.").default(200) }).strict()
      .optional().describe("#### Storage configuration. Auto-scales up when free space is low.").optional(),
      "primaryInstance": __stacktapeSharedZod288.describe("#### The primary (writer) instance. Handles all write operations."),
      "readReplicas": z.array(__stacktapeSharedZod288).optional().describe("#### Read replicas to offload read traffic from the primary instance.\n\n---\n\nEach replica gets its own endpoint. Data is replicated asynchronously from the primary.").optional(),
      "version": __stacktapeSharedZod286,
      "disableAutoMinorVersionUpgrade": __stacktapeSharedZod287 }).strict()
  }).strict()
  .describe("#### Standard RDS: single-instance database with predictable pricing.\n\n---\n\nChoose a fixed instance size and pay hourly. AWS handles patching, backups, and recovery.\nFor high availability, enable `multiAz` on the primary instance.")])
const __stacktapeSharedZod290 = z.object({
  "accessibilityMode": __stacktapeSharedZod3.describe("#### Controls who can connect to your database.\n\n---\n\n- **`internet`** (default) allows connections from any IPv4 address.\n- **`vpc`** allows traffic from the VPC.\n- **`scoping-workloads-in-vpc`** allows traffic from workloads that list the database in `connectTo`.\n- **`whitelisted-ips-only`** allows traffic only from addresses in `whitelistedIps`.\n\n`whitelistedIps` adds access in every mode. Direct internet access also requires a public IP.\nThe `require-vpc-databases` guardrail requires `vpc` or `scoping-workloads-in-vpc`, including for Aurora Serverless v2.").default("internet"),
  "forceDisablePublicIp": __stacktapeSharedZod11.describe("#### Remove the database's public IP entirely (VPC-only access).\n\n---\n\n> For Aurora, this can only be set at creation time and cannot be changed later.").optional(),
  "whitelistedIps": __stacktapeSharedZod5.describe("#### IP addresses or CIDR ranges allowed to connect (e.g., `203.0.113.50/32`).\n\n---\n\n- In `vpc`/`scoping-workloads-in-vpc`: adds external IPs on top of VPC access (e.g., your office).\n- In `whitelisted-ips-only`: only these IPs can connect.\n- No effect in `internet` mode.").optional() }).strict()
.optional()
const __stacktapeSharedZod291 = z.literal("database-read-latency")
const __stacktapeSharedZod292 = __stacktapeSharedZod23.describe("#### Fires when average read I/O latency exceeds this value (seconds).")
const __stacktapeSharedZod293 = z.object({
  "type": z.literal("database-write-latency"),
  "properties": z.object({
    "thresholdSeconds": __stacktapeSharedZod23.describe("#### Fires when average write I/O latency exceeds this value (seconds)."),
    "comparisonOperator": __stacktapeSharedZod81,
    "statistic": __stacktapeSharedZod79 }).strict()
}).strict()
.describe("#### Triggers an alarm when the average time of database write operations exceeds the threshold.")
const __stacktapeSharedZod294 = z.object({
  "type": z.literal("database-cpu-utilization"),
  "properties": z.object({
    "thresholdPercent": __stacktapeSharedZod23.describe("#### Fires when CPU utilization exceeds this percentage."),
    "comparisonOperator": __stacktapeSharedZod81,
    "statistic": __stacktapeSharedZod79 }).strict()
}).strict()
.describe("#### Triggers an alarm when database CPU utilization exceeds the threshold.")
const __stacktapeSharedZod295 = z.object({
  "type": z.literal("database-free-storage"),
  "properties": z.object({
    "thresholdMB": __stacktapeSharedZod23.describe("#### Fires when free disk space drops below this value (MB).\n\n---\n\nDefault: fires if **minimum** free storage < threshold."),
    "comparisonOperator": __stacktapeSharedZod81,
    "statistic": __stacktapeSharedZod79 }).strict()
}).strict()
.describe("#### Triggers an alarm when free database storage falls below the threshold (in MB).")
const __stacktapeSharedZod296 = z.object({
  "type": z.literal("database-free-memory"),
  "properties": z.object({
    "thresholdMB": __stacktapeSharedZod23.describe("#### Fires when free memory drops below this value (MB).\n\n---\n\nDefault: fires if **average** free memory < threshold. Customize with `statistic` and `comparisonOperator`."),
    "comparisonOperator": __stacktapeSharedZod81,
    "statistic": __stacktapeSharedZod79 }).strict()
}).strict()
.describe("#### Triggers an alarm when free database memory falls below the threshold (in MB).")
const __stacktapeSharedZod297 = z.object({
  "type": z.literal("database-connection-count"),
  "properties": z.object({
    "thresholdCount": __stacktapeSharedZod23.describe("#### Fires when the number of active database connections exceeds this value."),
    "comparisonOperator": __stacktapeSharedZod81,
    "statistic": __stacktapeSharedZod79 }).strict()
}).strict()
.describe("#### Triggers an alarm when the number of database connections exceeds the threshold.")
const __stacktapeSharedZod298 = __stacktapeSharedZod5.describe("#### Which log types to export. Depends on engine:\n\n- **PostgreSQL**: `postgresql`\n- **MySQL/MariaDB**: `audit`, `error`, `general`, `slowquery`\n- **Oracle**: `alert`, `audit`, `listener`, `trace`\n- **SQL Server**: `agent`, `error`").optional()
const __stacktapeSharedZod299 = z.object({
  "log_connections": __stacktapeSharedZod11.describe("#### Log new client connections.").default(false),
  "log_disconnections": __stacktapeSharedZod11.describe("#### Log client disconnections.").default(false),
  "log_lock_waits": __stacktapeSharedZod11.describe("#### Log sessions waiting for locks (helps find lock contention issues).").default(false),
  "log_min_duration_statement": __stacktapeSharedZod27.describe("#### Log queries slower than this (ms). `-1` = disabled, `0` = log all. Great for finding slow queries.").default(10000),
  "log_statement": z.enum(["all","ddl","mod","none"]).optional().describe("#### Which SQL statements to log: `none`, `ddl` (CREATE/ALTER), `mod` (ddl + INSERT/UPDATE/DELETE), `all`.") }).strict()

const __stacktapeSharedZod300 = z.array(z.enum(["CONNECT","QUERY","QUERY_DCL","QUERY_DDL","QUERY_DML","QUERY_DML_NO_SELECT"])).optional().describe("#### What to record in the audit log: connections, all queries, DDL only, DML only, etc.")
const __stacktapeSharedZod301 = __stacktapeSharedZod27.describe("#### Queries slower than this (seconds) are logged as \"slow queries\". `-1` to disable.").default(10)
const __stacktapeSharedZod302 = z.object({
  "remote": __stacktapeSharedZod11.describe("#### Use the deployed AWS resource instead of a local emulation.\n\n---\n\nBy default, databases, Redis, and DynamoDB run locally in Docker during dev mode.\nSet to `true` to connect to the real deployed resource instead (must be deployed first).\n\nUseful when local emulation doesn't match production behavior closely enough,\nor when you need to work with real data.").default(false) }).strict()
.optional()
const __stacktapeSharedZod303 = __stacktapeSharedZod281.optional()
const __stacktapeSharedZod304 = z.object({
  "disabled": __stacktapeSharedZod255,
  "retentionDays": __stacktapeSharedZod256,
  "logForwarding": __stacktapeSharedZod107,
  "logClass": __stacktapeSharedZod108 }).strict()
.optional()
const __stacktapeSharedZod305 = __stacktapeSharedZod208.describe("#### Lambda runtime. Auto-detected from file extension if not specified.").optional()
const __stacktapeSharedZod306 = __stacktapeSharedZod230.optional()
const __stacktapeSharedZod307 = z.object({
  "name": __stacktapeSharedZod0.describe("#### Attribute name (e.g., `userId`, `email`, `createdAt`)."),
  "type": z.enum(["binary","number","string"]).describe("#### Attribute data type: `string`, `number`, or `binary`.") }).strict()

const __stacktapeSharedZod308 = __stacktapeSharedZod307.optional()
const __stacktapeSharedZod309 = __stacktapeSharedZod23.describe("#### Target utilization percentage (e.g., 70). Scales up when usage exceeds this, down when it drops.")
const __stacktapeSharedZod310 = z.object({
  "command": __stacktapeSharedZod0.describe("#### Command to run (e.g., `npm run build`, `vite build`, `npm run dev`).\n\n---\n\nRuns through the system shell, so `npm ci && npm run build` works as written. When `workingDirectory` has its own\n`package.json`, Stacktape installs its dependencies first."),
  "workingDirectory": __stacktapeSharedZod1.describe("#### Working directory for the command (relative to project root).").default(".") }).strict()
.optional()
const __stacktapeSharedZod311 = z.enum(["M10","M100","M140","M20","M200","M200 Low-CPU (R200)","M200_NVME","M30","M300","M300 Low-CPU (R300)","M40","M40 Low-CPU (R40)","M400 Low-CPU (R400)","M400_NVME","M40_NVME","M50","M50 Low-CPU (R50)","M50_NVME","M60","M60 Low-CPU (R60)","M60_NVME","M700 Low-CPU (R700)","M80","M80 Low-CPU (R80)","M80_NVME"]).optional()
const __stacktapeSharedZod312 = z.enum(["TCP","TLS"])
const __stacktapeSharedZod313 = z.object({
  "disabled": __stacktapeSharedZod11.describe("#### Disable this log type.").default(false),
  "retentionDays": __stacktapeSharedZod101.describe("#### Days to keep logs in CloudWatch before automatic deletion.\n\n---\n\nWhen omitted, Stacktape retains `errorLogs` for 30 days and `searchSlowLogs` and `indexSlowLogs` for 5 days.\nThe default depends on the containing log type and is applied during synthesis.").optional(),
  "logClass": __stacktapeSharedZod108 }).strict()
.optional()
const __stacktapeSharedZod314 = __stacktapeSharedZod269.describe("#### Configures the container image for the service.")
const __stacktapeSharedZod315 = __stacktapeSharedZod24.describe("#### Environment variables injected into the container at runtime.\n\n---\n\nUse for configuration like API keys, feature flags, or secrets.\nVariables from `connectTo` (e.g., `STP_MY_DATABASE_CONNECTION_STRING`) are added automatically.").optional()
const __stacktapeSharedZod316 = __stacktapeSharedZod254.describe("#### Sensitive environment variables fetched by the container runtime.\n\nValues must be exact `$SsmParam(...)` or `$Secret(...)` directives. Prefer a SecureString SSM parameter for\nsecrets that do not need automatic rotation; use Secrets Manager when rotation or its other lifecycle features\nare useful.").optional()
const __stacktapeSharedZod317 = __stacktapeSharedZod257.describe("#### Logging configuration.\n\n---\n\nContainer output (`stdout`/`stderr`) is automatically sent to CloudWatch and retained for 90 days.\nView logs with `stacktape logs` or in the Stacktape Console.").optional()
const __stacktapeSharedZod318 = __stacktapeSharedZod281.describe("#### CPU, memory, and compute engine for the container.\n\n---\n\nTwo compute engines:\n- **Fargate** (default): Serverless — just specify `cpu` and `memory`.\n- **EC2**: Specify `instanceTypes` for more control and potentially lower cost.")
const __stacktapeSharedZod319 = __stacktapeSharedZod282.describe("#### Auto-scaling: add/remove container instances based on demand.\n\n---\n\nTraffic is automatically distributed across all running containers.").optional()
const __stacktapeSharedZod320 = __stacktapeSharedZod276.describe("#### Health check that auto-replaces unhealthy containers.\n\n---\n\nIf a container fails the health check, it's terminated and replaced automatically.").optional()
const __stacktapeSharedZod321 = __stacktapeSharedZod27.describe("#### Seconds to wait for graceful shutdown before force-killing the container.\n\n---\n\nThe container receives `SIGTERM` first, then `SIGKILL` after this timeout. Must be 2-120.\n\nA full deploy waits until the old containers have stopped, so an app that ignores `SIGTERM` makes every deploy\nup to this much slower. Exit once in-flight work is done. A hot-swap deploy lets old containers stop in the\nbackground. Services with a gradual `deployment` (blue/green) default to 2 seconds.").default(30)
const __stacktapeSharedZod322 = __stacktapeSharedZod11.describe("#### Allow SSH-like access to running containers for debugging.\n\n---\n\nEnables `stacktape container shell` to open an interactive shell inside the container.\nAdds a small SSM agent that uses minimal CPU/memory.").default(false)
const __stacktapeSharedZod323 = __stacktapeSharedZod210.describe("#### Run a command once on each deploy, in the deployed image, before any workload gets the new code.\n\n---\n\nUse it for database migrations. Stacktape runs the command in a one-off ECS task with the same image, environment\nvariables, secrets, IAM role and network access as this service. The deploy waits for the task, prints its logs, and\nstops if the command fails, so the running version keeps serving.\n\nThe old code keeps running against the new schema until the rollout finishes, so migrations must stay compatible\nwith it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`\nreverses what the command changed.").optional()
const __stacktapeSharedZod324 = __stacktapeSharedZod279.describe("#### Persistent EFS volumes shared across containers and restarts.\n\n---\n\nData stored in EFS volumes persists even when containers are replaced.\nMultiple containers can mount the same volume. All data is encrypted in transit.").optional()
const __stacktapeSharedZod325 = z.array(z.object({
  "containerType": z.enum(["always-running","run-on-init"]).describe("#### When and how this sidecar container runs.\n\n---\n\n- **`run-on-init`**: Must exit with code 0 before the main container starts. Use for migrations or setup.\n- **`always-running`**: Runs alongside the main container for its entire lifetime. If it crashes, the whole task fails."),
  "name": __stacktapeSharedZod267,
  "packaging": __stacktapeSharedZod270,
  "essential": __stacktapeSharedZod271,
  "logging": __stacktapeSharedZod258,
  "dependsOn": __stacktapeSharedZod272,
  "environment": __stacktapeSharedZod273,
  "secrets": __stacktapeSharedZod274,
  "internalHealthCheck": __stacktapeSharedZod277,
  "stopTimeout": __stacktapeSharedZod278,
  "volumeMounts": __stacktapeSharedZod280 }).strict()
).optional().describe("#### Helper containers that run alongside the main container.\n\n---\n\n- **`run-on-init`**: Runs to completion before the main container starts (e.g., database migrations).\n- **`always-running`**: Runs for the entire lifecycle (e.g., log forwarders, monitoring agents).\n  Can reach the main container via `localhost`.").optional()
const __stacktapeSharedZod326 = __stacktapeSharedZod217.describe("#### Distributed tracing for this service.\n\n---\n\nOverrides the stack-wide `stackConfig.tracing` setting: `false` opts this service out, `true`\nopts it in with the stack-wide sampling, an object opts it in with its own settings.\n\nWhen enabled, Stacktape runs an OpenTelemetry collector as a sidecar container and points the\nservice's OpenTelemetry SDK at it (`http://localhost:4318`) through standard `OTEL_*`\nenvironment variables. The service needs the OpenTelemetry SDK in the application (any\nlanguage) — spans it emits are picked up without further configuration.\n\nTraces are stored in your AWS account via X-Ray Transaction Search; see `stackConfig.tracing`\nfor the account-level effects.").optional()
const __stacktapeSharedZod327 = z.literal("redis")
const __stacktapeSharedZod328 = z.enum(["cache.m4.10xlarge","cache.m4.2xlarge","cache.m4.4xlarge","cache.m4.large","cache.m4.xlarge","cache.m5.12xlarge","cache.m5.24xlarge","cache.m5.2xlarge","cache.m5.4xlarge","cache.m5.large","cache.m5.xlarge","cache.m6g.12xlarge","cache.m6g.16xlarge","cache.m6g.2xlarge","cache.m6g.4xlarge","cache.m6g.8xlarge","cache.m6g.large","cache.m6g.xlarge","cache.m7g.12xlarge","cache.m7g.16xlarge","cache.m7g.2xlarge","cache.m7g.4xlarge","cache.m7g.8xlarge","cache.m7g.large","cache.m7g.xlarge","cache.r4.16xlarge","cache.r4.2xlarge","cache.r4.4xlarge","cache.r4.8xlarge","cache.r4.large","cache.r4.xlarge","cache.r5.12xlarge","cache.r5.24xlarge","cache.r5.2xlarge","cache.r5.4xlarge","cache.r5.large","cache.r5.xlarge","cache.r6g.12xlarge","cache.r6g.16xlarge","cache.r6g.2xlarge","cache.r6g.4xlarge","cache.r6g.8xlarge","cache.r6g.large","cache.r6g.xlarge","cache.r7g.12xlarge","cache.r7g.16xlarge","cache.r7g.2xlarge","cache.r7g.4xlarge","cache.r7g.8xlarge","cache.r7g.large","cache.r7g.xlarge","cache.t2.medium","cache.t2.micro","cache.t2.small","cache.t3.medium","cache.t3.micro","cache.t3.small","cache.t4g.medium","cache.t4g.micro","cache.t4g.small"]).describe("#### The size of each node. Affects memory, performance, and cost.\n\n---\n\n**Quick guide** (Valkey prices, Redis OSS is about 25% more):\n- **`cache.t4g.micro`** (~$0.013/hr, 0.5 GB): Development, testing, low-traffic apps.\n- **`cache.t4g.small`** (~$0.026/hr, 1.37 GB): Small production apps, session stores.\n- **`cache.m7g.large`** (~$0.12/hr, 6.38 GB): Production workloads with moderate data.\n- **`cache.r7g.large`** (~$0.16/hr, 13.07 GB): Large datasets, memory-heavy caching.\n\n**Families:** `t` = burstable (cheap, variable). `m` = general purpose. `r` = memory-optimized.\nSuffix `g` = ARM/Graviton (better price-performance).\n\nThis size applies to every node (primary + replicas). You can change it later without data loss.")
const __stacktapeSharedZod329 = __stacktapeSharedZod27.describe("#### Read replicas per shard. Increases read throughput and availability.\n\n---\n\nIf the primary fails and `enableAutomaticFailover` is on, a replica takes over.\nCan't be changed after creation for sharded clusters.").default(0)
const __stacktapeSharedZod330 = __stacktapeSharedZod11.describe("#### Auto-promote a replica to primary if the primary node fails.\n\n---\n\nRequires `numReplicaNodes >= 1`. Always enabled for sharded clusters.\n\n> Deploy replicas first, then enable failover in a separate deployment.").optional()
const __stacktapeSharedZod331 = __stacktapeSharedZod11.describe("#### Split data across multiple shards for horizontal scaling.\n\n---\n\nEach shard has its own primary + replicas. Clients must support cluster mode.\n\n> **Must be set at creation time** — can't be added later.\n> Requires `numReplicaNodes >= 1`. Replica count can't be changed after creation.").optional()
const __stacktapeSharedZod332 = __stacktapeSharedZod27.describe("#### Number of shards (only with `enableSharding: true`).").default(1)
const __stacktapeSharedZod333 = __stacktapeSharedZod27.describe("#### Port the cache listens on.").default(6379)
const __stacktapeSharedZod334 = __stacktapeSharedZod11.describe("#### Disable slow query logging.").default(false)
const __stacktapeSharedZod335 = z.enum(["json","text"]).optional().describe("#### Log format.")
const __stacktapeSharedZod336 = __stacktapeSharedZod1.describe("#### Override the default build command: `vite build`, or `vinxi build` when the app has an `app.config.*` file.").optional()
const __stacktapeSharedZod337 = __stacktapeSharedZod239.describe("#### Dev server config for `stacktape dev`. Defaults to `vite dev`, or `vinxi dev` when the app has an `app.config.*` file.").optional()
const __stacktapeSharedZod338 = __stacktapeSharedZod1.describe("")
const __stacktapeSharedZod339 = __stacktapeSharedZod338.optional()
const __stacktapeSharedZod340 = __stacktapeSharedZod44.optional().describe("").optional()
const __stacktapeSharedZod341 = z.union([__stacktapeSharedZod338, z.null().optional().describe("")]).optional().describe("").optional()
const __stacktapeSharedZod342 = z.array(__stacktapeSharedZod6)
const __stacktapeSharedZod343 = __stacktapeSharedZod342.optional().describe("").optional()
const __stacktapeSharedZod344 = __stacktapeSharedZod11.describe("").optional()
const __stacktapeSharedZod345 = __stacktapeSharedZod27.describe("").optional()
const __stacktapeSharedZod346 = z.object({
  "Comment": __stacktapeSharedZod339,
  "StartAt": __stacktapeSharedZod0,
  "States": __stacktapeSharedZod7 }).catchall(__stacktapeSharedZod6)
const __stacktapeSharedZod347 = __stacktapeSharedZod8.describe("").optional()
const __stacktapeSharedZod348 = z.array(z.object({
  "ErrorEquals": __stacktapeSharedZod4,
  "IntervalSeconds": __stacktapeSharedZod345,
  "MaxAttempts": __stacktapeSharedZod345,
  "BackoffRate": __stacktapeSharedZod345 }).catchall(__stacktapeSharedZod6)).optional().describe("").optional()
const __stacktapeSharedZod349 = z.array(z.object({
  "ErrorEquals": __stacktapeSharedZod4,
  "Next": __stacktapeSharedZod0 }).catchall(__stacktapeSharedZod6)).optional().describe("").optional()
const __stacktapeSharedZod350 = z.enum(["Count","None"]).optional()
const __stacktapeSharedZod351 = __stacktapeSharedZod23.describe("#### Evaluation order. Lower = evaluated first. Must be unique across all rules.")
const __stacktapeSharedZod352 = __stacktapeSharedZod11.describe("#### Disable CloudWatch metrics for this rule.").default(false)
const __stacktapeSharedZod353 = __stacktapeSharedZod11.describe("#### Save samples of requests matching this rule for inspection in the WAF console.").default(false)
const __stacktapeSharedZod354 = __stacktapeSharedZod5.describe("").optional()
const __stacktapeSharedZod355 = z.object({
  "discoveryUrl": __stacktapeSharedZod0,
  "allowedAudience": __stacktapeSharedZod354,
  "allowedClients": __stacktapeSharedZod354,
  "allowedScopes": __stacktapeSharedZod354 }).strict()

const __stacktapeSharedZod356 = __stacktapeSharedZod28.describe("").optional()
const __stacktapeSharedZod357 = z.object({
  "Ref": __stacktapeSharedZod0 }).strict()

const __stacktapeSharedZod358 = z.object({
  "Condition": __stacktapeSharedZod0 }).strict()

const __stacktapeSharedZod359 = z.tuple([__stacktapeSharedZod6,__stacktapeSharedZod6])
const __stacktapeSharedZod360 = z.object({ "Fn::Equals": __stacktapeSharedZod359 }).strict()

const __stacktapeSharedZod361 = z.union([__stacktapeSharedZod358, __stacktapeSharedZod6, __stacktapeSharedZod360, z.object({ "Fn::Not": z.tuple([__stacktapeSharedZod6]) }).strict()
  , z.object({ "Fn::Or": __stacktapeSharedZod342 }).strict()
])
const __stacktapeSharedZod362 = z.array(__stacktapeSharedZod361)
const __stacktapeSharedZod363 = z.object({ "Fn::And": __stacktapeSharedZod362 }).strict()

const __stacktapeSharedZod364 = z.object({ "Fn::Not": z.tuple([__stacktapeSharedZod361]) }).strict()

const __stacktapeSharedZod365 = z.object({ "Fn::Or": __stacktapeSharedZod362 }).strict()

const __stacktapeSharedZod366 = z.object({ "Fn::FindInMap": z.tuple([__stacktapeSharedZod6,__stacktapeSharedZod6,__stacktapeSharedZod6]) }).strict()

const __stacktapeSharedZod367 = z.object({ "Fn::GetAtt": __stacktapeSharedZod359 }).strict()

const __stacktapeSharedZod368 = z.object({ "Fn::GetAZs": __stacktapeSharedZod6 }).strict()

const __stacktapeSharedZod369 = z.object({ "Fn::ImportValue": __stacktapeSharedZod6 }).strict()

const __stacktapeSharedZod370 = z.object({ "Fn::Split": __stacktapeSharedZod359 }).strict()

const __stacktapeSharedZod371 = z.object({ "Fn::If": z.tuple([__stacktapeSharedZod0,__stacktapeSharedZod6,__stacktapeSharedZod6]) }).strict()

const __stacktapeSharedZod372 = z.object({ "Fn::Sub": z.union([__stacktapeSharedZod357, __stacktapeSharedZod358, __stacktapeSharedZod363, __stacktapeSharedZod360, __stacktapeSharedZod364, __stacktapeSharedZod365, __stacktapeSharedZod6, __stacktapeSharedZod366, __stacktapeSharedZod367, __stacktapeSharedZod368, __stacktapeSharedZod369, __stacktapeSharedZod6, __stacktapeSharedZod6, __stacktapeSharedZod370, __stacktapeSharedZod6, __stacktapeSharedZod371, z.tuple([__stacktapeSharedZod6,__stacktapeSharedZod7]), __stacktapeSharedZod0]) }).strict()

const __stacktapeSharedZod373 = z.union([__stacktapeSharedZod357, __stacktapeSharedZod358, __stacktapeSharedZod363, __stacktapeSharedZod360, __stacktapeSharedZod364, __stacktapeSharedZod365, __stacktapeSharedZod6, __stacktapeSharedZod366, __stacktapeSharedZod367, __stacktapeSharedZod368, __stacktapeSharedZod369, __stacktapeSharedZod6, __stacktapeSharedZod6, __stacktapeSharedZod370, __stacktapeSharedZod372, __stacktapeSharedZod371, z.union([__stacktapeSharedZod0, __stacktapeSharedZod23])]).describe("A value that CloudFormation may resolve while processing a template.")
const __stacktapeSharedZod374 = z.object({ "Fn::Select": z.tuple([__stacktapeSharedZod373,z.union([__stacktapeSharedZod342, __stacktapeSharedZod357, __stacktapeSharedZod358, __stacktapeSharedZod363, __stacktapeSharedZod360, __stacktapeSharedZod364, __stacktapeSharedZod365, __stacktapeSharedZod6, __stacktapeSharedZod366, __stacktapeSharedZod367, __stacktapeSharedZod368, __stacktapeSharedZod369, __stacktapeSharedZod6, __stacktapeSharedZod6, __stacktapeSharedZod370, __stacktapeSharedZod372, __stacktapeSharedZod371])]) }).strict()

const __stacktapeSharedZod375 = z.object({ "Fn::Join": z.tuple([__stacktapeSharedZod6,z.union([__stacktapeSharedZod357, __stacktapeSharedZod358, __stacktapeSharedZod363, __stacktapeSharedZod360, __stacktapeSharedZod364, __stacktapeSharedZod365, __stacktapeSharedZod6, __stacktapeSharedZod366, __stacktapeSharedZod367, __stacktapeSharedZod368, __stacktapeSharedZod369, __stacktapeSharedZod6, __stacktapeSharedZod374, __stacktapeSharedZod370, __stacktapeSharedZod372, __stacktapeSharedZod371, z.array(__stacktapeSharedZod373)]).describe("A list that CloudFormation may resolve as a whole or one item at a time.")]) }).strict()

const __stacktapeSharedZod376 = z.union([__stacktapeSharedZod357, __stacktapeSharedZod358, __stacktapeSharedZod363, __stacktapeSharedZod360, __stacktapeSharedZod364, __stacktapeSharedZod365, __stacktapeSharedZod6, __stacktapeSharedZod366, __stacktapeSharedZod367, __stacktapeSharedZod368, __stacktapeSharedZod369, __stacktapeSharedZod375, __stacktapeSharedZod374, __stacktapeSharedZod370, __stacktapeSharedZod372, __stacktapeSharedZod371, __stacktapeSharedZod0]).describe("A value that CloudFormation may resolve while processing a template.")
const __stacktapeSharedZod377 = z.object({ "Fn::Base64": __stacktapeSharedZod376 }).strict()

const __stacktapeSharedZod378 = z.object({ "Fn::FindInMap": z.tuple([__stacktapeSharedZod376,__stacktapeSharedZod376,__stacktapeSharedZod376]) }).strict()

const __stacktapeSharedZod379 = z.tuple([__stacktapeSharedZod376,__stacktapeSharedZod376])
const __stacktapeSharedZod380 = z.object({ "Fn::GetAtt": __stacktapeSharedZod379 }).strict()

const __stacktapeSharedZod381 = z.object({ "Fn::GetAZs": __stacktapeSharedZod376 }).strict()

const __stacktapeSharedZod382 = z.object({ "Fn::ImportValue": __stacktapeSharedZod376 }).strict()

const __stacktapeSharedZod383 = z.object({ "Fn::Split": __stacktapeSharedZod379 }).strict()

const __stacktapeSharedZod384 = z.union([__stacktapeSharedZod357, __stacktapeSharedZod358, __stacktapeSharedZod363, __stacktapeSharedZod360, __stacktapeSharedZod364, __stacktapeSharedZod365, __stacktapeSharedZod377, __stacktapeSharedZod378, __stacktapeSharedZod380, __stacktapeSharedZod381, __stacktapeSharedZod382, __stacktapeSharedZod375, __stacktapeSharedZod374, __stacktapeSharedZod383, __stacktapeSharedZod372, __stacktapeSharedZod371, __stacktapeSharedZod23]).optional().describe("").optional()
const __stacktapeSharedZod385 = __stacktapeSharedZod376.optional()
const __stacktapeSharedZod386 = z.object({
  "AutoScalingCreationPolicy": z.object({
    "MinSuccessfulInstancesPercent": __stacktapeSharedZod384 }).strict()
  .optional().describe("").optional(),
  "ResourceSignal": z.object({
    "Count": __stacktapeSharedZod384,
    "Timeout": __stacktapeSharedZod385 }).strict()
  .optional().describe("").optional() }).strict()
.optional().describe("").optional()
const __stacktapeSharedZod387 = z.enum(["Delete","Retain","RetainExceptOnCreate","Snapshot"]).optional().describe("").optional()
const __stacktapeSharedZod388 = z.union([__stacktapeSharedZod4, __stacktapeSharedZod0]).optional().describe("").optional()
const __stacktapeSharedZod389 = z.union([__stacktapeSharedZod357, __stacktapeSharedZod358, __stacktapeSharedZod363, __stacktapeSharedZod360, __stacktapeSharedZod364, __stacktapeSharedZod365, __stacktapeSharedZod377, __stacktapeSharedZod378, __stacktapeSharedZod380, __stacktapeSharedZod381, __stacktapeSharedZod382, __stacktapeSharedZod375, __stacktapeSharedZod374, __stacktapeSharedZod383, __stacktapeSharedZod372, __stacktapeSharedZod371, __stacktapeSharedZod10]).optional().describe("").optional()
const __stacktapeSharedZod390 = z.object({
  "AutoScalingReplacingUpdate": z.object({
    "WillReplace": __stacktapeSharedZod389 }).strict()
  .optional().describe("").optional(),
  "AutoScalingRollingUpdate": z.object({
    "MaxBatchSize": __stacktapeSharedZod384,
    "MinInstancesInService": __stacktapeSharedZod384,
    "MinSuccessfulInstancesPercent": __stacktapeSharedZod384,
    "PauseTime": __stacktapeSharedZod385,
    "SuspendProcesses": z.union([__stacktapeSharedZod357, __stacktapeSharedZod358, __stacktapeSharedZod363, __stacktapeSharedZod360, __stacktapeSharedZod364, __stacktapeSharedZod365, __stacktapeSharedZod377, __stacktapeSharedZod378, __stacktapeSharedZod380, __stacktapeSharedZod381, __stacktapeSharedZod382, __stacktapeSharedZod375, __stacktapeSharedZod374, __stacktapeSharedZod383, __stacktapeSharedZod372, __stacktapeSharedZod371, z.array(__stacktapeSharedZod376)]).optional().describe("").optional(),
    "WaitOnResourceSignals": __stacktapeSharedZod389 }).strict()
  .optional().describe("").optional(),
  "AutoScalingScheduledAction": z.object({
    "IgnoreUnmodifiedGroupSizeProperties": __stacktapeSharedZod389 }).strict()
  .optional().describe("").optional(),
  "CodeDeployLambdaAliasUpdate": z.object({
    "AfterAllowTrafficHook": __stacktapeSharedZod376,
    "ApplicationName": __stacktapeSharedZod376,
    "BeforeAllowTrafficHook": __stacktapeSharedZod376,
    "DeploymentGroupName": __stacktapeSharedZod376 }).strict()
  .optional().describe("").optional(),
  "EnableVersionUpgrade": __stacktapeSharedZod389,
  "UseOnlineResharding": __stacktapeSharedZod389 }).strict()
.optional().describe("").optional()
const __stacktapeSharedZod391 = z.enum(["Delete","Retain","Snapshot"]).optional().describe("").optional()
export const stacktapeConfigSchema: z.ZodType<Record<string, unknown>> = z.object({
  "projectName": __stacktapeSharedZod1.describe("#### Project name\n\n---\n\nIdentifies the Stacktape project. Together with the selected stage, this determines the\nCloudFormation stack name: `{projectName}-{stage}`.\n\nMust contain only lowercase letters, numbers and dashes. The CLI's `--project` option overrides\nthis value for one command. The CLI reads it from the file without running the config, so it\nmust be a plain string: in TypeScript, declare it in the first argument of `defineConfig`.").optional(),
  "region": __stacktapeSharedZod2.optional().describe("#### Region\n\n---\n\nAWS region this project deploys to. With `projectName` and `region` in the config, most commands\nneed only `--stage`. The CLI's `--region` option overrides this value for one command. Without it,\nthe region comes from `AWS_DEFAULT_REGION`, the machine-wide default or the AWS profile.\n\nThe CLI reads it from the file without running the config, so it must be a plain string: in\nTypeScript, declare it in the first argument of `defineConfig`.").optional(),
  "providerConfig": z.object({
    "mongoDbAtlas": z.object({
      "publicKey": __stacktapeSharedZod1.describe("#### Your MongoDB Atlas public API key.\n\n---\n\nCreate API keys in the MongoDB Atlas console under Organization Settings > API Keys.").optional(),
      "privateKey": __stacktapeSharedZod1.describe("#### Your MongoDB Atlas private API key. Store as `$Secret()` for security.\n\n---\n\nCreate API keys in the MongoDB Atlas console under Organization Settings > API Keys.").optional(),
      "organizationId": __stacktapeSharedZod1.describe("#### Your MongoDB Atlas Organization ID.\n\n---\n\nFound in the MongoDB Atlas console under Organization Settings.").optional(),
      "accessibility": z.object({
        "accessibilityMode": __stacktapeSharedZod3.describe("#### Network access mode.\n\n---\n\n- **`internet`**: Accessible from anywhere (credentials still required).\n- **`vpc`**: Only from resources in your VPC + any `whitelistedIps`.\n- **`scoping-workloads-in-vpc`**: Like `vpc`, but also requires security-group access via `connectTo`.\n- **`whitelisted-ips-only`**: Only from IP addresses listed in `whitelistedIps`.").default("internet"),
        "whitelistedIps": __stacktapeSharedZod5.describe("#### IP addresses or CIDR ranges allowed to access the cluster (e.g., your office IP).\n\n---\n\nNo effect in `internet` mode. In `vpc`/`scoping-workloads-in-vpc`, adds access for IPs outside the VPC.\nIn `whitelisted-ips-only`, these are the only IPs that can connect.").optional() }).strict()
      .optional().describe("#### Network connectivity settings for all MongoDB Atlas clusters in this stack.\n\n---\n\nStacktape auto-creates a MongoDB Atlas Project for your clusters. These accessibility settings\napply at the project level — all clusters in the stack share the same network config.").optional() }).strict()
    .optional().describe("").optional(),
    "upstash": z.object({
      "accountEmail": __stacktapeSharedZod0.describe("#### Email address of your Upstash account."),
      "apiKey": __stacktapeSharedZod0.describe("#### API key for your Upstash account. Store as `$Secret()` for security.\n\n---\n\nCreate an API key in the Upstash console under Account > API Keys.") }).strict()
    .optional().describe("").optional() }).strict()
  .optional().describe("#### Credentials and settings for 3rd-party services (MongoDB Atlas, Upstash).\n\n---\n\nRequired only if you use `mongo-db-atlas-cluster` or `upstash-redis` resources in your stack.").optional(),
  "variables": __stacktapeSharedZod8.describe("#### Reusable values you can reference anywhere in the config with `$Var().variableName`.\n\n---\n\nUseful for avoiding repetition. For example, use `$Var().appPort` for both your web service's listening port and\nits health check port. Changing the value in one place keeps the two ports in sync.").optional(),
  "hooks": z.object({
    "beforeDeploy": z.array(z.object({
      "scriptName": __stacktapeSharedZod9,
      "skipOnCI": __stacktapeSharedZod12,
      "skipOnLocal": __stacktapeSharedZod13,
      "onFailure": __stacktapeSharedZod14 }).strict()
    ).optional().describe("#### Scripts to run before deploying. Common use: build frontend, lint code.").optional(),
    "afterDeploy": __stacktapeSharedZod15.describe("#### Scripts to run after deploying. Common use: run database migrations, seed data.").optional(),
    "beforeDelete": __stacktapeSharedZod15.describe("#### Scripts to run before deleting the stack. Common use: export data, clean up external resources.\n\n---\n\nOnly runs when `--config` and `--stage` are provided to the delete command.").optional(),
    "afterDelete": __stacktapeSharedZod15.describe("#### Scripts to run after deleting the stack.\n\n---\n\nOnly runs when `--config` and `--stage` are provided to the delete command.").optional(),
    "beforeBucketSync": __stacktapeSharedZod15.describe("#### `stacktape bucket sync` ignores this hook. Run `stacktape script run` before syncing instead.").optional(),
    "afterBucketSync": __stacktapeSharedZod15.describe("#### `stacktape bucket sync` ignores this hook. Run `stacktape script run` after syncing instead.").optional(),
    "beforeDev": __stacktapeSharedZod15.describe("#### Scripts to run before starting dev mode.").optional(),
    "afterDev": __stacktapeSharedZod15.describe("#### Scripts to run after dev mode exits.").optional() }).strict()
  .optional().describe("#### Run scripts automatically before/after deploy, delete, or dev commands.\n\n---\n\nEach hook references a script defined in the `scripts` section.\nCommon uses: seed a database after deploy, build frontend before deploy,\nclean up resources after delete.").optional(),
  "scripts": z.record(__stacktapeSharedZod0, z.union([z.object({
      "type": z.literal("local-script-with-bastion-tunneling"),
      "properties": z.object({
        "bastionResource": __stacktapeSharedZod1.describe("#### Bastion Resource Name\n\n---\n\nThe name of the bastion resource to use for tunneling to protected resources.").optional(),
        "executeScript": __stacktapeSharedZod16,
        "executeCommand": __stacktapeSharedZod17,
        "executeScripts": __stacktapeSharedZod18,
        "executeCommands": __stacktapeSharedZod19,
        "cwd": __stacktapeSharedZod20,
        "stdioMode": __stacktapeSharedZod21,
        "connectTo": __stacktapeSharedZod22,
        "environment": __stacktapeSharedZod25,
        "assumeRoleOfResource": __stacktapeSharedZod26 }).strict()
    }).strict()
    .describe("#### A local script with secure tunneling through a bastion host.\n\n---\n\nThis script type runs locally but tunnels connections to resources through a bastion server.\nIt provides a secure, encrypted connection to resources that are only accessible within the VPC,\nsuch as private databases or Redis clusters.\n\nThe environment variables injected by `connectTo` are automatically adjusted to use the tunneled endpoints."), z.object({
      "type": z.literal("bastion-script"),
      "properties": z.object({
        "bastionResource": __stacktapeSharedZod1.describe("#### Bastion Resource Name\n\n---\n\nThe name of the bastion resource on which the commands will be executed.").optional(),
        "executeCommand": __stacktapeSharedZod1.describe("#### Execute Command\n\n---\n\nA single terminal command to execute on the bastion host. Logs from the execution are streamed to your terminal.\n\nYou can use either `executeCommand` or `executeCommands`, but not both.").optional(),
        "executeCommands": __stacktapeSharedZod5.describe("#### Execute Commands\n\n---\n\nA list of terminal commands to execute sequentially as a script on the bastion host. Logs from the execution are streamed to your terminal.\n\nYou can use either `executeCommand` or `executeCommands`, but not both.").optional(),
        "cwd": __stacktapeSharedZod1.describe("#### Working Directory\n\n---\n\nThe directory on the bastion host where the command will be executed."),
        "connectTo": __stacktapeSharedZod22,
        "environment": __stacktapeSharedZod25,
        "assumeRoleOfResource": __stacktapeSharedZod26 }).strict()
    }).strict()
    .describe("#### A script that runs remotely on a bastion server.\n\n---\n\nBastion scripts are executed on a bastion server within your VPC, not on your local machine.\nLogs from the script's execution are streamed in real-time to your terminal.\n\nThis is useful for running commands that need direct access to VPC resources\nor for ensuring consistent execution environments across different machines."), z.object({
      "type": z.literal("local-script"),
      "properties": z.object({
        "executeScript": __stacktapeSharedZod16,
        "executeCommand": __stacktapeSharedZod17,
        "executeScripts": __stacktapeSharedZod18,
        "executeCommands": __stacktapeSharedZod19,
        "cwd": __stacktapeSharedZod20,
        "stdioMode": __stacktapeSharedZod21,
        "connectTo": __stacktapeSharedZod22,
        "environment": __stacktapeSharedZod25,
        "assumeRoleOfResource": __stacktapeSharedZod26 }).strict()
    }).strict()
    .describe("#### A script that runs on your local machine.\n\n---\n\nLocal scripts are executed on the same machine where the Stacktape command is run.\nThey are useful for tasks like building your application, running database migrations, or other automation.\n\nThe script must define one of the following: `executeCommand`, `executeScript`, `executeCommands`, or `executeScripts`.")])).optional().describe("#### Custom shell commands or code you can run manually or as lifecycle hooks.\n\n---\n\nUse `connectTo` in a script to auto-inject database URLs, API keys, etc. as environment variables.\nRun scripts with `stacktape script run myScript` or attach them to `hooks`.\n\n**Script types:**\n- **`local-script`**: Runs on your machine (or CI). Good for migrations, builds, seed scripts.\n- **`local-script-with-bastion-tunneling`**: Runs locally but tunnels connections to VPC-only\n  resources (e.g., private databases) through a bastion host.\n- **`bastion-script`**: Runs remotely on the bastion host inside your VPC.\n\nScripts can be shell commands or JS/TS/Python files.").optional(),
  "directives": z.array(z.object({
    "name": __stacktapeSharedZod0.describe("#### Directive Name\n\n---\n\nThe name of the custom directive."),
    "filePath": __stacktapeSharedZod0.describe("#### File Path\n\n---\n\nThe path to the file where the directive is defined, in the format `{file-path}:{handler}`.\n\nIf the `{handler}` is omitted:\n- For `.js` and `.ts` files, the `default` export is used.\n- For `.py` files, the `main` function is used.") }).strict()
  ).optional().describe("#### Register custom functions that dynamically compute config values at deploy time.\n\n---\n\nDefine a directive by pointing to a JS/TS/Python file, then use it anywhere in the config\nlike a built-in directive (`$MyDirective()`). Useful for fetching external data,\ncomputing dynamic values, or conditional logic.").optional(),
  "deploymentConfig": z.object({
    "securityScanning": z.object({
      "enabled": __stacktapeSharedZod11.describe("#### Turns security scanning on or off for this stack.\n\n---\n\nWhen enabled, every deployment evaluates the resolved configuration against Stacktape's security rules, records\nwhich packages the source tree and the rebuilt container images use (a CycloneDX inventory stored in the stack's\ndeployment bucket), and reports the findings and the inventory's location to the Security section of the\nStacktape Console, which grades the packages against known vulnerabilities. Findings describe risky settings,\nfor example a database reachable from the internet or a secret stored as a plain environment variable. When\ndisabled, nothing is evaluated, recorded or uploaded for this stack.").default(true),
      "stages": __stacktapeSharedZod5.describe("#### Limits security scanning to the listed stages.\n\n---\n\nWhen omitted or empty, every stage is scanned. Stage names are matched exactly.").optional() }).strict()
    .optional().describe("#### Security scanning of this stack's configuration on every deployment.\n\n---\n\nEnabled by default for every stage. The findings appear in the deploy output and in the Security section of\nthe Stacktape Console, where they can be reviewed, ignored or turned into organization-wide guardrails. Turn\nscanning off for a stack, or limit it to selected stages, when a stack must not report anything. An\norganization administrator can also choose per AWS account, in the Console's security settings, to skip the\ndependency checks or turn scanning off; that choice applies to every stack deployed into the account.").optional(),
    "errorTracking": z.object({
      "enabled": __stacktapeSharedZod11.describe("#### Records runtime errors from this stack's logs in the Stacktape Console.\n\n---\n\nWhen enabled, every deployment subscribes the stack's function and container log groups to Stacktape's error\ndetector. Matching error lines are grouped into issues (one per distinct error and resource) with their stack\ntraces and occurrence counts, shown on the Error tracking page and by `stacktape error list`.\n\nWhat leaves your AWS account per error: the error message and type, the stack frames, the matching log line and\nthe request id. Known shapes of sensitive data (secrets and tokens, values under sensitive key names such as\n`password` or `authorization`, email addresses, IP addresses, card numbers and user home paths) are masked before\nthe event is sent. Logs themselves stay in your account.\n\nWhen disabled, no log subscriptions are created for this stack and nothing is sent. The Console also has an\norganization-wide switch that turns error tracking off for every stack at once.").default(true),
      "stages": __stacktapeSharedZod5.describe("#### Stages that record errors. When omitted or empty, every stage does.\n\n---\n\nUse it to keep short-lived preview stages out of the Error tracking page while production and staging report.").optional() }).strict()
    .optional().describe("#### Error tracking: runtime errors read from this stack's logs and grouped in the Console.\n\n---\n\nOn by default for every stage when the deployment uses the Console. Turn it off here, or limit it to some stages.\nSee `ErrorTrackingConfig` for what is sent and how sensitive text is masked.").optional(),
    "terminationProtection": __stacktapeSharedZod11.describe("#### Prevents accidental stack deletion. Must be disabled before you can delete.\n\n---\n\nRecommended for production stacks. To delete a protected stack, first deploy with\n`terminationProtection: false`, then run the delete command.").default(false),
    "cloudformationRoleArn": __stacktapeSharedZod1.describe("#### IAM role for CloudFormation to assume during create/update/delete operations.\n\n---\n\nUse this when your deploy user has limited permissions and CloudFormation needs\na more privileged role to manage resources. The role is persisted across deployments\nand reused for delete/rollback even if removed from config later.\n\nThe deploy user itself still creates and deletes the stack's deployment bucket\n(`stp-deployment-bucket-*`) and ECR repository (`*-stp-multi-container-workload-repo`):\nit needs `s3:CreateBucket`, `s3:PutBucketPolicy`, `s3:PutBucketCORS`,\n`s3:PutAccelerateConfiguration`, `s3:PutBucketTagging`, `s3:DeleteBucket`,\n`ecr:CreateRepository`, `ecr:PutLifecyclePolicy`, `ecr:TagResource` and\n`ecr:DeleteRepository` on them, besides reading and writing their contents.").optional(),
    "triggerRollbackOnAlarms": __stacktapeSharedZod5.describe("#### Alarms that trigger automatic rollback if they fire during deployment.\n\n---\n\nSpecify alarm names (from `alarms` section) or ARNs. The alarm must already exist -\na newly created alarm only takes effect on the *next* deployment.\n\nUse with `monitoringTimeAfterDeploymentInMinutes` to keep watching after deploy completes.\nSetting rollback alarms turns on `autoRollback`.").optional(),
    "monitoringTimeAfterDeploymentInMinutes": __stacktapeSharedZod27.describe("#### How long (in minutes) to monitor rollback alarms after deployment completes.\n\n---\n\nIf an alarm fires during this window, the stack rolls back automatically.\nOnly useful when `triggerRollbackOnAlarms` is configured. A monitoring period turns on `autoRollback`.").default(0),
    "autoRollback": __stacktapeSharedZod11.describe("#### Roll a failed deployment back automatically instead of keeping what it created.\n\n---\n\nBy default, a failed deployment keeps every resource it created or updated, and the next\ndeployment continues from the failure. An update that replaces existing resources still rolls\nback, because CloudFormation can only replace resources in a deployment it may roll back. A failed first deployment keeps, for example, a database\nthat took minutes to create; a failed update keeps the resources that updated. Fix the error and\ndeploy again. To undo a failed update instead, run `stacktape stack recover`; to remove a failed\nfirst deployment, run `stacktape delete`.\n\nWith `autoRollback: true`, a failed update rolls back to the last successful deployment and a\nfailed first deployment deletes the stack. It is on by default when `triggerRollbackOnAlarms` or\n`monitoringTimeAfterDeploymentInMinutes` is set, and cannot be turned off then.\nThe `--auto-rollback` flag of `stacktape deploy` overrides it for one deployment.").default(false),
    "publishEventsToArn": __stacktapeSharedZod5.describe("#### SNS topic ARNs to receive CloudFormation stack events during deployment.\n\n---\n\nUseful for monitoring deployments in external systems (Slack, PagerDuty, etc.).").optional(),
    "previousVersionsToKeep": __stacktapeSharedZod27.describe("#### How many old deployment artifacts (Lambda bundles, container images) to keep.\n\n---\n\nOlder versions are cleaned up automatically. Lower values save storage costs,\nhigher values make it easier to roll back to previous versions.").default(10),
    "disableS3TransferAcceleration": __stacktapeSharedZod11.describe("#### Disable faster uploads via S3 Transfer Acceleration.\n\n---\n\nTransfer Acceleration routes uploads through the nearest AWS edge location\nfor faster deploys, especially from distant regions. Adds a small cost per GB.\nAutomatically disabled in regions where it's not available.").default(false) }).strict()
  .optional().describe("#### Advanced deployment settings: rollback behavior, termination protection, artifact retention.\n\n---\n\nMost projects don't need to change these. Useful for production stacks where you want\nextra safety (termination protection, rollback alarms) or cost control (artifact cleanup).").optional(),
  "stackConfig": z.object({
    "outputs": z.array(z.object({
      "name": __stacktapeSharedZod0.describe("#### Name of the output (used as the key in terminal and stack info file)."),
      "value": __stacktapeSharedZod0.describe("#### Value to output. Typically a directive like `$ResourceParam('myApi', 'url')`."),
      "description": __stacktapeSharedZod1.describe("#### Human-readable description shown alongside the output.").optional(),
      "export": __stacktapeSharedZod11.describe("#### Make this output available to other CloudFormation stacks.\n\n---\n\nExported outputs can be referenced from other stacks using `$CfStackOutput()`.").default(false) }).strict()
    ).optional().describe("#### Custom values to display and save after each deployment.\n\n---\n\nUse outputs to surface dynamic values like API URLs, database endpoints, or resource ARNs\nthat are only known after deployment. Outputs are:\n- Printed in the terminal after deploy\n- Saved to the stack info JSON file\n- Optionally exported for cross-stack references (via `export: true`)").optional(),
    "tags": __stacktapeSharedZod28.describe("#### Tags applied to every AWS resource in this stack.\n\n---\n\nUseful for cost tracking, access control, and organization. Stacktape automatically\nadds `projectName`, `stage`, and `stackName` tags — your custom tags are merged on top.\n\nMax 45 tags.").optional(),
    "disableStackInfoSaving": __stacktapeSharedZod11.describe("#### Stop saving stack info to a local file after each deployment.\n\n---\n\nBy default, Stacktape saves resource details and custom outputs to\n`.stacktape-stack-info/{stackName}.json` after every deploy.").default(false),
    "stackInfoDirectory": __stacktapeSharedZod1.describe("#### Directory for the stack info JSON file.\n\n---\n\nRelative to the project root."),
    "vpc": z.object({
      "reuseVpc": z.object({
        "projectName": __stacktapeSharedZod1.describe("#### Project name of the stack whose VPC you want to share.\n\n---\n\nMust be used together with `stage`. Cannot be combined with `vpcId`.").optional(),
        "stage": __stacktapeSharedZod1.describe("#### Stage of the stack whose VPC you want to share.\n\n---\n\nMust be used together with `projectName`. Cannot be combined with `vpcId`.").optional(),
        "vpcId": __stacktapeSharedZod1.describe("#### Direct VPC ID to reuse (e.g., `vpc-1234567890abcdef0`).\n\n---\n\nUse this to connect to a VPC not managed by Stacktape. Cannot be combined\nwith `projectName`/`stage`.\n\nThe VPC must use a private CIDR range (10.x, 172.16-31.x, or 192.168.x)\nand have at least 3 public subnets (subnets with a route to an Internet Gateway).").optional() }).strict()
      .optional().describe("#### Share a VPC with another Stacktape stack or use an existing VPC.\n\n---\n\nUseful when this stack needs to access VPC-protected resources (databases, Redis)\nfrom another stack. By default, a production stage gets a VPC of its own and a non-production stage joins the\nshared non-production network (see `shared`).\n\n> **Important:** Set this when first creating the stack. Adding it to an already\n> deployed stack can cause resources to be replaced and **data to be lost**.").optional(),
      "shared": __stacktapeSharedZod11.describe("#### Run this stage in the shared non-production network of its AWS account and region.\n\n---\n\nNon-production stages share one VPC (`stacktape-network`) and, when they need outbound internet, one small NAT\ninstance (`stacktape-network-nat`, ~$7.70/month for all of them). A new stage gets a VPC that takes no time to create,\nand teams stay under the AWS limit of 5 VPCs per region. Each stage keeps its own security groups: resources in\n`accessibilityMode: vpc` and internal load balancers admit only the stage's own workloads.\n\nBy default, a stage joins the shared network when it is non-production: `stackConfig.stageType`, then the type\nchosen in the Stacktape Console, then the stage name decides (`dev`, `staging`, `test`, `preview`, `pr-12`,\n`feature-x`, ...). Production stages and names that say neither (`main`, `acme`, `pre-prod`) get a VPC of their own. Set this\nto `true` or `false` to choose yourself. Every deploy prints where the stage runs and why.\n\nThe choice is fixed by the first deploy that creates networked resources: moving a deployed stage to or from\nthe shared network means deleting and redeploying it. Stages with `reuseVpc`, MongoDB Atlas clusters, Kafka\nclusters with function triggers, or `stackConfig.nat` set to `gateway` or `ha-ec2` always get a VPC of their own.").optional() }).strict()
    .optional().describe("#### VPC configuration: the shared non-production network, or an existing VPC to reuse.").optional(),
    "nat": z.union([z.object({
        "type": __stacktapeSharedZod29.describe("#### Which kind of NAT the stack runs.\n\n---\n\n- **ec2**: one small EC2 instance (`t4g.nano` by default) managed by Stacktape. About $7/month, no per-GB\n  charge. If the instance dies, AWS replaces it, which takes about three minutes without outbound internet.\n- **ha-ec2**: one such instance per availability zone (two by default) with automatic failover. About $7/month\n  per zone. When an instance fails, Stacktape routes its zone through another zone's instance within about a\n  minute and routes back once the replacement is healthy; outbound calls from that zone fail during that minute\n  and open connections are reset.\n- **gateway**: AWS-managed NAT Gateways, one per availability zone. About $32/month per zone plus $0.045 per GB\n  processed. No instances, scales to 100 Gbps; the choice for high sustained throughput and strict uptime.\n\nThe shorthand `nat: ha-ec2` is the same as `nat: { type: ha-ec2 }`."),
        "instanceSize": __stacktapeSharedZod1.describe("#### EC2 instance size of the NAT instances (`ec2` and `ha-ec2` only).\n\n---\n\nMust be an arm64 (Graviton) size, for example `t4g.nano`, `t4g.micro`, `t4g.small` or `c7gn.medium`.\n`t4g.nano` bursts to 5 Gbps and is enough for most applications; pick a larger size for sustained\nhigh throughput.").default("t4g.nano"),
        "availabilityZones": z.union([__stacktapeSharedZod30, __stacktapeSharedZod31]).optional().describe("#### How many availability zones get their own NAT (`ha-ec2` and `gateway` only).\n\n---\n\n- **2**: Balanced cost and availability.\n- **3**: Highest availability.\n\nEach NAT gets a static Elastic IP that persists across deployments —\nuseful for IP whitelisting with external services.").default(2) }).strict()
      , __stacktapeSharedZod29]).optional().describe("#### NAT: outbound internet for workloads in the private subnets.\n\n---\n\nWho uses it:\n- container workloads with `usePrivateSubnetsWithNAT: true` (they cannot run without it, so setting that flag\n  requires `nat`);\n- Lambda functions with `joinDefaultVpc: true`, which have no internet access at all until `nat` is set;\n- AgentCore runtimes that connect to VPC-only resources.\n\nPick `ec2` (one small instance, ~$7/month, no failover), `ha-ec2` (one instance per availability zone with\nautomatic failover, ~$7/month per zone) or `gateway` (AWS-managed NAT Gateways, ~$32/month per zone plus\n$0.045 per GB). Switching between kinds keeps the VPC and subnets, but the public IPs change.\n\nWith `vpc.reuseVpc`, the reused VPC's own NAT is used and this setting creates nothing; set it to any kind to\nplace this stack's VPC functions in the reused VPC's private subnets.").optional(),
    "tracing": __stacktapeSharedZod32.optional().describe("#### Stack-wide distributed tracing default.\n\n---\n\nApplies to every resource in the stack that supports tracing. Individual resources can override\nit with their own `tracing` property (`false` opts a resource out). Enabling tracing requires no\ncode changes for Lambda-based resources — Stacktape attaches the OpenTelemetry instrumentation\nautomatically.").optional(),
    "stageType": z.enum(["non-production","production"]).optional().describe("Explicitly classifies this stack's stage as production or not.\n\nThe classification drives everything that treats production differently: error-tracking\nincidents (every production error group enters the incident queue), the stricter\ndelete-production permission, deploy gates, AI remediation autonomy limits, and the severity\nof security findings (a database reachable from the internet is `HIGH` in production and `LOW`\nelsewhere; production-only findings such as missing deletion protection are listed by\n`stacktape validate` but not reported for other stages).\n\nWhen omitted, the type chosen when the stage was created in the Stacktape Console decides.\nWithout either, Stacktape infers it from the stage name: `prod`, `production`, `prd`, and `live`\n(case-insensitive, including segmented variants like `prod-eu` or `client-a-prod` and numbered\nones like `prod2`) count as production, while names carrying a rehearsal marker (`pre-prod`,\n`prod-test`, `staging-live`) do not. Set it explicitly when your naming does not follow those\nconventions.\n\nIn YAML, a type written here also decides `$IsProd()` and `$IfProd()`. In TypeScript, `isProd` goes by the stage\nname only, because the config function runs before this value is known.\n\n> This is a per-stage classification: with a TypeScript config, branch on the `stage` argument\n> to return different values for different stages.").optional(),
    "sleep": z.union([z.object({
        "awakeHours": z.object({
          "timezone": __stacktapeSharedZod0.describe("#### The time zone of `from` and `to`, as an IANA name such as `Europe/Prague` or `America/New_York`.\n\n---\n\nThe hours follow the clock people in that zone see, daylight saving time included. On the day the clocks go\nforward, a time that does not exist takes effect that much later (`02:30` becomes `03:30`). On the day they go\nback, a time that happens twice takes effect the first time."),
          "days": z.array(z.enum(["friday","monday","saturday","sunday","thursday","tuesday","wednesday"])).optional().describe("#### The days the stage is awake on. Monday to Friday when omitted.\n\n---\n\nA day is the day the awake hours start on. With `from: '22:00'` and `to: '06:00'`, `friday` means Friday 22:00\nto Saturday 06:00.").default(["monday","tuesday","wednesday","thursday","friday"]),
          "from": __stacktapeSharedZod0.describe("#### When the stage wakes up, as `HH:MM` on a 24-hour clock, for example `08:00`.\n\n---\n\nThe stage starts waking at this time. Containers take a minute or two; a stopped database takes several\nminutes. Set it early enough for the first person."),
          "to": __stacktapeSharedZod0.describe("#### When the stage goes to sleep, as `HH:MM` on a 24-hour clock, for example `19:00`.\n\n---\n\nA time earlier than `from` is on the next day. Use `24:00` for the end of the day: `from: '00:00'` with\n`to: '24:00'` keeps the stage awake for the whole of each listed day.") }).strict()
        .optional().describe("#### The hours the stage is awake. Outside them it sleeps.\n\n---\n\nStacktape checks every 5 minutes, so a change happens up to 5 minutes after the time you set. Without\n`awakeHours` nothing happens by itself: use `stacktape stage sleep` and `stacktape stage wake`.").optional(),
        "whenIdle": z.union([z.object({
            "afterMinutes": __stacktapeSharedZod27.describe("#### How long the stage must go unused before it sleeps, in minutes. At least 10.\n\n---\n\nA deploy and a wake start the count again. A short time saves more and makes the next visitor wait more often.").default(30) }).strict()
          , __stacktapeSharedZod10]).optional().describe("#### Puts the stage to sleep when nobody uses it, and wakes it when someone opens it or work arrives.\n\n---\n\nThe stage sleeps after `afterMinutes` (30 by default) without requests at its HTTP APIs, load balancers, function\nURLs and CDNs, without messages waiting in or taken from the queues its workers connect to, and without a deploy or a\nwake. When someone opens its address while\nit sleeps, they see a page that says the stage is waking up and how long that takes; it reloads by itself. Other\nrequests get `503 Service Unavailable` with `Retry-After`. Nothing a sleeping stage receives is passed on later:\na request that arrives while it sleeps is answered and dropped. A message that arrives in a worker's queue wakes the\nstage, and the worker picks it up once it runs.\n\nWith `awakeHours` as well, the stage stays awake inside the awake hours whatever the traffic. Outside them it\nsleeps once nobody uses it, and a visit or a queue message wakes it.\n\nFunctions keep running while the stage sleeps, so what they connect to (`connectTo`) keeps running too. The deploy\nsays which resources that is.\n\nEvery request counts as use, except the probes of the uptime checks in the config: an outside monitor or a\ndashboard that polls every 30 seconds keeps the stage awake. While the stage sleeps, known monitors and bots, `HEAD`\nrequests and requests to a load balancer's IP address are answered without waking it, and so are requests to the\nAWS address (`*.elb.amazonaws.com`) of a public load balancer without custom domains or certificates.\n\nContainers take about a minute to wake, a stage with a stopped database several minutes. Not for WebSockets: while\nthe stage sleeps, a WebSocket connection cannot open. Behind a load balancer a request body larger than 1 MB is\nrefused while the stage sleeps.\n\nChecking for traffic reads CloudWatch metrics every 5 minutes while the stage is awake: about $0.09 a month for\neach HTTP API, load balancer, function URL and CDN of the stage, and twice that for each queue.").optional(),
        "keepAwake": __stacktapeSharedZod5.describe("#### Resources that are never stopped, by name.\n\n---\n\nWhat a listed resource connects to (`connectTo`) keeps running as well, and so do the stage's NAT instances.\nUse it for a function or a worker that must run at night: list the function, and the database it connects to\nstays up.").optional() }).strict()
      , __stacktapeSharedZod33]).optional().describe("#### Stops this stage when nobody needs it, and starts it again.\n\n---\n\nFor stages that are not production: a staging or test stage usually runs all night and all weekend for nobody.\nWith `awakeHours`, Stacktape stops the stage's containers, databases, NAT instances and bastion outside those\nhours and starts them again in time. With `whenIdle`, it sleeps when nobody uses it and wakes when someone opens\nits address or work arrives in a worker's queue. Without either, the stage sleeps and wakes only when you say so:\n`stacktape stage sleep`, `stacktape stage wake`, or the buttons in the Stacktape Console.\n\n**What stops:**\n\n- Containers on Fargate with rolling updates (`web-service`, `private-service`, `worker-service`,\n  `multi-container-workload`): their tasks go to 0.\n- Databases: an Aurora Serverless v2 database with `minCapacity: 0` (the default) pauses by itself once nothing\n  is connected. Other Aurora clusters and RDS instances are stopped.\n- The stage's own NAT instances (`nat: ec2` or `ha-ec2`) and its bastion.\n\n**What keeps running and keeps billing:** load balancers, NAT gateways, Redis, OpenSearch, containers on EC2\nor with `deployment` (blue/green), a database with read replicas, the storage and backups of a stopped database,\nand everything billed by use. A sleeping stage costs less, not nothing. `stacktape stage status` lists what\nstill bills.\n\n**Functions keep working.** Functions, schedules and queue triggers are not stopped. A function that runs\nwhile the stage sleeps and needs a stopped database fails: list it in `keepAwake`.\n\n**Queues.** A queue that a sleeping worker reads must keep messages for at least an hour, or the worker must be in\n`keepAwake`: a message waits up to 5 minutes for the check and a few more while the stage wakes.\n\n**Deploys.** A deploy, rollback or delete wakes the stage first and says so. After a wake by a deploy or by\nhand, the stage stays awake for 2 hours, then follows `awakeHours` again.\n\nOnly a stage that is clearly not production sleeps: `stageType: non-production`, a stage created as\nnon-production in the Console, or a stage name such as `staging`, `dev`, `test` or `pr-123`. A name that says\nnothing (for example `main`) counts as production. A production stage ignores `sleep` and stays awake, so one\nconfig can deploy both staging and production.\n\n**Previews.** A preview deploy (`stacktape deploy --preview`, and every pull-request deploy of the Stacktape\nConsole) gets `whenIdle: true` unless the config sets `whenIdle` itself. `sleep: false` turns sleep off, also for\npreviews.").optional(),
    "spendProtection": z.object({
      "alarm": z.union([z.object({
          "timesNormal": __stacktapeSharedZod27.describe("How many times its normal a resource must spend before it alerts.\n\nThe normal is a busy five minutes of the last 7 days: the 99th percentile of its five-minute estimates, leaving\nout earlier alerts.").default(5),
          "minimumUsdPerHour": __stacktapeSharedZod27.describe("The spend in US dollars an hour below which nothing alerts, whatever its normal. Before a resource has 24 hours\nof history, it alerts only above this.").default(1) }).strict()
        , __stacktapeSharedZod10]).optional().describe("When to alert.\n\nA resource needs 24 hours of history before Stacktape knows its normal. Until then, it alerts only when the\nresource spends more than `minimumUsdPerHour`. After that, it alerts when the resource spends more than\n`timesNormal` times its normal and more than `minimumUsdPerHour`.\n\n`false` turns spend protection off for this stage.").default(true),
      "stop": z.enum(["ask","automatic","never"]).optional().describe("What to do about a cause that can be stopped without losing work.\n\n- `ask`: propose the stop and wait for a person to approve it.\n- `automatic`: stop it right away, but only by disabling the queue trigger of a function whose only way in is one\n  SQS queue of this stack (messages wait in the queue). Setting a function's concurrency to 0 always waits for a\n  person. Container services are only alerted on: the alert says how to lower the service's maximum number of\n  tasks in the config.\n- `never`: only alert.\n\nLeft out, it is `automatic` on a stage that is known not to be production (`stageType: non-production`, the type\nchosen in the Console, or a name such as `dev` or `staging`), and `ask` everywhere else. A launch or a scheduled\nbatch can look like a runaway, which is why production asks.\n\nNothing is stopped within 30 minutes after a deploy finishes, or before a resource has 24 hours of history. Every\nstop ends by itself after at most 24 hours, earlier for a queue whose messages would otherwise expire, and\n`stacktape spend undo` ends it at any time. A deploy or a rollback ends every stop and drops every proposal.").optional() }).strict()
    .optional().describe("Alerts when a resource of this stage spends far above its own normal, and can stop the cause when it can be\nstopped without losing work.\n\nEvery five minutes a small function in the stack estimates what each function, container service, Aurora\nServerless database, on-demand DynamoDB table, HTTP API, log group, NAT gateway and CDN spends an hour, from\nCloudWatch metrics and list prices. When one spends far above its normal for two five-minute windows in a row,\nyou get an alert, usually 10 to 20 minutes after it started. It goes to the Stacktape Console and to the channels\nof your organization-wide alarms.\n\nIt does not put a bound on your bill. It sees only the meters listed above, the estimate leaves some charges out,\nand an alert comes minutes after the spending started.\n\nThe monitoring itself costs money: about $0.09 a month for each metric it reads (three per function), plus about\n$0.45 a month for the stack. A stack with 20 functions costs about $6 a month. The deploy prints the estimate for\nyour stack.").optional() }).strict()
  .optional().describe("#### Stack-wide settings: custom outputs, tags, VPC configuration, and stack info saving.").optional(),
  "resources": z.record(__stacktapeSharedZod0, z.union([z.object({
      "type": __stacktapeSharedZod34,
      "properties": z.object({
        "interface": __stacktapeSharedZod35.describe("#### `internet` (public) or `internal` (VPC-only). Internal ALBs are not reachable from the internet."),
        "customDomains": __stacktapeSharedZod38,
        "listeners": z.array(z.object({
          "protocol": __stacktapeSharedZod39.describe("#### Listener protocol. `HTTPS` requires a TLS certificate (auto-created with `customDomains` or via `customCertificateArns`)."),
          "port": __stacktapeSharedZod23.describe("#### Port this listener accepts traffic on (e.g., 443 for HTTPS, 80 for HTTP)."),
          "customCertificateArns": __stacktapeSharedZod5.describe("#### ARNs of your own ACM certificates. Not needed if using `customDomains` (Stacktape creates certs automatically).").optional(),
          "whitelistIps": __stacktapeSharedZod40,
          "defaultAction": z.object({
            "type": z.literal("redirect").describe("#### The type of the default action."),
            "properties": z.object({
              "path": __stacktapeSharedZod1.describe("#### Redirect path (must start with `/`). Use `#{path}` to reuse the original path.").optional(),
              "query": __stacktapeSharedZod1.describe("#### Query string for the redirect (without leading `?`). Use `#{query}` to preserve the original.").optional(),
              "port": __stacktapeSharedZod27.describe("#### Redirect port (1-65535). Use `#{port}` to keep the original.").optional(),
              "host": __stacktapeSharedZod1.describe("#### Redirect hostname. Use `#{host}` to keep the original.").optional(),
              "protocol": __stacktapeSharedZod41.describe("#### Redirect protocol. Cannot redirect HTTPS to HTTP.").optional(),
              "statusCode": z.enum(["HTTP_301","HTTP_302"]).describe("#### `HTTP_301` (permanent) or `HTTP_302` (temporary) redirect.") }).strict()
            .describe("#### Configures where to redirect the request.\n\n---\n\nA redirect changes the URI, which has the format: `protocol://hostname:port/path?query`.\nUnmodified URI components will retain their original values.\n\nTo avoid redirect loops, ensure that you sufficiently modify the URI.\nYou can reuse URI components with the following keywords: `#{protocol}`, `#{host}`, `#{port}`, `#{path}` (the leading `/` is removed), and `#{query}`.\n\nFor example, you can change the path to `/new/#{path}`, the hostname to `example.#{host}`, or the query to `#{query}&value=xyz`.") }).strict()
          .optional().describe("#### Action for requests that don't match any integration. Currently supports `redirect` only.").optional() }).strict()
        ).optional().describe("#### Custom listeners (port + protocol). Defaults to HTTPS on 443 + HTTP on 80 (redirecting to HTTPS).").optional(),
        "cdn": z.object({
          "listenerPort": __stacktapeSharedZod27.describe("#### Listener port for CDN traffic. Only needed if using custom listeners.").optional(),
          "originDomainName": __stacktapeSharedZod42,
          "enabled": __stacktapeSharedZod43,
          "cachingOptions": __stacktapeSharedZod47,
          "forwardingOptions": __stacktapeSharedZod49,
          "routeRewrites": __stacktapeSharedZod68,
          "customDomains": __stacktapeSharedZod70,
          "edgeFunctions": __stacktapeSharedZod71,
          "cloudfrontPriceClass": __stacktapeSharedZod72,
          "defaultRoutePrefix": __stacktapeSharedZod73,
          "errorDocument": __stacktapeSharedZod75,
          "indexDocument": __stacktapeSharedZod76,
          "disableInvalidationAfterDeploy": __stacktapeSharedZod77,
          "useFirewall": __stacktapeSharedZod78 }).strict()
        .optional().describe("#### Put a CDN (CloudFront) in front of this load balancer for caching and lower latency worldwide.").optional(),
        "alarms": z.array(__stacktapeSharedZod91).optional().describe("#### Alarms for this load balancer (merged with global alarms from the Stacktape Console).").optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5.describe("#### Global alarm names to exclude from this load balancer.").optional(),
        "useFirewall": __stacktapeSharedZod1.describe("#### Name of a `web-app-firewall` resource to protect this load balancer from common web exploits.").optional() }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### HTTP/HTTPS load balancer with flat ~$18/month pricing. Required for WebSockets, firewalls, and gradual deployments.\n\n---\n\nRoutes requests to containers or Lambda functions based on path, host, headers, or query params.\nMore cost-effective than API Gateway above ~500k requests/day. AWS Free Tier eligible."), z.object({
      "type": __stacktapeSharedZod93,
      "properties": z.object({
        "authentication": z.union([z.object({
            "type": __stacktapeSharedZod94.describe("#### Authenticate AWS workloads with Signature Version 4.") }).strict()
          , z.object({
            "type": __stacktapeSharedZod95.describe("#### Authenticate application users with a Stacktape Cognito user auth pool."),
            "properties": z.object({
              "userAuthPoolName": __stacktapeSharedZod0.describe("#### Name of the `user-auth-pool` resource that authenticates GraphQL requests.") }).strict()
          }).strict()
          , z.object({
            "type": z.literal("api-key").describe("#### Authenticate with a deliberately expiring AppSync API key."),
            "properties": z.object({
              "expiresAt": __stacktapeSharedZod0.describe("#### Fixed RFC 3339 timestamp when the API key expires.\n\n---\n\nThe timestamp must include a timezone and be between 1 and 365 days in the future when you deploy. AppSync rounds\nexpiration down to the hour. Stacktape never silently extends the key on later deployments, so changing this value\nis an explicit security decision.\n\n**Example:** `2027-01-31T00:00:00Z`") }).strict()
          }).strict()
        ]).describe("#### Authentication required by every GraphQL request.\n\n---\n\nChoose IAM for service-to-service APIs, a Stacktape user auth pool for application users, or an expiring API key\nfor deliberately public and short-lived access. AppSync APIs have one authentication mode in this version."),
        "schemaFilePath": __stacktapeSharedZod1.describe("#### Path to the GraphQL schema.\n\n---\n\nThe path is relative to the Stacktape project directory. Stacktape checks the schema syntax and verifies every\nconfigured Lambda resolver field before deployment."),
        "logging": z.object({
          "disabled": __stacktapeSharedZod11.describe("#### Disable AppSync field logs.").default(false),
          "fieldLogLevel": z.enum(["all","error"]).optional().describe("#### Which resolver results AppSync writes to CloudWatch Logs.\n\n`error` is suitable for normal operation. `all` is useful temporarily while debugging and can generate much more\nlog data.").default("error"),
          "includeVerboseContent": __stacktapeSharedZod11.describe("#### Include request headers, variables, and full resolver context in logs.\n\nThis content can contain credentials or personal data. Enable it only when you understand that exposure.").default(false),
          "retentionDays": __stacktapeSharedZod101.describe("#### How many days to keep AppSync field logs.").default(30),
          "logForwarding": __stacktapeSharedZod107,
          "logClass": __stacktapeSharedZod108 }).strict()
        .optional().describe("#### Field-level AppSync logging.\n\n---\n\nErrors are logged by default without request headers, variables, or full resolver context. Enable verbose content\nonly while diagnosing a problem because it can contain sensitive application data.").optional(),
        "queryDepthLimit": __stacktapeSharedZod27.describe("#### Maximum nested selection depth accepted by a GraphQL operation.\n\nSet to `0` only if you intentionally want no depth limit.").default(10),
        "resolverCountLimit": __stacktapeSharedZod27.describe("#### Maximum number of resolvers a single GraphQL operation can execute.\n\nSet to `0` only if you intentionally want no resolver-count limit.").default(1000),
        "introspectionEnabled": __stacktapeSharedZod11.describe("#### Allow clients and GraphQL tooling to inspect the schema.\n\nDisable this only when your security policy requires it; disabling introspection does not replace authorization.").default(true),
        "xrayEnabled": __stacktapeSharedZod11.describe("#### Trace requests with AWS X-Ray.").default(false),
        "customDomain": __stacktapeSharedZod109.describe("#### Optional custom domain for the GraphQL API.\n\n---\n\nAppSync requires its ACM certificate in `us-east-1`, even when the API is deployed in another region. Stacktape\nselects the correct managed certificate automatically. If you provide `customCertificateArn`, it must also be\nfrom `us-east-1`.").optional() }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Managed GraphQL API powered by AWS AppSync.\n\n---\n\nDefine the GraphQL schema and attach Lambda functions to fields with `appsync-api` events. Stacktape creates the\nAppSync data sources, invocation roles, resolvers, logs, and dependencies for you."), z.object({
      "type": __stacktapeSharedZod61,
      "properties": z.object({
        "directoryUpload": z.object({
          "directoryPath": __stacktapeSharedZod0.describe("#### Path to the local directory to upload (relative to project root).\n\n---\n\nThe bucket will mirror this directory exactly — existing files not in the directory are deleted."),
          "fileOptions": __stacktapeSharedZod111.describe("#### Set HTTP headers or tags on files matching specific patterns.").optional(),
          "excludeFilesPatterns": __stacktapeSharedZod5.describe("#### Glob patterns for files to skip during upload (relative to `directoryPath`).").optional(),
          "headersPreset": __stacktapeSharedZod112.describe("#### Preset for HTTP caching headers, optimized for your frontend framework.\n\n---\n\n- **`single-page-app`**: HTML never cached, hashed assets cached forever. For React/Vue/Angular SPAs.\n- **`static-website`**: CDN-cached, never browser-cached. For generic static sites.\n- **`astro-static-website`** / **`sveltekit-static-website`** / **`nuxt-static-website`**: Framework-specific\n  caching (hashed build assets cached forever, HTML always fresh).\n\nOverride individual files with `fileOptions`.").optional(),
          "disableS3TransferAcceleration": __stacktapeSharedZod11.describe("#### Disable faster uploads via S3 Transfer Acceleration. Saves a small per-GB cost.").default(false) }).strict()
        .optional().describe("#### Sync a local directory to this bucket on every deploy.\n\n---\n\n> **Warning:** Replaces all existing bucket contents. Don't use for buckets\n> with user-uploaded or application-generated files.").optional(),
        "accessibility": z.object({
          "accessibilityMode": z.enum(["private","public-read","public-read-write"]).describe("#### Configures pre-defined accessibility modes for the bucket.\n\n---\n\nThis allows you to easily configure the most common access patterns.\n\nAvailable modes:\n- `public-read-write`: Everyone can read from and write to the bucket.\n- `public-read`: Everyone can read from the bucket. Only compute resources and entities with sufficient IAM permissions can write to it.\n- `private` (default): Only compute resources and entities with sufficient IAM permissions can read from or write to the bucket.\n\nFor functions, batch jobs, and container workloads, you can grant the required IAM permissions using the `allowsAccessTo` or `iamRoleStatements` properties in their respective configurations."),
          "accessPolicyStatements": z.array(z.object({
            "Principal": __stacktapeSharedZod6,
            "Sid": __stacktapeSharedZod113,
            "Effect": __stacktapeSharedZod114.default("Allow"),
            "Action": __stacktapeSharedZod115,
            "Condition": __stacktapeSharedZod117,
            "Resource": __stacktapeSharedZod118 }).strict()
          ).optional().describe("#### Advanced access configuration that leverages IAM policy statements.\n\n---\n\nThis gives you fine-grained access control over the bucket.").optional() }).strict()
        .optional().describe("#### Who can read/write to this bucket: `private` (default), `public-read`, or `public-read-write`.").optional(),
        "cors": z.object({
          "enabled": __stacktapeSharedZod10.describe("#### Enable CORS. When `true` with no rules, uses permissive defaults (`*` origins, all methods)."),
          "corsRules": z.array(z.object({
            "allowedOrigins": __stacktapeSharedZod5.describe("#### Allowed origins (e.g., `https://example.com`). Use `*` for any.").optional(),
            "allowedHeaders": __stacktapeSharedZod5.describe("#### Allowed request headers.").optional(),
            "allowedMethods": z.array(z.enum(["*","DELETE","GET","HEAD","PATCH","POST","PUT"])).optional().describe("#### S3 accepts `GET`, `POST`, `PUT`, `DELETE` and `HEAD`. It rejects `PATCH` and `*`.").optional(),
            "exposedResponseHeaders": __stacktapeSharedZod119,
            "maxAge": __stacktapeSharedZod120 }).strict()
          ).optional().describe("#### Custom CORS rules. First matching rule wins for each preflight request.").optional() }).strict()
        .optional().describe("#### CORS settings for browser-based access to the bucket.").optional(),
        "versioning": __stacktapeSharedZod11.describe("#### Keep previous versions of overwritten/deleted objects. Helps recover from mistakes.").optional(),
        "encryption": __stacktapeSharedZod121.optional(),
        "lifecycleRules": __stacktapeSharedZod125.describe("#### Auto-delete or move objects to cheaper storage classes over time.\n\n---\n\nUse to control storage costs: expire old files, archive infrequently accessed data,\nor clean up incomplete uploads.").optional(),
        "enableEventBusNotifications": __stacktapeSharedZod11.describe("#### Send events (object created, deleted, etc.) to EventBridge for event-driven workflows.").default(false),
        "cdn": z.object({
          "rewriteRoutesForSinglePageApp": __stacktapeSharedZod11.describe("#### Rewrites incoming requests to work for a single-page application.\n\n---\n\nThe routing works as follows:\n- If the path has an extension (e.g., `.css`, `.js`, `.png`), the request is not rewritten, and the appropriate file is returned.\n- If the path does not have an extension, the request is routed to `index.html`.\n\nThis allows single-page applications to handle routing on the client side.").optional(),
          "disableUrlNormalization": __stacktapeSharedZod11.describe("#### Disables URL normalization.\n\n---\n\nURL normalization is enabled by default and is useful for serving HTML files from the bucket with clean URLs.").default(false),
          "enabled": __stacktapeSharedZod43,
          "cachingOptions": __stacktapeSharedZod47,
          "forwardingOptions": __stacktapeSharedZod49,
          "routeRewrites": __stacktapeSharedZod68,
          "customDomains": __stacktapeSharedZod70,
          "edgeFunctions": __stacktapeSharedZod71,
          "cloudfrontPriceClass": __stacktapeSharedZod72,
          "defaultRoutePrefix": __stacktapeSharedZod73,
          "errorDocument": __stacktapeSharedZod75,
          "indexDocument": __stacktapeSharedZod76,
          "disableInvalidationAfterDeploy": __stacktapeSharedZod77,
          "useFirewall": __stacktapeSharedZod78 }).strict()
        .optional().describe("#### Put a CDN (CloudFront) in front of this bucket for faster downloads and lower bandwidth costs.").optional() }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### S3 storage bucket for files, images, backups, or any binary data.\n\n---\n\nPay only for what you store and transfer. Highly durable (99.999999999%)."), z.object({
      "type": __stacktapeSharedZod95,
      "properties": z.object({
        "allowOnlyAdminsToCreateAccount": __stacktapeSharedZod11.describe("#### Restrict account creation to administrators\n\n---\n\nIf enabled, new users can't sign up themselves. Accounts must be created through an admin flow (for example from an internal admin tool or script),\nwhich helps prevent unwanted self-registrations.\n\nInternally this controls `AdminCreateUserConfig.AllowAdminCreateUserOnly` on the Cognito user pool\n([AWS::Cognito::UserPool](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cognito-userpool)).").default(false),
        "unusedAccountValidityDays": __stacktapeSharedZod27.describe("#### Expire unused admin-created accounts\n\n---\n\nWhen an admin creates a user account, Cognito issues a temporary password. This setting controls how many days that temporary password\n(and the corresponding account) stays valid if the user never signs in.\n\nInternally this maps to `AdminCreateUserConfig.UnusedAccountValidityDays`.").default(31),
        "requireEmailVerification": __stacktapeSharedZod11.describe("#### (Reserved) Require verified emails\n\n---\n\nPresent for forward compatibility. Stacktape currently derives email / phone verification behavior from `userVerificationType`,\nnot from this flag directly.\n\nTo require email-based verification today, use `userVerificationType: 'email-link' | 'email-code'` instead.").optional(),
        "requirePhoneNumberVerification": __stacktapeSharedZod11.describe("#### (Reserved) Require verified phone numbers\n\n---\n\nPresent for forward compatibility. Stacktape currently derives email / phone verification behavior from `userVerificationType`,\nnot from this flag directly.\n\nTo require SMS-based verification today, use `userVerificationType: 'sms'`.").optional(),
        "enableHostedUi": __stacktapeSharedZod11.describe("#### Stacktape creates a Cognito Hosted UI domain for every pool, regardless of this setting.").optional(),
        "hostedUiDomainPrefix": __stacktapeSharedZod1.describe("#### Hosted UI domain prefix\n\n---\n\nSets the first part of your Hosted UI URL: `https://<prefix>.auth.<region>.amazoncognito.com`.\nPick something that matches your project or company name.\n\nCognito accepts 1 to 63 lowercase letters, digits and hyphens, starting and ending with a letter or digit,\nand rejects a prefix that contains `aws`, `amazon` or `cognito`. Without this property, the prefix is\n`<stack name>-<pool name>`. When Cognito would reject that, Stacktape removes the rejected parts and adds a short hash.").optional(),
        "hostedUiCSS": __stacktapeSharedZod1.describe("#### Custom CSS for the Hosted UI\n\n---\n\nLets you override the default Cognito Hosted UI styling with your own CSS (colors, fonts, layouts, etc.),\nso the login experience matches the rest of your application.\n\nBehind the scenes this is applied using the `AWS::Cognito::UserPoolUICustomizationAttachment` resource.").optional(),
        "hooks": z.object({
          "customMessage": __stacktapeSharedZod1.describe("#### Custom message hook\n\nTriggered whenever Cognito is about to send an email or SMS (sign‑up, verification, password reset, etc.).\nLets you fully customize message contents or dynamically choose language/branding.\n\nValue must be the ARN of a Lambda function configured to handle the \"Custom Message\" trigger.").optional(),
          "postAuthentication": __stacktapeSharedZod1.describe("#### Post-authentication hook\n\nRuns after a user has successfully authenticated. You can use this to record analytics, update last‑login timestamps,\nor block access based on additional checks.").optional(),
          "postConfirmation": __stacktapeSharedZod1.describe("#### Post-confirmation hook\n\nRuns right after a user confirms their account (for example via email link or admin confirmation).\nThis is often used to create user records in your own database or to provision resources.").optional(),
          "preAuthentication": __stacktapeSharedZod1.describe("#### Pre-authentication hook\n\nInvoked just before Cognito validates a user's credentials. You can use this to block sign‑in attempts\nbased on IP, device, or user state (for example, soft‑deleting an account).").optional(),
          "preSignUp": __stacktapeSharedZod1.describe("#### Pre-sign-up hook\n\nCalled before a new user is created. Useful for validating input, auto‑confirming trusted users,\nor blocking sign‑ups that don't meet your business rules.").optional(),
          "preTokenGeneration": __stacktapeSharedZod1.describe("#### Pre-token-generation hook\n\nRuns right before Cognito issues tokens. Lets you customize token claims (for example, adding roles or flags)\nbased on external systems or additional logic.").optional(),
          "userMigration": __stacktapeSharedZod1.describe("#### User migration hook\n\nLets you migrate users on‑the‑fly from another user store. When someone tries to sign in but doesn't exist in Cognito,\nthis trigger can look them up elsewhere, import them, and let the sign‑in continue.").optional(),
          "createAuthChallenge": __stacktapeSharedZod1.describe("#### Create auth challenge hook\n\nPart of Cognito's custom auth flow. This trigger is used to generate a challenge (for example sending a custom OTP)\nafter `DefineAuthChallenge` decides a challenge is needed.").optional(),
          "defineAuthChallenge": __stacktapeSharedZod1.describe("#### Define auth challenge hook\n\nAlso part of the custom auth flow. It decides whether a user needs another challenge, has passed, or has failed,\nbased on previous challenges and responses.").optional(),
          "verifyAuthChallengeResponse": __stacktapeSharedZod1.describe("#### Verify auth challenge response hook\n\nValidates the user's response to a custom challenge (for example, checking an OTP the user provides).").optional() }).strict()
        .optional().describe("#### Lambda triggers for the user pool\n\n---\n\nConnects AWS Lambda functions to Cognito \"hooks\" (triggers) such as pre-sign-up, post-confirmation, or token generation.\nYou can use these to enforce additional validation, enrich user profiles, migrate users from another system, and more.\n\nInternally this maps to the Cognito user pool `LambdaConfig`.").optional(),
        "emailConfiguration": z.object({
          "sesAddressArn": __stacktapeSharedZod1.describe("#### SES identity to send emails from\n\n---\n\nARN of an SES verified identity (email address or domain) that Cognito should use when sending emails.\nRequired when you want full control over sending (for example for MFA via `EMAIL_OTP`), because Cognito\nmust switch into `DEVELOPER` email sending mode.").optional(),
          "from": __stacktapeSharedZod1.describe("#### From address\n\n---\n\nThe email address that appears in the \"From\" field of messages sent by Cognito (if you're using SES).\nThis address must be verified in SES if you're sending through your own identity.").optional(),
          "replyToEmailAddress": __stacktapeSharedZod1.describe("#### Reply-to address\n\n---\n\nOptional address where replies to Cognito emails should be delivered.\nIf not set, replies go to the `from` address (or the default Cognito sender).").optional() }).strict()
        .optional().describe("#### Email delivery settings\n\n---\n\nControls how Cognito sends emails (verification messages, password reset codes, admin invitations, etc.).\nYou can either use Cognito's built-in email service or plug in your own SES identity for full control over the sender.\n\nThis config is used to build the Cognito `EmailConfiguration` block\n([AWS docs](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cognito-userpool)).").optional(),
        "inviteMessageConfig": z.object({
          "emailMessage": __stacktapeSharedZod1.describe("#### Invitation email body\n\n---\n\nThe text of the email sent when an administrator creates a new user.\nYou can reference placeholders like `{username}` and `{####}` (temporary password or code) in the message.").optional(),
          "emailSubject": __stacktapeSharedZod1.describe("#### Invitation email subject").optional(),
          "smsMessage": __stacktapeSharedZod1.describe("#### Invitation SMS body\n\n---\n\nThe content of the SMS message sent when new users are created with a phone number.\nAs with email, you can include placeholders such as `{username}` and `{####}`.").optional() }).strict()
        .optional().describe("#### Invite message overrides\n\n---\n\nCustomizes the contents of the \"invitation\" message that users receive when an administrator creates their account\n(for example, when sending a temporary password and sign-in instructions).\n\nIf you want to send custom emails through SES, you must also configure `emailConfiguration.sesAddressArn`.").optional(),
        "userVerificationType": z.enum(["email-code","email-link","none","sms"]).optional().describe("#### Verification strategy\n\n---\n\nChooses how new users prove that they own their contact information:\n\n- `email-link`: Cognito emails a clickable link.\n- `email-code`: Cognito emails a short numeric code.\n- `sms`: Cognito sends a code via SMS to the user's phone number.\n- `none`: Users aren't required to verify email or phone during sign-up.\n\nStacktape uses this value to configure `AutoVerifiedAttributes` and `VerificationMessageTemplate`\non the underlying Cognito user pool.").optional(),
        "userVerificationMessageConfig": z.object({
          "emailMessageUsingCode": __stacktapeSharedZod1.describe("#### Email body when verifying with a code\n\nUsed when `userVerificationType` is `email-code`. The message typically contains a `{####}` placeholder\nthat Cognito replaces with a one‑time verification code.").optional(),
          "emailMessageUsingLink": __stacktapeSharedZod1.describe("#### Email body when verifying with a link\n\nUsed when `userVerificationType` is `email-link`. Cognito replaces special markers like `{##verify your email##}`\nwith a clickable URL.").optional(),
          "emailSubjectUsingCode": __stacktapeSharedZod1.describe("#### Email subject when verifying with a code").optional(),
          "emailSubjectUsingLink": __stacktapeSharedZod1.describe("#### Email subject when verifying with a link").optional(),
          "smsMessage": __stacktapeSharedZod1.describe("#### SMS verification message\n\n---\n\nText of the SMS Cognito sends when verifying a phone number (for example containing `{####}`).").optional() }).strict()
        .optional().describe("#### Verification message text\n\n---\n\nCustomize the email and SMS messages Cognito sends for verification. Stacktape requires\n`emailConfiguration.sesAddressArn` even if you customize only the SMS message.\nFor example, you can change subjects, body text, or the message that contains the `{####}` verification code.").optional(),
        "mfaConfiguration": z.object({
          "status": z.enum(["OFF","ON","OPTIONAL"]).optional().describe("#### MFA requirement\n\n- `OFF`: MFA is completely disabled.\n- `ON`: All users must complete MFA during sign‑in.\n- `OPTIONAL`: Users can opt in to MFA; it's recommended but not strictly required.\n\nThis value configures the Cognito `MfaConfiguration` property.").optional(),
          "enabledTypes": z.array(z.enum(["EMAIL_OTP","SMS","SOFTWARE_TOKEN"])).optional().describe("#### Enabled MFA factor types\n\n---\n\nChooses which MFA methods users can use:\n\n- `SMS`: One‑time codes are sent via text message. Requires an SNS role so Cognito can send SMS.\n- `SOFTWARE_TOKEN`: Time‑based one‑time codes from an authenticator app.\n- `EMAIL_OTP`: Codes are sent by email. AWS requires that you configure a developer email sending identity\n  (which Stacktape does when you provide `emailConfiguration.sesAddressArn`).\n\nThese values are mapped to Cognito's `EnabledMfas` setting (`SMS_MFA`, `SOFTWARE_TOKEN_MFA`, `EMAIL_OTP`),\nwhose behavior is described in\n[EnabledMfas in the AWS::Cognito::UserPool docs](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cognito-userpool).").optional() }).strict()
        .optional().describe("#### Multi-factor authentication\n\n---\n\nControls whether you use Multi‑Factor Authentication (MFA) and which second factors are allowed.\nMFA makes it much harder for attackers to access accounts even if they know a user's password.\n\nUnder the hood this config drives both the `MfaConfiguration` and `EnabledMfas` properties in Cognito\n(see \"MFA configuration\" in the\n[AWS::Cognito::UserPool docs](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cognito-userpool)).").optional(),
        "passwordPolicy": z.object({
          "minimumLength": __stacktapeSharedZod27.describe("#### Minimum password length\n\nThe fewest characters a password can have. Longer passwords are generally more secure.").optional(),
          "requireLowercase": __stacktapeSharedZod11.describe("#### Require at least one lowercase letter").optional(),
          "requireNumbers": __stacktapeSharedZod11.describe("#### Require at least one number").optional(),
          "requireSymbols": __stacktapeSharedZod11.describe("#### Require at least one symbol\n\nSymbols are non‑alphanumeric characters such as `!`, `@`, or `#`.").optional(),
          "requireUppercase": __stacktapeSharedZod11.describe("#### Require at least one uppercase letter").optional(),
          "temporaryPasswordValidityDays": __stacktapeSharedZod27.describe("#### Temporary password validity (days)\n\nHow long a temporary password issued to a new user is valid before it must be changed on first sign‑in.").optional() }).strict()
        .optional().describe("#### Password strength rules\n\n---\n\nDefines how strong user passwords must be – minimum length and whether they must include lowercase, uppercase,\nnumbers, and/or symbols – plus how long temporary passwords issued to new users remain valid.\n\nThis is applied to the Cognito `Policies.PasswordPolicy` block.").optional(),
        "schema": z.array(z.object({
          "name": __stacktapeSharedZod1.describe("#### Attribute name\n\nThe logical name of the attribute as it appears on the user (for example `given_name`, `plan`, or `tenantId`).").optional(),
          "attributeDataType": __stacktapeSharedZod1.describe("#### Attribute data type\n\nThe value type stored for this attribute (`String`, `Number`, etc.).\nThis is passed to Cognito's `AttributeDataType`.").optional(),
          "developerOnlyAttribute": __stacktapeSharedZod11.describe("#### Developer-only attribute\n\nIf true, the attribute is only readable/writable by privileged backend code and not exposed to end users directly.").optional(),
          "mutable": __stacktapeSharedZod11.describe("#### Mutable after sign-up\n\nControls whether the attribute can be changed after it has been initially set.").optional(),
          "required": __stacktapeSharedZod11.describe("#### Required at sign-up\n\nIf true, users must supply this attribute when creating an account.").optional(),
          "numberMaxValue": __stacktapeSharedZod27.describe("#### Maximum numeric value").optional(),
          "numberMinValue": __stacktapeSharedZod27.describe("#### Minimum numeric value").optional(),
          "stringMaxLength": __stacktapeSharedZod27.describe("#### Maximum string length").optional(),
          "stringMinLength": __stacktapeSharedZod27.describe("#### Minimum string length").optional() }).strict()
        ).optional().describe("#### Custom attributes schema\n\n---\n\nLets you define additional attributes (like `role`, `plan`, `companyId`, etc.) that are stored on each user,\nincluding their data type and validation constraints.\n\nThese translate into the Cognito user pool `Schema` entries\n([schema docs](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cognito-userpool)).").optional(),
        "allowPhoneNumberAsUserName": __stacktapeSharedZod11.describe("#### Allow phone numbers as usernames\n\n---\n\nIf enabled (the default), users can sign in using their phone number in addition to any traditional username.\nTurning this off means phone numbers can still be stored, but can't be used to log in.\n\nThis is implemented via Cognito's `UsernameAttributes` configuration.").default(true),
        "allowEmailAsUserName": __stacktapeSharedZod11.describe("#### Allow email addresses as usernames\n\n---\n\nIf enabled (the default), users can sign in using their email address instead of a dedicated username.\nTurning this off means emails can still be stored, but can't be used to log in directly.\n\nThis is also controlled through Cognito `UsernameAttributes`.").default(true),
        "accessTokenValiditySeconds": __stacktapeSharedZod27.describe("#### Access token lifetime\n\n---\n\nControls how long an access token issued by Cognito stays valid after login. Shorter lifetimes reduce the window\nin which a stolen token can be abused, at the cost of more frequent refreshes.\n\nSet it in seconds, from 300 (5 minutes) to 86400 (1 day). Before v4, Cognito read this value in hours, so a\nvalue from 1 to 24 still means that many hours and the CLI warns you to write it in seconds.").default(3600),
        "idTokenValiditySeconds": __stacktapeSharedZod27.describe("#### ID token lifetime\n\n---\n\nControls how long an ID token (which contains user profile and claims) is accepted before clients must obtain a new one.\n\nSet it in seconds, from 300 (5 minutes) to 86400 (1 day). Before v4, Cognito read this value in hours, so a\nvalue from 1 to 24 still means that many hours and the CLI warns you to write it in seconds.").default(3600),
        "refreshTokenValidityDays": __stacktapeSharedZod27.describe("#### Refresh token lifetime\n\n---\n\nSets for how many days a refresh token can be used to obtain new access / ID tokens without requiring the user to sign in again.\nLonger lifetimes mean fewer re-authentications, but keep sessions alive for longer.\n\nSet it in days, from 1 to 3650 (10 years).").default(30),
        "allowedOAuthFlows": z.array(z.enum(["client_credentials","code","implicit"])).optional().describe("#### OAuth flows\n\n---\n\nSpecifies which OAuth 2.0 flows the user pool client is allowed to use:\n\n- `code`: Authorization Code flow (recommended for web apps and backends).\n- `implicit`: Implicit flow (legacy browser-only flow).\n- `client_credentials`: Server‑to‑server (no end user) machine credentials.\n\nThese values populate `AllowedOAuthFlows` on the Cognito user pool client\n([AWS::Cognito::UserPoolClient](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cognito-userpoolclient)).").optional(),
        "allowedOAuthScopes": __stacktapeSharedZod5.describe("#### OAuth scopes\n\n---\n\nLists which scopes clients can request when using OAuth (for example `email`, `openid`, `profile`).\nScopes control which user information and permissions your app receives in tokens.\n\nThese values are passed to the user pool client as `AllowedOAuthScopes`.").optional(),
        "callbackURLs": __stacktapeSharedZod5.describe("#### OAuth callback URLs\n\n---\n\nThe allowed URLs where Cognito is permitted to redirect users after successful authentication.\nThese must exactly match the URLs registered with your frontend / backend, otherwise the redirect will fail.\n\nMapped into `CallbackURLs` and `DefaultRedirectURI` on the user pool client.").optional(),
        "logoutURLs": __stacktapeSharedZod5.describe("#### OAuth logout URLs\n\n---\n\nThe URLs Cognito can redirect users to after they log out of the Hosted UI or end their session.\nMust also be explicitly configured so that sign-out redirects don't fail.\n\nThese populate the `LogoutURLs` list on the user pool client.").optional(),
        "identityProviders": z.array(z.object({
          "type": z.enum(["Facebook","Google","LoginWithAmazon","OIDC","SAML","SignInWithApple"]).describe("#### Provider type\n\n---\n\nStacktape supports `Facebook`, `Google`, `LoginWithAmazon` and `OIDC`.\nThe schema accepts `SAML` and `SignInWithApple`, but synthesis fails for both."),
          "clientId": __stacktapeSharedZod0.describe("#### OAuth / OIDC client ID\n\n---\n\nThe client ID (sometimes called app ID) that you obtained from the external provider's console.\nCognito presents this ID when redirecting users to the provider."),
          "clientSecret": __stacktapeSharedZod0.describe("#### OAuth / OIDC client secret\n\n---\n\nThe client secret associated with the `clientId`, used by Cognito when exchanging authorization codes for tokens.\nThis value should be kept confidential and only configured from secure sources."),
          "attributeMapping": __stacktapeSharedZod85.describe("#### Attribute mapping\n\n---\n\nMaps attributes from the external provider (for example `email`, `given_name`) to Cognito user pool attributes.\nKeys are Cognito attribute names, values are attribute names from the identity provider.\n\nIf not provided, Stacktape defaults to mapping `email -> email`.").optional(),
          "authorizeScopes": __stacktapeSharedZod5.describe("#### Requested scopes\n\n---\n\nAdditional OAuth scopes to request from the identity provider (for example `openid`, `email`, `profile`).\nThese control which pieces of user information and permissions your app receives in the provider's tokens.\n\nIf omitted, Stacktape uses a reasonable default per provider (see\n[AWS::Cognito::UserPoolIdentityProvider](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cognito-userpoolidentityprovider)).").optional(),
          "providerDetails": __stacktapeSharedZod8.describe("#### Advanced provider options\n\n---\n\nLow‑level configuration passed directly into Cognito's `ProviderDetails` map.\nYou can use this to override endpoints or supply provider‑specific keys as documented by AWS,\nfor example `authorize_url`, `token_url`, `attributes_request_method`, `oidc_issuer`, and others.\n\nIn most cases you don't need to set this – Stacktape configures sensible defaults for common providers.").optional() }).strict()
        ).optional().describe("#### External identity providers\n\n---\n\nUse Google, Facebook, Login with Amazon or OIDC. Synthesis fails for `SAML` and `SignInWithApple`.\nEach entry configures one external provider (client ID/secret, attribute mapping, requested scopes, and advanced provider‑specific options).\n\nUnder the hood Stacktape creates separate `AWS::Cognito::UserPoolIdentityProvider` resources and registers them\nin the user pool client's `SupportedIdentityProviders`.").optional(),
        "useFirewall": __stacktapeSharedZod1.describe("#### Associate a WAF\n\n---\n\nLinks the user pool to a `web-app-firewall` resource, so requests to the Hosted UI and token endpoints are inspected\nby AWS WAF rules you configure in Stacktape.\n\nStacktape does this by creating a `WebACLAssociation` between the user pool and the referenced firewall.").optional(),
        "customDomain": z.object({
          "domainName": __stacktapeSharedZod0.describe("#### Domain Name\n\n---\n\nFully qualified domain name for the Cognito Hosted UI (e.g., `auth.example.com`)."),
          "customCertificateArn": __stacktapeSharedZod1.describe("#### Custom Certificate ARN\n\n---\n\nARN of an ACM certificate in **us-east-1** to use for this domain.\nBy default, Stacktape uses the certificate associated with your domain in us-east-1.\n\nThe certificate must be in us-east-1 because Cognito uses CloudFront for custom domains.").optional(),
          "disableDnsRecordCreation": __stacktapeSharedZod11.describe("#### Disable DNS Record Creation\n\n---\n\nIf `true`, Stacktape will not create a DNS record for this domain.").default(false) }).strict()
        .optional().describe("#### Custom Domain\n\n---\n\nConfigures a custom domain for the Cognito Hosted UI (e.g., `auth.example.com`).\n\nWhen configured, Cognito creates a CloudFront distribution to serve your custom domain.\nStacktape automatically:\n- Configures the user pool domain with your custom domain and an ACM certificate from us-east-1\n- Creates a DNS record pointing to the CloudFront distribution\n\nThe domain must be registered and verified in your Stacktape account with a valid ACM certificate in us-east-1.").optional(),
        "generateClientSecret": __stacktapeSharedZod11.describe("#### Generate a client secret\n\n---\n\nAsks Cognito to generate a secret for the user pool client. Use this when you have trusted backends (like APIs or server‑side apps)\nthat can safely store a client secret and use confidential OAuth flows.\n\nThis flag controls the `GenerateSecret` property on the user pool client.").default(false),
        "allowOnlyExternalIdentityProviders": __stacktapeSharedZod11.describe("#### Show only external identity providers on the Cognito Hosted UI.\n\n---\n\nThis removes `COGNITO` from the app client's `SupportedIdentityProviders`.\nLocal users can still sign in through the Cognito API using the enabled authentication flows.").default(false),
        "allowedAuthFlows": z.array(z.enum(["ALLOW_ADMIN_USER_PASSWORD_AUTH","ALLOW_CUSTOM_AUTH","ALLOW_REFRESH_TOKEN_AUTH","ALLOW_USER_AUTH","ALLOW_USER_PASSWORD_AUTH","ALLOW_USER_SRP_AUTH"])).optional().describe("#### The sign-in flows the app client accepts\n\n---\n\nBy default the client accepts every flow: SRP, username and password, admin username and password, custom\nauthentication and refresh tokens. List only the ones your app uses so the others are refused, for example\n`['ALLOW_USER_SRP_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH']` for an app that never sends plain passwords.").optional(),
        "readAttributes": __stacktapeSharedZod5.describe("#### The user attributes the app client may read\n\n---\n\nBy default the client can read every attribute. Listing attributes limits what tokens and `GetUser` return through\nthis client.").optional(),
        "writeAttributes": __stacktapeSharedZod5.describe("#### The user attributes the app client may change\n\n---\n\nBy default users can update every writable attribute through the client. Listing attributes limits what\n`UpdateUserAttributes` and sign-up may set, so users cannot change, for example, their own `custom:role`.").optional() }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### A resource for managing user authentication and authorization.\n\n---\n\nA user pool is a fully managed identity provider that handles user sign-up, sign-in, and access control.\nIt provides a secure and scalable way to manage user identities for your applications."), z.object({
      "type": __stacktapeSharedZod53,
      "properties": z.object({
        "payloadFormat": __stacktapeSharedZod126.describe("#### Lambda event payload format. `2.0` is simpler and recommended for new projects.\n\n---\n\nOnly used if not overridden at the integration level.").optional(),
        "cors": z.object({
          "enabled": __stacktapeSharedZod127,
          "allowedOrigins": __stacktapeSharedZod128.default(["*"]),
          "allowedHeaders": __stacktapeSharedZod129,
          "allowedMethods": __stacktapeSharedZod132,
          "allowCredentials": __stacktapeSharedZod133,
          "exposedResponseHeaders": __stacktapeSharedZod119,
          "maxAge": __stacktapeSharedZod120 }).strict()
        .optional().describe("#### CORS settings. Overrides any CORS headers from your application code.").optional(),
        "logging": z.object({
          "disabled": __stacktapeSharedZod11.describe("#### Disable access logging.").default(false),
          "format": z.enum(["CLF","CSV","JSON","XML"]).optional().describe("#### Log format. Logs include: requestId, IP, method, status, protocol, responseLength."),
          "retentionDays": __stacktapeSharedZod135,
          "logForwarding": __stacktapeSharedZod107,
          "logClass": __stacktapeSharedZod108 }).strict()
        .optional().describe("#### Access logging (request ID, IP, method, status, etc.). Viewable with `stacktape logs`.").optional(),
        "customDomains": __stacktapeSharedZod136,
        "cdn": __stacktapeSharedZod137.describe("#### Put a CDN (CloudFront) in front of this API for caching and lower latency worldwide.").optional(),
        "alarms": z.array(__stacktapeSharedZod138).optional().describe("#### Alarms for this API Gateway (merged with global alarms from the Stacktape Console).").optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5.describe("#### Global alarm names to exclude from this API Gateway.").optional() }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Serverless HTTP API with pay-per-request pricing (~$1/million requests).\n\n---\n\nRoutes HTTP requests to Lambda functions, containers, or other backends.\nNo servers to manage. Includes built-in throttling, CORS, and TLS."), z.object({
      "type": __stacktapeSharedZod55,
      "properties": z.object({
        "packaging": __stacktapeSharedZod157.describe("#### How your code is built and packaged for deployment.\n\n---\n\n- **`js-bundle`** (recommended for JavaScript and TypeScript): Point to your source file and Stacktape builds,\n  bundles, and uploads it automatically.\n- **`buildpack`**: Point to a Python, Java, Go, Ruby, .NET or Rust source file and Stacktape builds it in Docker.\n- **`custom-artifact`**: Provide a pre-built zip file. Stacktape handles the upload."),
        "events": z.array(z.union([__stacktapeSharedZod167, __stacktapeSharedZod173, __stacktapeSharedZod174, __stacktapeSharedZod175, __stacktapeSharedZod184, __stacktapeSharedZod185, __stacktapeSharedZod186, __stacktapeSharedZod190, __stacktapeSharedZod191, __stacktapeSharedZod192, __stacktapeSharedZod199, z.object({
            "type": __stacktapeSharedZod93,
            "properties": z.object({
              "appsyncApiName": __stacktapeSharedZod0.describe("#### Name of the `appsync-api` resource."),
              "field": __stacktapeSharedZod0.describe("#### GraphQL field handled by this function, written as `Type.field`.\n\n**Examples:** `Query.user`, `Mutation.createOrder`") }).strict()
          }).strict()
          .describe("#### Resolves one GraphQL field with a Lambda function through AWS AppSync.\n\n---\n\nStacktape creates and secures the Lambda data source automatically. The function receives the complete AppSync\nresolver context, including arguments, identity, source, request, and field information."), z.object({
            "type": __stacktapeSharedZod200,
            "properties": z.object({
              "websocketApiGatewayName": __stacktapeSharedZod0.describe("#### Name of the `websocket-api-gateway` resource."),
              "routeKey": __stacktapeSharedZod0.describe("#### Route key handled by this function, for example `sendMessage`, `$connect`, or `$default`."),
              "authorizer": z.union([z.object({
                  "type": __stacktapeSharedZod94.describe("#### Require AWS Signature Version 4 when opening a connection.") }).strict()
                , z.object({
                  "type": __stacktapeSharedZod196.describe("#### Call a Lambda REQUEST authorizer when opening a connection."),
                  "properties": z.object({
                    "functionName": __stacktapeSharedZod0.describe("#### Name of the Stacktape Lambda function that authorizes connections."),
                    "identitySources": __stacktapeSharedZod5.describe("#### Request values passed to the authorizer.\n\n---\n\nWebSocket identity sources use `route.request.header.*` or `route.request.querystring.*` expressions.").default(["route.request.header.Authorization"]) }).strict()
                }).strict()
              ]).optional().describe("#### Optional authorization for new connections.\n\n---\n\nAuthorizers are supported only on the `$connect` route. Existing connections are not re-authorized for later\nmessages. Use `aws-iam` for SigV4 clients or a Lambda function for application-specific authentication.").optional(),
              "returnResponse": __stacktapeSharedZod11.describe("#### Send the Lambda handler's returned `body` directly back to the client that invoked this route.\n\n---\n\nKeep this disabled for lifecycle routes, one-way events, broadcasts, and replies sent through the API Gateway\nManagement API. Enable it on `$default` or a custom message route for simple request-response interactions where\nthe handler should answer only the calling connection.\n\nFor example, a `getStatus` route can return a body of `{ \"status\": \"ready\" }` so the requesting client receives\nthat JSON as the response message.").default(false) }).strict()
          }).strict()
          .describe("#### Routes a WebSocket lifecycle event or message to a Lambda function.\n\n---\n\nUse `$connect`, `$disconnect`, or `$default` for lifecycle and fallback routes. Other values are matched against the\ngateway's route selection expression (by default, the message body's `action` field)."), __stacktapeSharedZod207])).optional().describe("#### What triggers this function: HTTP requests, file uploads, queues, schedules, etc.\n\n---\n\nStacktape auto-configures permissions for each trigger.\nThe event payload your function receives depends on the trigger type.").optional(),
        "environment": __stacktapeSharedZod24.describe("#### Environment variables available to the function at runtime.\n\n---\n\nVariables from `connectTo` (e.g., `STP_MY_DATABASE_CONNECTION_STRING`) are added automatically.").optional(),
        "runtime": __stacktapeSharedZod208.describe("#### The language runtime (e.g., `nodejs22.x`, `python3.13`).\n\n---\n\nAuto-detected from your source file extension when using `js-bundle` or `buildpack` packaging.\nOverride only if you need a specific version.").optional(),
        "architecture": __stacktapeSharedZod209.describe("#### Processor architecture: `x86_64` (default) or `arm64` (Graviton, ~20% cheaper).\n\n---\n\n`arm64` is cheaper per GB-second and often faster. Works with most code out of the box.\nIf using `js-bundle` or `buildpack` packaging, Stacktape builds for the selected architecture automatically.\nWith `custom-artifact`, you must pre-compile for the target architecture."),
        "memory": __stacktapeSharedZod27.describe("#### Memory in MB (128 - 10,240). Also determines CPU power.\n\n---\n\nLambda scales CPU proportionally to memory: 1,769 MB = 1 vCPU, 3,538 MB = 2 vCPUs, etc.\nIf your function is slow, increasing memory gives it more CPU, which often makes it faster\nand cheaper overall (less execution time).").optional(),
        "timeout": __stacktapeSharedZod27.describe("#### Max execution time in seconds. Function is killed if it exceeds this.\n\n---\n\nMaximum: 1,800 seconds (30 minutes). For longer tasks, use a `durable-workflow`, a `batch-job` or a `worker-service`.").default(20),
        "joinDefaultVpc": __stacktapeSharedZod11.describe("#### Connects the function to your VPC so it can reach databases, Redis, and other VPC-only resources.\n\n---\n\nSet this to `true` when the function must reach VPC-only resources such as a database with\n`accessibilityMode: 'vpc'`/`'scoping-workloads-in-vpc'`, a Redis cluster, or EFS.\n\n**Tradeoff:** The function loses direct internet access. It can still reach S3 and DynamoDB\n(Stacktape auto-creates VPC endpoints), but calls to external APIs (Stripe, OpenAI, etc.) will fail.\nIf you need both VPC access and internet, use a `web-service` or `worker-service` instead.\n\nRequired when using `volumeMounts` (EFS or S3 Files).").default(false),
        "releaseCommand": __stacktapeSharedZod210.describe("#### Run a command once on each deploy, inside the VPC, before any workload gets the new code.\n\n---\n\nUse it for database migrations. A function's package holds only its bundled code, so Stacktape builds an image of\nthe whole project and runs the command in a one-off ECS task, with this function's environment variables and its\naccess to the resources in `connectTo`. The deploy waits for the task, prints its logs, and stops if the command\nfails, so the running version keeps serving.\n\nSet `runWhenChanged` to your migration folder. Without it, each code change builds the image and runs the command.\nBuilding the image needs Docker on the machine that deploys.\n\nThe old code keeps running against the new schema until the deploy finishes, so migrations must stay compatible\nwith it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`\nreverses what the command changed.").optional(),
        "tags": __stacktapeSharedZod28.describe("#### Additional tags for this function (on top of stack-level tags). Max 50.").optional(),
        "destinations": z.object({
          "onSuccess": __stacktapeSharedZod1.describe("#### ARN to receive the result when the function succeeds (SQS, SNS, EventBus, or Lambda ARN).").optional(),
          "onFailure": __stacktapeSharedZod1.describe("#### ARN to receive error details when the function fails. Useful for dead-letter processing.").optional() }).strict()
        .optional().describe("#### Route async invocation results to another service (SQS, SNS, EventBus, or another function).\n\n---\n\nUseful for building event-driven workflows: send successful results to one destination\nand failures to another for error handling.").optional(),
        "logging": __stacktapeSharedZod214.describe("#### Logging configuration (retention, forwarding).\n\n---\n\nLogs (`stdout`/`stderr`) are auto-sent to CloudWatch. View with `stacktape logs` or in the Stacktape Console.").optional(),
        "provisionedConcurrency": __stacktapeSharedZod27.describe("#### Eliminates cold starts by keeping function instances warm and ready.\n\n---\n\nWhen a function hasn't been called recently, the first request can take 1-5+ seconds (\"cold start\").\nThis setting pre-warms the specified number of instances so they respond instantly.\n\n**When to use:** User-facing APIs, web/mobile backends, or any function where response time matters.\nSkip this for background jobs, cron tasks, or data pipelines.\n\n**Cost:** You pay for each provisioned instance even when idle. Also increases deploy time by ~2-5 minutes.").optional(),
        "reservedConcurrency": __stacktapeSharedZod27.describe("#### Cap the maximum number of concurrent instances for this function.\n\n---\n\nReserves this many execution slots exclusively for this function — other functions can't use them,\nand this function can't scale beyond it. **No additional cost.**\n\nCommon uses:\n- Prevent overwhelming a database with too many connections\n- Guarantee capacity for critical functions\n- Throttle expensive downstream API calls").optional(),
        "layers": __stacktapeSharedZod5.describe("#### Lambda Layer ARNs to attach (shared libraries, custom runtimes, etc.).\n\n---\n\nLayers are zip archives with additional code/data mounted into the function.\nProvide the layer ARN (e.g., from AWS console or another stack). Max 5 layers per function.").optional(),
        "deployment": z.object({
          "strategy": z.enum(["AllAtOnce","Canary10Percent10Minutes","Canary10Percent15Minutes","Canary10Percent30Minutes","Canary10Percent5Minutes","Linear10PercentEvery10Minutes","Linear10PercentEvery1Minute","Linear10PercentEvery2Minutes","Linear10PercentEvery3Minutes"]).describe("#### How traffic shifts from the old version to the new one.\n\n---\n\n- **Canary**: Send 10% of traffic first, then all traffic after a wait period.\n- **Linear**: Shift 10% of traffic at regular intervals.\n- **AllAtOnce**: Instant switch (no gradual rollout)."),
          "beforeAllowTrafficFunction": __stacktapeSharedZod1.describe("#### Function to run before traffic shifting begins (e.g., smoke tests).\n\n---\n\nMust signal success/failure to CodeDeploy. If it fails, the deployment rolls back.").optional(),
          "afterTrafficShiftFunction": __stacktapeSharedZod1.describe("#### Function to run after all traffic has shifted (e.g., post-deploy validation).\n\n---\n\nMust signal success/failure to CodeDeploy.").optional() }).strict()
        .optional().describe("#### Gradual traffic shifting for safe deployments.\n\n---\n\nInstead of switching all traffic to the new version instantly, shift it gradually\n(canary or linear). If issues arise, traffic rolls back automatically.").optional(),
        "alarms": z.array(z.object({
          "trigger": z.union([__stacktapeSharedZod215, __stacktapeSharedZod216]),
          "evaluation": __stacktapeSharedZod82,
          "notificationChannels": __stacktapeSharedZod88,
          "includeInHistory": __stacktapeSharedZod89,
          "description": __stacktapeSharedZod90 }).strict()
        ).optional().describe("#### Alarms for this function (merged with global alarms from the Stacktape Console).").optional(),
        "tracing": __stacktapeSharedZod217.describe("#### Distributed tracing for this function.\n\n---\n\nWhen omitted, the function inherits the stack-wide `stackConfig.tracing` setting. Set `false` to\nopt this function out, `true` to opt it in with the stack-wide sampling, or an object to opt it\nin with its own settings. Stacktape attaches the OpenTelemetry instrumentation automatically —\nno code changes required.").optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5.describe("#### Global alarm names to exclude from this function.").optional(),
        "url": z.object({
          "enabled": __stacktapeSharedZod10.describe("#### Enable the function URL."),
          "cors": z.object({
            "enabled": __stacktapeSharedZod10.describe("#### Enable CORS. When `true` with no other settings, uses permissive defaults (`*` for origins and methods)."),
            "allowedOrigins": __stacktapeSharedZod5.describe("#### Allowed origins (e.g., `https://example.com`). Use `*` for any origin.").default(["*"]),
            "allowedHeaders": __stacktapeSharedZod5.describe("#### Allowed request headers (e.g., `Content-Type`, `Authorization`).").optional(),
            "allowedMethods": __stacktapeSharedZod131.describe("#### Allowed HTTP methods (e.g., `GET`, `POST`).\n\nFunction URLs answer CORS preflight (`OPTIONS`) requests themselves, so you don't need to list `OPTIONS`.\nAWS doesn't accept it here, and Stacktape leaves it out if you list it.").optional(),
            "allowCredentials": __stacktapeSharedZod11.describe("#### Allow cookies and credentials in cross-origin requests.").optional(),
            "exposedResponseHeaders": __stacktapeSharedZod119,
            "maxAge": __stacktapeSharedZod120 }).strict()
          .optional().describe("#### CORS settings for the function URL. Overrides any CORS headers from the function itself.").optional(),
          "authMode": z.enum(["AWS_IAM","NONE"]).optional().describe("#### Who can call this URL.\n\n---\n\n- `NONE` — public, anyone can call it.\n- `AWS_IAM` — only authenticated AWS users/roles with invoke permission."),
          "responseStreamEnabled": __stacktapeSharedZod11.describe("#### Stream the response progressively instead of buffering the entire response.\n\n---\n\nImproves Time to First Byte and increases max response size from 6 MB to 20 MB.\nRequires using the AWS streaming handler pattern in your code.").optional() }).strict()
        .optional().describe("#### Give this function its own HTTPS URL (no API Gateway needed).\n\n---\n\nSimpler and cheaper than an API Gateway for single-function endpoints.\nURL format: `https://{id}.lambda-url.{region}.on.aws`").optional(),
        "cdn": __stacktapeSharedZod137.describe("#### Put a CDN (CloudFront) in front of this function for caching and lower latency.\n\n---\n\nCaches responses at edge locations worldwide. Reduces function invocations and bandwidth costs.").optional(),
        "storage": __stacktapeSharedZod27.describe("#### Size of the `/tmp` directory in MB (512 - 10,240). Ephemeral per invocation.\n\n---\n\nIncrease if your function downloads/processes large files temporarily.").default(512),
        "volumeMounts": z.array(z.union([z.object({
            "type": __stacktapeSharedZod218,
            "properties": z.object({
              "efsFilesystemName": __stacktapeSharedZod219,
              "rootDirectory": __stacktapeSharedZod220.default("/"),
              "mountPath": __stacktapeSharedZod221 }).strict()
            .describe("#### Properties for the EFS volume mount.") }).strict()
          , __stacktapeSharedZod223])).optional().describe("#### Persistent file-system mounts shared across invocations and functions.\n\n---\n\nUnlike `/tmp`, mounted file systems persist independently from the function runtime and can be\nshared across multiple functions.\nRequires `joinDefaultVpc: true` (Stacktape will remind you if you forget).").optional(),
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### A serverless compute resource that runs your code in response to events.\n\n---\n\nLambda functions are short-lived, stateless, and scale automatically. You only pay for the compute time you consume."), z.object({
      "type": z.literal("astro-web"),
      "properties": z.object({
        "appDirectory": __stacktapeSharedZod1.describe("#### Directory containing your `astro.config.mjs`. For monorepos, point to the Astro workspace."),
        "buildCommand": __stacktapeSharedZod1.describe("#### Override the default `astro build` command.").optional(),
        "environment": __stacktapeSharedZod227,
        "releaseCommand": __stacktapeSharedZod228,
        "customDomains": __stacktapeSharedZod229,
        "serverLambda": __stacktapeSharedZod237,
        "useFirewall": __stacktapeSharedZod238,
        "dev": __stacktapeSharedZod239.describe("#### Dev server config for `stacktape dev`. Defaults to `astro dev`.").optional(),
        "fileOptions": __stacktapeSharedZod240,
        "cdn": __stacktapeSharedZod241,
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Deploy an Astro SSR app with Lambda for server rendering, S3 for static assets, and CloudFront CDN.\n\n---\n\nFor static-only Astro sites, use `hosting-bucket` with `hostingContentType: 'astro-static-website'` instead."), z.object({
      "type": z.literal("aws-cdk-construct"),
      "properties": z.object({
        "entryfilePath": __stacktapeSharedZod0.describe("#### Path to the file containing your CDK construct class.\n\n---\n\nSupports `.js` and `.ts` files. The file must export a class that extends `Construct` from `aws-cdk-lib`."),
        "exportName": __stacktapeSharedZod1.describe("#### Name of the exported construct class from the entry file.\n\n---\n\nMust match the exact export name. Use this when the file has multiple exports or uses named exports."),
        "constructProperties": __stacktapeSharedZod116.describe("#### Custom props passed to the construct's constructor.\n\n---\n\nThis object is forwarded as the third argument (`props`) to your construct class. Use `$ResourceParam()` and `$Secret()`\ndirectives here to pass dynamic values from other resources in your stack.").optional() }).strict()
      .optional().describe("").optional() }).strict()
    .describe("#### Embed an AWS CDK construct directly in your Stacktape stack.\n\n---\n\nEscape hatch for resources not natively supported by Stacktape. Write a CDK construct class\nin TypeScript/JavaScript and Stacktape will synthesize and deploy it as part of your stack."), z.object({
      "type": z.literal("bastion"),
      "properties": z.object({
        "instanceSize": __stacktapeSharedZod1.describe("#### EC2 instance type. `t3.micro` is sufficient for SSH tunneling and basic admin tasks.").default("t3.micro"),
        "runCommandsAtLaunch": __stacktapeSharedZod5.describe("#### Shell commands to run when the instance starts (as root — no `sudo` needed).\n\n---\n\nUse to install CLI tools, database clients, or other dependencies.\n**Warning:** changing this list after creation replaces the instance — any data on the old instance is lost.").optional(),
        "logging": z.object({
          "messages": z.object({
            "disabled": __stacktapeSharedZod242,
            "retentionDays": __stacktapeSharedZod243,
            "logForwarding": __stacktapeSharedZod213,
            "logClass": __stacktapeSharedZod108 }).strict()
          .optional().describe("#### System messages (`/var/log/messages`) — startup info, kernel messages, service logs."),
          "secure": __stacktapeSharedZod244.describe("#### Auth logs (`/var/log/secure`) — SSH login attempts, authentication events."),
          "audit": __stacktapeSharedZod244.describe("#### Audit logs (`/var/log/audit/audit.log`) — detailed security events from the Linux audit system.") }).strict()
        .optional().describe("#### Log retention settings for system, security, and audit logs. Logs are sent to CloudWatch.").optional() }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Secure jump box for accessing private resources (databases, Redis, OpenSearch) in your VPC.\n\n---\n\nUses keyless SSH via AWS Systems Manager — no SSH keys to manage. Connect with `stacktape bastion shell`\nor create port-forwarding tunnels with `stacktape bastion tunnel`. Costs ~$4/month (t3.micro)."), z.object({
      "type": z.literal("batch-job"),
      "properties": z.object({
        "container": z.object({
          "packaging": z.union([__stacktapeSharedZod245, z.object({
              "type": __stacktapeSharedZod246,
              "properties": z.object({
                "image": __stacktapeSharedZod247,
                "command": __stacktapeSharedZod248 }).strict()
              .describe("#### Configures a pre-built container image.") }).strict()
            , z.object({
              "type": __stacktapeSharedZod249,
              "properties": z.object({
                "dockerfilePath": __stacktapeSharedZod250,
                "buildContextPath": __stacktapeSharedZod251,
                "buildArgs": __stacktapeSharedZod252,
                "command": __stacktapeSharedZod248 }).strict()
              .describe("#### Configures an image to be built by Stacktape from a specified Dockerfile.") }).strict()
            , z.object({
              "type": __stacktapeSharedZod156,
              "properties": __stacktapeSharedZod253.describe("#### Builds a container image from a project directory without a Dockerfile.\n\n---\n\nPowered by [Railpack](https://railpack.com). The language, framework, package manager and start command are detected\nfrom the project's own files: lockfiles, `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `Gemfile`,\n`composer.json`, `mix.exs` and version files such as `.nvmrc` or `.python-version`. Supported: Node.js (npm,\npnpm, yarn, bun), Python, PHP, Ruby, Go, Rust, Java, .NET, Elixir, Deno, Gleam and static sites. Every property here\nis an override; a project that follows its ecosystem's conventions needs none of them.") }).strict()
            .describe("#### Builds a container image from a project directory without a Dockerfile.\n\n---\n\nPowered by [Railpack](https://railpack.com). Detects the language, framework, package manager and start command\nfrom the project's own files. The resulting image is uploaded to a managed ECR repository.")]).describe("#### How to build or specify the container image for this job."),
          "environment": __stacktapeSharedZod24.describe("#### Environment variables injected into the container at runtime.\n\n---\n\nUse `$ResourceParam()` or `$Secret()` to inject database URLs, API keys, etc.").optional(),
          "secrets": __stacktapeSharedZod254.describe("#### Sensitive environment variables fetched by AWS Batch instead of stored in the job definition.\n\nEach `valueFrom` must be an exact `$SsmParam(...)` or `$Secret(...)` directive.").optional() }).strict()
        .describe("#### Docker container image and environment for the job."),
        "resources": z.object({
          "cpu": __stacktapeSharedZod23.describe("#### Number of vCPUs for the job (e.g., 1, 2, 4)."),
          "memory": __stacktapeSharedZod23.describe("#### Memory in MB. Use slightly less than powers of 2 for efficient instance sizing.\n\n---\n\nAWS reserves some memory for system processes. Requesting exactly 8192 MB (8 GB) may provision\na larger instance than needed. Use 7680 MB instead to fit on a standard 8 GB instance."),
          "gpu": __stacktapeSharedZod27.describe("#### Number of GPUs. The job will run on a GPU instance (NVIDIA A100, A10G, etc.).\n\n---\n\nOmit for CPU-only workloads.").optional() }).strict()
        .describe("#### CPU, memory, and GPU requirements. AWS auto-provisions a matching instance."),
        "timeout": __stacktapeSharedZod27.describe("#### Max run time in seconds. The job is killed if it exceeds this, then retried if `retryConfig` is set.").optional(),
        "useSpotInstances": __stacktapeSharedZod11.describe("#### Use discounted spare AWS capacity. Saves up to 90%, but jobs can be interrupted.\n\n---\n\n**Use this when:** Your job can safely be restarted from the beginning (e.g., data imports,\nimage processing, ML training with checkpoints). Combine with `retryConfig` to auto-retry\non interruption.\n\n**Don't use when:** Your job has side effects that can't be repeated (e.g., sending emails,\ncharging payments) or must finish within a strict deadline.\n\nIf interrupted, your container gets a `SIGTERM` and 120 seconds to shut down gracefully.").default(false),
        "logging": __stacktapeSharedZod258,
        "retryConfig": z.object({
          "attempts": __stacktapeSharedZod27.describe("#### Max retry attempts before the job is marked as failed.").default(1),
          "retryIntervalSeconds": __stacktapeSharedZod27.describe("#### Seconds to wait between retries.").default(0),
          "retryIntervalMultiplier": __stacktapeSharedZod27.describe("#### Multiply wait time by this factor after each retry (exponential backoff).\n\n---\n\nE.g., with `retryIntervalSeconds: 5` and `retryIntervalMultiplier: 2`, waits are 5s, 10s, 20s, etc.").default(1) }).strict()
        .optional().describe("#### Auto-retry on failure, timeout, or Spot interruption.").optional(),
        "events": z.array(z.union([__stacktapeSharedZod167, __stacktapeSharedZod174, __stacktapeSharedZod175, __stacktapeSharedZod184, __stacktapeSharedZod185, __stacktapeSharedZod186, __stacktapeSharedZod190, __stacktapeSharedZod192, __stacktapeSharedZod199, __stacktapeSharedZod207])).optional().describe("#### Events that trigger this job (schedules, HTTP requests, S3 uploads, SQS messages, etc.).").optional(),
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Run containerized tasks to completion — data processing, ML training, video encoding, etc.\n\n---\n\nPay only for the compute time used. Supports CPU and GPU workloads, retries on failure,\nand can be triggered by schedules, HTTP requests, S3 uploads, or queue messages."), z.object({
      "type": z.literal("multi-container-workload"),
      "properties": z.object({
        "containers": z.array(z.object({
          "events": z.array(z.union([z.object({
              "type": __stacktapeSharedZod34,
              "properties": z.object({
                "containerPort": __stacktapeSharedZod259,
                "loadBalancerName": __stacktapeSharedZod158,
                "listenerPort": __stacktapeSharedZod159,
                "priority": __stacktapeSharedZod160,
                "paths": __stacktapeSharedZod161,
                "methods": __stacktapeSharedZod162,
                "hosts": __stacktapeSharedZod163,
                "headers": __stacktapeSharedZod164,
                "queryParams": __stacktapeSharedZod165,
                "sourceIps": __stacktapeSharedZod166 }).strict()
            }).strict()
            .describe("#### Triggers a container when a request matches the specified conditions on an Application Load Balancer.\n\n---\n\nYou can route requests based on HTTP method, path, headers, query parameters, and source IP address."), z.object({
              "type": __stacktapeSharedZod53,
              "properties": z.object({
                "containerPort": __stacktapeSharedZod23.describe("#### The container port that will receive traffic from the API Gateway."),
                "httpApiGatewayName": __stacktapeSharedZod193,
                "method": __stacktapeSharedZod194,
                "path": __stacktapeSharedZod195,
                "authorizer": __stacktapeSharedZod197,
                "payloadFormat": __stacktapeSharedZod198 }).strict()
            }).strict()
            .describe("#### Triggers a container when an HTTP API Gateway receives a matching request.\n\n---\n\nYou can route requests based on HTTP method and path."), z.object({
              "type": z.literal("workload-internal"),
              "properties": z.object({
                "containerPort": __stacktapeSharedZod23.describe("#### The container port to open for internal traffic.") }).strict()
            }).strict()
            .describe("#### Opens a container port for connections from other containers within the same workload."), z.object({
              "type": z.literal("service-connect"),
              "properties": z.object({
                "containerPort": __stacktapeSharedZod23.describe("#### The container port to open for service-to-service communication."),
                "alias": __stacktapeSharedZod1.describe("#### An alias for this service, used for service discovery.\n\n---\n\nOther resources in the stack can connect to this service using a URL like `protocol://alias:port` (e.g., `http://my-service:8080`).\nBy default, the alias is derived from the resource and container names (e.g., `my-resource-my-container`).").optional(),
                "protocol": __stacktapeSharedZod260.describe("#### The protocol used for service-to-service communication.\n\n---\n\nSpecifying the protocol allows AWS to capture protocol-specific metrics, such as the number of HTTP 5xx errors.").optional() }).strict()
            }).strict()
            .describe("#### Opens a container port for connections from other compute resources in the same stack."), z.object({
              "type": __stacktapeSharedZod261,
              "properties": z.object({
                "containerPort": __stacktapeSharedZod259,
                "loadBalancerName": __stacktapeSharedZod0.describe("#### The name of the Network Load Balancer.\n\n---\n\nThis must reference a load balancer defined in your Stacktape configuration."),
                "listenerPort": __stacktapeSharedZod23.describe("#### The port of the listener that will forward traffic to this integration.") }).strict()
            }).strict()
            .describe("#### Triggers a container when a request is made to a Network Load Balancer.\n\n---\n\nA Network Load Balancer operates at the transport layer (Layer 4) and can handle TCP and TLS traffic.")])).optional().describe("#### How this container receives traffic (API Gateway, load balancer, or service-connect).").optional(),
          "loadBalancerHealthCheck": z.object({
            "healthcheckPath": __stacktapeSharedZod262.default("/"),
            "healthcheckInterval": __stacktapeSharedZod263,
            "healthcheckTimeout": __stacktapeSharedZod264,
            "healthCheckProtocol": __stacktapeSharedZod265.describe("#### Health check protocol. ALB defaults to `HTTP`, NLB defaults to `TCP`.").optional(),
            "healthCheckPort": __stacktapeSharedZod266 }).strict()
          .optional().describe("#### Load balancer health check settings. Only applies when integrated with an ALB or NLB.").optional(),
          "name": __stacktapeSharedZod267,
          "packaging": __stacktapeSharedZod270,
          "essential": __stacktapeSharedZod271,
          "logging": __stacktapeSharedZod258,
          "dependsOn": __stacktapeSharedZod272,
          "environment": __stacktapeSharedZod273,
          "secrets": __stacktapeSharedZod274,
          "internalHealthCheck": __stacktapeSharedZod277,
          "stopTimeout": __stacktapeSharedZod278,
          "volumeMounts": __stacktapeSharedZod280 }).strict()
        ).describe("#### Containers in this workload. They share compute resources and scale together."),
        "resources": __stacktapeSharedZod281.describe("#### CPU, memory, and compute engine (Fargate or EC2).\n\n---\n\n- **Fargate** (set `cpu` + `memory`): Serverless, no servers to manage.\n- **EC2** (set `instanceTypes`): Choose specific instance types for more control or GPU access."),
        "scaling": __stacktapeSharedZod282.describe("#### Auto-scaling: how many instances and when to add/remove them.").optional(),
        "deployment": __stacktapeSharedZod283.describe("#### Gradual traffic shifting (canary/linear) for safe deployments. Requires an ALB integration.").optional(),
        "enableRemoteSessions": __stacktapeSharedZod11.describe("#### Enable `stacktape container shell` for interactive shell access to running containers.").optional(),
        "releaseCommand": __stacktapeSharedZod210.describe("#### Run a command once on each deploy, in the deployed image, before any workload gets the new code.\n\n---\n\nUse it for database migrations. Stacktape runs the command in a one-off ECS task with the same image, environment\nvariables, secrets, IAM role and network access as the chosen container. The deploy waits for the task, prints its\nlogs, and stops if the command fails, so the running version keeps serving.\n\nThe old code keeps running against the new schema until the rollout finishes, so migrations must stay compatible\nwith it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`\nreverses what the command changed.").optional(),
        "usePrivateSubnetsWithNAT": __stacktapeSharedZod284,
        "tracing": __stacktapeSharedZod217.describe("#### Distributed tracing for this workload.\n\n---\n\nOverrides the stack-wide `stackConfig.tracing` setting: `false` opts this workload out, `true`\nopts it in with the stack-wide sampling, an object opts it in with its own settings.\n\nWhen enabled, Stacktape runs an OpenTelemetry collector as an additional container in the task\nand points every container's OpenTelemetry SDK at it (`http://localhost:4318`) through standard\n`OTEL_*` environment variables. The containers need the OpenTelemetry SDK in the application (any\nlanguage) — spans they emit are picked up without further configuration.\n\nTraces are stored in your AWS account via X-Ray Transaction Search; see `stackConfig.tracing`\nfor the account-level effects.").optional(),
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Run multiple containers together as a single unit with shared compute resources.\n\n---\n\nFor advanced setups: sidecars, init containers, or services that need multiple processes.\nSupports Fargate (serverless) or EC2 (custom instances). Auto-scales horizontally."), z.object({
      "type": z.literal("relational-database"),
      "properties": z.object({
        "credentials": z.object({
          "masterUserName": __stacktapeSharedZod1.describe("#### Admin username. Avoid special characters: `[]{}(),;?*=!@`.\n\n---\n\n> **Warning:** Changing this after creation **replaces the database and deletes all data**."),
          "masterUserPassword": __stacktapeSharedZod0.describe("#### Admin password. Avoid special characters: `[]{}(),;?*=!@`.\n\n---\n\nUse `$Secret()` to store it securely instead of hardcoding.") }).strict()
        .describe("#### Master user credentials (username and password).\n\n---\n\nIncluded in the auto-generated connection string. Store the password in a Stacktape secret\nto avoid exposing it in your config file."),
        "engine": __stacktapeSharedZod289.describe("#### Database engine: what type of database and how it runs.\n\n---\n\n- **RDS** (`postgres`, `mysql`, `mariadb`, etc.): Single-node, fixed-size. Simple and predictable pricing.\n- **Aurora** (`aurora-postgresql`, `aurora-mysql`): High-performance clustered DB with auto-failover.\n  Up to 5x faster than standard MySQL / 3x faster than standard PostgreSQL.\n- **Aurora Serverless v2** (`aurora-postgresql-serverless-v2`): Auto-scales from 0.5 to 128 ACUs.\n  **Recommended for most new projects** — pay only for what you use."),
        "accessibility": __stacktapeSharedZod290.describe("#### Who can connect to this database (network-level access control).\n\n---\n\nDefault is `internet` — anyone with credentials can connect (fine for development).\nFor production, use `scoping-workloads-in-vpc` to restrict access to only resources\nthat list this database in their `connectTo`.").optional(),
        "deletionProtection": z.union([__stacktapeSharedZod33, z.literal("production"), __stacktapeSharedZod44]).optional().describe("#### Prevent accidental deletion of the database. Must be disabled before deleting.\n\n---\n\n- `true`: protected on every stage.\n- `production`: protected on production stages only, so previews, dev and test stages can be deleted. A stage is\nleft unprotected only when Stacktape knows it is not production: `stackConfig.stageType: non-production`, a\nnon-production type chosen in the Stacktape Console, or a name such as `dev`, `staging`, `test`, `preview` or\n`pr-12`. A stage whose name says neither (`main`, `acme`) is protected. A name alone never removes protection\nfrom a database that is already protected: that takes `stackConfig.stageType` or the type chosen in the Console.\n- `false`: not protected.\n\n`stacktape delete` refuses to start while a database is protected. It names the database and the command that\nturns the protection off.").default(false),
        "automatedBackupRetentionDays": __stacktapeSharedZod27.describe("#### Days to keep automated daily backups (0-35). Set to 0 to disable (RDS only).").default(1),
        "preferredMaintenanceWindow": __stacktapeSharedZod1.describe("#### When maintenance (patching, upgrades) happens. Format: `Sun:02:00-Sun:04:00` (UTC).\n\n---\n\nThe database may be briefly unavailable during this window.\nUse multi-AZ or Aurora to minimize downtime.").optional(),
        "alarms": z.array(z.object({
          "trigger": z.union([z.object({
              "type": __stacktapeSharedZod291,
              "properties": z.object({
                "thresholdSeconds": __stacktapeSharedZod292,
                "comparisonOperator": __stacktapeSharedZod80,
                "statistic": __stacktapeSharedZod79 }).strict()
            }).strict()
            .describe("#### Triggers an alarm when the average time of database read operations exceeds the threshold."), __stacktapeSharedZod293, __stacktapeSharedZod294, __stacktapeSharedZod295, __stacktapeSharedZod296, __stacktapeSharedZod297]),
          "evaluation": __stacktapeSharedZod82,
          "notificationChannels": __stacktapeSharedZod88,
          "includeInHistory": __stacktapeSharedZod89,
          "description": __stacktapeSharedZod90 }).strict()
        ).optional().describe("#### Alarms for this database (merged with global alarms from the Stacktape Console).").optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5.describe("#### Global alarm names to exclude from this database.").optional(),
        "logging": z.object({
          "disabled": __stacktapeSharedZod211,
          "retentionDays": __stacktapeSharedZod256,
          "logTypes": __stacktapeSharedZod298,
          "engineSpecificOptions": z.union([__stacktapeSharedZod299, z.object({
              "server_audit_events": __stacktapeSharedZod300.default(["QUERY_DDL"]),
              "long_query_time": __stacktapeSharedZod301 }).strict()
          ]).optional().describe("#### Fine-grained logging settings (PostgreSQL: slow queries, statements; MySQL: audit events).").optional(),
          "logForwarding": __stacktapeSharedZod107,
          "logClass": __stacktapeSharedZod108 }).strict()
        .optional().describe("#### Database logging (connections, slow queries, errors).\n\n---\n\nLogs are sent to CloudWatch and retained for 90 days by default.\nAvailable log types vary by engine.").optional(),
        "dev": __stacktapeSharedZod302.describe("#### Dev mode: runs locally in Docker by default. Set `remote: true` to use the deployed database.").optional() }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### A fully managed relational (SQL) database resource.\n\n---\n\nSupports various database engines like PostgreSQL, MySQL, and MariaDB, with features like clustering and high availability."), z.object({
      "type": z.literal("convex"),
      "properties": z.object({
        "appDirectory": __stacktapeSharedZod0.describe("#### Path to the `convex/` directory in your project.\n\n---\n\nAfter each `stacktape deploy`, Stacktape runs `npx convex deploy` from the parent project directory\nagainst the freshly-deployed backend.\n\nExample: `appDirectory: './convex'`"),
        "functionsDeployment": z.object({
          "enabled": __stacktapeSharedZod11.describe("#### Whether Stacktape should deploy Convex functions after infrastructure deploy.").default(true),
          "command": __stacktapeSharedZod1.describe("#### Custom command to deploy Convex functions.\n\n---\n\nStacktape injects `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` into the command\nenvironment. If omitted, Stacktape runs:\n\n`npx convex deploy --codegen disable --typecheck try`\n\nExamples: `pnpm convex deploy --codegen disable`, `bunx convex deploy --typecheck disable`.").optional(),
          "workingDirectory": __stacktapeSharedZod1.describe("#### Working directory for the deploy command.\n\n---\n\nDefaults to the project directory containing `appDirectory` when `appDirectory` points at a\n`convex/` folder.").optional() }).strict()
        .optional().describe("#### How Stacktape deploys Convex functions after infrastructure is ready.\n\n---\n\nBy default, Stacktape runs `npx convex deploy --codegen disable --typecheck try` from the\nproject directory containing `appDirectory`, with `CONVEX_SELF_HOSTED_URL` and\n`CONVEX_SELF_HOSTED_ADMIN_KEY` injected automatically.\n\nSet `enabled: false` if your CI/CD pipeline deploys functions separately, or set `command`\nwhen your project uses a custom package-manager command.").optional(),
        "customDomains": z.object({
          "cloud": __stacktapeSharedZod36.describe("#### API + WebSocket origin. Set as `CONVEX_CLOUD_ORIGIN` on the backend.\n\n---\n\nFrontend clients connect here via the `convex-js` client. Example: `api.myapp.com`."),
          "site": __stacktapeSharedZod36.describe("#### HTTP-actions origin. Set as `CONVEX_SITE_ORIGIN` on the backend.\n\n---\n\nUser-defined `httpAction()` routes (webhooks, OAuth callbacks) are served here.\nExample: `webhooks.myapp.com`."),
          "dashboard": __stacktapeSharedZod109.describe("#### Dashboard domain. Required if `dashboard.enabled` is `true`.\n\n---\n\nExample: `convex-admin.myapp.com`.").optional() }).strict()
        .optional().describe("#### Custom domains for the Convex backend.\n\n---\n\nConvex exposes two distinct origins that the outside world reaches:\n\n- **`cloud`** — the API + WebSocket endpoint (`CONVEX_CLOUD_ORIGIN`). All client traffic\n  (queries, mutations, actions, reactive subscriptions) hits this URL via the `convex-js`\n  client. Required.\n- **`site`** — the HTTP-actions endpoint (`CONVEX_SITE_ORIGIN`). User-defined `httpAction()`\n  routes (webhooks, OAuth callbacks, etc.) live here. Kept separate from `cloud` so webhook\n  URLs don't collide with internal API paths. Required.\n- **`dashboard`** — required when `dashboard.enabled` is `true`. The dashboard serves at this domain.\n\nEach domain must have a Route53 hosted zone in your AWS account. Stacktape provisions free\nTLS certificates and DNS records automatically.\n\nIf `customDomains` is omitted entirely, the ALB's default DNS is used with port-based routing\n(3210 cloud, 3211 site, 6791 dashboard). Fine for dev/staging; **not recommended for\nproduction** — the ALB DNS is unstable across stack recreations, and clients hard-code the URL.").optional(),
        "backend": z.object({
          "resources": __stacktapeSharedZod303.describe("#### CPU, memory, and compute engine for the backend container.\n\n---\n\nDefaults to `{ cpu: 0.5, memory: 1024 }`. Override this for production traffic:\n\n- **Hobby / small dev**: `{ cpu: 0.5, memory: 1024 }` — fine for a few dozen concurrent users\n- **Production baseline**: `{ cpu: 1, memory: 2048 }` — handles hundreds of concurrent reactive subscribers\n- **Heavier production**: `{ cpu: 2, memory: 4096 }` or `{ cpu: 4, memory: 8192 }` — thousands of subscribers, vector search\n\nFor EC2 instead of Fargate, specify `instanceTypes` (e.g., `['c6g.large']`). EC2 is typically\ncheaper per vCPU and supports `enableWarmPool: true` for faster cold-starts.\n\nConvex backend is single-process — scale **vertically** (bigger box), not horizontally.").optional(),
          "image": __stacktapeSharedZod1.describe("#### Pinned Convex backend Docker image.\n\n---\n\nDefaults to a known-good version pinned by Stacktape (currently from `ghcr.io/get-convex/convex-backend`).\nOverride to test newer/older versions. Image upgrades trigger Convex's in-place migration path.\n\nExample: `image: 'ghcr.io/get-convex/convex-backend:0a8d9ae0f0e5c6c9c0c0c0c0'`").optional(),
          "logging": __stacktapeSharedZod304.describe("#### Logging configuration for the backend container.\n\n---\n\nContainer `stdout`/`stderr` are sent to CloudWatch and retained for 90 days by default.\nView logs with `stacktape logs <resourceName>`.").optional(),
          "enableRemoteSessions": __stacktapeSharedZod11.describe("#### Allow SSH-like sessions into the running backend container for debugging.\n\n---\n\nStacktape enables ECS Exec for Convex internally because it is required to generate the managed\nadmin key after the backend starts. This property is kept for compatibility with generic workload\ncontrols and may be removed in a future Convex resource revision.").optional() }).strict()
        .optional().describe("#### Configuration for the Convex backend container (the Rust server process).").optional(),
        "dashboard": z.object({
          "enabled": __stacktapeSharedZod11.describe("#### Whether to provision the admin dashboard.\n\n---\n\nThe dashboard is a small stateless Next.js app (~$3–5/month at default sizing) that gives\nyou a data browser, log viewer, function REPL, env-var manager, and snapshot export/import\nUI. Disable only if you have a strong reason — self-hosted Convex without the dashboard is\noperationally painful.").default(true),
          "allowedIpRanges": __stacktapeSharedZod5.describe("#### CIDR ranges allowed to reach the dashboard. By default the dashboard is internet-reachable.\n\n---\n\nThe dashboard has no built-in authentication — the admin key (which you paste on login) is\nthe only security barrier. Convex's admin key is high-entropy and is the same model managed\nConvex uses, but if you want defense-in-depth, pin access to your office IPs or VPN range.\n\nExample: `allowedIpRanges: ['203.0.113.0/24', '198.51.100.42/32']`.").optional(),
          "resources": __stacktapeSharedZod303.describe("#### CPU, memory, and compute engine for the dashboard container.\n\n---\n\nDefaults to `{ cpu: 0.25, memory: 512 }`. The dashboard is a Next.js app and is very light —\n`{ cpu: 0.25, memory: 512 }` is plenty for most teams.").optional(),
          "image": __stacktapeSharedZod1.describe("#### Pinned Convex dashboard Docker image.\n\n---\n\nDefaults to a known-good version pinned by Stacktape (currently from `ghcr.io/get-convex/convex-dashboard`).\nOverride to test newer/older versions.").optional(),
          "logging": __stacktapeSharedZod304.describe("#### Logging configuration for the dashboard container.").optional() }).strict()
        .optional().describe("#### Configuration for the Convex admin dashboard.\n\n---\n\nEnabled by default. The dashboard is a stateless Next.js app that talks to the backend's\nREST API using the admin key (which you paste on first login). To opt out, set\n`dashboard.enabled: false`.").optional(),
        "database": z.object({
          "engine": __stacktapeSharedZod289.optional().describe("#### Database engine override. Defaults to RDS PostgreSQL 16 on `db.t4g.micro`.\n\n---\n\nConvex requires PostgreSQL 13+. To use Aurora Serverless v2 instead (auto-scales 0.5–8 ACU,\nhigher idle cost but elastic), set `{ type: 'aurora-postgresql-serverless-v2', properties: { ... } }`.").optional(),
          "accessibility": __stacktapeSharedZod290.describe("#### Database network accessibility. Defaults to `scoping-workloads-in-vpc`.\n\n---\n\nThe Convex backend auto-connects internally, so users have no reason to set `internet` here\n— direct `psql` access to Convex's internal Postgres is almost always wrong (use the dashboard\nor `npx convex export` instead).").optional(),
          "automatedBackupRetentionDays": __stacktapeSharedZod27.describe("#### Days to keep automated daily backups (0–35). Defaults to 1.").optional(),
          "preferredMaintenanceWindow": __stacktapeSharedZod1.describe("#### When maintenance happens. Format: `Sun:02:00-Sun:04:00` (UTC).").optional(),
          "logging": z.object({
            "disabled": __stacktapeSharedZod211,
            "retentionDays": __stacktapeSharedZod256,
            "logTypes": __stacktapeSharedZod298,
            "engineSpecificOptions": z.union([__stacktapeSharedZod299, z.object({
                "server_audit_events": __stacktapeSharedZod300.default(["QUERY_DDL"]),
                "long_query_time": __stacktapeSharedZod301 }).strict()
            ]).optional().describe("#### Fine-grained logging settings (PostgreSQL: slow queries, statements; MySQL: audit events).").optional(),
            "logForwarding": __stacktapeSharedZod107,
            "logClass": __stacktapeSharedZod108 }).strict()
          .optional().describe("#### Database logging (connections, slow queries, errors).").optional() }).strict()
        .optional().describe("#### Override the PostgreSQL database that backs the Convex deployment.\n\n---\n\nDefaults to a single-AZ RDS PostgreSQL `db.t4g.micro` instance (cheapest production-viable\noption, ~$13/month). The shape mirrors a subset of [`relational-database`](https://docs.stacktape.com/resources/databases/relational-database/) — override only what\nyou need. Common reasons to override: bump to Aurora Serverless v2 for auto-scaling, enable\nmulti-AZ for HA, or increase storage retention.\n\nYou cannot bring an existing external database — Convex assumes it owns its Postgres entirely.").optional(),
        "storage": z.object({
          "encryption": __stacktapeSharedZod121.default(true),
          "versioning": __stacktapeSharedZod11.describe("#### Keep previous versions of overwritten/deleted objects. Useful for recovery; increases storage cost.").default(false),
          "lifecycleRules": __stacktapeSharedZod125.describe("#### Auto-delete or move objects to cheaper storage classes over time.\n\n---\n\nApplied to all five buckets. Most useful for the `exports` bucket if you don't want old\nsnapshot exports accumulating indefinitely.").optional() }).strict()
        .optional().describe("#### Shared configuration applied to all five Convex S3 buckets (`modules`, `files`, `search`,\n`exports`, `snapshot_imports`).\n\n---\n\nEach Convex deployment requires five separate buckets internally. By default they are all\nprivate, encrypted at rest, with versioning disabled. Use this property to override defaults\nacross all five at once (e.g., enable versioning for prod).").optional(),
        "dev": __stacktapeSharedZod302.describe("#### `stacktape dev` ignores `dev.remote` on the Convex resource. The dev stack can still create AWS resources.").optional(),
        "deletionProtection": __stacktapeSharedZod11.describe("#### Prevent accidental deletion of the database and the five storage buckets.\n\n---\n\nWhen `true`, Stacktape sets `deletionProtection` on the underlying RDS instance and retention\npolicies on the buckets. You must set this to `false` and redeploy before you can delete the stack.\n\nRecommended for production stages.").default(false),
        "alarms": z.array(z.union([__stacktapeSharedZod91, z.object({
            "trigger": z.union([z.object({
                "type": __stacktapeSharedZod291,
                "properties": z.object({
                  "thresholdSeconds": __stacktapeSharedZod292,
                  "comparisonOperator": __stacktapeSharedZod81,
                  "statistic": __stacktapeSharedZod79 }).strict()
              }).strict()
              .describe("#### Triggers an alarm when the average time of database read operations exceeds the threshold."), __stacktapeSharedZod293, __stacktapeSharedZod294, __stacktapeSharedZod295, __stacktapeSharedZod296, __stacktapeSharedZod297]),
            "evaluation": __stacktapeSharedZod82,
            "notificationChannels": __stacktapeSharedZod88,
            "includeInHistory": __stacktapeSharedZod89,
            "description": __stacktapeSharedZod90 }).strict()
        ])).optional().describe("#### Alarms for this Convex deployment (backend container, ALB, database). Merged with global\nalarms from the Stacktape Console.").optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5.describe("#### Global alarm names to exclude from this deployment.").optional() }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Self-hosted Convex backend on AWS — reactive database, functions, file storage, and dashboard.\n\n---\n\nProvisions everything needed to run [Convex](https://www.convex.dev) self-hosted on your own AWS account:\na Fargate-based backend container, a PostgreSQL database, five S3 buckets (modules, files, search,\nexports, snapshot imports), an ALB for HTTPS + WebSocket traffic, and an optional admin dashboard.\n\nOn every `stacktape deploy`, after the infrastructure is healthy, Stacktape runs `npx convex deploy`\nfrom the parent project directory to push the latest function code to the freshly-deployed backend, with\nthe admin key injected automatically.\n\n---\n\n##### Single-instance constraint\n\nThe open-source convex-backend distribution is **single-process**: it cannot be horizontally scaled.\nRunning two backends against the same Postgres would corrupt MVCC transaction validation and break\nreactive query invalidation. Stacktape therefore enforces one active backend task.\n\nScale **vertically** by bumping `backend.resources.cpu`/`memory` (or by switching to `instanceTypes`\nwith EC2). A single 4 vCPU / 8 GB backend comfortably handles thousands of concurrent reactive\nsubscribers per Convex's own self-hosted guidance.\n\n---\n\n##### Cost\n\nThe smallest viable configuration (single-AZ `db.t4g.micro` Postgres, 0.5 vCPU / 1 GB Fargate\nbackend, 0.25 vCPU / 512 MB dashboard, ALB, S3) lands around **$45–65/month idle**. Production\nconfigurations with larger backends scale up from there.\n\n**Example (YAML):**\n\n```yaml\nresources:\n  backend:\n    type: convex\n    properties:\n      appDirectory: ./convex\n      backend:\n        resources:\n          cpu: 1\n          memory: 2048\n      dashboard:\n        enabled: true\n      database:\n        engine:\n          type: postgres\n          properties:\n            version: '16'\n            primaryInstance:\n              instanceSize: db.t4g.small\n      customDomains:\n        cloud:\n          domainName: api.myapp.com\n        site:\n          domainName: webhooks.myapp.com\n        dashboard:\n          domainName: convex-admin.myapp.com\n      deletionProtection: true\n```\n\n**Example (TypeScript):**\n\n```ts\nimport { Convex, defineConfig } from 'stacktape';\n\nexport default defineConfig(() => {\n  const backend = new Convex({\n    appDirectory: './convex',\n    backend: {\n      resources: {\n        cpu: 1,\n        memory: 2048\n      }\n    },\n    dashboard: {\n      enabled: true\n    },\n    database: {\n      engine: {\n        type: 'postgres',\n        properties: {\n          version: '16',\n          primaryInstance: {\n            instanceSize: 'db.t4g.small'\n          }\n        }\n      }\n    },\n    customDomains: {\n      cloud: { domainName: 'api.myapp.com' },\n      site: { domainName: 'webhooks.myapp.com' },\n      dashboard: { domainName: 'convex-admin.myapp.com' }\n    },\n    deletionProtection: true\n  });\n  return { resources: { backend } };\n});\n```"), z.object({
      "type": z.literal("custom-resource-definition"),
      "properties": z.object({
        "packaging": __stacktapeSharedZod157.describe("#### How the Lambda function code is packaged and deployed."),
        "environment": __stacktapeSharedZod24.describe("#### Environment variables injected into the Lambda function. Use `$ResourceParam()` for dynamic values.").optional(),
        "runtime": __stacktapeSharedZod305,
        "timeout": __stacktapeSharedZod27.describe("#### Lambda timeout in seconds, up to 1,800. Allow time to send the response to CloudFormation.").default(3),
        "memory": __stacktapeSharedZod306,
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Lambda-backed provisioning logic for resources not natively supported by Stacktape/CloudFormation.\n\n---\n\nYour Lambda function runs on stack create, update, and delete events to manage external resources\n(third-party APIs, SaaS services, custom infrastructure). Pair with `custom-resource-instance` to use."), z.object({
      "type": z.literal("custom-resource-instance"),
      "properties": z.object({
        "definitionName": __stacktapeSharedZod0.describe("#### Name of the `custom-resource-definition` in your config that provides the backing Lambda."),
        "resourceProperties": __stacktapeSharedZod7.describe("#### Key-value pairs passed to the Lambda function during create/update/delete events.") }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### An instance of a `custom-resource-definition`. Pass properties to the backing Lambda function."), z.object({
      "type": z.literal("deployment-script"),
      "properties": z.object({
        "trigger": z.enum(["after:deploy","before:delete"]).describe("#### Run on resource creation or update (`after:deploy`) or during stack deletion (`before:delete`).\n\n---\n\nAn unhandled error fails the CloudFormation operation. A failed update rolls back only if rollback is enabled.\nA failed cleanup can leave the stack in `DELETE_FAILED` after unrelated resources have been deleted."),
        "packaging": __stacktapeSharedZod157.describe("#### How the script code is packaged. Use `js-bundle` for auto-bundling."),
        "runtime": __stacktapeSharedZod305,
        "environment": __stacktapeSharedZod273,
        "parameters": __stacktapeSharedZod8.describe("#### Structured data passed to the handler function as the event payload. Not for secrets — use `environment`.").optional(),
        "memory": __stacktapeSharedZod306,
        "timeout": __stacktapeSharedZod27.describe("#### Script timeout in seconds. During deployment or deletion, keep it below 900 seconds so Stacktape's service Lambda has time to report the result to CloudFormation.").default(3),
        "joinDefaultVpc": __stacktapeSharedZod233,
        "storage": __stacktapeSharedZod27.describe("#### Ephemeral `/tmp` storage in MB (512–10,240).").default(512),
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Run a script during deploy or delete — database migrations, seed data, cleanup tasks.\n\n---\n\nExecutes as a Lambda function. Use `after:deploy` to run migrations after resources are ready,\nor `before:delete` for cleanup. Can also be triggered manually with `stacktape deployment-script run`.\n\n**Example (YAML):**\n\n```yaml\nresources:\n  runMigrations:\n    type: deployment-script\n    properties:\n      trigger: after:deploy\n      packaging:\n        type: js-bundle\n        properties:\n          entryfilePath: ./scripts/migrate.ts\n      connectTo:\n        - mainDatabase\n      joinDefaultVpc: true\n      timeout: 120\n      memory: 512\n  mainDatabase:\n    type: relational-database\n    properties:\n      credentials:\n        masterUserPassword: $Secret('db-password')\n      engine:\n        type: postgres\n        properties:\n          primaryInstance:\n            instanceSize: db.t4g.micro\n          version: '16'\n```\n\n**Example (TypeScript):**\n\n```ts\nimport { defineConfig, DeploymentScript, RelationalDatabase, RdsEnginePostgres, $Secret, JsBundleLambdaPackaging } from 'stacktape';\n\nexport default defineConfig(() => {\n  const mainDatabase = new RelationalDatabase({\n    credentials: { masterUserPassword: $Secret('db-password') },\n    engine: new RdsEnginePostgres({\n      primaryInstance: { instanceSize: 'db.t4g.micro' },\n      version: '16'\n    })\n  });\n\n  const runMigrations = new DeploymentScript({\n    trigger: 'after:deploy',\n    packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/migrate.ts' }),\n    connectTo: ['mainDatabase'],\n    joinDefaultVpc: true,\n    timeout: 120,\n    memory: 512\n  });\n\n  return { resources: { mainDatabase, runMigrations } };\n});\n```"), z.object({
      "type": z.literal("dynamo-db-table"),
      "properties": z.object({
        "primaryKey": z.object({
          "partitionKey": __stacktapeSharedZod307.describe("#### The main key attribute (e.g., `userId`, `orderId`). Must be unique if no sort key is used."),
          "sortKey": __stacktapeSharedZod308.describe("#### Optional second key for composite keys. Enables range queries and multiple items per partition key.\n\n---\n\nE.g., partition key `userId` + sort key `createdAt` lets you query all items for a user sorted by date.").optional() }).strict()
        .describe("#### The primary key that uniquely identifies each item.\n\n---\n\n- **Simple key**: Just a `partitionKey` (e.g., `userId`).\n- **Composite key**: `partitionKey` + `sortKey` (e.g., `userId` + `createdAt`).\n\n> **Cannot be changed after creation.** Every item must include the primary key attribute(s)."),
        "provisionedThroughput": z.object({
          "readUnits": __stacktapeSharedZod23.describe("#### Read capacity units per second. 1 unit = one 4 KB strongly consistent read (or two eventually consistent).\n\n---\n\nRequests exceeding this limit get throttled. Use `readScaling` to auto-adjust."),
          "writeUnits": __stacktapeSharedZod23.describe("#### Write capacity units per second. 1 unit = one 1 KB write.\n\n---\n\nRequests exceeding this limit get throttled. Use `writeScaling` to auto-adjust."),
          "writeScaling": z.object({
            "minUnits": __stacktapeSharedZod23.describe("#### Minimum write units. Capacity never scales below this."),
            "maxUnits": __stacktapeSharedZod23.describe("#### Maximum write units. Capacity never scales above this."),
            "keepUtilizationUnder": __stacktapeSharedZod309 }).strict()
          .optional().describe("#### Auto-scale write capacity based on actual usage. Scales up/down between min and max units.").optional(),
          "readScaling": z.object({
            "minUnits": __stacktapeSharedZod23.describe("#### Minimum read units. Capacity never scales below this."),
            "maxUnits": __stacktapeSharedZod23.describe("#### Maximum read units. Capacity never scales above this."),
            "keepUtilizationUnder": __stacktapeSharedZod309 }).strict()
          .optional().describe("#### Auto-scale read capacity based on actual usage. Scales up/down between min and max units.").optional() }).strict()
        .optional().describe("#### Fixed-capacity mode with predictable pricing. Omit for on-demand (pay-per-request) mode.\n\n---\n\n- **On-demand** (default, no config): Pay per read/write. Best for unpredictable or variable traffic.\n- **Provisioned**: Set fixed read/write capacity. Cheaper at steady, predictable load. Can auto-scale.").optional(),
        "enablePointInTimeRecovery": __stacktapeSharedZod11.describe("#### Enable continuous backups with point-in-time recovery (restore to any second in the last 35 days).\n\n---\n\nRestores always create a new table. Adds ~20% to storage cost.").optional(),
        "streamType": z.enum(["KEYS_ONLY","NEW_AND_OLD_IMAGES","NEW_IMAGE","OLD_IMAGE"]).optional().describe("#### Stream item changes to trigger functions or batch jobs in real time.\n\n---\n\n- `KEYS_ONLY`: Only key attributes of the changed item.\n- `NEW_IMAGE`: The full item after the change.\n- `OLD_IMAGE`: The full item before the change.\n- `NEW_AND_OLD_IMAGES`: Both before and after — useful for change tracking and auditing.").optional(),
        "secondaryIndexes": z.array(z.object({
          "name": __stacktapeSharedZod0.describe("#### Name of the index (used when querying)."),
          "partitionKey": __stacktapeSharedZod307.describe("#### Partition key for this index — the attribute you'll query by."),
          "sortKey": __stacktapeSharedZod308.describe("#### Optional sort key for range queries within a partition.").optional(),
          "projections": __stacktapeSharedZod5.describe("#### Extra attributes to copy into the index. Only projected attributes are available when querying.\n\n---\n\nThe table's primary key is always projected. List additional attributes you need in query results.").optional() }).strict()
        ).optional().describe("#### Additional indexes for querying by attributes other than the primary key.\n\n---\n\nWithout indexes, you can only query by primary key. Add a secondary index to query by\nany attribute (e.g., query orders by `status` or users by `email`).").optional(),
        "dev": __stacktapeSharedZod302.describe("#### Dev mode: runs locally in Docker by default. Set `remote: true` to use the deployed table.").optional() }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Serverless NoSQL database with single-digit millisecond reads/writes at any scale.\n\n---\n\nNo servers to manage, no capacity planning needed (in on-demand mode). Pay per read/write.\nGreat for user profiles, session data, IoT data, and any key-value or document workload."), z.object({
      "type": z.literal("dsql-database"),
      "properties": z.object({
        "deletionProtection": __stacktapeSharedZod11.describe("#### Prevent the cluster from being deleted.\n\n---\n\nEnable this for production data. You must disable it before intentionally removing the resource.\n\nDSQL does not create automatic backups, point-in-time recovery, or a final snapshot through this resource, so a\ndeletion can be irreversible unless you configured AWS Backup separately.").default(false),
        "kmsKeyArn": __stacktapeSharedZod1.describe("#### ARN of a customer-managed KMS key used to encrypt the cluster.\n\n---\n\nOmit this to use an AWS-owned key, which is the simplest choice for most applications. Supplying your own key\ngives you control over its policy and lifecycle, and makes keeping that key available your responsibility.").optional() }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Serverless PostgreSQL-compatible database powered by Amazon Aurora DSQL.\n\n---\n\nDSQL has no instances or capacity settings to manage. It exposes a public, TLS-only endpoint and authenticates\nevery connection with a short-lived IAM token instead of a stored password.\n\n`connectTo` is the quickest way to start: it injects the connection details and grants the workload access as the\nbuilt-in `admin` database role. Use explicit resource parameters and your own scoped IAM statement after creating\napplication-specific database roles when you need least-privilege access."), z.object({
      "type": z.literal("durable-workflow"),
      "properties": z.object({
        "packaging": __stacktapeSharedZod157.describe("#### How the workflow code is built and packaged.\n\n---\n\nUse `js-bundle` for TypeScript and JavaScript. Stacktape bundles the durable execution SDK and the AWS SDK with your\ncode, so the workflow runs on the versions from your lockfile rather than on the ones the Lambda runtime ships. Set\n`bundleAwsSdk: false` to use the runtime's AWS SDK instead."),
        "events": z.array(z.union([__stacktapeSharedZod173, __stacktapeSharedZod174, __stacktapeSharedZod175, __stacktapeSharedZod184, __stacktapeSharedZod185, __stacktapeSharedZod186, __stacktapeSharedZod190, __stacktapeSharedZod191, __stacktapeSharedZod192, __stacktapeSharedZod207]).describe("Events that start a run. They all invoke the workflow asynchronously. HTTP API, load balancer, AppSync, WebSocket\nand function URL events wait for a response, so a workflow cannot use them: start a run from a function instead.")).optional().describe("#### Events that start a run: schedules, event bus events, queues, file uploads and other asynchronous events.\n\n---\n\nHTTP API, load balancer, AppSync, WebSocket and function URL events wait for a response, so a workflow cannot use\nthem. Start the run from a function behind the API instead (`connectTo` the workflow).\n\nQueue and stream events (`sqs`, `kinesis-stream`, `dynamo-db-stream`, `kafka-topic`) need `runTimeout` of 1,800\nseconds or less, because AWS caps runs started by an event source mapping at 30 minutes.").optional(),
        "environment": __stacktapeSharedZod24.describe("#### Environment variables available to the workflow.\n\n---\n\nVariables from `connectTo` are added automatically. A run keeps the variables of the deploy that started it: a run\nthat waits for a week wakes up with the values it started with, not with the values of a later deploy.").optional(),
        "runtime": z.enum(["nodejs22.x","nodejs24.x","python3.13","python3.14"]).optional().describe("#### The language runtime.\n\n---\n\nDurable workflows support Node.js 22 and 24 and Python 3.13 and 3.14. Stacktape picks the runtime from the\nentry file when you leave this out.").optional(),
        "architecture": __stacktapeSharedZod209.describe("#### Processor architecture: `x86_64` (default) or `arm64` (Graviton, ~20% cheaper).\n\n---").default("x86_64"),
        "memory": __stacktapeSharedZod27.describe("#### Memory in MB (128 - 10,240). Also determines CPU power.\n\n---").default(1024),
        "timeout": __stacktapeSharedZod27.describe("#### How long one invocation may run, in seconds (at most 1,800).\n\n---\n\nA run is made of invocations. Each invocation replays the finished steps from their recorded results and runs\nsteps until the workflow waits or ends. This limit applies to one invocation, not to the whole run: a run that\nwaits for three days still needs only a few seconds per invocation. For the whole run, see `runTimeout`.").default(300),
        "runTimeout": __stacktapeSharedZod27.describe("#### How long a whole run may last, in seconds, waits included.\n\n---\n\nAt most 31,622,400 seconds (366 days), which is also the default: waiting costs nothing, and a short limit would\nend long waits without warning. A run that exceeds it ends as timed out and raises an alert.\n\nSet it to 1,800 seconds or less to use queue and stream events (`sqs`, `kinesis-stream`, `dynamo-db-stream`,\n`kafka-topic`).\n\nYou can change it later; the deploy updates the workflow in place.").default(31622400),
        "historyRetentionDays": __stacktapeSharedZod27.describe("#### How many days AWS keeps the history of a finished run (1 - 90).\n\n---\n\nThe history holds each step's input, output and errors. The Console and `stacktape workflow` commands read it from\nyour AWS account. A failed run keeps its id until its history expires.").default(14),
        "joinDefaultVpc": __stacktapeSharedZod11.describe("#### Connects the workflow to your VPC so it can reach databases, Redis, and other VPC-only resources.\n\n---\n\nThe workflow loses direct internet access, the same as a function in the VPC.").default(false),
        "tags": __stacktapeSharedZod28.describe("#### Additional tags for the workflow's function.\n\n---\n\nTags help with cost tracking in AWS Cost Explorer. Up to 50 tags.").optional(),
        "logging": z.object({
          "disabled": __stacktapeSharedZod211,
          "retentionDays": __stacktapeSharedZod212,
          "logForwarding": __stacktapeSharedZod107,
          "logClass": __stacktapeSharedZod108 }).strict()
        .optional().describe("#### Logging settings: retention and log forwarding.\n\n---\n\nLogs are sent to CloudWatch, the same as for a function.").optional(),
        "reservedConcurrency": __stacktapeSharedZod27.describe("#### How many invocations of this workflow may run at the same time.\n\n---\n\nLambda throttles invocations above the limit and retries them later.").optional(),
        "layers": __stacktapeSharedZod5.describe("#### Lambda layer ARNs to attach (max 5).").optional(),
        "alarms": z.array(z.object({
          "trigger": z.union([__stacktapeSharedZod215, __stacktapeSharedZod216, z.object({
              "type": z.literal("durable-workflow-failed-runs").describe("#### Fires when a run of the workflow fails.\n\n---\n\nEvery durable workflow has this alarm without any configuration. Define it yourself to add notification channels\nor change its evaluation; your definition replaces the built-in one.\n\nIt counts failed runs from Lambda's `DurableExecutionFailed` metric and from a check of the workflow's runs once a\nminute, because AWS doesn't emit the metric for every failed run. It stays in alarm until five minutes pass without\na failed run (`evaluationPeriods` defaults to 5 here), so a burst of failures is one notification. The check counts\na run up to about three minutes after it ends, so `evaluationPeriods` is at least 5 and `period` stays 60.") }).strict()
            .describe("#### Triggers an alarm when a run of the durable workflow fails."), z.object({
              "type": z.literal("durable-workflow-timed-out-runs").describe("#### Fires when a run of the workflow exceeds its `runTimeout`.\n\n---\n\nEvery durable workflow has this alarm without any configuration. Define it yourself to add notification channels\nor change its evaluation; your definition replaces the built-in one.\n\nLike `durable-workflow-failed-runs`, it counts runs from both the `DurableExecutionTimedOut` metric and the check\nonce a minute, and stays in alarm until five minutes pass without a timed-out run. `evaluationPeriods` is at least 5\nand `period` stays 60.") }).strict()
            .describe("#### Triggers an alarm when a run of the durable workflow exceeds its run timeout.")]),
          "evaluation": __stacktapeSharedZod82,
          "notificationChannels": __stacktapeSharedZod88,
          "includeInHistory": __stacktapeSharedZod89,
          "description": __stacktapeSharedZod90 }).strict()
        ).optional().describe("#### Alarms on the workflow's runs and invocations.\n\n---\n\nFailed and timed-out runs raise an alert without any configuration: each workflow has built-in\n`durable-workflow-failed-runs` and `durable-workflow-timed-out-runs` alarms. Define one of them here to add\nnotification channels; your definition replaces the built-in one. `lambda-error-rate` and `lambda-duration` watch\nsingle invocations.").optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5.describe("#### Global alarm names to exclude from this workflow.").optional(),
        "storage": __stacktapeSharedZod27.describe("#### Temporary disk space in MB at `/tmp` (512 - 10,240).\n\n---").default(512),
        "volumeMounts": z.array(z.union([z.object({
            "type": __stacktapeSharedZod218,
            "properties": z.object({
              "efsFilesystemName": __stacktapeSharedZod219,
              "rootDirectory": __stacktapeSharedZod220,
              "mountPath": __stacktapeSharedZod221 }).strict()
            .describe("#### Properties for the EFS volume mount.") }).strict()
          , __stacktapeSharedZod223])).optional().describe("#### Persistent storage volumes (EFS or S3 Files) mounted into the workflow.\n\n---\n\nRequires `joinDefaultVpc: true`.").optional(),
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Background work written as named steps that survives crashes, deploys and long waits.\n\n---\n\nA durable workflow is a Lambda function that runs on AWS Lambda durable functions. You write the steps with AWS's\ndurable execution SDK (`@aws/durable-execution-sdk-js` for Node.js). AWS records each finished step, so after a crash,\na deploy or a wait of up to a year the run continues with the next step instead of starting over.\n\nStacktape deploys the workflow with the rest of your app and starts every run on the `stp-live` alias. A run keeps\nthe code and the environment variables of the deploy that started it, also across fast deploys. A run that sleeps\nfor a week wakes up on the code it started with. A failed or timed-out run raises an alert.\n\nStart runs from your app with `connectTo`, from a schedule, or from any asynchronous event.\n\n**Example (YAML):**\n\n```yaml\nresources:\n  onboarding:\n    type: durable-workflow\n    properties:\n      packaging:\n        type: js-bundle\n        properties:\n          entryfilePath: src/workflows/onboarding.ts\n  api:\n    type: function\n    properties:\n      packaging:\n        type: js-bundle\n        properties:\n          entryfilePath: src/api.ts\n      connectTo:\n        - onboarding\n```\n\n**Example (TypeScript):**\n\n```ts\nimport { DurableWorkflow, LambdaFunction, defineConfig } from 'stacktape';\n\nexport default defineConfig(() => {\n  const onboarding = new DurableWorkflow({\n    packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/workflows/onboarding.ts' } }\n  });\n  const api = new LambdaFunction({\n    packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/api.ts' } },\n    connectTo: [onboarding]\n  });\n  return { resources: { onboarding, api } };\n});\n```"), z.object({
      "type": z.literal("email-sender"),
      "properties": z.object({
        "identity": __stacktapeSharedZod0.describe("#### Domain or email address to verify as an SES sending identity.\n\n---\n\nUse a domain such as `example.com` to send from any address on that domain, or an exact address such as\n`billing@example.com` when you only control that mailbox."),
        "manageIdentity": __stacktapeSharedZod11.describe("#### Whether Stacktape owns the SES identity.\n\n---\n\nKeep the default for the simplest setup and automatic reuse between projects and stages. Set this to `false`\nonly when the identity is managed outside Stacktape.").default(true),
        "configurationSetName": __stacktapeSharedZod1.describe("#### Existing SES configuration-set name.\n\n---\n\nOnly applies when `manageIdentity` is `false`. Omit it when applications send without a configuration set.").optional() }).strict()
    }).strict()
    .describe("#### Verified Amazon SES sender identity shared safely across projects and stages.\n\n---\n\nStacktape creates and protects the domain or email identity once per AWS account and region. Connecting a workload\ngrants only email-sending permissions and injects the identity, identity ARN, region, and configuration-set name."), z.object({
      "type": z.literal("edge-lambda-function"),
      "properties": z.object({
        "packaging": __stacktapeSharedZod157.describe("#### How the function code is packaged and deployed."),
        "runtime": z.enum(["nodejs18.x","nodejs20.x","nodejs22.x","nodejs24.x","python3.10","python3.11","python3.12","python3.13","python3.14","python3.8","python3.9"]).optional().describe("#### Lambda runtime. Auto-detected from file extension. Edge functions support Node.js and Python only.").optional(),
        "memory": __stacktapeSharedZod27.describe("#### Memory in MB. Max depends on event type: viewer events = 128 MB, origin events = 10,240 MB.").default(128),
        "timeout": __stacktapeSharedZod27.describe("#### Timeout in seconds, up to 30 for both viewer and origin events.").default(3),
        "connectTo": __stacktapeSharedZod5.describe("#### Grant access to other resources in your stack (IAM permissions only — no env vars or VPC access).\n\n---\n\nEdge Lambda functions **cannot** use environment variables or connect to VPC resources.\n`connectTo` only sets up IAM permissions (e.g., S3 bucket access, DynamoDB, SES).").optional(),
        "iamRoleStatements": __stacktapeSharedZod225.describe("#### Custom IAM policy statements for fine-grained AWS permissions beyond what `connectTo` provides.").optional(),
        "logging": __stacktapeSharedZod214.describe("#### Logging config. Logs are sent to CloudWatch **in the region where the function executed** (not your stack region).").optional() }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Lambda function that runs at CDN edge locations for request/response manipulation.\n\n---\n\nRuns on CloudFront events (viewer request, origin request, etc.) to modify headers, rewrite URLs,\nimplement A/B testing, or add auth checks at the edge. Referenced from CDN `edgeFunctions` config."), z.object({
      "type": z.literal("efs-filesystem"),
      "properties": z.object({
        "backupEnabled": __stacktapeSharedZod11.describe("#### Enable daily automatic backups with 35-day retention. Incremental (only changes are copied).").optional(),
        "throughputMode": z.enum(["bursting","elastic","provisioned"]).optional().describe("#### How throughput scales with your workload.\n\n---\n\n- **`elastic`** (recommended): Auto-scales throughput. Best for spiky workloads (web apps, CI/CD).\n- **`provisioned`**: Fixed throughput you set via `provisionedThroughputInMibps`. Best for steady high-throughput workloads.\n- **`bursting`**: Throughput scales with storage size (50 KiB/s per GiB). Can run out of burst credits.").default("elastic"),
        "provisionedThroughputInMibps": __stacktapeSharedZod27.describe("#### Guaranteed throughput in MiB/s. Required when `throughputMode` is `provisioned`.\n\n---\n\nE.g., `100` = 100 MiB/s. Additional fees apply based on the provisioned amount. Can be changed anytime.").optional() }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Shared file storage that multiple containers can read/write simultaneously.\n\n---\n\nPersistent, elastic (grows/shrinks automatically), and accessible from any container in your stack\nvia `volumeMounts`. Use for shared uploads, CMS media, ML model files, or anything that needs to\nsurvive container restarts. Pay only for storage used (~$0.30/GB/month for standard access).\n\n**Example (YAML):**\n\n```yaml\nresources:\n  sharedStorage:\n    type: efs-filesystem\n    properties:\n      backupEnabled: true\n      throughputMode: elastic\n  apiWorkload:\n    type: multi-container-workload\n    properties:\n      containers:\n        - name: api-container\n          packaging:\n            type: prebuilt-image\n            properties:\n              image: my-repo/my-api\n          volumeMounts:\n            - type: efs\n              properties:\n                efsFilesystemName: sharedStorage\n                mountPath: /data\n      resources:\n        cpu: 1\n        memory: 2048\n```\n\n**Example (TypeScript):**\n\n```ts\nimport { EfsFilesystem, MultiContainerWorkload, defineConfig } from 'stacktape';\n\nexport default defineConfig(() => {\n  const sharedStorage = new EfsFilesystem({\n    backupEnabled: true,\n    throughputMode: 'elastic'\n  });\n\n  const apiWorkload = new MultiContainerWorkload({\n    containers: [\n      {\n        name: 'api-container',\n        packaging: { type: 'prebuilt-image', properties: { image: 'my-repo/my-api' } },\n        volumeMounts: [\n          { type: 'efs', properties: { efsFilesystemName: 'sharedStorage', mountPath: '/data' } }\n        ]\n      }\n    ],\n    resources: { cpu: 1, memory: 2048 }\n  });\n\n  return { resources: { sharedStorage, apiWorkload } };\n});\n```"), z.object({
      "type": __stacktapeSharedZod201,
      "properties": z.object({
        "eventSourceName": __stacktapeSharedZod1.describe("#### Partner event source name. Only needed for receiving events from third-party SaaS integrations.").optional(),
        "archivation": z.object({
          "enabled": __stacktapeSharedZod10.describe("#### Enable event archiving. Disabling deletes the archive.").default(false),
          "retentionDays": __stacktapeSharedZod27.describe("#### Days to keep archived events. Omit to keep indefinitely.").optional() }).strict()
        .optional().describe("#### Archive events to store and replay them later. Useful for debugging, testing, or error recovery.").optional() }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Central event bus for decoupling services. Publish events and trigger functions, queues, or batch jobs.\n\n---\n\nUse to build event-driven architectures where producers and consumers are independent.\nFunctions, batch jobs, and other resources can subscribe to specific event patterns.\n\n---\n\n**Example (YAML):**\n\n```yaml\nresources:\n  orderEvents:\n    type: event-bus\n  orderProcessor:\n    type: function\n    properties:\n      packaging:\n        type: js-bundle\n        properties:\n          entryfilePath: src/process-order.ts\n      events:\n        - type: event-bus\n          properties:\n            eventBusName: orderEvents\n            eventPattern:\n              source:\n                - my.orders\n```\n\n**Example (TypeScript):**\n\n```ts\nimport { EventBus, LambdaFunction, defineConfig } from 'stacktape';\n\nexport default defineConfig(() => {\n  const orderEvents = new EventBus({});\n\n  const orderProcessor = new LambdaFunction({\n    packaging: {\n      type: 'js-bundle',\n      properties: { entryfilePath: 'src/process-order.ts' }\n    },\n    events: [\n      {\n        type: 'event-bus',\n        properties: {\n          eventBusName: 'orderEvents',\n          eventPattern: { source: ['my.orders'] }\n        }\n      }\n    ]\n  });\n\n  return { resources: { orderEvents, orderProcessor } };\n});\n```"), z.object({
      "type": z.literal("hosting-bucket"),
      "properties": z.object({
        "uploadDirectoryPath": __stacktapeSharedZod0.describe("#### Path to the build output directory (e.g., `dist`, `build`, `out`).\n\n---\n\nThis folder's contents are uploaded to the bucket on every deploy."),
        "build": __stacktapeSharedZod310.describe("#### Build command that produces the files to upload (e.g., `npm run build`).\n\n---\n\nRuns during the packaging phase, in parallel with other resources. Bundle size is shown in deploy logs.").optional(),
        "dev": __stacktapeSharedZod310.describe("#### Dev server command for local development (e.g., `npm run dev`, `vite`).\n\n---\n\nUsed by `stacktape dev`.").optional(),
        "excludeFilesPatterns": __stacktapeSharedZod5.describe("#### Glob patterns for files to skip during upload (relative to `uploadDirectoryPath`).").optional(),
        "hostingContentType": __stacktapeSharedZod112.describe("#### Optimizes caching and routing for your type of frontend app.\n\n---\n\n- **`single-page-app`**: For React, Vue, Angular, or any SPA built with Vite/Webpack.\n  Enables client-side routing (e.g., `/about` serves `index.html`). HTML is never browser-cached;\n  hashed assets (`.js`, `.css`) are cached forever.\n\n- **`static-website`** (default): For multi-page static sites. All files are CDN-cached\n  but never browser-cached, so users always see the latest content after a deploy.\n\n- **`astro-static-website`** / **`sveltekit-static-website`** / **`nuxt-static-website`**:\n  Framework-specific presets that cache hashed build assets (`_astro/`, `_app/`, `_nuxt/`)\n  indefinitely while keeping HTML fresh.\n\n- **`gatsby-static-website`**: Gatsby-specific caching following their recommendations.\n\nYou can override any preset's behavior using `fileOptions`."),
        "customDomains": __stacktapeSharedZod69.describe("#### Custom domains (e.g., `www.example.com`). Stacktape auto-creates DNS records and TLS certificates.\n\n---\n\nYour domain must be added as a Route53 hosted zone in your AWS account first.").optional(),
        "disableUrlNormalization": __stacktapeSharedZod62,
        "edgeFunctions": __stacktapeSharedZod66.describe("#### Run edge functions on CDN requests/responses (URL rewrites, auth, A/B testing).\n\n---\n\n- `onRequest`: Before cache lookup and before forwarding to the bucket.\n- `onResponse`: Before returning the response to the client.").optional(),
        "errorDocument": __stacktapeSharedZod74.optional(),
        "indexDocument": __stacktapeSharedZod76,
        "injectEnvironment": __stacktapeSharedZod24.describe("#### Inject deploy-time values into HTML files as `window.STP_INJECTED_ENV.VARIABLE_NAME`.\n\n---\n\nUseful for making API URLs, User Pool IDs, and other dynamic values\navailable to your frontend JavaScript without rebuilding.\n\nFor example, the browser can read an injected `API_URL` with `window.STP_INJECTED_ENV.API_URL`.\nThese values are public because they are written into the HTML.").optional(),
        "writeDotenvFilesTo": __stacktapeSharedZod1.describe("#### Write deploy-time values to a `.env` file in the specified directory.\n\n---\n\nMerges with existing `.env` content if the file already exists.").optional(),
        "useFirewall": __stacktapeSharedZod1.describe("#### Name of a `web-app-firewall` resource to protect this site. Must have `scope: cdn`.").optional(),
        "fileOptions": __stacktapeSharedZod111.describe("#### Set HTTP headers (e.g., `Cache-Control`) for files matching specific patterns.").optional(),
        "routeRewrites": z.array(z.object({
          "path": __stacktapeSharedZod50,
          "routePrefix": __stacktapeSharedZod51,
          "routeTo": z.union([__stacktapeSharedZod52, __stacktapeSharedZod54, __stacktapeSharedZod56, z.object({
              "type": __stacktapeSharedZod57,
              "properties": z.object({
                "domainName": __stacktapeSharedZod58,
                "protocol": __stacktapeSharedZod59.default("HTTPS"),
                "port": __stacktapeSharedZod60 }).strict()
            }).strict()
            .describe("#### Serve the matching requests from any other domain."), __stacktapeSharedZod63]).optional().describe("#### Where to send matching requests. Can be a bucket, API Gateway, load balancer, Lambda, or external domain.\n\n---\n\nIf not set, requests go to the default origin (the resource this CDN is attached to).").optional(),
          "cachingOptions": __stacktapeSharedZod64,
          "forwardingOptions": __stacktapeSharedZod65,
          "edgeFunctions": __stacktapeSharedZod67 }).strict()
        ).optional().describe("#### Route specific URL patterns to different origins (e.g., `/api/*` → a Lambda function).\n\n---\n\nEvaluated in order; first match wins. Unmatched requests go to the bucket.").optional() }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Host a static website (React, Vue, Astro, etc.) on S3 + CloudFront CDN.\n\n---\n\nCombines S3 storage with a global CDN for fast, cheap, and scalable static site hosting.\nIncludes build step, custom domains, caching presets, and environment injection."), z.object({
      "type": __stacktapeSharedZod200,
      "properties": z.object({
        "routeSelectionExpression": __stacktapeSharedZod1.describe("#### Expression used to choose a route from each JSON message.\n\n---\n\nThe default expects messages such as `{ \"action\": \"sendMessage\" }`. Change this only when your client already\nuses a different field."),
        "customDomains": __stacktapeSharedZod69.describe("#### Custom domains such as `realtime.example.com`.\n\n---\n\nStacktape uses the root mapping, so clients connect to `wss://realtime.example.com` without a stage suffix. A\nWebSocket custom domain cannot also be attached to an HTTP or REST API Gateway in the same AWS account and region.").optional(),
        "logging": z.object({
          "disabled": __stacktapeSharedZod11.describe("#### Disable gateway access logs.").default(false),
          "retentionDays": __stacktapeSharedZod101.describe("#### How many days to keep gateway access logs.").default(30),
          "logForwarding": __stacktapeSharedZod107,
          "logClass": __stacktapeSharedZod108 }).strict()
        .optional().describe("#### Access-log settings.\n\n---\n\nJSON access logs are enabled by default and can be viewed with `stacktape logs` and in Console.").optional() }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Managed, pay-per-use WebSocket API for real-time applications.\n\n---\n\nRoutes connections and messages to Lambda functions. Stacktape creates a stable `default` stage and injects the\nconnection-management endpoint into route handlers automatically."), z.object({
      "type": __stacktapeSharedZod176,
      "properties": z.object({
        "capacityMode": z.enum(["ON_DEMAND","PROVISIONED"]).optional().describe("#### How the stream scales.\n\n---\n\n- **`ON_DEMAND`**: Auto-scales, pay per GB. Recommended for most use cases.\n- **`PROVISIONED`**: You choose a fixed number of shards (1 MB/s write, 2 MB/s read each). More predictable costs.").default("ON_DEMAND"),
        "shardCount": __stacktapeSharedZod27.describe("#### Number of shards. Only used when `capacityMode` is `PROVISIONED`.\n\n---\n\nEach shard: 1 MB/s write (1,000 records/s), 2 MB/s read (shared across consumers).").default(1),
        "retentionPeriodHours": __stacktapeSharedZod27.describe("#### How long records stay in the stream (hours). Range: 24–8,760 (365 days). Beyond 24h costs extra.").default(24),
        "encryption": z.object({
          "enabled": __stacktapeSharedZod10.describe("#### Enable server-side encryption.").default(false),
          "kmsKeyArn": __stacktapeSharedZod1.describe("#### ARN of your own KMS key. If omitted, uses the AWS-managed `alias/aws/kinesis` key (no extra cost).").optional() }).strict()
        .optional().describe("#### Encrypt data at rest using a KMS key.").optional(),
        "enableEnhancedFanOut": __stacktapeSharedZod11.describe("#### Deprecated: has no effect. Set `autoCreateConsumer: true` on a function's trigger instead.\n\n---\n\nThis property never changed the deployed stream and is ignored; Stacktape prints a deprecation warning when it is\nset. To give a function its own enhanced fan-out consumer with dedicated 2 MB/s read throughput per shard, set\n`autoCreateConsumer: true` (or `consumerArn`) on its `kinesis-stream` trigger, as in the examples below.").default(false) }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Real-time data stream for ingesting high-volume events (logs, clickstreams, IoT, analytics).\n\n---\n\nContinuously captures data from many producers. Consumers (Lambda functions, etc.) process records in order.\nUse when you need real-time processing with sub-second latency, not just async messaging (use SQS for that)."), z.object({
      "type": z.literal("kafka-cluster"),
      "properties": z.object({
        "dev": __stacktapeSharedZod302.describe("#### Development-mode behavior.\n\n---\n\nStacktape does not emulate Kafka locally and does not deploy this costly cluster during `stacktape dev` by\ndefault. Set `remote: true` only when the dev session should use a cluster deployed in AWS.").optional() }).strict()
      .optional().describe("").optional() }).strict()
    .describe("#### Cost warning: an MSK Serverless cluster has a substantial always-on charge.\n\n---\n\nAWS's US East (Ohio) pricing example charges about **$0.75 per cluster-hour**, or **$558 for a 31-day month**,\nbefore partition, data-transfer, storage, Lambda invocation/duration, or PrivateLink charges. Every deployed stage creates and\npays for its own cluster. Prefer SQS or Kinesis unless Kafka protocol compatibility is a real requirement.\n\nCreates an Amazon MSK Serverless cluster with IAM authentication. Stacktape chooses the VPC, subnets, and secure\nnetworking defaults; there are no broker sizes or capacity settings to manage.\n\nKafka topics are deliberately not deployment resources. Create them with a Kafka AdminClient after deployment.\nWorkloads connected with `connectTo` receive the cluster ARN, name, and IAM bootstrap brokers and are permitted to\ncreate and use topics, but not to alter or delete existing topics."), z.object({
      "type": z.literal("mongo-db-atlas-cluster"),
      "properties": z.object({
        "diskSizeGB": __stacktapeSharedZod27.describe("#### Disk size in GB. Not available for shared tiers (M2/M5). M10+ auto-scales storage by default.").optional(),
        "clusterTier": z.enum(["M10","M100","M140","M2","M20","M200","M200 Low-CPU (R200)","M200_NVME","M30","M300","M300 Low-CPU (R300)","M40","M40 Low-CPU (R40)","M400","M400 Low-CPU (R400)","M400_NVME","M40_NVME","M5","M50","M50 Low-CPU (R50)","M50_NVME","M60","M60 Low-CPU (R60)","M60_NVME","M700","M700 Low-CPU (R700)","M80","M80 Low-CPU (R80)","M80_NVME"]).describe("#### Instance size. M2/M5 = shared (cheapest). M10+ = dedicated (more features, auto-scaling, backups)."),
        "version": z.enum(["5.0","6.0","7.0"]).optional().describe("#### MongoDB engine version.").default("7.0"),
        "numShards": __stacktapeSharedZod27.describe("#### Number of shards. More than 1 enables sharded mode for horizontal scaling. Requires M30+.").default(1),
        "replication": z.object({
          "numAnalyticsNodes": __stacktapeSharedZod27.describe("#### Read-only nodes for long-running analytics queries. Prevents impact on primary workload performance.").optional(),
          "numElectableNodes": z.union([__stacktapeSharedZod31, __stacktapeSharedZod98, __stacktapeSharedZod100]).optional().describe("#### Nodes that can become primary. More = better redundancy. Must be odd.").default(3),
          "numReadOnlyNodes": __stacktapeSharedZod27.describe("#### Read-only replica nodes for scaling read throughput.").optional() }).strict()
        .optional().describe("#### Node count configuration: electable, read-only, and analytics nodes. Default: 3 electable nodes.").optional(),
        "enableBackups": __stacktapeSharedZod11.describe("#### Enable daily snapshots (18:00 UTC). M10+ only — M2/M5 get automatic snapshots with different rules.").optional(),
        "enablePointInTimeRecovery": __stacktapeSharedZod11.describe("#### Restore to any second within the last 7 days. Requires `enableBackups: true` and M10+.").optional(),
        "biConnector": z.object({
          "readPreference": z.enum(["analytics","primary","secondary"]).optional().describe("#### Which node type the BI Connector reads from. Use `analytics` to avoid impacting production queries.").optional(),
          "enabled": __stacktapeSharedZod10.describe("#### Enable the BI Connector for SQL-based access.").default(false) }).strict()
        .optional().describe("#### BI Connector for SQL-based access to MongoDB data. CPU-intensive — may degrade M10/M20 performance.").optional(),
        "autoScaling": z.object({
          "minClusterTier": __stacktapeSharedZod311.describe("#### Lowest tier the cluster can scale down to. Prevents unexpected cost increases from always scaling up.").optional(),
          "maxClusterTier": __stacktapeSharedZod311.describe("#### Highest tier the cluster can scale up to. Set a ceiling to control maximum costs.").optional(),
          "disableDiskScaling": __stacktapeSharedZod11.describe("#### Prevent automatic disk expansion. By default, storage grows when usage hits 90%. Storage never scales down.").optional(),
          "disableScaleDown": __stacktapeSharedZod11.describe("#### Prevent automatic scale-down. The cluster can only scale up, never back down to a smaller tier.").optional() }).strict()
        .optional().describe("#### Auto-scale tier and/or storage based on CPU/memory usage. Set min/max tier to control costs.\n\n---\n\nScales up when CPU or memory exceeds 75% for 1 hour. Scales down when both are below 50% for 24 hours.").optional(),
        "adminUserCredentials": z.object({
          "userName": __stacktapeSharedZod0.describe("#### Name of the admin user"),
          "password": __stacktapeSharedZod0.describe("#### Password for the admin user") }).strict()
        .optional().describe("#### Admin user for direct database access (e.g., from your local machine or admin tools).\n\n---\n\nNot required for app-to-database access via `connectTo` — that's handled automatically.").optional() }).strict()
    }).strict()
    .describe("#### Managed MongoDB database (Atlas) deployed into your AWS account and managed within your stack.\n\n---\n\nDocument database with flexible schemas — great for content management, user profiles, catalogs, and apps\nwhere your data model evolves. Starts at M2 (shared, ~$9/month) or M10 (dedicated, ~$57/month)."), z.object({
      "type": __stacktapeSharedZod261,
      "properties": z.object({
        "interface": __stacktapeSharedZod35.describe("#### `internet` (public) or `internal` (VPC-only).").default("internet"),
        "customDomains": __stacktapeSharedZod38,
        "listeners": z.array(z.object({
          "protocol": __stacktapeSharedZod312.describe("#### `TCP` (raw) or `TLS` (encrypted). TLS requires a certificate (auto-created with `customDomains` or via `customCertificateArns`)."),
          "port": __stacktapeSharedZod23.describe("#### Port this listener accepts traffic on."),
          "customCertificateArns": __stacktapeSharedZod5.describe("#### ARNs of your own ACM certificates. Not needed if using `customDomains` or TCP protocol.").optional(),
          "whitelistIps": __stacktapeSharedZod40 }).strict()
        ).describe("#### Listeners define which ports and protocols (TCP/TLS) this load balancer accepts traffic on.") }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### TCP/TLS load balancer for non-HTTP traffic (MQTT, game servers, custom protocols).\n\n---\n\nHandles millions of connections with ultra-low latency. Use when you need raw TCP/TLS\ninstead of HTTP routing. Does not support CDN, firewall, or gradual deployments.\n\n**Example (YAML):**\n\n```yaml\nresources:\n  gameTrafficLb:\n    type: network-load-balancer\n    properties:\n      interface: internet\n      listeners:\n        - protocol: TCP\n          port: 9000\n\n  gameServer:\n    type: multi-container-workload\n    properties:\n      resources:\n        cpu: 0.5\n        memory: 1024\n      containers:\n        - name: udp-game-server\n          packaging:\n            type: js-bundle\n            properties:\n              entryfilePath: src/server.ts\n          environment:\n            - name: PORT\n              value: 9000\n          events:\n            - type: network-load-balancer\n              properties:\n                containerPort: 9000\n                loadBalancerName: gameTrafficLb\n                listenerPort: 9000\n```\n\n**Example (TypeScript):**\n\n```ts\nimport { NetworkLoadBalancer, MultiContainerWorkload, defineConfig } from 'stacktape';\n\nexport default defineConfig(() => {\n  const gameTrafficLb = new NetworkLoadBalancer({\n    interface: 'internet',\n    listeners: [{ protocol: 'TCP', port: 9000 }]\n  });\n\n  const gameServer = new MultiContainerWorkload({\n    resources: { cpu: 0.5, memory: 1024 },\n    containers: [\n      {\n        name: 'udp-game-server',\n        packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/server.ts' } },\n        environment: { PORT: 9000 },\n        events: [\n          {\n            type: 'network-load-balancer',\n            properties: { containerPort: 9000, loadBalancerName: 'gameTrafficLb', listenerPort: 9000 }\n          }\n        ]\n      }\n    ]\n  });\n\n  return { resources: { gameTrafficLb, gameServer } };\n});\n```"), z.object({
      "type": z.literal("nextjs-web"),
      "properties": z.object({
        "appDirectory": __stacktapeSharedZod0.describe("#### Directory containing your `next.config.js`. For monorepos, point to the Next.js workspace."),
        "serverLambda": z.object({
          "memory": __stacktapeSharedZod231,
          "timeout": __stacktapeSharedZod232,
          "logging": __stacktapeSharedZod234,
          "joinDefaultVpc": __stacktapeSharedZod11.describe("#### Connect to VPC resources (databases, Redis). **Warning:** function loses direct internet access.\n\n---\n\nS3 and DynamoDB remain accessible via auto-created VPC endpoints.").optional(),
          "runtime": __stacktapeSharedZod235,
          "reservedConcurrency": __stacktapeSharedZod236 }).strict()
        .optional().describe("#### Customize the SSR Lambda function (memory, timeout, VPC, logging).").optional(),
        "warmServerInstances": __stacktapeSharedZod27.describe("#### Number of Lambda instances to keep warm (pre-initialized) to reduce cold starts.\n\n---\n\nA separate \"warmer\" function periodically pings the SSR Lambda. Not available with `useEdgeLambda: true`.").default(0),
        "useEdgeLambda": __stacktapeSharedZod11.describe("#### Run SSR at CloudFront edge locations for lower latency worldwide.\n\n---\n\n**Trade-offs:** Slower deploys, no `warmServerInstances`, no response streaming.").default(false),
        "buildCommand": __stacktapeSharedZod1.describe("#### Override the default `next build` command.").optional(),
        "dev": z.object({
          "command": __stacktapeSharedZod1.describe("#### Dev server command (e.g., `npm run dev`).").default("next dev") }).strict()
        .optional().describe("#### Dev server config for `stacktape dev`. Defaults to `next dev`.").optional(),
        "fileOptions": __stacktapeSharedZod240,
        "environment": __stacktapeSharedZod227,
        "releaseCommand": __stacktapeSharedZod228,
        "customDomains": __stacktapeSharedZod229,
        "useFirewall": __stacktapeSharedZod238,
        "streamingEnabled": __stacktapeSharedZod11.describe("#### Stream HTML as it renders. Lambda supports streamed responses up to 200 MB and buffered responses up to 6 MB.\n\n---\n\nNot compatible with `useEdgeLambda: true`.").default(false),
        "cdn": __stacktapeSharedZod241,
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Deploy a Next.js app with SSR on AWS Lambda, static assets on S3, and a CloudFront CDN.\n\n---\n\nHandles ISR (Incremental Static Regeneration), image optimization, and middleware out of the box.\nOptionally deploy to Lambda@Edge for lower latency or enable response streaming.\n\n**Example (YAML):**\n\n```yaml\nresources:\n  web:\n    type: nextjs-web\n    properties:\n      appDirectory: ./\n```\n\n**Example (TypeScript):**\n\n```ts\nimport { NextjsWeb, defineConfig } from 'stacktape';\n\nexport default defineConfig(() => {\n  const web = new NextjsWeb({\n    appDirectory: './'\n  });\n  return { resources: { web } };\n});\n```"), z.object({
      "type": z.literal("nuxt-web"),
      "properties": z.object({
        "appDirectory": __stacktapeSharedZod1.describe("#### Directory containing your `nuxt.config.ts`. For monorepos, point to the Nuxt workspace."),
        "buildCommand": __stacktapeSharedZod1.describe("#### Override the default `nuxt build` command.").optional(),
        "environment": __stacktapeSharedZod227,
        "releaseCommand": __stacktapeSharedZod228,
        "customDomains": __stacktapeSharedZod229,
        "serverLambda": __stacktapeSharedZod237,
        "useFirewall": __stacktapeSharedZod238,
        "dev": __stacktapeSharedZod239.describe("#### Dev server config for `stacktape dev`. Defaults to `nuxt dev`.").optional(),
        "fileOptions": __stacktapeSharedZod240,
        "cdn": __stacktapeSharedZod241,
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Deploy a Nuxt SSR app with Lambda (Nitro aws-lambda preset), S3 for static assets, and CloudFront CDN.\n\n---\n\nFor static-only Nuxt sites, use `hosting-bucket` with `hostingContentType: 'nuxt-static-website'` instead."), z.object({
      "type": z.literal("open-search-domain"),
      "properties": z.object({
        "version": z.enum(["1.0","1.1","1.2","1.3","2.11","2.13","2.15","2.17","2.3","2.5","2.7","2.9"]).optional().describe("#### Version for EBS compatibility checks. Stacktape omits `EngineVersion` from the domain, so this setting does not pin the deployed version."),
        "clusterConfig": z.object({
          "instanceType": __stacktapeSharedZod0.describe("#### Instance type for data nodes (e.g., `t3.medium.search`, `r6g.large.search`).\n\n---\n\nData nodes store data and handle queries. For production, pair with dedicated master nodes."),
          "instanceCount": __stacktapeSharedZod23.describe("#### Number of data nodes. More nodes = more storage capacity and query throughput."),
          "dedicatedMasterType": __stacktapeSharedZod1.describe("#### Instance type for dedicated master nodes (e.g., `m5.large.search`). Manages cluster state, not data.\n\n---\n\nRecommended for clusters with 3+ data nodes to prevent split-brain. Use an odd count (3, 5, or 7).").optional(),
          "dedicatedMasterCount": __stacktapeSharedZod27.describe("#### Number of dedicated master nodes. Must be odd (3, 5, or 7) for quorum.").optional(),
          "warmType": __stacktapeSharedZod1.describe("#### Instance type for warm (UltraWarm) nodes — cheaper storage for infrequently accessed data.\n\n---\n\nData on warm nodes is still searchable but with higher query latency. Great for retaining old logs\nor time-series data at lower cost.").optional(),
          "warmCount": __stacktapeSharedZod27.describe("#### Number of warm (UltraWarm) nodes for lower-cost storage of older data.").optional(),
          "multiAzDisabled": __stacktapeSharedZod11.describe("#### Disable Multi-AZ replication. Not recommended — reduces availability and data durability.\n\n---\n\nMulti-AZ is auto-enabled for clusters with 2+ nodes. It distributes nodes across availability zones\nso the cluster survives an AZ outage.").default(false),
          "standbyEnabled": __stacktapeSharedZod11.describe("#### Enable Multi-AZ with a standby AZ for highest availability (99.99% SLA).\n\n---\n\nDistributes nodes across 3 AZs with one as standby. The standby takes over instantly during failures\nwithout re-balancing. Requires: version 1.3+, 3 dedicated master + data nodes, GP3/SSD instances.").default(false) }).strict()
        .optional().describe("#### Instance types, counts, and cluster topology (data nodes, master nodes, warm storage).\n\n---\n\nDefaults to a single `m4.large.search` node if not specified.").optional(),
        "storage": z.object({
          "size": __stacktapeSharedZod23.describe("#### EBS volume size per data node in GiB. Min/max depends on instance type (typically 10–16,384 GiB)."),
          "iops": __stacktapeSharedZod27.describe("#### Provisioned IOPS per data node. GP3 volumes only.").default(3000),
          "throughput": __stacktapeSharedZod27.describe("#### Provisioned throughput per data node in MiB/s. GP3 volumes only.").default(125) }).strict()
        .optional().describe("#### EBS volume size, IOPS, and throughput per data node. Only for EBS-backed instance types.\n\n---\n\n`iops` and `throughput` settings only apply to GP3 volumes.").optional(),
        "userPool": __stacktapeSharedZod1.describe("#### Name of a `user-auth-pool` for OpenSearch Dashboards.\n\n---\n\nTo enable sign-in, override `CognitoOptions` with an identity pool ID and an IAM role ARN.\nStacktape omits the identity pool and supplies a policy ARN for the role.").optional(),
        "logging": z.object({
          "errorLogs": __stacktapeSharedZod313.describe("#### Error logs — script compilation errors, invalid queries, indexing issues, snapshot failures.").optional(),
          "searchSlowLogs": __stacktapeSharedZod313.describe("#### Search slow logs — queries exceeding thresholds you configure in OpenSearch index settings.").optional(),
          "indexSlowLogs": __stacktapeSharedZod313.describe("#### Indexing slow logs — indexing operations exceeding thresholds you configure in OpenSearch index settings.").optional() }).strict()
        .optional().describe("#### Stacktape creates a CloudWatch log group for each enabled type but publishes only one. Error logs take precedence over search slow logs, then indexing slow logs.").optional(),
        "accessibility": z.object({
          "accessibilityMode": z.enum(["internet","scoping-workloads-in-vpc","vpc"]).describe("#### How the domain can be reached.\n\n---\n\n- **`internet`**: Accessible from anywhere (still requires IAM credentials).\n- **`vpc`**: Only accessible from resources inside your VPC (functions with `joinDefaultVpc: true`, containers, batch jobs).\n- **`scoping-workloads-in-vpc`**: Like `vpc`, but also requires security-group access via `connectTo`.\n\n**Cannot be changed after creation** — switching between internet and VPC modes requires a new domain.").default("internet") }).strict()
        .optional().describe("#### Network access mode: public internet (default), VPC-only, or VPC with security-group scoping.\n\n---\n\nEven in `internet` mode, access requires IAM credentials. VPC modes add network-level isolation.\n**Warning:** you cannot switch between `internet` and `vpc`/`scoping-workloads-in-vpc` after creation.").optional() }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Managed search and analytics engine (OpenSearch/Elasticsearch compatible).\n\n---\n\nFull-text search, log analytics, and real-time dashboards. Use for search features in your app,\ncentralized logging, or time-series data analysis."), z.object({
      "type": z.literal("private-service"),
      "properties": z.object({
        "port": __stacktapeSharedZod27.describe("#### Port this service listens on. Injected as the `PORT` env var.").default(3000),
        "protocol": __stacktapeSharedZod260.describe("#### Protocol for metrics collection. Set to enable protocol-specific metrics (e.g., HTTP 5xx tracking).").optional(),
        "loadBalancing": z.object({
          "type": z.enum(["application-load-balancer","service-connect"]) }).strict()
        .optional().describe("#### How traffic reaches this service from other resources.\n\n---\n\n- **`service-connect`** (default, ~$0.50/mo): Direct container-to-container. Cheapest option.\n  Only reachable from other container-based resources in the stack.\n- **`application-load-balancer`** (~$18/mo): HTTP load balancer. Reachable from any VPC resource."),
        "packaging": __stacktapeSharedZod314,
        "environment": __stacktapeSharedZod315,
        "secrets": __stacktapeSharedZod316,
        "logging": __stacktapeSharedZod317,
        "resources": __stacktapeSharedZod318,
        "scaling": __stacktapeSharedZod319,
        "internalHealthCheck": __stacktapeSharedZod320,
        "stopTimeout": __stacktapeSharedZod321,
        "enableRemoteSessions": __stacktapeSharedZod322,
        "releaseCommand": __stacktapeSharedZod323,
        "volumeMounts": __stacktapeSharedZod324,
        "sideContainers": __stacktapeSharedZod325,
        "usePrivateSubnetsWithNAT": __stacktapeSharedZod284,
        "tracing": __stacktapeSharedZod326,
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Always-on container with a private endpoint, reachable only from other resources in your stack.\n\n---\n\nUse for internal APIs, microservices, or gRPC servers that shouldn't be publicly accessible.\nOther containers in the same stack can reach it by name (e.g., `http://myService:3000`)."), z.object({
      "type": __stacktapeSharedZod327,
      "properties": z.object({
        "engine": z.union([z.object({
            "type": z.literal("valkey-serverless"),
            "properties": z.object({
              "version": z.enum(["7","8","9"]).optional().describe("#### Valkey major version.\n\n---\n\nNew caches use the latest version. Without this property, an existing cache keeps the version it runs.\nVersions can only be upgraded.").optional(),
              "maxDataGb": __stacktapeSharedZod27.describe("#### Maximum stored data in GB. Caps the storage part of the bill.\n\n---\n\nWhen the cache reaches this size, Valkey evicts the least recently used keys **that have a TTL**. If no key has a\nTTL, writes fail with an out-of-memory error. Set TTLs on cached keys when you use this limit.\nWithout it, the cache grows up to 5,000 GB.").optional(),
              "maxEcpuPerSecond": __stacktapeSharedZod27.describe("#### Maximum ElastiCache Processing Units (ECPUs) per second. Caps the request part of the bill.\n\n---\n\nA simple `GET` or `SET` of up to 1 KB uses 1 ECPU; larger values and heavier commands use more.\nRequests above the limit are throttled (clients see higher latency or errors).\nWithout it, the cache scales up to 15,000,000 ECPUs per second. Minimum 1,000.").optional() }).strict()
            .optional().describe("").optional() }).strict()
          .describe("#### Valkey Serverless: no instances to size, scales automatically, billed per GB stored and per request.\n\n---\n\nHighly available across Availability Zones. Always runs in cluster mode (see `engine` for what that means for\nmulti-key commands). Connect on port 6379; port 6380 serves eventually consistent reads to clients that send\n`READONLY`."), z.object({
            "type": z.literal("valkey"),
            "properties": z.object({
              "version": z.enum(["7.2","8.0","8.1","8.2","9.0","9.1"]).optional().describe("#### Valkey version.\n\n---\n\nNew caches use the latest version. Without this property, an existing cache keeps the version it runs.\nVersions can only be upgraded.").optional(),
              "instanceSize": __stacktapeSharedZod328,
              "numReplicaNodes": __stacktapeSharedZod329,
              "enableAutomaticFailover": __stacktapeSharedZod330,
              "enableSharding": __stacktapeSharedZod331,
              "numShards": __stacktapeSharedZod332,
              "port": __stacktapeSharedZod333,
              "logging": z.object({
                "disabled": __stacktapeSharedZod334,
                "format": __stacktapeSharedZod335,
                "retentionDays": __stacktapeSharedZod135,
                "logForwarding": __stacktapeSharedZod107,
                "logClass": __stacktapeSharedZod108 }).strict()
              .optional().describe("#### Slow query logging. Sent to CloudWatch; view with `stacktape logs`.").optional() }).strict()
          }).strict()
          .describe("#### Node-based Valkey: fixed-size nodes billed per hour, compatible with every Redis client."), z.object({
            "type": __stacktapeSharedZod327,
            "properties": z.object({
              "version": z.enum(["6.0","6.2","7.0","7.1"]).describe("#### Redis OSS version the cache runs.\n\n---\n\nRequired so the version never changes implicitly. Caches created by Stacktape v3 without an explicit\n`engineVersion` run `6.2`."),
              "instanceSize": __stacktapeSharedZod328,
              "numReplicaNodes": __stacktapeSharedZod329,
              "enableAutomaticFailover": __stacktapeSharedZod330,
              "enableSharding": __stacktapeSharedZod331,
              "numShards": __stacktapeSharedZod332,
              "port": __stacktapeSharedZod333,
              "logging": z.object({
                "disabled": __stacktapeSharedZod334,
                "format": __stacktapeSharedZod335.default("json"),
                "retentionDays": __stacktapeSharedZod135,
                "logForwarding": __stacktapeSharedZod107,
                "logClass": __stacktapeSharedZod108 }).strict()
              .optional().describe("#### Slow query logging. Sent to CloudWatch; view with `stacktape logs`.").optional() }).strict()
          }).strict()
          .describe("#### Node-based Redis OSS: only for caches that already run Redis OSS.\n\n---\n\nAWS publishes no Redis OSS versions after 7.1, so new caches must use `valkey` or `valkey-serverless`.\nChange `type` to `valkey` to switch an existing cache in place: writes pause for a few seconds (longer without\nreplicas), the endpoint and data stay, and the switch cannot be reversed.")]).describe("#### Engine: which software runs the cache and how AWS runs it.\n\n---\n\n- **`valkey-serverless`**: Scales automatically, highly available across Availability Zones, no sizing decisions.\n  Billed per GB stored (minimum 100 MB, about $6/month when idle) plus per request. Cheapest for small datasets;\n  above roughly 150 MB of data a small `valkey` node costs less. Always runs in cluster mode: commands that touch\n  several keys (`MGET`, transactions, Lua scripts) must use keys in the same hash slot, so queue libraries such as\n  BullMQ need a hash-tag prefix like `{bull}`. Keyspace notifications are not supported.\n- **`valkey`**: Fixed-size nodes, billed per hour. Works with every Redis client and command pattern.\n- **`redis`**: Redis OSS nodes (versions up to 7.1). Kept for caches deployed before Valkey support.\n  Switch an existing cache to `valkey` in place (about 20 minutes): writes pause for a few seconds during the\n  switch (longer without replicas), the data and endpoint stay, and the switch cannot be reversed.\n\nSwitching between `valkey-serverless` and a node-based engine replaces the cache: it gets a new endpoint and loses\nits data. Stacktape refuses that change; delete the cache (or rename the resource) to recreate it."),
        "defaultUserPassword": __stacktapeSharedZod0.describe("#### Password of the `default` user. 16-128 printable ASCII characters.\n\n---\n\nClients connect as user `default` with this password; all traffic is encrypted in transit (TLS).\nAllowed special characters: `!`, `&`, `#`, `$`, `^`, `<`, `>`, `-`. Store the password in a secret and\nread it with `$Secret()`."),
        "accessibility": z.object({
          "accessibilityMode": z.enum(["scoping-workloads-in-vpc","vpc"]).describe("#### Who can connect to this cache.\n\n---\n\n- **`vpc`** (default): Any resource in the same VPC (functions with `joinDefaultVpc: true`, containers, batch jobs).\n- **`scoping-workloads-in-vpc`**: Only resources that list this cache in their `connectTo`.\n\nCaches don't have public IPs — you can't connect from your local machine directly.\nUse a bastion host for local access.").default("vpc") }).strict()
        .optional().describe("#### Network access control: `vpc` (default) or `scoping-workloads-in-vpc` (most restrictive).").optional(),
        "automatedBackupRetentionDays": __stacktapeSharedZod27.describe("#### Days to keep automated daily backups (snapshots). Set to 0 to disable. Maximum 35.").default(0),
        "dev": __stacktapeSharedZod302.describe("#### Dev mode: runs locally in Docker by default. Set `remote: true` to use the deployed cache.\n\n---\n\nThe local container runs the same engine family. For `valkey-serverless` it runs in cluster mode, so commands\nthat touch keys in different hash slots fail locally the same way they fail in AWS. Keyspace notifications still\nwork locally; use `remote: true` to verify behavior against the deployed cache.").optional() }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Managed Redis-compatible in-memory store (Amazon ElastiCache) for caching, sessions, queues, and real-time data.\n\n---\n\nRuns Valkey, the open-source continuation of Redis that AWS maintains. Valkey speaks the Redis protocol, so Redis\nclient libraries work unchanged. Choose how it runs with `engine.type`:\n- **`valkey-serverless`**: no instances to size, scales automatically, billed per stored GB and per request.\n  Created in about 2 minutes, compared with about 5 for node-based caches.\n- **`valkey`**: fixed-size nodes billed per hour. Full Redis compatibility, including multi-key commands across keys.\n- **`redis`**: Redis OSS nodes. Only for caches that already run Redis OSS; new caches use Valkey."), z.object({
      "type": z.literal("remix-web"),
      "properties": z.object({
        "appDirectory": __stacktapeSharedZod1.describe("#### Directory containing your `vite.config.ts` (or `remix.config.js`). For monorepos, point to the Remix workspace.").default("."),
        "buildCommand": __stacktapeSharedZod1.describe("#### Override the default `remix vite:build` command.").optional(),
        "environment": __stacktapeSharedZod227,
        "releaseCommand": __stacktapeSharedZod228,
        "customDomains": __stacktapeSharedZod229,
        "serverLambda": __stacktapeSharedZod237,
        "useFirewall": __stacktapeSharedZod238,
        "dev": __stacktapeSharedZod239.describe("#### Dev server config for `stacktape dev`. Defaults to `remix vite:dev`.").optional(),
        "fileOptions": __stacktapeSharedZod240,
        "cdn": __stacktapeSharedZod241,
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Deploy a Remix SSR app with Lambda for server rendering, S3 for static assets, and CloudFront CDN."), z.object({
      "type": z.literal("sns-topic"),
      "properties": z.object({
        "smsDisplayName": __stacktapeSharedZod1.describe("#### Sender name shown on SMS messages sent to subscribers (e.g., \"MyApp\"). Max 11 characters.").optional(),
        "fifoEnabled": __stacktapeSharedZod11.describe("#### Guarantees message order and exactly-once delivery. Use for financial transactions, sequential workflows.\n\n---\n\nFIFO topics can only deliver to FIFO SQS queues (not email, SMS, or HTTP).\nRequires either `contentBasedDeduplication: true` or a unique `MessageDeduplicationId` per message.").default(false),
        "contentBasedDeduplication": __stacktapeSharedZod11.describe("#### Automatically deduplicates messages based on content (SHA-256 hash) within a 5-minute window.\n\n---\n\nSaves you from generating a unique deduplication ID for each message. Requires `fifoEnabled: true`.").default(false) }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Pub/sub messaging: publish once, deliver to many subscribers (Lambda, SQS, email, SMS, HTTP).\n\n---\n\nServerless, pay-per-message. Use when one event needs to trigger multiple actions — e.g., order placed\ntriggers email confirmation + inventory update + analytics. Subscribers are configured on the subscriber side."), z.object({
      "type": z.literal("solidstart-web"),
      "properties": z.object({
        "appDirectory": __stacktapeSharedZod1.describe("#### Directory of your SolidStart app, the one with its `package.json` and Vite config. For monorepos, point to the SolidStart workspace."),
        "buildCommand": __stacktapeSharedZod336,
        "environment": __stacktapeSharedZod227,
        "releaseCommand": __stacktapeSharedZod228,
        "customDomains": __stacktapeSharedZod229,
        "serverLambda": __stacktapeSharedZod237,
        "useFirewall": __stacktapeSharedZod238,
        "dev": __stacktapeSharedZod337,
        "fileOptions": __stacktapeSharedZod240,
        "cdn": __stacktapeSharedZod241,
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Deploy a SolidStart SSR app with Lambda (AWS adapter), S3 for static assets, and CloudFront CDN."), z.object({
      "type": z.literal("sqs-queue"),
      "properties": z.object({
        "delayMessagesSecond": __stacktapeSharedZod27.describe("#### Delay (in seconds) before new messages become visible to consumers. Range: 0–900.\n\n---\n\nUseful for introducing a buffer, e.g., waiting for related data to be available before processing.").default(0),
        "maxMessageSizeBytes": __stacktapeSharedZod27.describe("#### Maximum message size in bytes, from 1,024 (1 KiB) to 1,048,576 (1 MiB).\n\n---\n\nMessages larger than this limit are rejected. For larger payloads, store the data in S3 and send the reference.").default(1048576),
        "messageRetentionPeriodSeconds": __stacktapeSharedZod27.describe("#### How long unprocessed messages stay in the queue before being deleted. Range: 60s to 1,209,600s (14 days).\n\n---\n\nDefault is 4 days (345,600s). Increase if consumers might fall behind or be temporarily offline.").default(345600),
        "longPollingSeconds": __stacktapeSharedZod27.describe("#### Seconds the queue waits for messages before returning an empty response. Range: 0–20.\n\n---\n\nSet to `1`–`20` to enable long polling, which reduces costs by making fewer API calls.\nWith short polling (`0`), the consumer gets an immediate (often empty) response and must poll again.\n\nRecommended: `20` for most workloads — it's the most cost-effective.").default(0),
        "visibilityTimeoutSeconds": __stacktapeSharedZod27.describe("#### How long (seconds) a message is hidden from other consumers after being received. Range: 0–43,200 (12 hours).\n\n---\n\nAfter a consumer picks up a message, it must delete it before this timeout expires — otherwise it becomes\nvisible again and can be processed by another consumer (duplicate processing).\n\nSet this higher than your expected processing time. If your tasks take 2 minutes, use at least 150 seconds.").default(30),
        "fifoEnabled": __stacktapeSharedZod11.describe("#### Creates a FIFO queue that guarantees message order and exactly-once delivery.\n\n---\n\nUse when processing order matters (e.g., financial transactions, sequential workflows).\nFIFO queues have lower throughput (~300 msg/s without batching, ~3,000 with) compared to standard queues.\n\nRequires either `contentBasedDeduplication: true` or a `MessageDeduplicationId` on each message.").default(false),
        "fifoHighThroughput": __stacktapeSharedZod11.describe("#### Enables high-throughput mode for FIFO queues (up to ~70,000 msg/s per queue).\n\n---\n\nMessages are partitioned by `MessageGroupId` — order is guaranteed within each group but not across groups.\nRequires `fifoEnabled: true`.").optional(),
        "contentBasedDeduplication": __stacktapeSharedZod11.describe("#### Automatically deduplicates messages based on their content (SHA-256 hash of the body).\n\n---\n\nWithin the 5-minute deduplication window, identical messages are delivered only once.\nSaves you from having to generate a unique `MessageDeduplicationId` for each message.\nRequires `fifoEnabled: true`.").optional(),
        "redrivePolicy": z.object({
          "targetSqsQueueName": __stacktapeSharedZod1.describe("#### Name of another `sqs-queue` in your config to use as the dead-letter queue.").optional(),
          "targetSqsQueueArn": __stacktapeSharedZod1.describe("#### ARN of an external SQS queue to use as the dead-letter queue. Use when the DLQ is in another stack or account.").optional(),
          "maxReceiveCount": __stacktapeSharedZod23.describe("#### How many times a message can be received (and fail) before being moved to the dead-letter queue.\n\n---\n\nA typical starting value is `3`–`5`. Set lower for fast-failing workloads, higher for retryable transient errors.") }).strict()
        .optional().describe("#### Moves messages that fail processing too many times to a dead-letter queue for inspection.\n\n---\n\nAfter `maxReceiveCount` failed attempts, the message is automatically moved to a separate queue\nso you can investigate and reprocess it. Prevents poison messages from blocking the queue.").optional(),
        "alarms": z.array(z.object({
          "trigger": z.union([z.object({
              "type": z.literal("sqs-queue-received-messages-count"),
              "properties": z.object({
                "thresholdCount": __stacktapeSharedZod23.describe("#### Fires when received message count crosses this threshold.\n\n---\n\nDefault: fires if **average** messages received per period > `thresholdCount`.\nCustomize with `statistic` and `comparisonOperator`."),
                "comparisonOperator": __stacktapeSharedZod80,
                "statistic": __stacktapeSharedZod79 }).strict()
            }).strict()
            .describe("#### Triggers an alarm when the number of messages received from the queue crosses the threshold."), z.object({
              "type": z.literal("sqs-queue-not-empty").describe("#### Fires when the SQS queue has unprocessed messages.\n\n---\n\nThe queue is considered \"not empty\" if any of these are non-zero: visible messages,\nin-flight messages, messages received, or messages sent.") }).strict()
            .describe("#### Triggers an alarm when the queue is not empty. Useful for dead-letter queues.")]),
          "evaluation": __stacktapeSharedZod82,
          "notificationChannels": __stacktapeSharedZod88,
          "includeInHistory": __stacktapeSharedZod89,
          "description": __stacktapeSharedZod90 }).strict()
        ).optional().describe("#### Additional alarms associated with this resource.\n\n---\n\nThese alarms will be merged with any alarms configured globally in the [console](https://console.stacktape.com/alarms).").optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5.describe("#### Disables globally configured alarms for this resource.\n\n---\n\nProvide a list of alarm names as configured in the [console](https://console.stacktape.com/alarms).").optional(),
        "policyStatements": z.array(z.object({
          "Effect": __stacktapeSharedZod0.describe("#### `Allow` or `Deny` access for the specified actions and principal."),
          "Action": __stacktapeSharedZod4.describe("#### SQS actions to allow or deny. E.g., `[\"sqs:SendMessage\"]` or `[\"sqs:*\"]`."),
          "Condition": __stacktapeSharedZod116.describe("#### Optional conditions for when this statement applies (e.g., restrict by source ARN or IP range).").optional(),
          "Principal": __stacktapeSharedZod6.describe("#### Who gets access: AWS account ID, IAM ARN, or `\"*\"` for everyone. E.g., `{ \"Service\": \"sns.amazonaws.com\" }`.") }).strict()
        ).optional().describe("#### Custom access-control statements added to the queue's resource policy.\n\n---\n\nThese are merged with policies Stacktape auto-generates. Use to grant cross-account access or allow\nspecific AWS services (e.g., SNS) to send messages to this queue.").optional(),
        "events": z.array(z.object({
          "type": __stacktapeSharedZod201,
          "properties": z.object({
            "messageGroupId": __stacktapeSharedZod1.describe("#### Message group ID for FIFO queues. Required when the target queue has `fifoEnabled: true`.\n\n---\n\nMessages in the same group are processed in strict order. Different groups can be processed in parallel.").optional(),
            "eventBusArn": __stacktapeSharedZod202,
            "eventBusName": __stacktapeSharedZod203,
            "useDefaultBus": __stacktapeSharedZod204,
            "eventPattern": __stacktapeSharedZod205,
            "onDeliveryFailure": __stacktapeSharedZod206,
            "input": __stacktapeSharedZod187,
            "inputPath": __stacktapeSharedZod188,
            "inputTransformer": __stacktapeSharedZod189 }).strict()
          .describe("#### Properties of the integration") }).strict()
        .describe("#### Routes events from an EventBridge event bus to this queue when they match a specified pattern.")).optional().describe("#### A list of event sources that trigger message delivery to this queue.\n\n---\n\nCurrently supports EventBridge event bus integration for delivering events directly to the queue.").optional() }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Message queue for decoupling services. Producers send messages, consumers process them at their own pace.\n\n---\n\nFully managed, serverless, pay-per-message. Use for background processing, task queues, or buffering between services."), z.object({
      "type": z.literal("state-machine"),
      "properties": z.object({
        "definition": z.object({
          "Comment": __stacktapeSharedZod1.describe("#### A human-readable description of the state machine.").optional(),
          "StartAt": __stacktapeSharedZod0.describe("#### The name of the state to start the execution at."),
          "States": z.record(__stacktapeSharedZod0, z.union([z.object({
              "Type": z.literal("Choice"),
              "Next": __stacktapeSharedZod339,
              "End": __stacktapeSharedZod340,
              "Comment": __stacktapeSharedZod339,
              "OutputPath": __stacktapeSharedZod341,
              "InputPath": __stacktapeSharedZod341,
              "Choices": z.array(z.object({
                "Variable": __stacktapeSharedZod339,
                "Next": __stacktapeSharedZod339,
                "And": __stacktapeSharedZod343,
                "Or": __stacktapeSharedZod343,
                "Not": __stacktapeSharedZod116,
                "BooleanEquals": __stacktapeSharedZod344,
                "NumericEquals": __stacktapeSharedZod345,
                "NumericGreaterThan": __stacktapeSharedZod345,
                "NumericGreaterThanEquals": __stacktapeSharedZod345,
                "NumericLessThan": __stacktapeSharedZod345,
                "NumericLessThanEquals": __stacktapeSharedZod345,
                "StringEquals": __stacktapeSharedZod339,
                "StringGreaterThan": __stacktapeSharedZod339,
                "StringGreaterThanEquals": __stacktapeSharedZod339,
                "StringLessThan": __stacktapeSharedZod339,
                "StringLessThanEquals": __stacktapeSharedZod339,
                "TimestampEquals": __stacktapeSharedZod339,
                "TimestampGreaterThan": __stacktapeSharedZod339,
                "TimestampGreaterThanEquals": __stacktapeSharedZod339,
                "TimestampLessThan": __stacktapeSharedZod339,
                "TimestampLessThanEquals": __stacktapeSharedZod339 }).catchall(__stacktapeSharedZod6)),
              "Default": __stacktapeSharedZod339 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Fail"),
              "Comment": __stacktapeSharedZod339,
              "OutputPath": __stacktapeSharedZod341,
              "InputPath": __stacktapeSharedZod341,
              "Cause": __stacktapeSharedZod339,
              "Error": __stacktapeSharedZod339 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Map"),
              "Next": __stacktapeSharedZod339,
              "End": __stacktapeSharedZod340,
              "Comment": __stacktapeSharedZod339,
              "OutputPath": __stacktapeSharedZod341,
              "InputPath": __stacktapeSharedZod341,
              "ResultPath": __stacktapeSharedZod341,
              "ItemsPath": __stacktapeSharedZod341,
              "MaxConcurrency": __stacktapeSharedZod345,
              "Iterator": __stacktapeSharedZod346.optional().describe("#### The workflow that runs for each item (the older name for `ItemProcessor`).").optional(),
              "ItemProcessor": z.object({
                "ProcessorConfig": __stacktapeSharedZod8.describe("#### How the `Map` state runs its items: `INLINE`, or `DISTRIBUTED` with an `ExecutionType`.").optional(),
                "Comment": __stacktapeSharedZod339,
                "StartAt": __stacktapeSharedZod0,
                "States": __stacktapeSharedZod7 }).catchall(__stacktapeSharedZod6).optional().describe("#### The workflow that runs for each item.").optional(),
              "Parameters": __stacktapeSharedZod347,
              "Retry": __stacktapeSharedZod348,
              "Catch": __stacktapeSharedZod349 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Parallel"),
              "Next": __stacktapeSharedZod339,
              "End": __stacktapeSharedZod340,
              "Comment": __stacktapeSharedZod339,
              "OutputPath": __stacktapeSharedZod341,
              "InputPath": __stacktapeSharedZod341,
              "ResultPath": __stacktapeSharedZod341,
              "Branches": z.array(__stacktapeSharedZod346.describe("#### A nested workflow: a `Parallel` branch or the workflow a `Map` state runs for each item.\n\n---\n\nWritten in Amazon States Language, like the top-level definition. Stacktape passes it to AWS unchanged.")).describe("#### The workflows that run in parallel. Each is a native Amazon States Language branch."),
              "Retry": __stacktapeSharedZod348,
              "Catch": __stacktapeSharedZod349 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Pass"),
              "Next": __stacktapeSharedZod339,
              "End": __stacktapeSharedZod340,
              "Comment": __stacktapeSharedZod339,
              "OutputPath": __stacktapeSharedZod341,
              "InputPath": __stacktapeSharedZod341,
              "ResultPath": __stacktapeSharedZod341,
              "Parameters": __stacktapeSharedZod347,
              "Result": __stacktapeSharedZod222 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Succeed"),
              "Comment": __stacktapeSharedZod339 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Task"),
              "Next": __stacktapeSharedZod339,
              "End": __stacktapeSharedZod340,
              "Comment": __stacktapeSharedZod339,
              "OutputPath": __stacktapeSharedZod341,
              "InputPath": __stacktapeSharedZod341,
              "Resource": z.union([__stacktapeSharedZod7, __stacktapeSharedZod0]),
              "ResultPath": __stacktapeSharedZod341,
              "Retry": __stacktapeSharedZod348,
              "Catch": __stacktapeSharedZod349,
              "TimeoutSeconds": __stacktapeSharedZod345,
              "HeartbeatSeconds": __stacktapeSharedZod345,
              "Parameters": __stacktapeSharedZod347 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Wait"),
              "Next": __stacktapeSharedZod339,
              "End": __stacktapeSharedZod340,
              "Comment": __stacktapeSharedZod339,
              "OutputPath": __stacktapeSharedZod341,
              "InputPath": __stacktapeSharedZod341,
              "Seconds": __stacktapeSharedZod345,
              "Timestamp": __stacktapeSharedZod339,
              "SecondsPath": __stacktapeSharedZod341,
              "TimestampPath": __stacktapeSharedZod341 }).catchall(__stacktapeSharedZod6)])).describe("#### An object containing the states of the state machine."),
          "Version": __stacktapeSharedZod1.describe("#### The version of the Amazon States Language.").optional(),
          "TimeoutSeconds": __stacktapeSharedZod27.describe("#### The maximum time, in seconds, that a state machine can run.").optional() }).catchall(__stacktapeSharedZod6).describe("#### The workflow definition in [Amazon States Language (ASL)](https://states-language.net/spec.html).") }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Visual workflow engine for orchestrating Lambda functions, API calls, and other AWS services.\n\n---\n\nDefine multi-step workflows with branching, retries, parallel execution, and error handling —\nall without writing orchestration code. Pay per state transition (~$0.025/1,000 transitions).\nDefined using [Amazon States Language (ASL)](https://states-language.net/spec.html).\n\n**Example (YAML):**\n\n```yaml\nresources:\n  processOrder:\n    type: function\n    properties:\n      packaging:\n        type: js-bundle\n        properties:\n          entryfilePath: ./src/process-order.ts\n\n  orderWorkflow:\n    type: state-machine\n    properties:\n      definition:\n        StartAt: ProcessOrder\n        States:\n          ProcessOrder:\n            Type: Task\n            Resource:\n              Fn::GetAtt:\n                - ProcessOrderFunction\n                - Arn\n            End: true\n```\n\n**Example (TypeScript):**\n\n```ts\nimport { LambdaFunction, StateMachine, defineConfig, JsBundleLambdaPackaging } from 'stacktape';\n\nexport default defineConfig(() => {\n  const processOrder = new LambdaFunction({\n    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/process-order.ts' })\n  });\n  const orderWorkflow = new StateMachine({\n    definition: {\n      StartAt: 'ProcessOrder',\n      States: {\n        ProcessOrder: {\n          Type: 'Task',\n          Resource: { 'Fn::GetAtt': ['ProcessOrderFunction', 'Arn'] },\n          End: true\n        }\n      }\n    }\n  });\n  return { resources: { processOrder, orderWorkflow } };\n});\n```"), z.object({
      "type": z.literal("sveltekit-web"),
      "properties": z.object({
        "appDirectory": __stacktapeSharedZod1.describe("#### Directory of your SvelteKit app, the one with its `package.json` and Vite config. For monorepos, point to the SvelteKit workspace."),
        "buildCommand": __stacktapeSharedZod1.describe("#### Override the default `vite build` command.").optional(),
        "environment": __stacktapeSharedZod227,
        "releaseCommand": __stacktapeSharedZod228,
        "customDomains": __stacktapeSharedZod229,
        "serverLambda": __stacktapeSharedZod237,
        "useFirewall": __stacktapeSharedZod238,
        "dev": __stacktapeSharedZod239.describe("#### Dev server config for `stacktape dev`. Defaults to `vite dev`.").optional(),
        "fileOptions": __stacktapeSharedZod240,
        "cdn": __stacktapeSharedZod241,
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Deploy a SvelteKit SSR app with Lambda (AWS adapter), S3 for static assets, and CloudFront CDN.\n\n---\n\nFor static-only SvelteKit sites, use `hosting-bucket` with `hostingContentType: 'sveltekit-static-website'` instead."), z.object({
      "type": z.literal("synthetic-test"),
      "properties": z.object({
        "test": z.union([z.object({
            "type": z.literal("browser"),
            "properties": z.object({
              "scriptPath": __stacktapeSharedZod0.describe("#### Path to the test script, relative to the config file (or the --cwd directory when set).\n\n---\n\nThe script drives a real browser with [Playwright](https://playwright.dev) and runs on the\nAWS-managed Playwright runtime. TypeScript works out of the box — Stacktape bundles the script\nat deploy time (imports of your own helper files are allowed; npm packages are not, except the\nones the runtime provides).\n\nExport a `handler` function; get the browser from the runtime's `synthetics` helper:\n\n```ts\nimport { synthetics } from '@aws/synthetics-playwright';\nimport { expect } from '@playwright/test';\n\nexport const handler = async () => {\n  try {\n    const browser = await synthetics.launch();\n    const page = await synthetics.newPage(browser);\n    await page.goto(process.env.BASE_URL, { timeout: 30000 });\n    await page.screenshot({ path: '/tmp/home.png' });\n    expect(await page.title()).toContain('Example');\n  } finally {\n    await synthetics.close();\n  }\n};\n```\n\nA run fails when the handler throws (including failed `expect` assertions). Screenshots written\nto `/tmp` are stored with the run's results.") }).strict()
          }).strict()
          .describe("#### Run a Playwright script in a real browser."), z.object({
            "type": z.literal("api"),
            "properties": z.object({
              "scriptPath": __stacktapeSharedZod0.describe("#### Path to the test script, relative to the config file (or the --cwd directory when set).\n\n---\n\nThe script makes HTTP calls with per-step timing; no browser starts. TypeScript works out of\nthe box — Stacktape bundles the script at deploy time.\n\nExport a `handler` function; use `executeHttpStep` from the runtime's `synthetics` helper so\neach step gets its own timing and success metrics:\n\n```ts\nconst synthetics = require('Synthetics');\n\nexports.handler = async () => {\n  await synthetics.executeHttpStep('health', {\n    hostname: 'api.example.com',\n    method: 'GET',\n    path: '/health',\n    protocol: 'https:'\n  });\n  await synthetics.executeHttpStep('create-order', {\n    hostname: 'api.example.com',\n    method: 'POST',\n    path: '/orders',\n    protocol: 'https:',\n    headers: { 'Content-Type': 'application/json' }\n  });\n};\n```\n\nA run fails when the handler throws or a step's response is not a success.") }).strict()
          }).strict()
          .describe("#### Run a script that makes HTTP calls, without a browser.")]).describe("#### What the test does: drive a real browser, or call APIs directly.\n\n---\n\nA synthetic test runs your script on a schedule from AWS CloudWatch Synthetics in your own\naccount, and alerts you when a run fails. Use it to continuously verify flows a simple uptime\ncheck cannot: sign-in, checkout, a multi-step API sequence with assertions.\n\n- `browser` — the script drives a real Chromium browser with\n  [Playwright](https://playwright.dev). Screenshots taken during the run are stored with each\n  run's results.\n- `api` — the script makes HTTP calls with per-step timing and assertions; no browser starts,\n  so runs are faster and cheaper."),
        "scheduleRate": __stacktapeSharedZod1.describe("#### How often the test runs.\n\n---\n\nAccepts `rate(n minutes)` (between `rate(1 minute)` and `rate(1 hour)`) or a\n`cron(...)` expression.\n\nCost scales with frequency: CloudWatch Synthetics charges ~$0.0012 per run, so a browser test\nat `rate(5 minutes)` costs about $11/month in run charges plus a few dollars of Lambda and\nstorage — budget roughly $15–20/month. An `api` test runs shorter and lands closer to\n$11–13/month. Slower schedules cost proportionally less."),
        "timeoutSeconds": __stacktapeSharedZod27.describe("#### How long one run may take before it counts as failed, in seconds.\n\n---\n\nBetween 3 and 840 seconds, and never more than the schedule interval.").default(60),
        "memory": __stacktapeSharedZod27.describe("#### Memory available to the test run, in MB.\n\n---\n\nBetween 960 and 3008, in multiples of 64. Browser tests are memory-hungry; raise this if runs\ndie without a script error.").default(1024),
        "environment": __stacktapeSharedZod24.describe("#### Environment variables available to the test script.\n\n---\n\nAvailable via `process.env` in the script. Values are limited to 4 KB in total and are not\nencrypted — put secrets in [Stacktape secrets](https://docs.stacktape.com/configuration/secrets/)\nand reference them with `$Secret()` instead of pasting them here.").optional(),
        "retentionDays": __stacktapeSharedZod27.describe("#### How long run results (pass/fail history and reports) are kept, in days.\n\n---\n\nBetween 1 and 455. Applies to both successful and failed runs.\n\nThis controls the CloudWatch Synthetics run history. Artifacts the runs produce — screenshots\nand HAR files stored in the stack's deployment bucket, and the canary's CloudWatch logs — are\nnot deleted automatically by AWS; clean them up manually if storage cost matters.").default(31),
        "notificationChannels": __stacktapeSharedZod87.describe("#### Where to send an alert when the test starts failing (and when it recovers).\n\n---\n\nAccepts the same channels as alarms and uptime checks: inline `slack`, `ms-teams`, `discord`,\n`email` or `webhook` definitions, or `console-channel` references to channels managed in the\nStacktape Console. Without a channel, failures are still visible in the Console.").optional() }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    , z.object({
      "type": z.literal("tanstack-web"),
      "properties": z.object({
        "appDirectory": __stacktapeSharedZod1.describe("#### Directory of your TanStack Start app, the one with its `package.json` and Vite config. For monorepos, point to the TanStack Start workspace.").default("."),
        "buildCommand": __stacktapeSharedZod336,
        "environment": __stacktapeSharedZod227,
        "releaseCommand": __stacktapeSharedZod228,
        "customDomains": __stacktapeSharedZod229,
        "serverLambda": __stacktapeSharedZod237,
        "useFirewall": __stacktapeSharedZod238,
        "dev": __stacktapeSharedZod337,
        "fileOptions": __stacktapeSharedZod240,
        "cdn": __stacktapeSharedZod241,
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Deploy a TanStack Start SSR app with Lambda (Nitro aws-lambda preset), S3 for static assets, and CloudFront CDN."), z.object({
      "type": z.literal("upstash-redis"),
      "properties": z.object({
        "enableEviction": __stacktapeSharedZod11.describe("#### Auto-remove old keys when memory is full. Prioritizes keys with TTL set. Enable for cache use cases.\n\n---\n\nWithout eviction, writes fail once the memory limit is reached. Enable this for caching workloads.").default(false) }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Serverless Redis by Upstash. On paid plans, stored data can incur charges even when the database is idle.\n\n---\n\nAccessible over HTTPS (REST API) or standard Redis protocol. Great for caching, sessions, rate limiting."), z.object({
      "type": z.literal("uptime-check"),
      "properties": z.object({
        "url": __stacktapeSharedZod0.describe("#### The URL to monitor.\n\n---\n\nThe check periodically sends an HTTP request to this URL from multiple AWS regions and alerts you when it\nstops responding successfully. Use a literal URL, or reference a deployed resource's URL with\n`$ResourceParam()`.\n\nMust be a publicly reachable `https://` or `http://` URL. Monitoring of VPC-internal endpoints is not\nsupported yet."),
        "method": z.enum(["GET","HEAD"]).optional().describe("#### HTTP method used for the probe.\n\n---\n\n`HEAD` is cheaper for endpoints that support it (no response body is transferred), but `body-contains`\nassertions require `GET`."),
        "intervalSeconds": z.union([__stacktapeSharedZod97, __stacktapeSharedZod99]).optional().describe("#### How often each monitoring region probes the URL, in seconds.\n\n---\n\nWith the default 3 monitoring regions, an interval of `60` means the endpoint is probed 3 times per\nminute in total (once per region).").default(60),
        "timeoutSeconds": __stacktapeSharedZod27.describe("#### How long to wait for a response before the probe counts as failed, in seconds.\n\n---\n\nAllowed range: 1 to 30.\n\nProbes run inside shared per-minute workers. When a worker is near its time budget — many slow\nchecks at once, or 30-second-interval checks sharing the region — a probe that cannot get its\nfull timeout is dropped for that tick instead of being reported as down.").default(10),
        "followRedirects": __stacktapeSharedZod11.describe("#### Whether the probe follows HTTP redirects (up to 5).\n\n---\n\nWhen disabled, a `3xx` response is evaluated directly against your assertions.").default(true),
        "assertions": z.array(z.union([z.object({
            "type": z.literal("status-code"),
            "properties": z.object({
              "accepted": z.array(__stacktapeSharedZod23).describe("#### HTTP status codes counted as successful.\n\n---\n\nThe response status must exactly match one of the listed codes.") }).strict()
          }).strict()
          .describe("#### Require the response to have one of the listed status codes."), z.object({
            "type": z.literal("body-contains"),
            "properties": z.object({
              "value": __stacktapeSharedZod0.max(2000).describe("#### Text that must appear in the response body.\n\n---\n\nMatched against the first 512 KB of the response. Requires the `GET` method.") }).strict()
          }).strict()
          .describe("#### Require the response body to contain a text.")]).describe("#### A condition the probe response must meet.")).optional().describe("#### Conditions the response must meet for the probe to count as successful.\n\n---\n\nWhen omitted, any `2xx` or `3xx` status code counts as up. All listed assertions must pass.\n\nTLS certificate expiry is tracked automatically on every `https://` check and shown on the\ncheck's Console page; expiry alerts are planned.").optional(),
        "evaluation": z.object({
          "consecutiveFailures": __stacktapeSharedZod27.describe("#### How many consecutive failed evaluations mark the check as down.\n\n---\n\nAllowed range: 1 to 10.").default(2),
          "consecutiveSuccesses": __stacktapeSharedZod27.describe("#### How many consecutive successful evaluations mark a down check as recovered.\n\n---\n\nAllowed range: 1 to 10.").default(2) }).strict()
        .optional().describe("#### How many consecutive failed or successful evaluations flip the check between up and down.\n\n---\n\nFailures must be confirmed by multiple monitoring regions within the same evaluation window before the\ncheck is considered down — a blip in a single region never pages you.").optional(),
        "regions": z.array(__stacktapeSharedZod2).optional().describe("#### AWS regions the URL is probed from.\n\n---\n\nProbes run from lightweight monitoring functions in these regions of your own AWS account. Using multiple\ndistant regions gives you an outside view per geography and prevents a single region's network blip from\ntriggering a false alert.\n\nWhen omitted, the check runs from the stack's region plus two distant regions.").optional(),
        "enabled": __stacktapeSharedZod11.describe("#### Temporarily pause the check without deleting it.\n\n---\n\nA paused check keeps its history and incidents but stops probing and alerting. Useful during planned\nmaintenance.").default(true),
        "notificationChannels": z.array(z.union([__stacktapeSharedZod83, __stacktapeSharedZod84, __stacktapeSharedZod86]).describe("#### Where to deliver an uptime check's notifications.\n\n---\n\nA channel configured in the Stacktape Console (`console-channel`), a channel of the Slack workspace connected\nthrough the Stacktape Slack app (`slack-app`), or an `email` address.")).optional().describe("#### Where to send notifications when the check goes down or recovers.\n\n---\n\nThe Stacktape Console decides when a check is down and delivers its notifications, so an uptime check accepts\nonly destinations that hold no credentials: channels configured in the Console (`console-channel`), channels of\nthe Slack workspace connected through the Stacktape Slack app (`slack-app`), and `email`. To notify a Slack bot,\nMS Teams, Discord or a webhook, create the channel in the Console and reference it with `console-channel`.\nState changes always appear in the Console's monitoring history, even with no channels configured.").optional() }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    , z.object({
      "type": z.literal("web-app-firewall"),
      "properties": z.object({
        "scope": z.enum(["cdn","regional"]).describe("#### Use `cdn` for CloudFront and `regional` for ALBs or user pools. A scope mismatch can fail during deployment."),
        "defaultAction": z.enum(["Allow","Block"]).optional().describe("#### What happens when no rule matches a request.\n\n---\n\n- **`Allow`** (recommended): Allow all traffic, block only what rules catch.\n- **`Block`**: Block all traffic, allow only what rules explicitly permit (returns 403).").default("Allow"),
        "rules": z.array(z.union([z.object({
            "type": z.literal("managed-rule-group"),
            "properties": z.object({
              "vendorName": __stacktapeSharedZod0.describe("#### Vendor name (e.g., `AWS` for AWS-managed rules)."),
              "excludedRules": __stacktapeSharedZod5.describe("#### Rules within this group to skip (by rule name). Useful for disabling false positives.").optional(),
              "overrideAction": __stacktapeSharedZod350.describe("#### `None` = apply normally, `Count` = log matches without blocking (dry-run mode).").optional(),
              "priority": __stacktapeSharedZod351,
              "name": __stacktapeSharedZod0,
              "disableMetrics": __stacktapeSharedZod352,
              "sampledRequestsEnabled": __stacktapeSharedZod353 }).strict()
          }).strict()
          .describe("#### Check requests against rules maintained by AWS or a vendor."), z.object({
            "type": z.literal("custom-rule-group"),
            "properties": z.object({
              "arn": __stacktapeSharedZod0.describe("#### ARN of the custom WAF rule group."),
              "overrideAction": __stacktapeSharedZod350.describe("#### Set this explicitly for a custom rule group. Use `None` to apply the rules or `Count` to count matches without blocking.").optional(),
              "priority": __stacktapeSharedZod351,
              "name": __stacktapeSharedZod0,
              "disableMetrics": __stacktapeSharedZod352,
              "sampledRequestsEnabled": __stacktapeSharedZod353 }).strict()
          }).strict()
          .describe("#### Check requests against a rule group you created in AWS WAF."), z.object({
            "type": z.literal("rate-based-rule"),
            "properties": z.object({
              "limit": __stacktapeSharedZod23.describe("#### Request limit per IP over five minutes, from 10 to 2,000,000,000."),
              "aggregateBasedOn": z.enum(["FORWARDED_IP","IP"]).optional().describe("#### Set this explicitly. AWS WAF requires `IP` for the direct client address or `FORWARDED_IP` for the first address in a header.").optional(),
              "forwardedIPConfig": z.object({
                "fallbackBehavior": z.enum(["MATCH","NO_MATCH"]).describe("#### How to treat a malformed IP address. If the header is missing, AWS WAF skips the rule."),
                "headerName": __stacktapeSharedZod0.describe("#### HTTP header containing the client IP (e.g., `X-Forwarded-For`).") }).strict()
              .optional().describe("#### Header and fallback settings when using `FORWARDED_IP` aggregation.").optional(),
              "action": z.enum(["Allow","Block","Captcha","Challenge","Count"]).optional().describe("#### Action when the rate limit is exceeded. AWS WAF rejects `Allow` for rate-based rules.\n\n---\n\n- `Block`: Return 403 (most common for rate limiting).\n- `Count`: Log only, don't block (useful for testing thresholds).\n- `Captcha`/`Challenge`: Verify the client is human."),
              "priority": __stacktapeSharedZod351,
              "name": __stacktapeSharedZod0,
              "disableMetrics": __stacktapeSharedZod352,
              "sampledRequestsEnabled": __stacktapeSharedZod353 }).strict()
          }).strict()
          .describe("#### Limit the number of requests from one IP address in a 5-minute window.")])).optional().describe("#### Firewall rules: managed rule groups (AWS presets), custom rule groups, or rate-based rules.\n\n---\n\nIf omitted, Stacktape uses `AWSManagedRulesCommonRuleSet` + `AWSManagedRulesKnownBadInputsRuleSet` by default.").optional(),
        "customResponseBodies": z.record(__stacktapeSharedZod0, z.object({
          "contentType": __stacktapeSharedZod0.describe("#### MIME type: `application/json`, `text/plain`, or `text/html`."),
          "content": __stacktapeSharedZod0.describe("#### Response body content.") }).strict()
        ).optional().describe("#### Stacktape ignores custom response bodies when creating or updating the web ACL.").optional(),
        "captchaImmunityTime": __stacktapeSharedZod27.describe("#### Seconds a solved CAPTCHA stays valid before requiring re-verification.").default(300),
        "challengeImmunityTime": __stacktapeSharedZod27.describe("#### Seconds a solved challenge stays valid before requiring re-verification.").default(300),
        "tokenDomains": __stacktapeSharedZod5.describe("#### Stacktape ignores token domains when creating or updating the web ACL.").optional(),
        "disableMetrics": __stacktapeSharedZod11.describe("#### Disable CloudWatch metrics for the firewall.").default(false),
        "sampledRequestsEnabled": __stacktapeSharedZod11.describe("#### Save samples of matched requests for inspection in the AWS WAF console.").default(true) }).strict()
      .optional().describe("").optional(),
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Protects your APIs and websites from common attacks (SQL injection, XSS, bots, DDoS).\n\n---\n\nAttach to an Application Load Balancer, a Cognito user pool or a CloudFront distribution.\nTo protect an HTTP API Gateway, attach the firewall to its CDN."), z.object({
      "type": z.literal("web-service"),
      "properties": z.object({
        "codeSwap": __stacktapeSharedZod11.describe("#### Update code inside running containers when eligible. Off by default, including production.\n\nSupports Node.js js-bundle and Python requirements.txt buildpack web services, on x86 Fargate behind an HTTP API\nor an application load balancer, without configured health checks or side containers. The application must honor\nPORT. Behind a load balancer, new code must pass its health check path before and after the switch.\nEach service opts in separately. Autoscaling maximum plus deployment surge must fit within 10 tasks per service.\nAll changed services use images if any cannot swap. Python requires hash-locked requirements without local dependencies\nor custom build/install steps; other Python packaging uses images.\n\nOld and new processes share task memory during the switch. A sudden memory increase can\nfail in-flight requests. A kernel peak-memory screen rejects risky swaps and uses an image deploy.\nDependency, environment, runtime and configuration changes also use image deploys.\nSee https://docs.stacktape.com/deployment-and-lifecycle/code-swap/ for limits and recovery.").default(false),
        "port": __stacktapeSharedZod27.describe("#### Port your application listens on. Injected as the `PORT` env var, and traffic is routed to it.\n\n---\n\nSet it when your app listens on a fixed port (for example `app.listen(8080)` or a Spring Boot default) instead\nof reading `PORT`. Not used with `network-load-balancer`, whose `ports[].containerPort` sets the container port.\n\nChanging it on a deployed service replaces the load balancer target group (or the API gateway integration),\nwhich briefly interrupts traffic during the update.").default(3000),
        "cors": z.object({
          "enabled": __stacktapeSharedZod127,
          "allowedOrigins": __stacktapeSharedZod128.default(["*"]),
          "allowedHeaders": __stacktapeSharedZod129,
          "allowedMethods": __stacktapeSharedZod132,
          "allowCredentials": __stacktapeSharedZod133,
          "exposedResponseHeaders": __stacktapeSharedZod119,
          "maxAge": __stacktapeSharedZod120 }).strict()
        .optional().describe("#### CORS settings. Overrides any CORS headers from your application.\n\n---\n\nOnly works with `http-api-gateway` load balancing (the default).").optional(),
        "customDomains": __stacktapeSharedZod136,
        "loadBalancing": z.union([z.object({
            "type": __stacktapeSharedZod53 }).strict()
          .describe("#### Expose the service through an HTTP API Gateway, billed per request."), z.object({
            "type": __stacktapeSharedZod34,
            "properties": z.object({
              "healthcheckPath": __stacktapeSharedZod262,
              "healthcheckInterval": __stacktapeSharedZod263,
              "healthcheckTimeout": __stacktapeSharedZod264 }).strict()
            .optional().describe("").optional() }).strict()
          .describe("#### Expose the service through an Application Load Balancer, for a flat monthly price plus usage."), z.object({
            "type": __stacktapeSharedZod261,
            "properties": z.object({
              "healthcheckPath": __stacktapeSharedZod1.describe("#### Health check path (only used when `healthCheckProtocol` is `HTTP`).").default("/"),
              "healthcheckInterval": __stacktapeSharedZod275.default(5),
              "healthcheckTimeout": __stacktapeSharedZod27.describe("#### Seconds before a health check is considered failed (2-120).").default(4),
              "healthCheckProtocol": __stacktapeSharedZod265.describe("#### Health check protocol: `TCP` (port check) or `HTTP` (path check).").default("TCP"),
              "healthCheckPort": __stacktapeSharedZod266,
              "ports": z.array(z.object({
                "port": __stacktapeSharedZod23.describe("#### Public port exposed by the load balancer."),
                "protocol": __stacktapeSharedZod312.optional().describe("#### Protocol: `TLS` (encrypted) or `TCP` (raw).").default("TLS"),
                "containerPort": __stacktapeSharedZod27.describe("#### Port on the container that receives the traffic. Defaults to `port`.").optional() }).strict()
              ) }).strict()
          }).strict()
          .describe("#### Expose the service through a Network Load Balancer, for TCP and TLS traffic.")]).optional().describe("#### How traffic reaches your containers. Affects pricing, features, and protocol support.\n\n---\n\n- **`http-api-gateway`** (default): Pay-per-request (~$1/million requests). Best for most apps.\n  Cheapest at low traffic, but costs grow with volume.\n\n- **`application-load-balancer`**: Flat ~$18/month + usage. Required for gradual deployments\n  (`deployment`), top-level firewalls (`useFirewall`), and WebSocket support.\n  More cost-effective above ~500k requests/day. AWS Free Tier eligible.\n\n- **`network-load-balancer`**: For non-HTTP traffic (TCP/TLS) like MQTT, game servers, or custom protocols.\n  Requires explicit `ports` configuration. Does not support CDN, top-level firewall, or gradual deployments.").optional(),
        "cdn": __stacktapeSharedZod137.describe("#### Put a CDN (CloudFront) in front of this service for caching and lower latency worldwide.").optional(),
        "alarms": z.array(z.union([__stacktapeSharedZod91, __stacktapeSharedZod138])).optional().describe("#### Alarms for this service (merged with global alarms from the Stacktape Console).").optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5.describe("#### Global alarm names to exclude from this service.").optional(),
        "deployment": __stacktapeSharedZod283.describe("#### Gradual traffic shifting for safe deployments (canary, linear, or all-at-once).\n\n---\n\nRequires `loadBalancing` type `application-load-balancer`.").optional(),
        "useFirewall": __stacktapeSharedZod1.describe("#### Name of a `web-app-firewall` resource to protect this service from common web exploits.\n\n---\n\nAttaches a regional firewall directly to the service's application load balancer.\nRequires `loadBalancing` type `application-load-balancer`.\n\nTo protect a CDN-enabled service at CloudFront instead, use `cdn.useFirewall`\nwith a `web-app-firewall` resource whose `scope` is `cdn`.").optional(),
        "packaging": __stacktapeSharedZod314,
        "environment": __stacktapeSharedZod315,
        "secrets": __stacktapeSharedZod316,
        "logging": __stacktapeSharedZod317,
        "resources": __stacktapeSharedZod318,
        "scaling": __stacktapeSharedZod319,
        "internalHealthCheck": __stacktapeSharedZod320,
        "stopTimeout": __stacktapeSharedZod321,
        "enableRemoteSessions": __stacktapeSharedZod322,
        "releaseCommand": __stacktapeSharedZod323,
        "volumeMounts": __stacktapeSharedZod324,
        "sideContainers": __stacktapeSharedZod325,
        "usePrivateSubnetsWithNAT": __stacktapeSharedZod284,
        "tracing": __stacktapeSharedZod326,
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### A container running 24/7 with a public HTTPS URL.\n\n---\n\nUse for APIs, web apps, and any service that needs to be always-on and reachable from the internet.\nIncludes TLS/SSL, auto-scaling, health checks, and zero-downtime deployments."), z.object({
      "type": z.literal("worker-service").describe("#### The type identifier for a worker service."),
      "properties": z.object({
        "packaging": __stacktapeSharedZod314,
        "environment": __stacktapeSharedZod315,
        "secrets": __stacktapeSharedZod316,
        "logging": __stacktapeSharedZod317,
        "resources": __stacktapeSharedZod318,
        "scaling": __stacktapeSharedZod319,
        "internalHealthCheck": __stacktapeSharedZod320,
        "stopTimeout": __stacktapeSharedZod321,
        "enableRemoteSessions": __stacktapeSharedZod322,
        "releaseCommand": __stacktapeSharedZod323,
        "volumeMounts": __stacktapeSharedZod324,
        "sideContainers": __stacktapeSharedZod325,
        "usePrivateSubnetsWithNAT": __stacktapeSharedZod284,
        "tracing": __stacktapeSharedZod326,
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    .describe("#### Always-on container with no public URL. For background workers, queue processors, and internal tasks.\n\n---\n\nRuns 24/7 inside your VPC. Not reachable from the internet. Can connect to databases, queues, and other resources."), z.object({
      "type": z.literal("agentcore-runtime"),
      "properties": z.object({
        "packaging": __stacktapeSharedZod269,
        "description": __stacktapeSharedZod339,
        "protocol": z.enum(["A2A","AGUI","HTTP","MCP"]).optional().describe("").optional(),
        "environment": __stacktapeSharedZod24.describe("").optional(),
        "useMemory": __stacktapeSharedZod339,
        "useGateway": __stacktapeSharedZod339,
        "useBrowser": __stacktapeSharedZod339,
        "useCodeInterpreter": __stacktapeSharedZod339,
        "endpoints": z.array(z.union([z.object({
            "name": __stacktapeSharedZod0,
            "description": __stacktapeSharedZod339,
            "runtimeVersion": __stacktapeSharedZod339 }).strict()
          , __stacktapeSharedZod0])).optional().describe("Runtime endpoints. Omit this property to create one endpoint named `default`.\n\nAn explicit list must contain at least one endpoint and endpoint names must be unique. References to\n`endpointName` and `endpointArn` select the endpoint named `default` when present, or otherwise the first endpoint\nin this list.").optional(),
        "lifecycle": z.object({
          "maxLifetimeSeconds": __stacktapeSharedZod27.describe("#### Longest time a runtime session can live, in seconds.\n\n---\n\nAWS ends the session after this time, even while it is active. When omitted, AWS uses its default (8 hours).").optional(),
          "idleTimeoutSeconds": __stacktapeSharedZod27.describe("#### How long an idle runtime session stays alive, in seconds.\n\n---\n\nAWS ends a session that receives no request for this long. A shorter timeout lowers cost. When omitted, AWS uses\nits default (15 minutes).").optional() }).strict()
        .optional().describe("").optional(),
        "requestHeaders": __stacktapeSharedZod354,
        "authorizer": __stacktapeSharedZod355.optional().describe("").optional(),
        "tags": __stacktapeSharedZod356,
        "connectTo": __stacktapeSharedZod224,
        "iamRoleStatements": __stacktapeSharedZod226 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    , z.object({
      "type": z.literal("agentcore-memory"),
      "properties": z.object({
        "description": __stacktapeSharedZod339,
        "eventRetentionDays": __stacktapeSharedZod27.describe("#### How many days AgentCore keeps raw memory events.\n\n---\n\nEvents older than this are deleted. AWS accepts 7 to 365 days.").default(30),
        "encryptionKeyArn": __stacktapeSharedZod339,
        "memoryStrategies": __stacktapeSharedZod343,
        "tags": __stacktapeSharedZod356 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    , z.object({
      "type": z.literal("agentcore-gateway"),
      "properties": z.object({
        "description": __stacktapeSharedZod339,
        "authorizer": z.union([z.object({
            "type": z.literal("jwt"),
            "properties": __stacktapeSharedZod355 }).strict()
          .describe("#### Require a JSON Web Token from your identity provider on every gateway call."), z.object({
            "type": z.literal("none") }).strict()
          .describe("#### Allow unauthenticated calls to the gateway's tools.")]).describe("#### Who can call the gateway's tools.\n\n---\n\nRequired, because the gateway exposes every configured tool to its callers.\n\n- `jwt`: callers must send a JSON Web Token issued by your identity provider.\n- `none`: anyone who can reach the gateway endpoint can call its tools. Use it only for tools that are safe to\n  expose publicly."),
        "tools": z.array(z.object({
          "name": __stacktapeSharedZod0,
          "description": __stacktapeSharedZod339,
          "function": __stacktapeSharedZod339,
          "lambdaArn": __stacktapeSharedZod339,
          "toolSchema": z.array(z.object({
            "name": __stacktapeSharedZod0,
            "description": __stacktapeSharedZod339,
            "inputSchema": __stacktapeSharedZod6,
            "outputSchema": __stacktapeSharedZod222 }).strict()
          ) }).strict()
        ).optional().describe("").optional(),
        "instructions": __stacktapeSharedZod339,
        "supportedVersions": __stacktapeSharedZod354,
        "searchType": z.literal("SEMANTIC").optional().describe("").optional(),
        "exceptionLevel": z.literal("DEBUG").optional().describe("").optional(),
        "tags": __stacktapeSharedZod356 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    , z.object({
      "type": z.literal("agentcore-browser"),
      "properties": z.object({
        "description": __stacktapeSharedZod339,
        "recording": z.object({
          "enabled": __stacktapeSharedZod344,
          "bucketName": __stacktapeSharedZod339,
          "prefix": __stacktapeSharedZod339 }).strict()
        .optional().describe("").optional(),
        "tags": __stacktapeSharedZod356 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
    , z.object({
      "type": z.literal("agentcore-code-interpreter"),
      "properties": z.object({
        "description": __stacktapeSharedZod339,
        "tags": __stacktapeSharedZod356 }).strict()
      ,
      "overrides": __stacktapeSharedZod92 }).strict()
  ])).describe("#### Your app's infrastructure: APIs, databases, containers, functions, buckets, and more.\n\n---\n\nEach entry is a named resource (e.g., `myApi`, `myDatabase`). Stacktape creates and manages\nthe underlying AWS resources for you. Use `stacktape status` to inspect them."),
  "cloudformationResources": z.record(__stacktapeSharedZod0, z.union([z.object({
      "Condition": __stacktapeSharedZod339,
      "CreationPolicy": __stacktapeSharedZod386,
      "DeletionPolicy": __stacktapeSharedZod387,
      "DependsOn": __stacktapeSharedZod388,
      "Metadata": __stacktapeSharedZod347,
      "UpdatePolicy": __stacktapeSharedZod390,
      "UpdateReplacePolicy": __stacktapeSharedZod391,
      "Type": __stacktapeSharedZod0,
      "Properties": z.object({}).catchall(__stacktapeSharedZod6) }).strict()
    , z.object({
      "Condition": __stacktapeSharedZod339,
      "CreationPolicy": __stacktapeSharedZod386,
      "DeletionPolicy": __stacktapeSharedZod387,
      "DependsOn": __stacktapeSharedZod388,
      "Metadata": __stacktapeSharedZod347,
      "UpdatePolicy": __stacktapeSharedZod390,
      "UpdateReplacePolicy": __stacktapeSharedZod391,
      "Type": __stacktapeSharedZod0 }).strict()
  ])).optional().describe("#### Escape hatch: add raw AWS CloudFormation resources alongside Stacktape-managed ones.\n\n---\n\nFor advanced use cases where Stacktape doesn't have a built-in resource type.\nThese are merged into the CloudFormation template as-is. Use `stacktape status`\nto check existing logical names and avoid conflicts.\n\nDoes not count towards your resource limit.").optional() }).strict()
