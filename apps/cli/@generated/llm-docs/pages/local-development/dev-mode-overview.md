# Dev Mode Overview

[`stacktape dev`](/cli/dev) runs containers, frontends, and emulated databases on your machine while connecting them to a minimal dev stack in AWS. Containers and databases run in Docker, frontends run through their framework dev servers, and [Lambda functions](/resources/compute/lambda-function) run on real AWS Lambda with logs streamed to your terminal.


## How dev mode works

The first run deploys a dedicated dev stack to your AWS account. Later starts reuse it unless cloud configuration or images change, or required outputs are missing.

| Resource type | Where it runs | Mechanism |
|---|---|---|
| Container workloads ([web-service](/resources/compute/web-service), [worker-service](/resources/compute/worker-service), [private-service](/resources/compute/private-service), [multi-container-workload](/resources/compute/multi-container-workload)) | Local machine | Docker containers |
| [Lambda functions](/resources/compute/lambda-function) | AWS | Deployed to AWS; logs streamed to terminal |
| [Relational databases](/resources/databases/relational-database) (PostgreSQL, MySQL, MariaDB) | Local machine | Docker database containers |
| [Redis](/resources/databases/redis) | Local machine | Docker Redis container |
| [DynamoDB tables](/resources/databases/dynamodb) | Local machine | Amazon DynamoDB Local container |
| [OpenSearch](/resources/databases/opensearch) | Local machine | OpenSearch Docker container |
| [Hosting buckets](/resources/frontend/static-hosting) (with `dev` config) | Local machine | Custom dev command |
| SSR frontends ([Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [Nuxt](/resources/frontend/nuxt), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), [Remix](/resources/frontend/remix)) | Local machine | Framework dev server |

