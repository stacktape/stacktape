# Agent Mode in Dev


> **Warning - Preview — in active development:** Agent mode is usable today but still evolving. Call `GET /` on the running agent server to verify available endpoints. Some details on this page may change between Stacktape releases.


Stacktape [dev mode](/local-development/dev-mode-overview) can start a local HTTP API alongside your workloads and databases. Agent mode gives AI coding assistants (or any HTTP client) programmatic access to check workload status, trigger rebuilds, read log file paths, inspect environments, query and reset local databases, run seed scripts, invoke dev functions, and call reviewed read-only AWS SDK operations.

## When to use

Enable agent mode when an assistant or script drives the edit-test-fix loop:

- **AI-driven development:** your assistant starts `stacktape dev --agent` (or uses the MCP `stacktape_dev` tool), then checks status, rebuilds workloads, reads logs, queries local databases, reads AWS resources, and stops dev mode.
- **Automated test harnesses:** a script verifies application behavior during development against the status, env, reset, seed, or database endpoints.
- **Local database inspection:** run SQL queries, check Redis keys, scan DynamoDB items, or search OpenSearch indices against local dev databases without installing separate database clients.

## When NOT to use

- **Manual development:** when you edit code yourself and check results in a browser, standard [dev mode](/local-development/dev-mode-overview) without `--agent` is simpler and easier to read in a terminal.
- **Production observability:** agent mode runs locally. For deployed stacks, use [`stacktape logs`](/cli/logs), [`stacktape metrics`](/cli/metrics), or the [Stacktape Console](/stacktape-console/console-overview).
- **CI/CD pipelines:** use [`stacktape deploy`](/cli/deploy) directly in your pipeline. Agent mode is for local development only.

## Starting agent mode

Add the `--agent` flag to [`stacktape dev`](/cli/dev) to start the HTTP API server alongside your workloads.

```bash
stacktape dev --agent --agent-port 9900 --stage dev --region eu-west-1
```

| Flag            | Description                                                                              |
| --------------- | ---------------------------------------------------------------------------------------- |
| `--agent`       | Enables the agent HTTP API server alongside dev mode                                     |
| `--agent-port`  | Port for the agent HTTP server (initial search for a free port starts at `7331` and ends at `7430`)        |
| `--stage`       | Stage used for dev mode and the `.stacktape/dev-data/{stage}/` directory                 |
| `--region`      | Session AWS region; `/aws/sdk` rejects any different region                              |
| `--resources`   | Which workloads to run (`all` or comma-separated names)                                  |
| `--fresh-db`    | Reset local database data on startup                                                     |
| `--yes`         | Confirms creating a project that does not exist yet, or replacing a public URL whose kind `--websockets` changes. `--agent` never confirms it; without `--yes` the start fails with `CONFIRMATION_REQUIRED` |

