# Agent Mode in Dev

Stacktape [dev mode](/local-development/dev-mode-overview) can run a local HTTP API alongside your workloads and databases. Agent mode gives AI coding assistants and scripts programmatic access to check status, rebuild workloads, read logs, inspect environments, query or reset local databases, run seed scripts, invoke dev functions, and make reviewed read-only AWS SDK calls.


> **Warning - Preview:** Agent mode is in active development. Call `GET /` on the running server to see live endpoints, as some details may change between releases.


If your AI tool supports MCP, use the [MCP server](/using-with-ai/mcp-server-setup) (`stacktape_dev` wraps these endpoints and handles tokens automatically). Use this HTTP API directly from scripts or non-MCP clients.

## When to use

- **AI-driven loops:** an assistant edits code, triggers rebuilds, reads logs, and checks local databases until tests pass.
- **Automated test harnesses:** scripts verify app behavior against status, env, reset, seed, and database endpoints.
- **Local database inspection:** query PostgreSQL, MySQL/MariaDB, Redis, DynamoDB, or OpenSearch without installing separate DB clients.

## When NOT to use

- **Manual development:** standard [dev mode](/local-development/dev-mode-overview) with its terminal UI is simpler to read when you develop interactively.
- **Production observability:** agent mode runs locally. For deployed stacks, use the [Stacktape Console](/stacktape-console/console-overview), or [`stacktape logs`](/cli/logs) and [`stacktape metrics`](/cli/metrics).
- **CI/CD pipelines:** use Git deployments in the Console or [`stacktape deploy`](/cli/deploy) in CI.

## Starting agent mode

Add `--agent` to [`stacktape dev`](/cli/dev) to launch the HTTP API alongside your workloads:

```bash
stacktape dev --agent --agent-port 9900 --stage dev --region eu-west-1
```

| Flag | Description |
| ---- | ----------- |
| `--agent` | Enables the agent HTTP API server alongside dev mode |
| `--agent-port` | HTTP server port (defaults to the first free port between `7331` and `7430`) |
| `--stage` | Dev stage and `.stacktape/dev-data/{stage}/` persistence directory |
| `--region` | Session AWS region (`/aws/sdk` rejects any different region) |
| `--resources` | Workloads to run (`all` or comma-separated names) |
| `--fresh-db` | Reset local database data on startup |
| `--yes` | Confirms creating a new project or replacing a public URL whose WebSockets mode changed (without `--yes`, fails with `CONFIRMATION_REQUIRED`) |

