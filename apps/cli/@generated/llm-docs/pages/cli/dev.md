# dev

The `stacktape dev` command runs containers, frontends and supported database emulators on your machine. Lambda functions and Batch jobs run in AWS. Dev mode injects connection settings and credentials into workloads and streams their logs while you iterate on code.

## Usage

```bash
stacktape dev --stage dev-john --region eu-west-1
```


## CLI Options: `stacktape dev`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--agent` | no | `boolean` | Agent Mode — For coding agents: runs dev mode in the background with a local HTTP API for status, logs, rebuilds and database queries. The command returns once the session is ready. Its result names the API port, the token file and the log file, and the session keeps running until `stacktape dev stop`. Agent mode does not confirm anything: when the project does not exist yet, creating it fails with `CONFIRMATION_REQUIRED` unless you add `--yes`. See [Agent mode in dev](https://docs.stacktape.com/using-with-ai/agent-mode-in-dev/). | - |
| `--agent-port` | no | `number` | Agent Port — The port of the agent mode HTTP API. Implies `--agent`. By default, the first free port from 7331. | - |
| `-y, --yes` | no | `boolean` | Auto-Confirm Operation — Confirms an operation that would otherwise ask first: deleting a stack, an update that may delete stateful resources, creating a project that does not exist yet, and the other deletions that ask. Without a terminal to ask in (CI, `--agent`, machine-readable output), such an operation fails with `CONFIRMATION_REQUIRED` unless this flag is set. `--agent` does not confirm anything. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `--no-emulation` | no | `boolean` | Disable Emulation — Affects selected local directive-resolution behavior. Dev mode still deploys its AWS dev stack and uses normal container role credentials and connection variables; this flag does not make it offline or suppress credential injection. | - |
| `--docker-args` | no | `array` | Docker Arguments — Additional arguments for `docker run` when `stacktape dev` starts local workload containers. | - |
| `--fresh-db` | no | `boolean` | Fresh Database — If `true`, deletes data, schema and local credential/identity files for databases prepared during startup, including unselected relay dependencies. Other persisted databases are untouched. DynamoDB Local shares storage: resetting it removes every persisted table there. The stage password can be reused. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--no-tunnel` | no | `boolean` | No Tunnel — Disables tunnels from deployed Lambda functions to your locally emulated databases. Without this flag, functions that use a local database reach it through the dev box of your account's dev network, over an encrypted AWS Systems Manager session from your machine. With it, they cannot reach local databases; use `--remote-resources` to connect them to the deployed databases instead. VPC functions still run in the dev network. | - |
| `--password` | no | `string` | Password — Asks every visitor of the public addresses of `--public` for this password. Browsers show a sign-in page and then keep a cookie; scripts and webhooks send it as HTTP Basic credentials with any user name. Your machine checks it before a request reaches your app, and your app sees neither. Setting the `STACKTAPE_TUNNEL_PASSWORD` environment variable instead keeps it out of your shell history and the process list. | - |
| `--keep-temp-files` | no | `boolean` | Preserve Temporary Files — If `true`, preserves the temporary files generated by the operation, such as the CloudFormation template and packaged resources. These files are saved to `.stacktape/[invocation-id]`. | - |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--public` | no | `array` | Public — Gives local web services and frontends a public HTTPS address for this session, so webhooks, sign-in callbacks, a phone or a deployed function can reach them. Name the resources, comma-separated, or use `all` for every web service and frontend that runs in this session. Each address is a Lambda function URL in the dev stack: it is created on first use (about a minute) and stays the same until the stage is deleted. Other workloads, frontends and deployed functions that reference a public resource get its public address. Anyone who has the address can send requests to your app while the session runs; between sessions visitors see an offline page. Without this flag nothing in dev mode is reachable from the internet. These addresses do not carry WebSockets; add `--websockets` for that. Examples: `--public api`, `--public api,web`, `--public all`. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--remote-resources` | no | `array` | Remote Resources — Databases and Redis run locally by default. Use this flag to connect selected resources to their deployed AWS counterparts instead. Useful when you need to test against real data or when local emulation is insufficient. Examples: `--remote-resources myDb`, `--remote-resources postgres,redis`. | - |
| `--resources` | no | `array` | Resources — Specify which resources to run in dev mode. Select functions, local containers, frontends and emulated databases. Batch jobs run in AWS and cannot be selected or skipped. Unselected functions remain in the dev stack without configured triggers. Selection limits session rebuild/watch. A dev-stack update does not build unselected functions: they keep the code they run, and status lists them with when that code was deployed. They are built when the dev stack has no code for them yet or their configuration changed, and then an unselected function that does not build fails the start. If not provided, an interactive picker is shown. Use `all` to run all resources without prompting. Examples: `--resources myApi`, `--resources myApi,myDb`, or `--resources all`. | - |
| `--skip-resources` | no | `array` | Skip Resources — Exclude selectable functions, local containers, frontends and emulated databases from dev mode. Unselected functions remain deployed without their configured triggers. Selection limits session rebuild/watch. A dev-stack update does not build unselected functions: they keep the code they run, and status lists them with when that code was deployed. They are built when the dev stack has no code for them yet or their configuration changed, and then an unselected function that does not build fails the start. Batch jobs cannot be skipped with this flag. All other compatible resources will run. Useful when you want to run most resources but exclude a few. Examples: `--skip-resources myHeavyDb`, `--skip-resources fn1,fn2`. | - |
| `--take-over` | no | `boolean` | Take Over — Moves a stage that another `stacktape dev` session runs, on another machine or in another terminal, to this session. Without this flag, `stacktape dev` refuses to start a stage that runs elsewhere. With it, deployed functions reach the databases on this machine, their open database connections to the other session are closed, and the other session stops itself. With `--public`, it also moves the public addresses that another session serves to this one. | - |
| `--watch` | no | `boolean` | Watch — If `true`, rebuilds a function or container when one of its source files changes: functions are redeployed to the dev stack and containers restart with the new build. Frontend dev servers reload on their own. A change to the configuration file that a rebuild cannot apply is reported as needing a restart. | - |
| `--websockets` | no | `boolean` | WebSockets — Gives the resources of `--public` addresses that carry WebSockets too, for example for a chat, live updates or a dev server's hot reload. Each such address is a CloudFront distribution in the dev stack that reaches your machine through the dev box of your account's dev network. It costs about $0.01 per hour while dev mode runs and nothing while it does not. The first start in an account and region creates the dev network and connects CloudFront to it (about 13 minutes, once); each new address takes about 4 minutes more. Later starts take a few seconds more, or about 25 seconds in total when the dev box was stopped. An address keeps its kind: later starts serve it with WebSockets with or without this flag. Adding `--websockets` to a resource that has an address without WebSockets, or `--websockets false` to one with them, replaces its address. `stacktape dev` asks first; in agent mode or outside a terminal, add `--yes`. | - |


## What it does

The `dev` command deploys a dev stack to AWS. It includes Lambda functions, Batch jobs and configured cloud resources allowed by the dev deployment policy, such as gateways, queues, topics and buckets. Selecting workloads does not limit all cloud resources to their dependencies. The dev stack has no alarms: errors you cause on purpose while developing do not notify anyone.

- Runs containers and frontend workloads locally; Lambda functions and Batch jobs execute in AWS
- Emulates databases (PostgreSQL, MySQL, MariaDB, DynamoDB, OpenSearch) and Redis locally using Docker
- Keeps local databases on your machine, published on `127.0.0.1` only; deployed Lambda functions and Batch jobs reach them through the [dev network](/local-development/debugging-lambda-functions#the-dev-network). Use `--remote-resources` for deployed database connections
- Creates the dev stack automatically on first run — no pre-deployment required
- Injects environment variables, secrets, and AWS credentials into local workloads

## Supported resource types

The `dev` command can run the following resource types locally:

| Category | Resource types |
|----------|---------------|
| Containers | web-service, private-service, worker-service, multi-container-workload |
| Frontends | nextjs-web, astro-web, nuxt-web, sveltekit-web, solidstart-web, tanstack-web, remix-web, hosting-bucket (with `dev` config) |
| Databases (locally emulated by default) | PostgreSQL, MySQL, MariaDB, DynamoDB, Redis, OpenSearch |

## Important flags

### --resources / --skip-resources

Select Lambda functions, local containers, frontends and emulated databases. Without these flags, an interactive picker appears. Unselected functions remain in the dev stack with their configured triggers removed. Selection limits session rebuild/watch. A dev-stack update does not build unselected functions: they keep the code they run, which may not match your source, and status lists them with when that code was deployed. They are built when the dev stack has no code for them yet or their configuration changed, and then an unselected function that does not build fails the start. Batch jobs cannot be selected or skipped: they run in AWS when triggered, and their images update only when dev mode starts. Use a dev-specific configuration to omit a job or disable its triggers.

Run all resources without prompting:

```bash
stacktape dev --stage dev --region eu-west-1 --resources all
```

Run only specific resources:

```bash
stacktape dev --stage dev --region eu-west-1 --resources myApi,myDb
```

Run everything except a heavy database:

```bash
stacktape dev --stage dev --region eu-west-1 --skip-resources myHeavyDb
```

### --watch

Enables automatic file watching. When source files change, Stacktape automatically re-executes the affected compute resource.

```bash
stacktape dev --stage dev --region eu-west-1 --watch
```

### --remote-resources

Databases and Redis run locally by default. Use `--remote-resources` to connect selected resources to deployed AWS resources instead. This is useful when you need to test against real data or when local emulation is insufficient.

```bash
stacktape dev --stage dev --region eu-west-1 --remote-resources myPostgres
```

### --fresh-db

Deletes data, schema and local credential/identity files for databases prepared during startup, including deployed-workload relay dependencies that may be unselected. Other persisted databases are untouched. DynamoDB Local shares storage across tables, so resetting it removes every persisted table in that storage. See [reset scope](/local-development/local-databases#resetting-local-data).

```bash
stacktape dev --stage dev --region eu-west-1 --fresh-db
```

### --no-tunnel

Skips the tunnels from deployed Lambda functions to local databases. Without it, functions that use a local database reach it through the dev box of your account's dev network; see [Connecting to local databases](/local-development/debugging-lambda-functions#connecting-to-local-databases). VPC functions still run in the dev network.

```bash
stacktape dev --stage dev --region eu-west-1 --no-tunnel
```

### --take-over

Moves a stage that another `stacktape dev` session runs, on another machine or in another worktree, to this session. Without it, `stacktape dev` refuses to start a stage whose deployed functions already reach another session's databases, and names that session. With it, the functions reach the databases on this machine, their open database connections to the other session are closed, and the other session stops itself with a message that names this one, so it cannot redeploy functions over yours.

```bash
stacktape dev --stage dev --region eu-west-1 --take-over
```

### --public

Gives local web services and frontends a public HTTPS address while dev mode runs: `all`, or comma-separated resource names. Deployed functions that reference them reach the services on your machine, and webhooks and other devices reach them too. The address stays the same until you delete the stage. See [Public URLs](/local-development/dev-mode-overview#public-urls).

```bash
stacktape dev --stage dev --region eu-west-1 --public api,web
```

`--password` (or the `STACKTAPE_TUNNEL_PASSWORD` environment variable) asks every visitor for a password. With `--take-over`, a public URL that another session serves moves to this one.

These addresses carry HTTP only. Add `--websockets` for WebSockets, for example a chat or a dev server's hot reload:

```bash
stacktape dev --stage dev --region eu-west-1 --public api,web --websockets
```

Each address is then a CloudFront distribution that reaches your machine through the [dev network](/cli/dev-network). It costs about $0.01 per hour while dev mode runs. The first start in an account and region takes up to about 20 minutes and happens once; later starts take a few seconds more. An address keeps its kind on later starts, with or without the flag. Changing the kind (`--websockets` on an address without WebSockets, `--websockets false` on one with them) replaces the address, so dev mode asks first; in agent mode or outside a terminal, add `--yes`. See [WebSockets](/local-development/dev-mode-overview#websockets).

### --no-emulation

`--no-emulation` affects selected local directive-resolution behavior. Dev mode still deploys its AWS dev stack and uses the normal container role-credential and connection-variable paths. This flag does not make dev mode offline or suppress credential injection.

```bash
stacktape dev --stage dev --region eu-west-1 --no-emulation
```

### --agent / --agent-port

The `--agent` flag runs dev mode as a detached daemon and enables the agent HTTP server for programmatic control. Agent mode is intended for programmatic/LLM consumption and AI coding-agent workflows. The daemon spawns in the background and the parent process exits after confirming the agent is ready.

```bash
stacktape dev --stage dev --region eu-west-1 --agent
```

Agent mode does not confirm anything. When the project named with `--project` does not exist yet, `dev --agent` fails with `CONFIRMATION_REQUIRED` before it deploys. Check the name and run it again with `--yes` to create the project:

```bash
stacktape dev --stage dev --region eu-west-1 --agent --yes
```

Providing `--agent-port` also enables agent mode, so `--agent` is optional when you pass a port. Use `--agent-port` to specify a custom port for the agent HTTP server:

```bash
stacktape dev --stage dev --region eu-west-1 --agent-port 8080
```

Stop a running agent with [`dev stop`](/cli/dev-stop).

## Interactive commands

Use these shortcuts in the interactive dev dashboard.

| Key | Action |
|---------|--------|
| Ctrl+R | From Overview, rebuild a workload. If there are several, pick one by number. |
| Ctrl+A | From Overview, rebuild all workloads |
| Tab | Switch between the dashboard and logs |
| Ctrl+C | Stop dev mode and exit |

## Examples

Basic dev mode with file watching:

```bash
stacktape dev --stage dev-john --region eu-west-1 --watch
```

Run only the API function and database, skip everything else:

```bash
stacktape dev --stage dev --region eu-west-1 --resources myApi,myDatabase
```

Run locally but connect to a deployed database instead of emulating it:

```bash
stacktape dev --stage dev --region eu-west-1 --remote-resources myDatabase
```

Start a dev agent for AI coding assistant integration:

```bash
stacktape dev --stage dev --region eu-west-1 --agent --resources all
```

Start with a fresh database (deletes existing local data):

```bash
stacktape dev --stage dev --region eu-west-1 --fresh-db
```

## FAQ

### Does `stacktape dev` require Docker?

Dev mode uses Docker to emulate databases (PostgreSQL, MySQL, MariaDB, DynamoDB, OpenSearch) and Redis locally. You need Docker installed and running for local database emulation. If you use `--remote-resources` for all databases, Docker is not required for database emulation, though container workloads may still use it for local builds.

### When should I use `stacktape dev` vs `stacktape deploy`?

Use [`stacktape dev`](/cli/dev) for iterating on code locally with fast feedback loops — it runs workloads on your machine and emulates databases without a full deployment cycle. Use [`stacktape deploy`](/cli/deploy) when you need to ship to AWS, test in a real cloud environment, or validate production behavior. Dev mode is for development; deploy is for staging, production, or integration testing.

### How can I connect to a real deployed database instead of the local one?

Use `--remote-resources` with a comma-separated list of resource names (for example `--remote-resources myPostgres,myRedis`). Databases and Redis run locally by default; this flag points the selected ones at their deployed AWS counterparts when local emulation is insufficient or you need to test against real data.

### What is agent mode and when should I use it?

Agent mode (`--agent`) runs dev mode as a detached daemon with an HTTP server for programmatic control. It uses JSONL output and disables the interactive terminal UI. Use agent mode when integrating with AI coding agents, automation tools, or any workflow that needs to control dev mode programmatically. Stop a running agent with [`dev stop`](/cli/dev-stop).

### Why does `stacktape dev` stop with "Free Plan Limit Reached"?

Dev mode deploys and updates a dev stack in your AWS account, so it follows the same
[Free plan cost limit](/stacktape-console/billing-and-subscription#free-plan-cost-limit) as
[`stacktape deploy`](/cli/deploy#free-plan-cost-limit). When a Free organization's managed AWS costs this month are
above $200 and the grace period no longer applies, dev mode stops before it creates or deploys anything and prints the costs and the upgrade link. Upgrading
to the Flexible plan lifts the limit immediately. Running infrastructure is not affected, and
[`dev stop`](/cli/dev-stop) and [`delete`](/cli/delete) keep working.

## Related commands

- [`dev stop`](/cli/dev-stop) — stop a running dev agent
- [`dev network`](/cli/dev-network) — see or delete the dev network that connects deployed functions to local databases
- [`tunnel`](/cli/tunnel) — give any local port a public HTTPS address, outside dev mode
- [`deploy`](/cli/deploy) — deploy your stack to AWS
- [`logs`](/cli/logs) — fetch logs from deployed resources