Once ready, Stacktape prints the agent URL and a summary of available endpoints. Local database data persists in `.stacktape/dev-data/{stage}/` between runs. See [reset scope](/local-development/local-databases#resetting-local-data) before using `--fresh-db`: it resets prepared databases, including relay dependencies, and DynamoDB Local tables share storage.

### Startup progress

A first start creates the account's dev network and the stage's dev stack and takes several minutes; a warm start takes seconds. While the agent starts, the command prints one JSONL `event` line per step with `"phase": "DEV_STARTUP"`, so an assistant can tell a long start from a hung one:

| `eventType`    | Reports                                                                                         |
| -------------- | ----------------------------------------------------------------------------------------------- |
| `DEV_SESSION`  | The agent's port and token file first (`detail.kind: "dev-agent"`), the project, stage, region and config file the session resolved (`detail.kind: "dev-target"`), a heartbeat every 20 s, and "Dev session ready" |
| `DEV_NETWORK`  | Creating, updating or reusing the dev network                                                   |
| `DEV_BOX`      | Starting the dev box and connecting to it                                                       |
| `DEV_STACK`    | Creating or updating the dev stack; CloudFormation `UPDATE_STACK` events carry resource counts  |
| `DEV_WORKLOAD` | Each workload starting and running, or its error (`instanceId` is the workload name)            |
| `DEV_DATABASE` | Each local database starting and running, or its error                                          |

If the start fails, the final `result` line carries the failure's own code and hints, for example `CLI_DEV_STACK_CONFLICT` with how to resolve it. Dev mode never updates or deletes a stack it did not create. A dev stack in `ROLLBACK_COMPLETE` requires explicit deletion before another start; `UPDATE_ROLLBACK_COMPLETE` permits another start. A stack still rolling back or in `UPDATE_ROLLBACK_FAILED` must finish or recover before an update can proceed. If the session starts with failed workloads, the command reports `DEV_STARTED_WITH_FAILURES`. The session keeps running with `ready: false` so you can [inspect the failures](#status) and rebuild.

## Authentication

The agent listens on `127.0.0.1` only and accepts a request only when it carries the session's token. Each `stacktape dev --agent` run creates a new random token and stores it in `~/.stacktape/dev-agent-tokens/{port}.token` in your home directory (`%USERPROFILE%\.stacktape\dev-agent-tokens\{port}.token` on Windows). Because the file is named after the agent's port, any of your tools can find it from any directory. Only your user can read the file. Stacktape deletes it when the agent stops, and an agent that starts later removes the files of agents that were killed. The startup message and the `AGENT_READY` result print the file path, never the token.

Every request must send the token in an `Authorization: Bearer` header. POST requests must also send `content-type: application/json`. The examples on this page use these shell variables:

```bash
AGENT=http://127.0.0.1:9900
AUTH="Authorization: Bearer $(cat ~/.stacktape/dev-agent-tokens/9900.token)"
JSON='content-type: application/json'

curl -H "$AUTH" $AGENT/status
```

The agent refuses requests that a web page or another machine could send:

| Request                                                              | Response                     |
| -------------------------------------------------------------------- | ---------------------------- |
| No token or a wrong token                                            | `401 UNAUTHORIZED`           |
| A `Host` header other than `127.0.0.1:{port}` or `localhost:{port}`  | `403 FORBIDDEN`              |
| Any request with an `Origin` header (sent by browsers)               | `403 FORBIDDEN`              |
| A POST without `content-type: application/json`                      | `415 UNSUPPORTED_MEDIA_TYPE` |

The 401 response names the token file, so a coding assistant that forgot the header can recover on its own. [`stacktape dev stop`](/cli/dev-stop) and the [MCP server](/using-with-ai/mcp-server-setup) read the token file themselves. `dev stop` stops the agent of the project in the current directory; pass `--cwd <directory>` for another project directory and `--stage <stage>` when several stages run.


> **Tip:** Call `GET /` on the agent server for a live endpoint listing, or `GET /?compact=true` for a shorter LLM-oriented response: it includes the current phase, auth hint and token file path, workload names, running local resources with their primary query and schema endpoints, core action templates (rebuild, logs, env, reset, seed, aws, stop), and a pointer to `GET /`.


## Response format

Every agent endpoint wraps its result in a consistent JSON envelope so clients can handle success and error uniformly.

```json
{
  "v": "1.0",
  "ok": true,
  "code": "OK",
  "message": "OK",
  "data": {}
}
```

| Field     | Description                                                                          |
| --------- | ------------------------------------------------------------------------------------ |
| `v`       | Envelope version (currently `"1.0"`)                                                 |
| `ok`      | `true` on success, `false` on error                                                  |
| `code`    | Machine-readable status. Common values include `OK`, `NOT_FOUND`, `VALIDATION_ERROR`, `INTERNAL_ERROR`, `ALREADY_EXISTS`, `AUTH_ERROR`, and `READ_ONLY_VIOLATION` |
| `message` | Human-readable description (optional; most responses include it)                     |
| `data`    | Endpoint-specific payload (present when the endpoint returns structured data)        |

Many not-found and validation errors include contextual hints in `data`, such as an `available` array of valid resource names or a `hint` string describing expected input. For example, requesting `GET /env/{workload}` for a non-existent workload returns the list of available workloads in `data.available` and a usage hint in `data.hint`.

Response examples on this page sometimes omit envelope fields such as `v` for brevity.

## Core endpoints

### Status

The `/status` endpoint reports the current agent phase and a map of workload names to their local URLs (if running) or status strings. AI agents should poll this endpoint after starting dev mode and wait for `"ready"` before testing workload URLs.

```bash
curl -H "$AUTH" $AGENT/status
```

```json
{
  "v": "1.0",
  "ok": true,
  "code": "OK",
  "data": {
    "phase": "ready",
    "ready": true,
    "failedWorkloads": [],
    "workloads": {
      "api": "http://localhost:3000",
      "worker": "running"
    },
    "sessionId": "0b6c…",
    "projectDirectory": "/home/me/my-app",
    "projectName": "my-app",
    "stage": "dev",
    "region": "eu-west-1",
    "pid": 12345
  }
}
```

`sessionId`, `projectDirectory`, `projectName`, `stage` and `region` identify the session; `dev stop` and the MCP server use them to find the agent of a project.

A session started with [`--public`](/local-development/dev-mode-overview#public-urls) also has `publicUrls`, a map of workload names to their public URLs, for example `{"api": "https://abc….lambda-url.eu-west-1.on.aws"}`, and `publicUrlsPasswordProtected`, whether visitors must give the session's `--password`. When a public URL does not lead to the app, for example while it restarts, the reason follows the URL in parentheses. A `stacktape dev --agent` start that finds the stage's session running fails with `DEV_SESSION_PUBLIC_URLS_MISMATCH` when it asks for a public resource or a password that session does not have, or for `--websockets` on a URL that session serves without them.

`publicUrlsWithWebSockets` lists the workloads whose public URLs carry [WebSockets](/local-development/dev-mode-overview#websockets) (`--websockets`); the ready result and verbose mode mark them with `publicUrlWebSockets: true`. An address keeps its kind on later starts. A start that changes it, with `--websockets` for an address without WebSockets or `--websockets false` for one with them, replaces the address: without `--yes` it fails with `CONFIRMATION_REQUIRED`, names the address it would replace, and changes nothing. Ask the user before you repeat it with `--yes`, because webhooks registered at the old address stop reaching the app. The first `--websockets` start in an account and region can take up to about 20 minutes.

The `phase` value is one of `starting`, `ready`, `rebuilding`, `stopping`, or `stopped`. The phase becomes `ready` when startup finishes, even if a workload failed, and `/stop` moves it to `stopping`. The `ready` field is `true` only when the phase is `ready`, every workload is `running`, and the configuration file still matches the one the session started with. A container workload with a port is `running` once that port accepts connections, after a start and after a rebuild; one that does not within 120 seconds gets the status `error`. A workload that failed, crashed or failed to rebuild makes `ready` false and appears in `failedWorkloads` with its error, so an assistant waiting for `ready` never tests against a workload that is down or runs outdated code. When the configuration file changed, `ready` is false and `restartRequired` explains that dev mode has to restart (see [Rebuild](#rebuild)). A frontend whose running dev server printed an error, such as a request that failed in the app's code with its cause, stays `running` and keeps the session ready, because its server still serves: the error is in `requestErrors` (and the workload's `requestError` in verbose mode) until the next successful request, compile or code update.

When startup finishes with failed workloads, `stacktape dev --agent` exits with a non-zero status and reports `DEV_STARTED_WITH_FAILURES`. Its result includes the log file path and each failed workload's name and error. The session stays up with `ready: false`. A function that failed to build may still serve its previous code. A container that timed out can become `running` on its own once its port accepts connections. For a build error, fix the code and call `POST /rebuild/{name}`.

For detailed information including uptime, per-workload type/port/error data, local resource status, and the log file path, use verbose mode.

```bash
curl -H "$AUTH" "$AGENT/status?verbose=true"
```

The verbose response replaces the workload string map with an array of objects containing `name`, `type`, `status`, `url`, `port`, and `error` fields, `publicUrl` and `publicUrlProblem` for a workload with a public URL, plus a `localResources` array, `uptime` in seconds, and the `logFile` path. Workload `status` is one of `pending`, `starting`, `running`, `error`, or `stopped`. Local resource status uses the same values.

### Logs

The `/logs` endpoint returns the path to the JSONL log file on disk. Logs are **not** streamed through the HTTP response; read the file directly using tools like `tail`, `grep`, or `jq`.

```bash
curl -H "$AUTH" $AGENT/logs
```

```json
{
  "v": "1.0",
  "ok": true,
  "code": "OK",
  "data": {
    "logFile": ".stacktape/dev-agent/9900-logs.txt",
    "format": "jsonl",
    "hint": "Use standard tools: tail -n 50 <logFile> | jq ."
  }
}
```

Each line in the log file is a JSON object with these fields:

| Field    | Example                      | Description                           |
| -------- | ---------------------------- | ------------------------------------- |
| `ts`     | `"2025-03-15T14:30:15Z"`    | When the line was produced. For a deployed function, the CloudWatch event time, not the time it was fetched |
| `source` | `"api"`, `"dev"`             | Workload or database that produced the line, or `dev` for dev mode itself |
| `level`  | `"info"`, `"warn"`, `"error"` | Severity level                      |
| `msg`    | `"Server started on :3000"`  | Log message content, without terminal colors |

Lines with `"source":"dev"` record dev mode's own lifecycle: startup steps, file changes, rebuilds started, finished or failed with the error, dev stack updates and dev box state. Grep them to see what dev mode did, for example whether a rebuild failed:

```bash
grep '"source":"dev"' .stacktape/dev-agent/9900-logs.txt
```

Sessions on the same port share a log file. Each session appends to the file and starts with a `"msg":"Dev session started"` line whose `session` field names its session ID, project directory and stage. Stacktape rotates the file to `<file>.1` at about 10 MiB, replacing any older copy. It checks the size at startup and as it writes new lines.

Deployed dev functions keep their source maps and run with `--enable-source-maps`, so stack traces in the log point at your source files rather than the bundle.

View the last 50 lines:

```bash
tail -n 50 .stacktape/dev-agent/9900-logs.txt
```

Filter for errors only:

```bash
grep '"level":"error"' .stacktape/dev-agent/9900-logs.txt
```

Filter by a specific workload:

```bash
grep '"source":"api"' .stacktape/dev-agent/9900-logs.txt
```

Use `tail -F` to keep following the log by name when it rotates.

### Environment variables

The `/env/{workload}` endpoint returns the environment variables available to a specific workload. For Lambda functions, variables are fetched from the deployed AWS function configuration. A function that uses a local database shows that database's `STP_*` variables with the address of the [dev box](/local-development/debugging-lambda-functions#connecting-to-local-databases), through which the function reaches it. For containers and frontends, variables are read from the local runner state. A container whose image failed to build still shows the environment it would get. A workload that failed before dev mode prepared its environment, for example because the dev stack did not deploy, returns `WORKLOAD_NOT_STARTED` with its error.

```bash
curl -H "$AUTH" $AGENT/env/api
```

```json
{
  "v": "1.0",
  "ok": true,
  "code": "OK",
  "data": {
    "workload": "api",
    "type": "function",
    "source": "aws",
    "envVars": {
      "STP_NOTES_TABLE_TABLE_NAME": "my-project-dev-notesTable",
      "AWS_REGION": "eu-west-1"
    },
    "count": 2
  }
}
```

Secret values are masked. The agent replaces the values of variables read from `$Secret` or `$SsmParam`, of variables whose names mark them as secret (such as `PASSWORD`, `TOKEN`, `KEY`, `SECRET` or `AUTHORIZATION`, which includes the AWS credentials of container workloads), and the password inside connection strings, for example `postgresql://[redacted:credentials]@localhost:5432/app`. Host names, private IP addresses, ports, database names and plain settings stay readable. A deployed dev function reaches a local database at the private address of the dev box, such as `10.230.4.17`, so its `/env` shows that address. Public IP addresses are masked as `[redacted:ip]`. Your workloads still receive the real values.

Local databases never use the deployed database's secret. When the configured password is a directive such as `$Secret('db', 'password')`, dev mode generates a local password, keeps it in `.stacktape/dev-data/{stage}/{resource}/password`, and gives that same password to the container, the deployed dev functions and local workloads.

This endpoint is useful for debugging [`connectTo`](/configuration/connecting-resources) wiring: if an expected `STP_*` variable is missing, the workload's `connectTo` array likely does not reference the target resource. The `source` field is `"aws"` for Lambda functions (fetched from the deployed function configuration) and batch jobs (fetched from the deployed AWS Batch job definition, with variables from `secrets` listed by name in `secretEnvNames`), or `"local"` for containers and frontends (`hosting-bucket`, `nextjs-web`, and SSR web workloads such as `astro-web`, `nuxt-web`, `sveltekit-web`, `solidstart-web`, `tanstack-web`, and `remix-web`, read from the local runner state).

### Rebuild

After editing application code, call `POST /rebuild/{name}` to rebuild the workload you changed. With `--watch`, dev mode watches source files and triggers rebuilds for you.

Rebuild a specific workload:

```bash
curl -X POST -H "$AUTH" -H "$JSON" -d '{}' $AGENT/rebuild/api
```

Rebuild all workloads at once:

```bash
curl -X POST -H "$AUTH" -H "$JSON" -d '{}' $AGENT/rebuild/all
```

The request answers after the workload has been rebuilt and, for a Lambda function, its new code deployed. A rebuild that fails, for example because of a syntax error, answers with `ok: false`, the code `REBUILD_FAILED`, the build error, the failed workloads and the log file path:

```json
{
  "v": "1.0",
  "ok": false,
  "code": "REBUILD_FAILED",
  "message": "Rebuild failed. api: Build failed: Unexpected ;",
  "data": {
    "failedWorkloads": [{ "name": "api", "error": "Build failed: Unexpected ;" }],
    "logFile": ".stacktape/dev-agent/9900-logs.txt",
    "hint": "The failed workloads keep the status error. A failed function keeps its deployed code, and a container's error says whether its previous build still serves requests. Fix the error and rebuild again."
  }
}
```

The workload then has the status `error` and `/status` reports `ready: false` until a rebuild of it succeeds. Its previous code may still answer requests, so a test that passes while the workload is in `error` does not test your change.

When the rebuilt workload's files are also used by other workloads, such as a shared package in a monorepo, and changed after those workloads were last built, the result names them in `staleWorkloads` with the changed files, and the message says so: `Rebuilt api. quote, report also use changed files (packages/shared/src/index.ts) and still run the previous build; rebuild them or rebuild all.` With `--watch`, a change rebuilds every workload that uses the file.

A batch job runs in AWS from the image dev mode built when it started, and no rebuild builds it again. When that image also uses the changed files, the result names the job in `staleRemoteImages` and the message says to restart dev mode, which builds and pushes the image again. Images built from a Dockerfile or with Railpack report their files; a job whose image reports none is not named.

`/rebuild/all` leaves running frontends (Next.js, other SSR frameworks and static sites with a dev command) alone, because their dev servers load changed code themselves; the result lists them in `leftRunning`. A frontend whose server failed is restarted, and `/rebuild/{name}` restarts a frontend's server.

A rebuild deploys code only. When the Stacktape configuration file changed since dev mode started, the rebuild does nothing and answers with the code `CONFIG_CHANGED_RESTART_REQUIRED`. A change to the `scripts` section alone does not count: scripts run only on request, and the seed endpoint reads them from the file each time. It still counts when another part of the configuration reads the scripts with `$This()`. Stop dev mode and start it again: the start updates the dev stack with the new configuration. Formatting and comments do not count as a change. The refused workloads keep their status and their previous build keeps serving; `ready` stays false and `restartRequired` explains why. If you revert the configuration instead, the next rebuild, or with `--watch` the configuration check, rebuilds them.

With `--watch`, dev mode rebuilds a workload when one of its source files changes, through the same path, so a failed build sets the same `error` status and writes the error to the log file. It also watches the configuration file and sets `restartRequired` when it changes. `stacktape dev --agent --watch` reports the session started only after the watcher is running, so an edit made right after the start is rebuilt.

A workload builds one rebuild at a time. A request for a workload that is rebuilding waits for that build and then builds the current files, and further requests made meanwhile join it. Only the last build sets the workload's status, so the status always reflects the newest files.

Running `stacktape dev --agent` again while the session runs reports the same workloads, URLs and database ports as the start did. When the session waits for a restart, the command fails with `CLI_DEV_RESTART_REQUIRED`. When a workload in it failed, the command fails with `DEV_STARTED_WITH_FAILURES`, and while it still starts, with `DEV_SESSION_NOT_READY`; the session keeps running and the result's `data` carries it with `ready: false` and `failedWorkloads`.

### Liveness check

`GET /health` returns the current agent phase as a lightweight liveness check. Unlike `/status`, `/health` omits workloads and local resources and returns only `ok` and `phase` inside the standard envelope. Use `/status` for full workload details.

```bash
curl -H "$AUTH" $AGENT/health
```

### Resource health checks

Check the health of a specific local resource (database, cache). The agent monitors local resources automatically, but this endpoint triggers an immediate check and returns the result.

```bash
curl -H "$AUTH" $AGENT/health/myDb
```

The response includes `name`, `type`, `port`, `host`, and the `status` value returned by the local health monitor. If the resource name doesn't match any running local resource, the error response includes an `available` array listing valid resource names.

### Stop

Gracefully shut down dev mode, all workloads, and all local resources.

```bash
curl -X POST -H "$AUTH" -H "$JSON" -d '{}' $AGENT/stop
```

Calling stop when the agent is already stopping or stopped returns success without side effects.

## Database endpoints

Agent mode exposes database endpoints for PostgreSQL, MySQL/MariaDB, Redis, DynamoDB and OpenSearch. Most operate on local instances. DynamoDB `query`, `scan`, `schema` and `sample` can also read a table deployed by the dev stack and mark responses `deployed: true`; `get`, `put`, `delete` and `reset` require a local table. `GET /` lists endpoint groups for running local resources. Errors include available resource names where applicable.

The `{name}` path parameter in every database endpoint matches the resource name in your Stacktape configuration. If you reference a name that doesn't exist, the error response includes an `available` array listing the valid resource names.


> **Warning:** The SQL and Redis endpoints return `DESTRUCTIVE_OPERATION` for commands such as `DROP TABLE` and `FLUSHALL` unless you send `{"confirm": true}`. SQL that Stacktape cannot classify also needs confirmation. Some deletes run without it, including Redis `DEL` and a simple SQL `DELETE` by primary key. DynamoDB and OpenSearch deletes need the key or document identifier shown below and do not check `confirm`.


### PostgreSQL

Available when dev mode is running a local instance for a [relational database](/resources/databases/relational-database) with a PostgreSQL engine in your Stacktape configuration.

```bash
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/postgres/myDb/query \
  -d '{"sql": "SELECT * FROM users LIMIT 10"}'
```

| Endpoint                          | Method | Description                    | Parameters                            |
| --------------------------------- | ------ | ------------------------------ | ------------------------------------- |
| `/postgres/{name}/query`          | POST   | Execute SQL                    | `{sql, limit?, timeout?, confirm?}`   |
| `/postgres/{name}/schema`         | GET    | Column types and constraints   | `?tables=t1,t2` (optional filter)     |
| `/postgres/{name}/tables`         | GET    | List all tables                |                                       |
| `/postgres/{name}/explain`        | POST   | Query execution plan           | `{sql, analyze?}`                     |
| `/postgres/{name}/indexes`        | GET    | Index definitions              | `?table=name` (optional filter)       |
| `/postgres/{name}/stats`          | GET    | Table statistics               | `?table=name` (optional filter)       |
| `/postgres/{name}/sample`         | GET    | Sample rows from a table       | `?table=name&limit=5`                 |

### MySQL

Available when dev mode is running a local instance for a [relational database](/resources/databases/relational-database) with a MySQL or MariaDB engine in your Stacktape configuration. The endpoint path uses `/mysql/` for both MySQL and MariaDB resources.

```bash
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/mysql/myDb/query \
  -d '{"sql": "SHOW TABLES"}'
```

| Endpoint                        | Method | Description                    | Parameters                                             |
| ------------------------------- | ------ | ------------------------------ | ------------------------------------------------------ |
| `/mysql/{name}/query`           | POST   | Execute SQL                    | `{sql, limit?, timeout?, confirm?}`                    |
| `/mysql/{name}/schema`          | GET    | Column types and constraints   | `?tables=t1,t2` (optional filter)                      |
| `/mysql/{name}/tables`          | GET    | List all tables                |                                                        |
| `/mysql/{name}/explain`         | POST   | Query execution plan           | `{sql, format?}` (format: `"traditional"`, `"json"`, or `"tree"`) |
| `/mysql/{name}/indexes`         | GET    | Index definitions              | `?table=name` (optional filter)                        |
| `/mysql/{name}/stats`           | GET    | Table statistics               | `?table=name` (optional filter)                        |
| `/mysql/{name}/sample`          | GET    | Sample rows from a table       | `?table=name&limit=5`                                  |

A PostgreSQL or MySQL query that writes rows (`INSERT`, `UPDATE`, `DELETE`) returns the number of rows it changed in `affectedRows`, as the database driver reports it. `rowCount` is the number of rows returned, or the number of changed rows when the statement returns none.

### Redis

Available when dev mode is running a local instance for a [Redis cache](/resources/databases/redis) in your Stacktape configuration. The `cmd` field accepts a Redis command as a single string (e.g. `"GET mykey"`, `"SET user:1 '{\"name\":\"Alice\"}'"`).

```bash
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/redis/myCache/command \
  -d '{"cmd": "GET session:user123"}'
```

| Endpoint                       | Method | Description                  | Parameters                       |
| ------------------------------ | ------ | ---------------------------- | -------------------------------- |
| `/redis/{name}/command`        | POST   | Execute any Redis command    | `{cmd, confirm?}`               |
| `/redis/{name}/keys`           | GET    | List keys matching pattern   | `?pattern=*&limit=100`          |
| `/redis/{name}/get`            | GET    | Get value by key             | `?key=name`                     |
| `/redis/{name}/ttl`            | GET    | Get TTL for a key            | `?key=name`                     |
| `/redis/{name}/info`           | GET    | Server info                  | `?section=memory` (optional)    |
| `/redis/{name}/type`           | GET    | Get type of a key            | `?key=name`                     |

### DynamoDB

`query`, `scan`, `schema` and `sample` support both local tables and tables deployed by the dev stack (responses include `deployed: true`). `get`, `put`, `delete` and `reset` require a local [DynamoDB table](/resources/databases/dynamodb). Key parameters (`pk`, `sk`) are objects mapping attribute names to values, for example `{"userId": "123"}`.

```bash
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/dynamodb/notesTable/scan \
  -d '{"limit": 10}'
```

| Endpoint                           | Method | Description                  | Parameters                                    |
| ---------------------------------- | ------ | ---------------------------- | --------------------------------------------- |
| `/dynamodb/{name}/query`           | POST   | Query by partition/sort key  | `{pk: {key: val}, sk?, index?, limit?}`       |
| `/dynamodb/{name}/scan`            | POST   | Full table scan              | `{filter?, limit?}`                           |
| `/dynamodb/{name}/get`             | POST   | Get single item              | `{pk: {key: val}, sk?}`                       |
| `/dynamodb/{name}/put`             | POST   | Put an item                  | `{item: {...}}`                               |
| `/dynamodb/{name}/delete`          | POST   | Delete an item               | `{pk: {key: val}, sk?}`                       |
| `/dynamodb/{name}/schema`          | GET    | Table key schema and indexes |                                                |
| `/dynamodb/{name}/sample`          | GET    | Sample items                 | `?limit=5`                                    |

### OpenSearch

Available when dev mode is running a local instance for an [OpenSearch domain](/resources/databases/opensearch) in your Stacktape configuration. Query bodies follow standard OpenSearch query DSL.

```bash
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/opensearch/searchDomain/search \
  -d '{"query": {"match": {"title": "serverless"}}, "limit": 10}'
```

| Endpoint                             | Method | Description                  | Parameters                           |
| ------------------------------------ | ------ | ---------------------------- | ------------------------------------ |
| `/opensearch/{name}/search`          | POST   | Search documents             | `{query: {...}, index?, limit?}`     |
| `/opensearch/{name}/get`             | GET    | Get document by ID           | `?index=idx&id=docid`               |
| `/opensearch/{name}/put`             | POST   | Index a document             | `{index, id?, doc: {...}}`           |
| `/opensearch/{name}/delete`          | POST   | Delete a document            | `{index, id}`                        |
| `/opensearch/{name}/indices`         | GET    | List all indices             |                                      |
| `/opensearch/{name}/mapping`         | GET    | Get index mapping            | `?index=idx`                         |
| `/opensearch/{name}/analyze`         | POST   | Analyze text with tokenizer  | `{text, analyzer?, index?}`          |
| `/opensearch/{name}/count`           | GET    | Count documents              | `?index=idx` (optional)              |

## Reset and seed local databases

An end-to-end test needs a known database state. Resetting deletes the data of the local databases and keeps their schema, so a test can start from empty tables without restarting dev mode. A seed script then writes the rows the test expects.

```bash
# Every local database, keeping the settings table
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/reset/all -d '{"confirm": true, "keepTables": ["settings"]}'
# One database
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/reset/myDb -d '{"confirm": true}'
# Run the seed script from the config
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/scripts/seed/run -d '{}'
```

| Endpoint                  | Method | Description                                                         | Parameters                   |
| ------------------------- | ------ | ------------------------------------------------------------------- | ---------------------------- |
| `/reset/{name}`           | POST   | Delete the data of one local database, or of all with `/reset/all` | `{confirm: true, keepTables?}` |
| `/scripts/{script}/run`   | POST   | Run a `local-script` from the config against the local databases    | `{timeoutSeconds?}`          |

A reset requires `{"confirm": true}` and changes only databases that dev mode runs on your machine; any other name returns `NOT_FOUND`. What it does per database type:

- **PostgreSQL**: one `TRUNCATE ... RESTART IDENTITY` of every table in the database's own schemas, so identity columns start again at 1. Tables that extensions own, such as PostGIS's `spatial_ref_sys`, stay.
- **MySQL and MariaDB**: `TRUNCATE` of every table of the configured database, which also resets `AUTO_INCREMENT`. A database without `dbName` uses the MySQL system database `mysql`. The reset refuses it, like the other system databases `sys`, `performance_schema` and `information_schema`, because they hold the server's users and state; set `dbName` on the engine to reset the application's data.
- **Redis**: `FLUSHALL`.
- **DynamoDB**: deletes every item; the table and its indexes stay.
- **OpenSearch**: not supported. `/reset/all` skips it and names it in `skipped`; start dev mode with `--fresh-db` to delete its data.

Migration history tables stay in every SQL database, so the schema and the migration tool still agree after a reset: `_prisma_migrations`, `__drizzle_migrations`, `knex_migrations`, `kysely_migration`, `pgmigrations`, `migrations`, `mikro_orm_migrations`, `SequelizeMeta`, `schema_migrations`, `flyway_schema_history`, `databasechangelog`, `alembic_version`, `django_migrations`, `goose_db_version`, `__EFMigrationsHistory` and their lock tables. `keepTables` names more tables to keep. A kept table that references a reset table through a foreign key stops the reset with an error instead of being emptied with it.

The seed is a script from the `scripts` section of your config. It runs as a [`beforeDev` hook](/configuration/hooks-and-scripts) would: its `connectTo` resources resolve to the local databases of this session, and the response carries its output. It is stopped after `timeoutSeconds` (default 50, at most 280) and then returns `SCRIPT_TIMEOUT`. The seed reads the script from the config file as it is now, so a script added or edited after dev mode started runs without a restart; a config file that no longer loads returns `CONFIG_INVALID`.

The seed endpoint refuses scripts that reference a deployed resource it knows about. It checks every string of the script, including directives nested in `$Format` and directives inside commands: `connectTo` and `$ResourceParam` must name databases running locally, and `$CfResourceParam`, `$StackOutput`, `$CfStackOutput` and `$CfFormat` are refused. Bastion scripts and scripts that assume a workload's role are refused. After the directives resolve, a script whose environment or commands contain the host or endpoint of one of the stack's deployed databases is refused before it runs.


> **Warning:** A seed script is not a sandbox. It runs on your machine with your AWS credentials, so it can still reach deployed data in ways the check cannot see: a value read with `$Secret`, a URL written literally in the script or in an `.env` file it loads, or an AWS SDK call. Keep seed scripts pointed at the connection that dev mode gives them.


```typescript
scripts: {
  seed: {
    type: 'local-script',
    properties: {
      executeCommand: 'npx prisma db seed',
      // STP_MAIN_DATABASE_CONNECTION_STRING points at the local database
      connectTo: ['mainDatabase']
    }
  }
}
```

## Invoke a function with a test event

A function that no URL reaches, such as one triggered by a schedule, a queue, a topic or a stream, can be tested by invoking it with an event of that shape. `/functions/{name}/invoke` invokes a function of this session in AWS and returns what it returned.

```bash
# Get sessionId, stage and the function ARN in deployedResources from /status?verbose=true
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/functions/nightly-report/invoke \
  -d '{"event": {"source": "aws.events", "detail-type": "Scheduled Event"}, "confirm": true,
       "expectedSessionId": "<sessionId>", "expectedStage": "dev",
       "expectedFunctionArn": "arn:aws:lambda:eu-west-1:123456789012:function:my-app-dev-nightly-report"}'
```

The function runs its deployed code with its own role, so it can change data and call other services. Get `sessionId`, `stage`, and the function's `arn` in `deployedResources` from `GET /status?verbose=true`. Send them as `expectedSessionId`, `expectedStage`, and `expectedFunctionArn`. A missing field returns `SESSION_BINDING_REQUIRED`. If the session, stage or ARN has changed, the endpoint returns `DEV_SESSION_CHANGED`. Neither invokes anything.

Only a `running` function in this session can be invoked. An unknown name returns `NOT_FOUND` with the session's functions, an excluded function returns `NOT_IN_SESSION`, and a function whose rebuild failed returns `WORKLOAD_NOT_RUNNING`. An otherwise valid request without `"confirm": true` returns `CONFIRMATION_REQUIRED` and invokes nothing.

The JSON-encoded test event can be at most 256 KiB. Before invoking, the agent reads the function and its environment in AWS. It masks the returned `payload` using that environment, including values read with `$Secret` or `$SsmParam`, and every other environment the session knows. It truncates the masked payload to 16,384 UTF-16 code units and reports its original length in `payloadTruncatedFrom` if it was longer. A JSON payload is masked value by value before serialization, so secrets containing quotes or backslashes are masked too. If the function cannot be read, or Lambda reports an environment error or returns no environment for a function whose configuration sets variables, the endpoint returns `MASKING_UNAVAILABLE` and invokes nothing. The response includes `functionArn`, `statusCode`, `payload`, and `durationMs`.

Masking keeps secret values from reaching an assistant's transcript or the logs by accident: values read with `$Secret` or `$SsmParam` and values under names such as `PASSWORD`, `SECRET`, `TOKEN` or `KEY` are replaced wherever they appear as they are, trimmed, line by line or escaped in JSON. It is not a boundary against code the assistant writes itself, which can always print a secret in another form, such as base64, URL-encoded or split up; those forms are not matched. A handler that throws returns `FUNCTION_ERROR` with `functionError` and the error payload, and a failed call to Lambda returns `INVOKE_FAILED`. What the function logs arrives in the session's logs. The `/aws/sdk` endpoint below stays read-only and refuses `Invoke`.

## AWS SDK access

Agent mode exposes reviewed read-only AWS SDK commands through `/aws/sdk`. It sends only the operations that [`aws call`](/cli/aws-call#safety-model) accepts; any other operation, including Secrets Manager and SSM value reads, is rejected before reaching AWS. Environment variable values and Cognito client secrets come back redacted, and CloudFormation templates come back as structure without values. Other reads, such as log events and S3 objects, return application data as it is.

The endpoint assumes the dev agent IAM role deployed with the dev stack. Most reads are limited to this stack in the session region by CloudFormation's stack-name tag or by resource identifiers such as API Gateway API IDs. CloudWatch metrics and alarms, `logs:GetQueryResults` by query ID, and `ecs:DescribeTaskDefinition` have region-wide permissions. The endpoint limits Batch reads to the stack and uses the stack's resources for Lambda event source mappings and EventBridge rule listings that IAM cannot scope to the stack.

If IAM denies `AssumeRole`, the agent retries for up to 30 seconds to allow a new role to take effect. Once that window expires, later denials fail immediately. A missing role or failed role assumption stops the request. The agent never falls back to your developer credentials. Restart dev mode to update a missing or outdated role.

```bash
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/aws/sdk \
  -d '{"service": "lambda", "command": "GetFunctionConfiguration", "input": {"FunctionName": "my-app-dev-api"}}'
```

The request body accepts `service` (required), `command` (required), `input` (optional, defaults to `{}`), and `region` (optional, must equal the session region if supplied; another region is rejected). Use [`stacktape aws call`](/cli/aws-call) with an explicit target for a different region. If `service` or `command` is missing, the agent returns a validation error with a hint showing the expected request shape.

To list all supported services and example commands:

```bash
curl -H "$AUTH" $AGENT/aws/sdk/services
```

`GET /aws/sdk/services` returns a successful envelope whose payload lists the accepted operations for each supported service, nested under `data.data` in the response. Use the running endpoint response as the authoritative list of valid `service` and `command` values before constructing `/aws/sdk` calls. The service list in the startup message and on this page is a summary; the endpoint response is always up to date.

Common AWS SDK calls for AI agents:

| Use case                  | Service            | Command              | Example input                                                  |
| ------------------------- | ------------------ | -------------------- | -------------------------------------------------------------- |
| Read Lambda logs          | `logs`             | `FilterLogEvents`    | `{"logGroupName": "/aws/lambda/fn", "filterPattern": "ERROR"}` |
| Scan a DynamoDB table     | `dynamodb`         | `Scan`               | `{"TableName": "tbl", "Limit": 10}`                           |
| List S3 objects           | `s3`               | `ListObjectsV2`      | `{"Bucket": "bkt", "Prefix": "uploads/"}`                     |
| Check a queue's backlog   | `sqs`              | `GetQueueAttributes` | `{"QueueUrl": "https://…/q", "AttributeNames": ["All"]}`       |
| Describe a stack          | `cloudformation`   | `DescribeStacks`     | `{"StackName": "my-stack"}`                                    |


> **Info:** The startup message lists supported `service` identifiers: `lambda`, `dynamodb`, `s3`, `logs`, `cloudformation`, `cloudwatch`, `sqs`, `sns`, `sfn`, `eventbridge`, `secretsmanager`, `ssm`, `sts`, `iam`, `ec2`, `ecs`, `ecr`, `rds`, `ses`, `cognito`, `apigatewayv2`, `xray`, `kinesis`, `firehose`, and more. Call `GET /aws/sdk/services` on the running agent for the complete, up-to-date list.


## Typical AI agent workflow

An assistant using agent mode edits code, rebuilds the changed workload, checks logs and databases, and repeats until tests pass.


## Flow
1. **Write config**: AI writes or edits stacktape.ts based on your requirements
2. **Start agent mode**: AI runs stacktape dev --agent to boot workloads and databases
3. **Write application code**: AI implements handlers, services, and frontend code
4. **Rebuild and test**: AI calls POST /rebuild/{name}, checks status, reads logs, queries databases
5. **Fix and iterate**: AI reads error logs, fixes code, rebuilds — repeating until everything works
6. **Deploy**: Once working locally, AI deploys to AWS with stacktape deploy


### Example session

An AI coding assistant building a notes API would follow this sequence:

1. Write `stacktape.ts` with a Lambda function, DynamoDB table, and HTTP API Gateway trigger. Create a minimal `src/handler.ts` so the function can build on startup.
2. Start agent mode: `stacktape dev --agent --agent-port 9900 --stage dev --region eu-west-1`
3. Poll `GET /status` until `phase` is `"ready"` and `ready` is `true`
4. Implement the notes API in `src/handler.ts`
5. Call `POST /rebuild/api` to pick up the new code
6. Test the endpoint by calling the workload URL from the status response
7. If errors occur, get the log file path from `GET /logs`, then read it: `tail -n 50 <logFile>`
8. Check `GET /env/api` to verify that `STP_NOTES_TABLE_TABLE_NAME` is injected
9. Query the database directly via `POST /dynamodb/notesTable/scan` to verify stored data
10. Fix code, rebuild, and test again until everything works
11. Deploy to AWS with `stacktape deploy`

Here is a minimal Stacktape configuration that an AI agent might produce for this workflow:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  DynamoDbTable,
  HttpApiGateway,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const notesTable = new DynamoDbTable({
    primaryKey: { partitionKey: { name: 'noteId', type: 'string' } }
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [notesTable],
    events: [
      {
        type: 'http-api-gateway',
        properties: { httpApiGatewayName: 'apiGw', path: '/{proxy+}', method: '*' }
      }
    ]
  });

  const apiGw = new HttpApiGateway({});

  return {
    resources: { notesTable, api, apiGw }
  };
});
```


### Tips for AI agent integrations

- **Poll status before testing:** wait for `"phase": "ready"` and `"ready": true` before calling workload URLs. Workloads may still be compiling during `starting`.
- **Use compact docs:** call `GET /?compact=true` at the start of a session to discover running workloads and endpoints with fewer tokens than the full `GET /` listing.
- **Rebuild selectively:** `POST /rebuild/{name}` rebuilds only the named workload. Prefer it over `/rebuild/all` when you changed a single workload.
- **Check env vars early:** `GET /env/{workload}` shows whether [`connectTo`](/configuration/connecting-resources) is wired before you debug application code.
- **Read logs from the file:** `/logs` returns a file path. Use `tail`, `grep`, or `jq` to filter the JSONL log file, and `tail -F` to follow it across rotations.
- **Inspect schemas before writing queries:** use `GET /postgres/{name}/schema`, `GET /mysql/{name}/schema` (also for MariaDB), or `GET /dynamodb/{name}/schema` to check table columns or key names.
- **Verify writes against the database:** after calling your API, query the database endpoint directly to confirm the stored state.

## MCP server integration

For MCP-based assistant setup, see the [Stacktape MCP server](/using-with-ai/mcp-server-setup) page. If your AI assistant supports the Model Context Protocol (Claude Code, Cursor, Windsurf), the MCP server provides a higher-level integration layer. Agent mode's HTTP API is the lower-level alternative that works with any tool capable of making HTTP requests. The MCP `stacktape_dev` tool calls this API for the assistant, so it never handles the token file: its `status`, `logs`, `rebuild`, `query`, `tables`, `reset_db`, `seed`, `invoke`, `env`, `aws` and `stop` actions map to the endpoints on this page. Without a session ID it acts only on sessions of its own project directories, so an assistant in one worktree cannot rebuild or reset another worktree's session by accident.

## Security

The agent can run SQL against your local databases, rebuild and stop workloads, and call AWS read operations with the dev agent's credentials. Only programs running as your user on this machine can call it:

- It listens on `127.0.0.1` only, so other machines on your network cannot connect.
- Every request needs the session token from `~/.stacktape/dev-agent-tokens/{port}.token`, which only your user can read.
- It refuses requests with an `Origin` header or a foreign `Host` header, so a web page cannot call it, even through DNS rebinding.
- POST requests must be JSON, which a web page cannot send to another site without the browser asking the agent first.

Do not forward the agent port to other machines, and do not paste the token into chats or logs.

The `/aws/sdk` endpoint accepts only reviewed reads and never falls back to developer credentials. See [AWS SDK access](#aws-sdk-access) for the permissions that cover the whole session region.

## FAQ

### Should I use agent mode or the Stacktape MCP server?

If your AI tool supports MCP (Claude Code, Codex, Cursor, VS Code, Copilot CLI, Windsurf, OpenCode), use the [MCP server](/using-with-ai/mcp-server-setup): its `stacktape_dev` tool calls agent mode for you and manages the session token automatically. Use agent mode's HTTP API directly when you need plain `curl` or HTTP access from custom scripts or a non-MCP client.

### What databases can I query through the agent API?

Agent mode exposes typed HTTP endpoints for five local resource types started by dev mode: PostgreSQL, MySQL/MariaDB, Redis, DynamoDB, and OpenSearch. SQL engines get `query`, `schema`, `tables`, `explain`, `indexes`, `stats`, and `sample`; Redis, DynamoDB, and OpenSearch get key-value and document operations. `GET /` lists only the endpoint groups for resources running in the session.

### Is my data persisted between agent mode sessions?

Yes. Local database data persists in `.stacktape/dev-data/{stage}/` between runs. Use [`POST /reset/{name}` or `POST /reset/all`](#reset-and-seed-local-databases) to clear data while keeping schemas and migration history. `/reset/all` skips OpenSearch. Starting with [`--fresh-db`](/local-development/local-databases#resetting-local-data) clears the data directories of prepared databases, including schemas.

### Are destructive database operations safe during AI sessions?

Some operations can delete data without confirmation. For example, Redis `DEL` runs directly, while `FLUSHALL` and SQL `DROP TABLE` return `DESTRUCTIVE_OPERATION` without `{"confirm": true}`. `/reset/{name}` and `/reset/all` always require confirmation. DynamoDB and OpenSearch delete handlers do not accept a `confirm` parameter; they require the key or document identifier fields directly. All of these endpoints reach only local databases, except that DynamoDB `query`, `scan`, `schema` and `sample` can also read a table deployed by the dev stack (marking the response `deployed: true`, while write endpoints refuse that table).

### What happens if a workload fails?

If startup reports `DEV_STARTED_WITH_FAILURES`, the session stays up. Check `failedWorkloads` in `GET /status`, fix the error and call `POST /rebuild/{name}`. A crash or failed rebuild after startup also sets `ready: false`. Check status again before testing because a previous build may still be serving requests.

### Why does an `/aws/sdk` call fail or return access-denied?

An operation listed by `GET /aws/sdk/services` can still fail with `ACCESS_DENIED` if the dev agent role cannot read the resource. For example, log group reads require the stack-name tag, and API Gateway reads use the stack's own API IDs. See [AWS SDK access](#aws-sdk-access) for region-wide permissions and role setup. If the operation is outside the reviewed list, the agent refuses it with `OPERATION_NOT_ALLOWED` before sending it to the service. For a known service, the error hint lists the accepted operations.