Local database data persists in `.stacktape/dev-data/{stage}/` between runs. Before passing `--fresh-db`, check [reset scope](/local-development/local-databases#resetting-local-data): it wipes prepared databases (including relay dependencies) and all DynamoDB Local tables share one storage directory.

### Startup progress

A first start creates the account's dev network and the stage's dev stack and takes several minutes; a warm start takes seconds. During startup, the command emits one JSONL `event` line per step (`"phase": "DEV_STARTUP"`):

| `eventType` | Reports |
| ----------- | ------- |
| `DEV_SESSION` | Agent port and token file (`detail.kind: "dev-agent"`), resolved project/stage/region/config (`detail.kind: "dev-target"`), 20 s heartbeat, and "Dev session ready" |
| `DEV_NETWORK` | Creating, updating, or reusing the dev network |
| `DEV_BOX` | Starting and connecting to the dev box |
| `DEV_STACK` | Creating or updating the dev stack (CloudFormation `UPDATE_STACK` events include resource counts) |
| `DEV_WORKLOAD` | Each workload starting, running, or failing (`instanceId` is the workload name) |
| `DEV_DATABASE` | Each local database starting, running, or failing |

Startup failure rules:

- Failed starts return a final `result` line with the error code and hints (for example `CLI_DEV_STACK_CONFLICT`). Dev mode never updates or deletes a stack it did not create.
- A dev stack in `ROLLBACK_COMPLETE` must be deleted before restarting; `UPDATE_ROLLBACK_COMPLETE` allows another start. Stacks still rolling back or in `UPDATE_ROLLBACK_FAILED` must finish or recover first.
- If startup finishes with failed workloads, the command exits non-zero with `DEV_STARTED_WITH_FAILURES`, while the session stays up with `ready: false` so you can [inspect failures](#status) and rebuild.

## Authentication

- **Loopback only:** listens on `127.0.0.1` only.
- **Per-run token file:** each start generates a random token stored in `~/.stacktape/dev-agent-tokens/{port}.token` (`%USERPROFILE%\.stacktape\dev-agent-tokens\{port}.token` on Windows), readable only by your user and deleted on stop (stale files from killed agents are cleaned up on the next start). The startup output prints the file path, never the token.
- **Required headers:** send `Authorization: Bearer <token>` on every request, and `content-type: application/json` on `POST` requests.

The examples below use these shell variables:

```bash
AGENT=http://127.0.0.1:9900
AUTH="Authorization: Bearer $(cat ~/.stacktape/dev-agent-tokens/9900.token)"
JSON='content-type: application/json'

curl -H "$AUTH" $AGENT/status
```

The server rejects browser or remote requests:

| Request | Response |
| ------- | -------- |
| Missing or wrong token (response names the token file path) | `401 UNAUTHORIZED` |
| `Host` header other than `127.0.0.1:{port}` or `localhost:{port}` | `403 FORBIDDEN` |
| Any request with an `Origin` header | `403 FORBIDDEN` |
| `POST` without `content-type: application/json` | `415 UNSUPPORTED_MEDIA_TYPE` |

[`stacktape dev stop`](/cli/dev-stop) and the [MCP server](/using-with-ai/mcp-server-setup) read the token file automatically. Pass `--cwd <dir>` and `--stage <stage>` to `dev stop` when targeting another directory or when multiple stages run.

Call `GET /` for a live endpoint listing, or `GET /?compact=true` for a compact LLM-oriented summary (phase, token path, workloads, running local DBs, action templates).

## Response format

Every endpoint returns a consistent JSON envelope (some examples below omit `v` for brevity):

```json
{
  "v": "1.0",
  "ok": true,
  "code": "OK",
  "message": "OK",
  "data": {}
}
```

| Field | Description |
| ----- | ----------- |
| `v` | Envelope version (`"1.0"`) |
| `ok` | `true` on success, `false` on error |
| `code` | Machine-readable status (`OK`, `NOT_FOUND`, `VALIDATION_ERROR`, `INTERNAL_ERROR`, `ALREADY_EXISTS`, `AUTH_ERROR`, `READ_ONLY_VIOLATION`, etc.) |
| `message` | Human-readable summary (optional) |
| `data` | Endpoint payload. Not-found and validation errors often include `available` (valid resource names) and `hint` |

## Core endpoints

### Status

Poll `GET /status` after starting dev mode and wait for `phase: "ready"` and `ready: true` before testing workload URLs.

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

- **Readiness (`phase` vs `ready`):** `phase` is `starting`, `ready`, `rebuilding`, `stopping`, or `stopped`. `ready` is `true` only when `phase` is `ready`, every workload is `running`, and the config file still matches startup. Containers with a port become `running` once the port accepts connections (otherwise `error` after 120 seconds, though they recover automatically if the port opens later). Failed workloads appear in `failedWorkloads`; config changes set `restartRequired`. Frontend dev-server runtime errors appear in `requestErrors` without dropping `ready`.
- **Public URLs (`--public`, `--websockets`):** sessions with [`--public`](/local-development/dev-mode-overview#public-urls) include `publicUrls`, `publicUrlsPasswordProtected`, and `publicUrlsWithWebSockets` (restarting URLs append the reason in parentheses). Changing an existing URL's [WebSockets](/local-development/dev-mode-overview#websockets) mode replaces the address, so ask before passing `--yes` (`CONFIRMATION_REQUIRED`) because existing webhooks will break. The first `--websockets` start in an account and region takes up to about 20 minutes. Asking an already running session for a public resource, password, or WebSockets setting it lacks fails with `DEV_SESSION_PUBLIC_URLS_MISMATCH`.
- **Verbose mode:** add `?verbose=true` for per-workload objects (`name`, `type`, `status`, `url`, `port`, `error`, `publicUrl`, `publicUrlProblem`, `publicUrlWebSockets`), `localResources`, `deployedResources` (with ARNs/URLs), `uptime`, and `logFile`. Workload and local resource `status` values are `pending`, `starting`, `running`, `error`, or `stopped`.

```bash
curl -H "$AUTH" "$AGENT/status?verbose=true"
```

### Logs

`GET /logs` returns the path to the JSONL log file on disk (logs are not streamed over HTTP). Read it with `tail`, `grep`, or `jq`.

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

Each line is a JSON object:

| Field | Example | Description |
| ----- | ------- | ----------- |
| `ts` | `"2025-03-15T14:30:15Z"` | Timestamp (CloudWatch event time for deployed functions) |
| `source` | `"api"`, `"dev"` | Workload or database name, or `"dev"` for dev mode lifecycle events |
| `level` | `"info"`, `"warn"`, `"error"` | Severity level |
| `msg` | `"Server started on :3000"` | Plain message without ANSI color codes |

Sessions on the same port append to the same file, starting with a `"msg":"Dev session started"` line carrying `session` metadata. Stacktape rotates the file to `<file>.1` at about 10 MiB (use `tail -F` to follow across rotations). Deployed dev functions keep source maps and run with `--enable-source-maps`.

```bash
# Dev mode lifecycle events (startup, file changes, rebuilds)
grep '"source":"dev"' .stacktape/dev-agent/9900-logs.txt

# Last 50 lines
tail -n 50 .stacktape/dev-agent/9900-logs.txt

# Errors only
grep '"level":"error"' .stacktape/dev-agent/9900-logs.txt

# Single workload
grep '"source":"api"' .stacktape/dev-agent/9900-logs.txt
```

### Environment variables

`GET /env/{workload}` returns a workload's injected environment variables, useful for verifying [`connectTo`](/configuration/connecting-resources) wiring (`STP_*` variables).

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

- **Source:** `"aws"` for Lambda functions and AWS Batch jobs (which also list `secrets` names in `secretEnvNames`), or `"local"` for containers and frontends (`hosting-bucket`, `nextjs-web`, `astro-web`, `nuxt-web`, `sveltekit-web`, `solidstart-web`, `tanstack-web`, `remix-web`). Failed container builds still show their expected env; workloads that failed before env preparation return `WORKLOAD_NOT_STARTED`.
- **Secret masking:** masks `$Secret`/`$SsmParam` values, secret-named keys (`PASSWORD`, `TOKEN`, `KEY`, `SECRET`, `AUTHORIZATION`), passwords in connection strings (`postgresql://[redacted:credentials]@localhost:5432/app`), and public IPs (`[redacted:ip]`). Private [dev box](/local-development/debugging-lambda-functions#connecting-to-local-databases) IPs, ports, and database names remain visible. Workloads still receive real values.
- **Local database passwords:** when a database password uses `$Secret(...)`, dev mode generates a local password in `.stacktape/dev-data/{stage}/{resource}/password` instead of reading the deployed secret, and injects it into both local workloads and deployed dev functions.

### Rebuild

Call `POST /rebuild/{name}` after editing code (or pass `--watch` at startup for automatic rebuilds):

```bash
curl -X POST -H "$AUTH" -H "$JSON" -d '{}' $AGENT/rebuild/api
```

Rebuild all workloads:

```bash
curl -X POST -H "$AUTH" -H "$JSON" -d '{}' $AGENT/rebuild/all
```

Rebuilds wait until compilation and Lambda upload finish. A failed build returns `REBUILD_FAILED` with the error and log file path:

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

- **Failed builds:** the workload gets `status: "error"` and `/status` reports `ready: false`. Its previous code may still serve requests, so don't trust tests until a rebuild succeeds.
- **Shared files & Batch jobs:** if changed files are shared with other workloads, the response lists them in `staleWorkloads`. If a Batch job's image (built at startup from a Dockerfile or Railpack) uses changed files, it appears in `staleRemoteImages` and requires restarting dev mode.
- **Frontends:** `/rebuild/all` leaves running frontends in `leftRunning` because their dev servers hot-reload; `/rebuild/{name}` restarts them.
- **Config changes:** rebuilds deploy code only. Editing `stacktape.ts` (except comments, formatting, or `scripts` not referenced via `$This()`) causes rebuilds to return `CONFIG_CHANGED_RESTART_REQUIRED` and sets `restartRequired` until you restart dev mode or revert the config.
- **Concurrency & `--watch`:** rebuilds queue per workload so the newest files always win. With `--watch`, startup completes only after the file watcher is active. Re-running `stacktape dev --agent` against an active session returns its ports/URLs, or fails with `CLI_DEV_RESTART_REQUIRED`, `DEV_STARTED_WITH_FAILURES`, or `DEV_SESSION_NOT_READY`.

### Liveness check

`GET /health` returns only `ok` and `phase` inside the envelope (omitting workloads and resources):

```bash
curl -H "$AUTH" $AGENT/health
```

### Resource health checks

Trigger an immediate health check for a local database or cache:

```bash
curl -H "$AUTH" $AGENT/health/myDb
```

Returns `name`, `type`, `port`, `host`, and `status` (or `available` names on `NOT_FOUND`).

### Stop

Gracefully shut down dev mode, workloads, and local resources (idempotent if already stopping or stopped):

```bash
curl -X POST -H "$AUTH" -H "$JSON" -d '{}' $AGENT/stop
```

## Database endpoints

Agent mode exposes typed HTTP endpoints for local PostgreSQL, MySQL/MariaDB, Redis, DynamoDB, and OpenSearch instances. DynamoDB `query`, `scan`, `schema`, and `sample` also read tables deployed by the dev stack (`deployed: true`); writes and resets require a local table. `{name}` is the resource name in your Stacktape config (unknown names return `available`).


> **Warning:** SQL and Redis endpoints return `DESTRUCTIVE_OPERATION` for bulk or destructive statements (such as `DROP TABLE`, `TRUNCATE`, `FLUSHALL`, or unclassifiable SQL) unless you send `{"confirm": true}`. Redis `DEL` and primary-key SQL `DELETE` run without `confirm`, and DynamoDB/OpenSearch deletes take the key or document ID directly.


### PostgreSQL

Available for local [relational databases](/resources/databases/relational-database) with a PostgreSQL engine.

```bash
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/postgres/myDb/query \
  -d '{"sql": "SELECT * FROM users LIMIT 10"}'
```

| Endpoint | Method | Description | Parameters |
| -------- | ------ | ----------- | ---------- |
| `/postgres/{name}/query` | POST | Execute SQL | `{sql, limit?, timeout?, confirm?}` |
| `/postgres/{name}/schema` | GET | Column types and constraints | `?tables=t1,t2` (optional) |
| `/postgres/{name}/tables` | GET | List all tables | |
| `/postgres/{name}/explain` | POST | Query execution plan | `{sql, analyze?}` |
| `/postgres/{name}/indexes` | GET | Index definitions | `?table=name` (optional) |
| `/postgres/{name}/stats` | GET | Table statistics | `?table=name` (optional) |
| `/postgres/{name}/sample` | GET | Sample rows | `?table=name&limit=5` |

### MySQL

Available for local [relational databases](/resources/databases/relational-database) with a MySQL or MariaDB engine (both use `/mysql/`).

```bash
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/mysql/myDb/query \
  -d '{"sql": "SHOW TABLES"}'
```

| Endpoint | Method | Description | Parameters |
| -------- | ------ | ----------- | ---------- |
| `/mysql/{name}/query` | POST | Execute SQL | `{sql, limit?, timeout?, confirm?}` |
| `/mysql/{name}/schema` | GET | Column types and constraints | `?tables=t1,t2` (optional) |
| `/mysql/{name}/tables` | GET | List all tables | |
| `/mysql/{name}/explain` | POST | Query execution plan | `{sql, format?}` (`"traditional"`, `"json"`, or `"tree"`) |
| `/mysql/{name}/indexes` | GET | Index definitions | `?table=name` (optional) |
| `/mysql/{name}/stats` | GET | Table statistics | `?table=name` (optional) |
| `/mysql/{name}/sample` | GET | Sample rows | `?table=name&limit=5` |

Write queries (`INSERT`, `UPDATE`, `DELETE`) in PostgreSQL and MySQL return `affectedRows` and `rowCount`.

### Redis

Available for local [Redis caches](/resources/databases/redis). Pass `cmd` as a single command string (e.g. `"GET mykey"`).

```bash
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/redis/myCache/command \
  -d '{"cmd": "GET session:user123"}'
```

| Endpoint | Method | Description | Parameters |
| -------- | ------ | ----------- | ---------- |
| `/redis/{name}/command` | POST | Execute any Redis command | `{cmd, confirm?}` |
| `/redis/{name}/keys` | GET | List keys matching pattern | `?pattern=*&limit=100` |
| `/redis/{name}/get` | GET | Get value by key | `?key=name` |
| `/redis/{name}/ttl` | GET | Get TTL for a key | `?key=name` |
| `/redis/{name}/info` | GET | Server info | `?section=memory` (optional) |
| `/redis/{name}/type` | GET | Get type of a key | `?key=name` |

### DynamoDB

`query`, `scan`, `schema`, and `sample` work on both local [DynamoDB tables](/resources/databases/dynamodb) and tables deployed by the dev stack (`deployed: true`). `get`, `put`, `delete`, and `reset` require a local table. Pass `pk` and `sk` as attribute maps (e.g. `{"userId": "123"}`).

```bash
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/dynamodb/notesTable/scan \
  -d '{"limit": 10}'
```

| Endpoint | Method | Description | Parameters |
| -------- | ------ | ----------- | ---------- |
| `/dynamodb/{name}/query` | POST | Query by partition/sort key | `{pk: {key: val}, sk?, index?, limit?}` |
| `/dynamodb/{name}/scan` | POST | Full table scan | `{filter?, limit?}` |
| `/dynamodb/{name}/get` | POST | Get single item | `{pk: {key: val}, sk?}` |
| `/dynamodb/{name}/put` | POST | Put an item | `{item: {...}}` |
| `/dynamodb/{name}/delete` | POST | Delete an item | `{pk: {key: val}, sk?}` |
| `/dynamodb/{name}/schema` | GET | Table key schema and indexes | |
| `/dynamodb/{name}/sample` | GET | Sample items | `?limit=5` |

### OpenSearch

Available for local [OpenSearch domains](/resources/databases/opensearch). Query bodies use standard OpenSearch DSL.

```bash
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/opensearch/searchDomain/search \
  -d '{"query": {"match": {"title": "serverless"}}, "limit": 10}'
```

| Endpoint | Method | Description | Parameters |
| -------- | ------ | ----------- | ---------- |
| `/opensearch/{name}/search` | POST | Search documents | `{query: {...}, index?, limit?}` |
| `/opensearch/{name}/get` | GET | Get document by ID | `?index=idx&id=docid` |
| `/opensearch/{name}/put` | POST | Index a document | `{index, id?, doc: {...}}` |
| `/opensearch/{name}/delete` | POST | Delete a document | `{index, id}` |
| `/opensearch/{name}/indices` | GET | List all indices | |
| `/opensearch/{name}/mapping` | GET | Get index mapping | `?index=idx` |
| `/opensearch/{name}/analyze` | POST | Analyze text with tokenizer | `{text, analyzer?, index?}` |
| `/opensearch/{name}/count` | GET | Count documents | `?index=idx` (optional) |

## Reset and seed local databases

Resetting clears data while preserving schemas so tests start from a clean state in milliseconds without restarting dev mode.

```bash
# Every local database, keeping the settings table
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/reset/all -d '{"confirm": true, "keepTables": ["settings"]}'
# One database
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/reset/myDb -d '{"confirm": true}'
# Run the seed script from the config
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/scripts/seed/run -d '{}'
```

| Endpoint | Method | Description | Parameters |
| -------- | ------ | ----------- | ---------- |
| `/reset/{name}` | POST | Clear data of one local database, or all with `/reset/all` | `{confirm: true, keepTables?}` |
| `/scripts/{script}/run` | POST | Run a `local-script` from `scripts` against local databases | `{timeoutSeconds?}` |

Reset behavior (requires `{"confirm": true}` and affects local databases only):

- **PostgreSQL:** `TRUNCATE ... RESTART IDENTITY` across user schemas (extension-owned tables like `spatial_ref_sys` stay).
- **MySQL / MariaDB:** `TRUNCATE` on all tables in `dbName`, resetting `AUTO_INCREMENT`. System databases (`mysql`, `sys`, `performance_schema`, `information_schema`) are refused, so configure `dbName` on the engine.
- **Redis:** `FLUSHALL`.
- **DynamoDB:** deletes all items while keeping the table and indexes.
- **OpenSearch:** not supported (`/reset/all` lists it in `skipped`; use `--fresh-db` on startup instead).

Migration history tables (`_prisma_migrations`, `__drizzle_migrations`, `knex_migrations`, `kysely_migration`, `pgmigrations`, `migrations`, `mikro_orm_migrations`, `SequelizeMeta`, `schema_migrations`, `flyway_schema_history`, `databasechangelog`, `alembic_version`, `django_migrations`, `goose_db_version`, `__EFMigrationsHistory`, and their lock tables) are always preserved. Pass `keepTables` to keep extra tables (a kept table with a foreign key to a reset table stops the reset with an error).

Seed scripts run like a [`beforeDev` hook](/configuration/hooks-and-scripts) against local database connections:

- **Timeout & live reload:** stops after `timeoutSeconds` (default 50, max 280; returns `SCRIPT_TIMEOUT`). Read directly from the current config file without restarting dev mode (`CONFIG_INVALID` if the config fails to load).
- **Deployed-resource guard:** refuses scripts whose `connectTo`, `$ResourceParam`, or resolved environment/commands reference deployed databases, as well as `$CfResourceParam`, `$StackOutput`, `$CfStackOutput`, `$CfFormat`, bastion scripts, and scripts assuming a workload role.


> **Warning:** A seed script is not a sandbox. It runs on your machine with your AWS credentials and could still reach deployed data via `$Secret`, literal URLs, `.env` files, or AWS SDK calls. Point seed scripts only at the connection variables dev mode injects.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret, LocalScript } from 'stacktape';

export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('db-password') },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    })
  });
  const seed = new LocalScript({
    executeCommand: 'npx prisma db seed',
    // STP_MAIN_DATABASE_CONNECTION_STRING points at the local database.
    connectTo: [mainDatabase]
  });

  return {
    resources: {
      mainDatabase
    },
    scripts: { seed }
  };
});
```


## Invoke a function with a test event

Test non-HTTP handlers (schedules, queues, topics, streams) by invoking a running dev Lambda function in AWS and getting its response back:

```bash
# Get sessionId, stage and the function ARN in deployedResources from /status?verbose=true
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/functions/nightly-report/invoke \
  -d '{"event": {"source": "aws.events", "detail-type": "Scheduled Event"}, "confirm": true,
       "expectedSessionId": "<sessionId>", "expectedStage": "dev",
       "expectedFunctionArn": "arn:aws:lambda:eu-west-1:123456789012:function:my-app-dev-nightly-report"}'