Deployed Lambda functions reach your local databases through the **dev box** (a small EC2 instance in your account's shared dev network; see [Connecting to local databases](/local-development/debugging-lambda-functions#connecting-to-local-databases)). Local databases bind to `127.0.0.1` only; nothing is exposed publicly unless you pass `--public`.

### Startup flow

1. **Load config and select resources:** reads your config and opens a resource picker (unless `--resources` or `--skip-resources` is passed), then validates `$ResourceParam` references before touching AWS.
2. **Prepare secrets and parameters:** generates missing database credentials and prompts for other missing `$Secret`/`$SsmParam` values (or stops with instructions in non-interactive/agent runs). Deleting a dev stage keeps dev-generated database secrets; remove unused ones with [`stacktape secret delete`](/cli/secret-delete). See [secret ownership](/local-development/debugging-lambda-functions#aws-permissions).
3. **Prepare the dev network:** if deployed functions use local databases or join the VPC, creates the account's [dev network](/local-development/debugging-lambda-functions#the-dev-network) once per account and region and starts its dev box. A first start that creates both the network and dev stack takes about 5 minutes.
4. **Deploy or reuse the dev stack:** creates the stack on first run, updates it when cloud config or images change, or reuses it as-is.
5. **Start workloads and tunnels:** starts local Docker databases, connects to the dev box, and launches local containers, frontends, and Lambda deploys in parallel.
6. **Wait for new API stages:** newly created HTTP and WebSocket API stages can return 403/404 for ~30 seconds after CloudFormation finishes, so functions behind a new stage report ready after 45 seconds (for WebSockets, dev mode also sends test connections that invoke `$connect` and `$disconnect`). Later starts reuse the stage without waiting.

## Running dev mode

Start dev mode with [`stacktape dev`](/cli/dev):

```bash
stacktape dev --stage dev --region us-east-1
```

In a terminal without `--resources` or `--skip-resources`, Stacktape opens a picker with every dev-compatible workload and emulatable database pre-selected.

Run all dev-compatible resources without the picker:

```bash
stacktape dev --stage dev --region us-east-1 --resources all
```

Run only specific resources (comma-separated):

```bash
stacktape dev --stage dev --region us-east-1 --resources myApi,myWorker
```

Exclude specific resources (alone or with `--resources all`):

```bash
stacktape dev --stage dev --region us-east-1 --skip-resources myDatabase
```

Skipped Lambda functions stay in the dev stack without their triggers, so they don't fire on queues, schedules, streams, or HTTP requests during the session.

### Watch mode

Auto-rebuild workloads on file changes:

```bash
stacktape dev --stage dev --region us-east-1 --resources all --watch
```

Watch mode also watches `stacktape.ts`; config changes require restarting dev mode. Without `--watch`, press `Ctrl+R` in the TUI to rebuild on demand.

### Disabling tunnels

Pass `--no-tunnel` to keep deployed Lambda functions disconnected from your local databases for one session:

```bash
stacktape dev --stage dev --region us-east-1 --no-tunnel
```

## Public URLs

Pass `--public` to give local web services, SSR frontends, and hosting buckets (with a `dev` command) a stable public HTTPS URL while dev mode runs:

```bash
stacktape dev --stage dev --region eu-west-1 --resources all --public all
```

Use `--public` (`all` or comma-separated resource names) when:

- **Deployed Lambda functions call a local service:** `$ResourceParam('<name>', 'url')`, `STP_<NAME>_URL`, and `.env.local` resolve to the public URL instead of `127.0.0.1`, so AWS functions reach your laptop.
- **External webhooks need your machine:** register the URL once with Stripe, GitHub, or another provider.
- **Testing on another device:** open the frontend on a phone or share it with a teammate.

Private services, worker services, and multi-container workloads can't use `--public`.

### How public URLs work

- **Stable address:** the first `--public` run adds an endpoint to your dev stack (a Lambda function URL backed by SQS and DynamoDB, like [`stacktape tunnel`](/cli/tunnel)) and keeps it until you delete the stage, so webhook URLs don't change.
- **Offline when stopped:** stopping dev mode (`Ctrl+C` or `stacktape dev stop`) or starting without `--public` takes the URL offline immediately; visitors see an offline page, and dev mode never forwards traffic to unrelated local ports.
- **Single holder:** one session serves a public URL at a time. Pass `--take-over` to move it to your session (stopping the previous session). After a crash, wait up to ~1 minute for the old hold to expire.


| | `--public` (default HTTP) | `--public` with `--websockets` |
|---|---|---|
| **WebSockets & remote HMR** | No (reload manually over public URL; `localhost` HMR still works) | Yes |
| **Max request body** | 6 MB | No tunnel limit |
| **Added latency** | ~150 ms | ~80 ms (~115 ms p95; Central Europe to `eu-west-1`) |
| **First-time setup** | One dev stack update | Up to ~20 min once per account/region, ~4 min per new address; up to ~25s on later starts |
| **AWS cost** | ~$3.70/M requests + ~$0.01/day while served ($0 when stopped) | ~$0.01/hr for dev box while running + CloudFront usage |

### WebSockets

Add `--websockets` when you need WebSockets or remote hot reload over a public URL:

```bash
stacktape dev --stage dev --region eu-west-1 --resources all --public api,web --websockets
```

Each `--public` resource gets a CloudFront distribution routed through your account's [dev network](/cli/dev-network) (same as [`stacktape tunnel --websockets`](/cli/tunnel#websockets)).

- **Addresses keep their kind:** once created with `--websockets`, later starts keep serving it over CloudFront. Switching a resource between HTTP and WebSockets (`--websockets` or `--websockets false`) replaces its URL and breaks registered webhooks; dev mode asks first (pass `--yes` in scripts/agent mode).
- **Deleting the dev network:** `stacktape dev network delete` refuses while any dev stage has WebSocket public URLs. Delete the stage or switch it with `--websockets false` first.

### Security

- **The URL is not authentication:** anyone with the URL reaches your local service while dev mode runs, and requests appear to originate from `127.0.0.1` / `::1`. Don't trust localhost-only admin routes without extra protection.
- **Password gate:** pass `--password` (or set `STACKTAPE_TUNNEL_PASSWORD` to keep it out of shell history) to require a password on every HTTP request and WebSocket handshake. Deployed functions calling that URL must send the password too.
- **Scoped routing:** dev mode never exposes the agent server, local databases, or other local ports.

## Local database emulation

Selected emulatable databases run in Docker unless passed to `--remote-resources` or marked `dev.remote: true`, and receive the same `STP_*` environment variables as deployed stacks.

| Config resource type | Local Docker image |
|---|---|
| PostgreSQL / Aurora PostgreSQL | `postgres` |
| MySQL / Aurora MySQL | `mysql` or `mariadb` |
| Redis cache | `redis` |
| DynamoDB table | `amazon/dynamodb-local` |
| OpenSearch domain | `opensearchproject/opensearch` |

Data persists between sessions under `.stacktape/dev-data/{stage}/`. Pass `--fresh-db` to reset local databases prepared during startup (note that DynamoDB Local tables share storage; see [reset scope](/local-development/local-databases#resetting-local-data)):

```bash
stacktape dev --stage dev --region us-east-1 --fresh-db
```

To use a real deployed database in the dev stack instead of local Docker, pass `--remote-resources` (or set `dev.remote: true` in config):

```bash
stacktape dev --stage dev --region us-east-1 --remote-resources myDatabase
```

### Resources the dev stack needs deployed

Deployed Lambda functions reach local databases through the dev box, except in two cases:

- **DynamoDB stream triggers:** DynamoDB Local has no AWS stream ARN, so dev mode automatically deploys any table targeted by a [stream trigger](/resources/triggers/dynamodb-streams) in the dev stack.
- **CloudFormation references to a local resource:** references such as `$ResourceParam('mainTable', 'arn')` in `iamRoleStatements` stop startup and name the config path. Add the resource to `--remote-resources` or set `dev.remote: true`.

See [Local databases](/local-development/local-databases) for engine details and troubleshooting.

## Environment variables

Workloads wired with [`connectTo`](/configuration/connecting-resources) receive the same `STP_*` variables as deployed stacks, pointed at local endpoints (for example, `STP_MY_DB_CONNECTION_STRING=postgres://...@localhost:5432/postgres`, `STP_MY_DB_HOST=localhost`, `STP_MY_DB_PORT=5432`). Local containers also receive `AWS_REGION` and `AWS_DEFAULT_REGION` for the stage's region.

Run dev mode in a region close to you: high round-trip latency can trip short client timeouts (Node.js defaults to 250 ms per address; raise it with `NODE_OPTIONS=--network-family-autoselection-attempt-timeout=2000`).

## Rebuilding workloads

| Key | Action |
|---|---|
| `Ctrl+R` | Rebuild a workload (pick by number when several are running) |
| `Ctrl+A` | Rebuild all workloads |
| `Tab` | Switch between Overview and Logs |
| `Ctrl+C` | Stop dev mode and clean up local processes and tunnels |

If a rebuild fails (for example on a syntax error), the workload stays failed and a Lambda function keeps its previous deployed code until a rebuild succeeds.

Rebuilds update code only. After editing `stacktape.ts`, restart dev mode. Local-only changes (container `packaging`, `startCommand`, frontend `dev` settings) restart locally without updating the AWS dev stack, and unchanged functions keep their deployed code.

Configured EFS mounts are not emulated on local containers; verify [EFS storage](/resources/compute/web-service#efs-storage) in a deployed stage. Dev mode also registers `beforeDev` script hooks in the TUI (see [Hooks and scripts](/configuration/hooks-and-scripts)).

## Dev stack isolation


> **Warning:** Dev mode tags its stacks with `stp:dev-stack` and refuses to update or delete any stack it did not create, regardless of name or status. Always use a dedicated stage name (`dev`, `dev-jane`). If a dev stack's very first create fails (`ROLLBACK_COMPLETE`), delete it with `stacktape delete --stage <stage>` before starting again.


## Agent mode

Pass `--agent` to run dev mode as a background daemon with a local HTTP API on `127.0.0.1` (default port `7331`, auto-searching `7331`–`7430`, secured by the token in `~/.stacktape/dev-agent-tokens/{port}.token`):

```bash
stacktape dev --stage dev --region us-east-1 --resources all --agent
```

Startup streams JSONL progress events (with a 20-second heartbeat during long first-time network/stack deploys). If an agent is already running for the stage, the command returns its connection details instead of starting a second one. A partial Lambda failure leaves the daemon running with `DEV_STARTED_WITH_FAILURES` and `ready: false` so you can fix and rebuild.

Stop the running agent:

```bash
stacktape dev stop --stage dev
```

See [Agent mode in dev](/using-with-ai/agent-mode-in-dev) for endpoints and authentication.

## Command reference

See [`stacktape dev`](/cli/dev) and [`stacktape dev stop`](/cli/dev-stop) for complete options.

| Flag | Description |
|---|---|
| `--stage` | Dedicated stage name for the dev stack |
| `--region` | AWS region |
| `--resources` | Resources to run (`all` or comma-separated names) |
| `--skip-resources` | Resources to exclude |
| `--watch` | Auto-rebuild on file changes |
| `--remote-resources` | Databases to deploy in AWS instead of emulating locally |
| `--fresh-db` | Reset local databases on startup |
| `--no-tunnel` | Skip tunnels from deployed functions to local databases |
| `--public` | Web services and frontends that get a [public URL](#public-urls) (`all` or names) |
| `--websockets` | Serve public URLs with [WebSockets](#websockets) (`false` reverts to function URLs) |
| `--password` | Require a password on public URLs |
| `--agent` | Run as a background daemon with local HTTP API |
| `--agent-port` | Specific port for the agent HTTP server (default: `7331`) |

## FAQ

### Do I need Docker installed for dev mode?

Yes, whenever your stack includes container workloads or locally emulated databases. Hosting buckets, SSR frontends, and AWS-deployed Lambda functions do not require local Docker on their own.

### What is the difference between dev mode and deploying to a dev stage?

`stacktape dev` runs containers, frontends, and emulated databases locally against a minimal AWS dev stack for fast iteration. [`stacktape deploy`](/cli/deploy) provisions your full AWS architecture for integration testing.

### Does dev mode cost anything on AWS?

Local containers and emulated databases cost nothing in AWS. Standard AWS usage applies to dev-stack Lambda invocations, API Gateway requests, queues, any `--remote-resources`, the dev box (~$0.01/hr while running, auto-stopped 30 minutes after the last session, ~$0.75/month stopped), and [public URLs](#public-urls).
