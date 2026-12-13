# Dev Mode Overview

[`stacktape dev`](/cli/dev) runs your containers, frontends, and emulated databases locally while connecting them to a minimal dev stack in AWS. Local container workloads and emulated databases run in Docker, hosting buckets with a dev command and supported SSR frontends run through their framework dev servers, and [Lambda functions](/resources/compute/lambda-function) run on AWS Lambda with logs streamed to your terminal.

## How dev mode works

The first run deploys a dev stack to your AWS account. Later starts reuse that stack unless the cloud configuration or images change, or required outputs are missing.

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

Lambda functions deployed to AWS reach the databases emulated on your machine through the dev box, a small EC2 instance in your account's shared dev network; see [Connecting to local databases](/local-development/debugging-lambda-functions#connecting-to-local-databases). Local databases are published on `127.0.0.1` only, and nothing is exposed on the internet unless you give a web service or frontend a [public URL](#public-urls) with `--public`.

### Startup flow

1. **Load credentials and configuration:** reads your AWS credentials and config file.
2. **Select resources:** opens the interactive picker unless `--resources` or `--skip-resources` is passed.
3. **Check references:** before loading stack metadata, checks `$ResourceParam` references in the dev stack so a misspelled parameter or a [reference to a local database](#resources-the-dev-stack-needs-deployed) fails within seconds.
4. **Load AWS metadata:** fetches existing stack details from AWS.
5. **Ensure secrets and SSM parameters:** generates supported missing database credentials; prompts for other missing secrets and SSM parameters in a terminal, or stops with creation instructions in agent/non-interactive runs. Deleting a dev stage keeps database secrets dev mode generated; delete them with `stacktape secret delete` when no stage needs them. See [secret ownership](/local-development/debugging-lambda-functions#aws-permissions).
6. **Prepare the dev network:** when deployed functions use local databases or join the VPC, creates the account's [dev network](/local-development/debugging-lambda-functions#the-dev-network) on first use (once per account and region) and starts its dev box in the background. A new network's dev box exists after about 1 minute, when the next step starts while CloudFormation finishes the network. If another session is already creating the network, your session can continue once the box exists. A first start that creates both the network and the dev stack takes about 5 minutes.
7. **Deploy dev stack:** creates the stack if missing, updates it when cloud configuration or images change or required outputs are missing, or reuses it as-is.
8. **Start local resources and workloads:** starts local database containers, connects to the dev box, and launches local containers, frontends, and Lambda deploys in parallel.
9. **Wait for new API stages:** AWS answers some requests to a new HTTP or WebSocket API stage with 403 or 404 for about half a minute after CloudFormation creates it. A function behind such an API reports running only after its stage is 45 seconds old. For a WebSocket API, dev mode also opens a few test connections, which run your `$connect` and `$disconnect` handlers. Later starts reuse the stage and do not wait.

## Running dev mode

Start dev mode with [`stacktape dev`](/cli/dev):

```bash
stacktape dev --stage dev --region us-east-1
```

Without `--resources` or `--skip-resources`, the terminal shows a picker with every dev-compatible workload and emulatable database pre-selected. Deselect any you don't need and press Enter. For an unknown name, Stacktape lists selectable resources and suggests close matches when it finds them.

### Run all resources

Skip the interactive picker and run every dev-compatible resource:

```bash
stacktape dev --stage dev --region us-east-1 --resources all
```

### Run specific resources

Run only named resources (comma-separated):

```bash
stacktape dev --stage dev --region us-east-1 --resources myApi,myWorker
```

### Exclude resources

Run all resources except specific ones (alone, or combined with `--resources all`):

```bash
stacktape dev --stage dev --region us-east-1 --skip-resources myDatabase
```

A skipped Lambda function stays in the dev stack without its triggers, so it does not run on queue messages, schedules, stream records or HTTP requests during the session.

### Watch mode

Auto-rebuild workloads when source files change:

```bash
stacktape dev --stage dev --region us-east-1 --resources all --watch
```

Without `--watch`, press `Ctrl+R` in the TUI to rebuild on demand (see [Rebuilding workloads](#rebuilding-workloads)).

Watch mode also watches the Stacktape configuration file. A rebuild cannot apply a configuration change, so dev mode tells you to restart it instead.

### Disabling tunnels

Pass `--no-tunnel` to keep deployed Lambda functions away from your local databases for one session:

```bash
stacktape dev --stage dev --region us-east-1 --no-tunnel
```

## Public URLs

`--public` gives local web services and frontends a public HTTPS address while dev mode runs. Use it when:

- **Deployed functions call a local service.** A Lambda function in the dev stack cannot reach `localhost` on your machine. With `--public`, `$ResourceParam('api', 'url')` and the variables `connectTo` injects resolve to the public URL, so the function reaches the service that runs on your machine.
- **A webhook needs to reach your machine.** Register the public URL with Stripe, GitHub or any other provider, and its requests reach the local service.
- **You want to open the app on a phone or show it to someone.** The frontend and the services it calls all get public URLs, and the frontend calls the services at theirs.

```bash
stacktape dev --stage dev --region eu-west-1 --resources all --public all
```

`--public` takes `all` or comma-separated resource names, like `--resources`. `all` means every web service and frontend that runs in the session. [Web services](/resources/compute/web-service), SSR frontends ([Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), [Nuxt](/resources/frontend/nuxt), [SvelteKit](/resources/frontend/sveltekit), [SolidStart](/resources/frontend/solidstart), [TanStack Start](/resources/frontend/tanstack-start), [Remix](/resources/frontend/remix)) and [hosting buckets](/resources/frontend/static-hosting) with a `dev` command can be public. A private service or worker service cannot: neither has a public address when deployed. A multi-container workload cannot either; deployed functions reach it at its load balancer or HTTP API as usual.

The start prints the public URLs, and the dashboard, `/status` and the startup events show each one next to the local address. Other local workloads and frontends get the public URL in `STP_<NAME>_URL`, in `$ResourceParam(<name>, 'url')` and in `.env.local`, instead of `http://127.0.0.1:<port>`.

### The address stays the same

Each public resource gets an endpoint in the dev stack: a Lambda function URL, with an SQS queue and a DynamoDB table that carry the requests to your machine, as with [`stacktape tunnel`](/cli/tunnel). The first start with `--public` for a resource adds its endpoint, which updates the dev stack once. Later starts reuse it.

The endpoint stays in the dev stack until you delete the stage, so the address never changes and a webhook you registered keeps working. A start without `--public` keeps the endpoints and does not update the dev stack for them, but nobody serves them: visitors and deployed functions that call a public URL get a page that says the address is offline. Dev mode warns about such functions when it starts.

Dev mode passes the requests to the address where the service or dev server listens on your machine, and to no other. While the service or dev server starts, restarts or has stopped, visitors get a page that says the app is not running: another program could take its port meanwhile. A rebuild that moves the server to another port moves the URL with it. Stopping dev mode, with Ctrl+C or `stacktape dev stop`, takes the URLs offline at once.

One session serves a public URL at a time. When another session serves it, the start fails and says who serves it and since when; `--take-over` moves it to your session, and the other session stops, because its workloads and deployed functions use an address that no longer leads to it. If dev mode on your machine ended without releasing a URL (a crash), the next start waits up to about a minute for that hold to expire.

### Limits

Public URLs pass HTTP requests only, with the [limits of `stacktape tunnel`](/cli/tunnel#limits):

- **No WebSockets**, so hot reload does not work over the public URL. Reload the page yourself after a change; hot reload on `localhost` works as usual. For WebSockets, add [`--websockets`](#websockets).
- **Request bodies up to 6 MB.**
- **Added time per request:** about 150 ms.

When a visitor tries to open a WebSocket, dev mode says once how to get WebSockets.

### WebSockets

Add `--websockets` when the app needs WebSockets over its public URL: a chat, live updates, or a dev server's hot reload on a phone.

```bash
stacktape dev --stage dev --region eu-west-1 --resources all --public api,web --websockets
```

Each resource of `--public` then gets a CloudFront distribution in the dev stack instead of a function URL. It reaches your machine through the dev box of your account's [dev network](/cli/dev-network), as [`stacktape tunnel --websockets`](/cli/tunnel#websockets) does. The flag applies to every resource the start names in `--public`.

- **Setup.** The first start in an account and region creates the dev network, if no dev session created it yet, and connects CloudFront to the dev box. That takes up to about 20 minutes and happens once; dev mode says so before it starts. Each new address then takes about 4 minutes. Later starts take a few seconds more, or about 25 seconds in total when the dev box was stopped: dev mode starts it and keeps it running while the session serves the addresses.
- **Cost.** About $0.01 per hour for the dev box while dev mode runs, the same box that connects deployed functions to local databases, plus CloudFront's request and data prices. Nothing while dev mode does not run.
- **Limits:** those of [`stacktape tunnel --websockets`](/cli/tunnel#websockets): no request size limit, about 80 ms added per request (115 ms for the slowest 5%), and about 80 ms for a WebSocket message's round trip, measured from Central Europe to eu-west-1.
- **Deleting the dev network** (`stacktape dev network delete`) refuses while a dev stage has such addresses. Delete the stage first, or start it once with `--websockets false`.

Everything else works as without the flag: the address stays the same, one session serves it at a time, and `--password` also guards WebSocket handshakes.

**An address keeps its kind.** Later starts serve it with WebSockets with or without `--websockets`, and so does a start without `--public`. Adding `--websockets` to a resource whose address has no WebSockets, or `--websockets false` to one whose address has them, replaces its address: a webhook you registered at the old one stops reaching your machine. Dev mode shows the old address and asks first. In agent mode or outside a terminal, add `--yes`.

### Cost

AWS bills the endpoints to your account, at the [prices of `stacktape tunnel`](/cli/tunnel#cost): about $3.70 per million requests and about $0.01 a day for each public URL while a session serves it. An endpoint that nobody serves costs nothing. Addresses with [WebSockets](#websockets) cost about $0.01 per hour for the dev box while dev mode runs.

### Security

- **The address is not a password.** It is hard to guess, but anyone who has it reaches your service while dev mode runs.
- **Requests arrive from your own machine.** Your app sees them coming from `127.0.0.1` or `::1`. An admin page or a debug endpoint that trusts local requests trusts every visitor too.
- **`--password`** asks every visitor for a password, checked before a request reaches your app, as [`stacktape tunnel --password`](/cli/tunnel#security) does. It protects every public URL of the session. Set it in `STACKTAPE_TUNNEL_PASSWORD` instead of the flag, so it does not stay in your shell history. Deployed functions that call a password-protected URL need the password too.
- **Only what you make public is reachable.** Dev mode never routes the agent server, a database or any other port to a public URL.

## Local database emulation

Selected emulatable databases run locally unless listed in `--remote-resources`. When local resources are active, dev mode runs an environment injection step so workloads can use Stacktape-provided `STP_*` variables with local endpoints. Code that reads these variables uses the same lookup path in both dev mode and deployed stacks.

| Config resource type | Local Docker image |
|---|---|
| PostgreSQL / Aurora PostgreSQL | `postgres` |
| MySQL / Aurora MySQL | `mysql` or `mariadb` |
| Redis cache | `redis` |
| DynamoDB table | `amazon/dynamodb-local` |
| OpenSearch domain | `opensearchproject/opensearch` |

Local database data persists between dev mode sessions under `.stacktape/dev-data/{stage}/`, so you typically keep your data across restarts without re-seeding.

### Start with a fresh database

Use `--fresh-db` to reset databases prepared during startup, including relay dependencies. DynamoDB Local tables share storage; see [reset scope](/local-development/local-databases#resetting-local-data).

```bash
stacktape dev --stage dev --region us-east-1 --fresh-db
```

### Connect to a deployed database instead

When you need production-like data or an engine feature the local emulator doesn't cover, pass the database name to `--remote-resources`. Stacktape deploys that database in your dev stack and uses it instead of the local Docker emulator:

```bash
stacktape dev --stage dev --region us-east-1 --remote-resources myDatabase
```

To make that permanent, set `dev.remote: true` on the resource in your config. Functions and local containers that list a remote resource in `connectTo` get the same permissions as in a full deployment.

### Resources the dev stack needs deployed

The dev stack in AWS cannot use a database that runs on your machine, except through the dev box: deployed functions get a local database's address and credentials in their environment variables and through `connectTo`. Two cases need the deployed resource:

- **DynamoDB stream triggers.** A [stream trigger](/resources/triggers/dynamodb-streams) reads the stream of the deployed table, which DynamoDB Local cannot provide. When a deployed function has a stream trigger on a table, dev mode deploys that table in the dev stack automatically and says so when it starts. Local containers and functions then use the deployed table too.
- **Any other reference to a local resource in the dev stack**, for example `iamRoleStatements` with `$ResourceParam('mainTable', 'arn')` on a function or container. Dev mode stops before it starts anything and names the resource and the config path. Add the resource to `--remote-resources` or set `dev.remote: true` on it.

For more details on local database setup, supported engines, and troubleshooting, see [Local databases](/local-development/local-databases).

## Environment variables

Workloads connected to locally emulated resources receive the same `STP_*` environment variable names as deployed stacks, with values pointing to local endpoints instead of AWS.

For a [relational database](/resources/databases/relational-database) named `myDb` wired via [`connectTo`](/configuration/connecting-resources), PostgreSQL produces variables such as:

```
STP_MY_DB_CONNECTION_STRING=postgres://...@localhost:5432/postgres
STP_MY_DB_HOST=localhost
STP_MY_DB_PORT=5432
```

In most applications, reading `STP_*` variables lets the same application code run in dev mode and deployed stacks without environment-specific branching.

Local containers also get `AWS_REGION` and `AWS_DEFAULT_REGION` with the stage's region, as deployed containers do, so AWS SDKs that read either one (boto3 reads only `AWS_DEFAULT_REGION`) find it without a profile.

Code on your machine talks to the dev stack, and deployed functions talk to your local databases, across the distance to the stage's region. In a region far from you, every first connection takes noticeably longer (several hundred milliseconds per round trip), and a client with a short connect timeout can fail. Node.js, for example, gives up on each address after 250 ms by default; raise it with `NODE_OPTIONS=--network-family-autoselection-attempt-timeout=2000`, or run dev mode in a region close to you.

## Rebuilding workloads

The dev mode terminal accepts these keys while running:

| Key | Action |
|---|---|
| Ctrl+R | From Overview, rebuild a workload. If there are several, pick one by number. |
| Ctrl+A | From Overview, rebuild all workloads |
| Tab | Switch between the dashboard and logs |
| Ctrl+C | Stop dev mode and exit |

With `--watch`, workloads rebuild automatically when source files change. Without `--watch`, press `Ctrl+R` and pick a single workload to rebuild without restarting the rest.

A workload whose rebuild fails, for example because of a syntax error, shows the error and stays failed until a rebuild succeeds. A Lambda function keeps its previous code until then. A rebuild deploys code only: after a change to the configuration file, stop dev mode and start it again.

That start updates the dev stack only when the change reaches it. Changing how a local container is built or started (its `packaging`, including `startCommand`), a frontend's `dev` settings or a local script restarts only what runs on your machine. When the dev stack is updated, functions whose code did not change keep their deployed code.

### Local EFS storage

Configured EFS mounts are not mounted or emulated on local containers. Use explicit local test storage and verify the deployed [EFS configuration](/resources/compute/web-service#efs-storage) in a deployed stage.

## Lifecycle hooks

Dev mode registers configured `beforeDev` script hooks and displays them in the dev TUI. See [Hooks and scripts](/configuration/hooks-and-scripts) for configuration details, hook types, and the full execution model.

## Dev stack isolation

Dev mode creates a dedicated dev stack and refuses to reuse any stack it did not create, regardless of name or status. Use a separate stage name such as `dev`, `dev-local`, or `dev-jane`. To connect selected databases or Redis resources to deployed AWS resources, keep the dedicated dev stage and pass `--remote-resources`.


> **Warning:** Dev mode only updates a stack that `stacktape dev` created. It marks every dev stack with the stack tag `stp:dev-stack`, and refuses any other stack on the stage, whatever its name or status: use a different stage name, or delete that stack with `stacktape delete --stage <stage>` yourself. Dev mode never deletes a stack.

If the first start of a stage fails or is interrupted, CloudFormation rolls the dev stack back. The next `stacktape dev` recognizes the stack by its tag and updates it again. Only a dev stack whose very first create failed (status `ROLLBACK_COMPLETE`) can't be updated; dev mode then asks you to delete it with `stacktape delete --stage <stage>`.


## Agent mode

When started with `--agent`, Stacktape spawns a detached daemon process. The daemon starts the agent server, writes a lock file with process and connection details, and reports readiness back to the parent command, which then exits. See [Agent mode in dev](/using-with-ai/agent-mode-in-dev) for the full guide.

Start dev mode as an agent:

```bash
stacktape dev --stage dev --region us-east-1 --resources all --agent
```

When `--agent-port` is omitted, Stacktape starts at port 7331 and searches ports 7331–7430 if the default is in use. Use `--agent-port` to request a specific port. The agent listens on `127.0.0.1` only, and every request must carry the session token stored in `~/.stacktape/dev-agent-tokens/{port}.token` (see [Authentication](/using-with-ai/agent-mode-in-dev#authentication)). If Stacktape finds an already running dev agent, the command returns that agent's connection details instead of starting another one. A Lambda build or deploy failure can leave the session running with `DEV_STARTED_WITH_FAILURES` and `ready: false`; fix the code and rebuild. A failure that aborts startup is reported separately. Inspect the returned session and status before starting another agent.

While the agent starts, the command prints its progress as JSONL `event` lines: the agent's port first, then the dev network, the dev box, the dev stack deployment with CloudFormation resource counts, and each workload and database. A first start that creates the dev network and the dev stack takes several minutes, and a heartbeat line every 20 seconds names the step it waits for.

Stop the agent of the current project with [`stacktape dev stop`](/cli/dev-stop) (`--stage` chooses between several stages, `--cwd` names another project directory):

```bash
stacktape dev stop --stage dev
```

## Command reference

For the complete list of flags and options, see the [`stacktape dev`](/cli/dev) CLI reference. For stopping agents, see [`stacktape dev stop`](/cli/dev-stop).

| Flag | Description |
|---|---|
| `--stage` | Stage name for the dev stack |
| `--region` | AWS region |
| `--resources` | Resources to run (`all` or comma-separated names) |
| `--skip-resources` | Resources to exclude from the run |
| `--watch` | Auto-rebuild on file changes |
| `--remote-resources` | Emulatable databases to connect to AWS instead of local emulation |
| `--fresh-db` | Start local databases from a fresh state |
| `--no-tunnel` | Skip the tunnels from deployed Lambda functions to local databases |
| `--public` | Web services and frontends that get a [public URL](#public-urls) (`all` or comma-separated names) |
| `--websockets` | Gives the public URLs [WebSockets](#websockets) (`false` goes back to function URLs) |
| `--password` | Password that every visitor of the public URLs must give |
| `--agent` | Run as a background daemon with HTTP server |
| `--agent-port` | Port for the agent HTTP server (default: 7331) |

## FAQ

### Do I need Docker installed for dev mode?

Yes, whenever your stack runs container workloads or locally emulated databases. Docker Desktop or a compatible Docker runtime must be running before you start dev mode. Hosting buckets and SSR frontends run through their own dev servers, and Lambda functions deploy to AWS.

### Which resource types does dev mode support, and what isn't emulated locally?

Dev mode runs container workloads ([web-service](/resources/compute/web-service), [worker-service](/resources/compute/worker-service), [private-service](/resources/compute/private-service), [multi-container-workload](/resources/compute/multi-container-workload)), [hosting buckets](/resources/frontend/static-hosting) (with `dev` config), SSR frontends (Next.js, Astro, Nuxt, SvelteKit, SolidStart, TanStack Start, Remix), and emulated databases (relational databases, Redis, DynamoDB, OpenSearch) locally. [Lambda functions](/resources/compute/lambda-function), [batch jobs](/resources/compute/batch-job), [SQS queues](/resources/messaging/sqs-queue), [SNS topics](/resources/messaging/sns-topic), [S3 buckets](/resources/storage/s3-bucket), and [state machines](/resources/orchestration/state-machine) run in the AWS dev stack. The stack can include resources such as queues even when no selected workload uses them. Restart dev mode after changing a batch job's image source. If you skip functions, the dev stack can reuse previously deployed batch images.

### How do Lambda functions connect to local databases in dev mode?

Through the dev box of your account's dev network. Functions connect to the box's private address, and the box forwards each connection to your machine over an encrypted AWS Systems Manager session that your machine opens. Nothing is published on the internet. Bulk transfers are limited to about 0.7 MB/s. See [Connecting to local databases](/local-development/debugging-lambda-functions#connecting-to-local-databases).

### How do I reset my local database data?

Run `stacktape dev --stage dev --region us-east-1 --fresh-db`. This resets databases prepared during startup, including unselected relay dependencies; DynamoDB Local tables share storage (see [reset scope](/local-development/local-databases#resetting-local-data)). Without `--fresh-db`, local data persists under `.stacktape/dev-data/{stage}/`.

### What is the difference between dev mode and deploying to a dev stage?

`stacktape dev` runs containers, frontends, and emulated databases locally and deploys a minimal dev stack to AWS. [`stacktape deploy`](/cli/deploy) provisions the full AWS infrastructure for your config and runs everything in AWS. Use dev mode for daily iteration and a full deployed stage for cloud integration testing.

### Does dev mode cost anything on AWS?

AWS usage charges can apply to Lambda invocations, API Gateway, queues, and resources deployed through `--remote-resources`. Small Lambda workloads may fall within your account's free tier. The dev box costs about $0.01 per hour while a session runs; it stops itself 30 minutes after the last session ends and costs about $0.75 per month while stopped for its disk and relay SSM parameter. Local containers and emulated databases run on your machine with no AWS charges. [Public URLs](#public-urls) cost about $3.70 per million requests and about $0.01 a day each while served (or the dev box rate plus CloudFront usage with `--websockets`).