```

- **Session binding & confirmation:** because the function runs in AWS with its own IAM role, you must send `"confirm": true` (`CONFIRMATION_REQUIRED` if omitted) plus `expectedSessionId`, `expectedStage`, and `expectedFunctionArn` from `GET /status?verbose=true` (`SESSION_BINDING_REQUIRED` if missing; `DEV_SESSION_CHANGED` on mismatch). Only `running` functions in the session can be invoked (`NOT_FOUND`, `NOT_IN_SESSION`, `WORKLOAD_NOT_RUNNING`).
- **Limits & errors:** max JSON event size is 256 KiB. Returns `functionArn`, `statusCode`, `payload`, and `durationMs`. Handler exceptions return `FUNCTION_ERROR`; AWS errors return `INVOKE_FAILED`; function logs arrive in the session log file.
- **Secret masking:** masks known secret values (`$Secret`, `$SsmParam`, and secret-named env vars) in the returned `payload` before truncating at 16,384 UTF-16 code units (`payloadTruncatedFrom`). If the function's environment cannot be read, returns `MASKING_UNAVAILABLE` without invoking. Masking prevents accidental leaks, not deliberate encoding (like base64) by code the assistant wrote.

## AWS SDK access

`POST /aws/sdk` runs reviewed read-only AWS SDK operations using the dev agent IAM role deployed with the dev stack.

```bash
curl -X POST -H "$AUTH" -H "$JSON" $AGENT/aws/sdk \
  -d '{"service": "lambda", "command": "GetFunctionConfiguration", "input": {"FunctionName": "my-app-dev-api"}}'
```

Request body: `service` (required), `command` (required), `input` (optional, default `{}`), and `region` (optional, must match the session region). Use [`stacktape aws call`](/cli/aws-call) for a different region.

- **Allowlist & redaction:** accepts only the operations allowed by [`aws call`](/cli/aws-call#safety-model) (rejects Secrets Manager/SSM value reads and `lambda:Invoke`). Environment variables and Cognito client secrets come back redacted; CloudFormation templates return structure without values. Log events and S3 objects return application data as stored.
- **Role scoping:** most reads are scoped to the dev stack in the session region. CloudWatch metrics/alarms, `logs:GetQueryResults`, and `ecs:DescribeTaskDefinition` are region-wide; Batch, Lambda event source mappings, and EventBridge rule listings are filtered to stack resources by the endpoint.
- **No fallback:** retries `AssumeRole` for up to 30 seconds for new roles, then fails without ever falling back to your developer credentials. Restart dev mode if the role is missing or outdated.

List all supported services and commands from the running agent (authoritative list lives in `data.data`):

```bash
curl -H "$AUTH" $AGENT/aws/sdk/services
```

Common AWS SDK calls:

| Use case | Service | Command | Example input |
| -------- | ------- | ------- | ------------- |
| Read Lambda logs | `logs` | `FilterLogEvents` | `{"logGroupName": "/aws/lambda/fn", "filterPattern": "ERROR"}` |
| Scan a DynamoDB table | `dynamodb` | `Scan` | `{"TableName": "tbl", "Limit": 10}` |
| List S3 objects | `s3` | `ListObjectsV2` | `{"Bucket": "bkt", "Prefix": "uploads/"}` |
| Check a queue's backlog | `sqs` | `GetQueueAttributes` | `{"QueueUrl": "https://…/q", "AttributeNames": ["All"]}` |
| Describe a stack | `cloudformation` | `DescribeStacks` | `{"StackName": "my-stack"}` |

Supported services include `lambda`, `dynamodb`, `s3`, `logs`, `cloudformation`, `cloudwatch`, `sqs`, `sns`, `sfn`, `eventbridge`, `secretsmanager`, `ssm`, `sts`, `iam`, `ec2`, `ecs`, `ecr`, `rds`, `ses`, `cognito`, `apigatewayv2`, `xray`, `kinesis`, `firehose`, and more. Call `GET /aws/sdk/services` for the full current list.

## Typical AI agent workflow


## Flow
1. **Write config**: AI writes or edits stacktape.ts based on your requirements
2. **Start agent mode**: AI runs stacktape dev --agent to boot workloads and databases
3. **Write application code**: AI implements handlers, services, and frontend code
4. **Rebuild and test**: AI calls POST /rebuild/{name}, checks status, reads logs, queries databases
5. **Fix and iterate**: AI reads error logs, fixes code, rebuilds — repeating until everything works
6. **Deploy**: Once working locally, AI deploys to AWS with stacktape deploy


### Example session

1. Write `stacktape.ts` (Lambda, DynamoDB table, HTTP API Gateway) and a minimal `src/handler.ts`.
2. Start agent mode: `stacktape dev --agent --agent-port 9900 --stage dev --region eu-west-1`.
3. Poll `GET /status` until `phase` is `"ready"` and `ready` is `true`.
4. Implement the handler in `src/handler.ts` and call `POST /rebuild/api`.
5. Call the workload URL from `/status`, then check `GET /logs` (`tail -n 50 <logFile>`) and `GET /env/api` (`STP_NOTES_TABLE_TABLE_NAME`) if errors occur.
6. Verify stored items with `POST /dynamodb/notesTable/scan`.
7. Repeat until tests pass, then deploy with `stacktape deploy`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  DynamoDbTable,
  HttpApiGateway,
  HttpApiIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const apiGw = new HttpApiGateway({});

  const notesTable = new DynamoDbTable({
    primaryKey: { partitionKey: { name: 'noteId', type: 'string' } }
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [notesTable],
    events: [
      new HttpApiIntegration({ httpApiGatewayName: apiGw, path: '/{proxy+}', method: '*' })
    ]
  });

  return {
    resources: {
      notesTable,
      api,
      apiGw
    }
  };
});
```


### Tips for AI agent integrations

- **Start with compact discovery:** call `GET /?compact=true` to get running workloads and endpoint templates in fewer tokens than `GET /`.
- **Wait for `ready: true`:** don't hit workload URLs while `phase` is `starting` or `ready` is `false`.
- **Rebuild selectively:** prefer `POST /rebuild/{name}` over `/rebuild/all` when changing one workload.
- **Check `/env/{workload}` early:** confirm `connectTo` injected the expected `STP_*` variables before debugging app code.
- **Inspect schemas before querying:** use `/schema` endpoints on PostgreSQL, MySQL, or DynamoDB so queries match actual columns and keys.

## MCP server integration

If your assistant supports MCP (Claude Code, Codex, Cursor, VS Code, Copilot CLI, Windsurf, OpenCode), prefer the [MCP server](/using-with-ai/mcp-server-setup). Its `stacktape_dev` tool calls these endpoints for you, handles the token file, and isolates parallel worktrees so an assistant cannot rebuild or reset another worktree's session without its `devSessionId`.

## Security

Only programs running as your local user can call the agent:

- Binds to `127.0.0.1` only.
- Requires the per-run token from `~/.stacktape/dev-agent-tokens/{port}.token` (user-readable only).
- Rejects requests with an `Origin` header or foreign `Host` header (blocks browser and DNS-rebinding calls).
- Requires `content-type: application/json` on `POST` requests.

Never forward the agent port to other machines or paste the token into chats or logs. `/aws/sdk` accepts reviewed reads only and never falls back to developer credentials (see [AWS SDK access](#aws-sdk-access)).

## FAQ

### Should I use agent mode or the Stacktape MCP server?

Use the [MCP server](/using-with-ai/mcp-server-setup) if your assistant supports MCP: `stacktape_dev` wraps agent mode and manages session tokens and worktree isolation automatically. Use the agent HTTP API directly from custom scripts or non-MCP clients.

### Is my data persisted between agent mode sessions?

Yes, local database data persists in `.stacktape/dev-data/{stage}/`. Call [`POST /reset/{name}` or `POST /reset/all`](#reset-and-seed-local-databases) to clear rows while keeping schemas and migration tables (`/reset/all` skips OpenSearch), or start with [`--fresh-db`](/local-development/local-databases#resetting-local-data) to wipe prepared data directories including schemas.

### Are destructive database operations safe during AI sessions?

Bulk or destructive operations (`DROP TABLE`, `TRUNCATE`, Redis `FLUSHALL`, and `/reset/*`) require `{"confirm": true}`, while Redis `DEL`, primary-key SQL `DELETE`, and DynamoDB/OpenSearch key deletes run directly. Writes target local databases only; dev-stack deployed DynamoDB tables are read-only (`deployed: true`).

### Why does an `/aws/sdk` call fail or return access-denied?

An allowed operation returns `ACCESS_DENIED` when the dev agent IAM role lacks access to that resource (for example, missing stack-name tags on log groups or resources outside the dev stack). Operations outside the reviewed allowlist fail before reaching AWS with `OPERATION_NOT_ALLOWED`.
