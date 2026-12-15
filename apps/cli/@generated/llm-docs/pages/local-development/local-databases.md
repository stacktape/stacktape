# Local Databases

[`stacktape dev`](/local-development/dev-mode-overview) runs supported databases locally in Docker with persistent storage and automatic connection info. You don't need an AWS database for day-to-day work, though dev-stack resources and the [dev network](/local-development/debugging-lambda-functions#the-dev-network) can still incur AWS charges.

Docker must be running to start local database containers. Set `dev.remote: true` on any resource to use its deployed AWS database instead.


## Supported databases

Each supported database runs in a Docker container with a host directory mounted for persistence:

| Resource type | Local emulation |
|---|---|
| [Relational database](/resources/databases/relational-database) (PostgreSQL, MySQL, MariaDB) | Official PostgreSQL, MySQL, or MariaDB container |
| RDS Aurora (PostgreSQL, MySQL, Serverless v2) | Mapped to a standard PostgreSQL or MySQL container |
| RDS Oracle, RDS SQL Server | Not supported; set `dev.remote: true` |
| [Aurora DSQL](/resources/databases/dsql) | Not supported; uses the deployed AWS cluster |
| [Redis](/resources/databases/redis) (`valkey-serverless`, `valkey`, `redis`) | `valkey/valkey` or `redis` container (`valkey-serverless` runs in single-node cluster mode) |
| [DynamoDB table](/resources/databases/dynamodb) | Shared `amazon/dynamodb-local` container |
| [OpenSearch domain](/resources/databases/opensearch) | Single-node `opensearchproject/opensearch` container |
| [MongoDB Atlas](/resources/databases/mongodb-atlas) | Not supported; uses the deployed MongoDB Atlas cluster |
| [Upstash Redis](/resources/databases/upstash-redis) | Not supported; uses the deployed Upstash instance |

Credentials and settings locally:

- **Relational databases:** literal credentials from your config are used as-is. `credentials.masterUserName` defaults to `postgres` for PostgreSQL and `root` for MySQL and MariaDB. When `credentials.masterUserPassword` is omitted or uses a directive like `$Secret('db', 'password')`, dev mode generates a local password without fetching the deployed secret and stores it in `.stacktape/dev-data/<stage>/<resourceName>/password` (readable only by your user). New data for the same project, stage, and resource reuses that password across Git worktrees so switching worktrees doesn't require updating the dev stack.
- **Redis:** a `defaultUserPassword` set via a directive gets a generated password the same way; Redis without a password runs without authentication.
- **Injected connection info:** local workloads and deployed dev functions receive the same credentials automatically. Deploy-only settings like `instanceSize` are ignored locally.

## How it works

When you run [`stacktape dev`](/cli/dev), Stacktape:

1. **Names containers uniquely** using the project, stage, resource, and a short hash of the project directory, so multiple stages, projects, and Git worktrees can run in parallel.
2. **Binds a free port on `127.0.0.1` only**, keeping local databases unreachable from other machines on your network.
3. **Mounts a host data directory** so data survives restarts.
4. **Polls readiness** until each container accepts connections before starting workloads.
5. **Resolves connection info** for `$ResourceParam()` (`host`, `port`, `connectionString`, and others) and injects `STP_[RESOURCE_NAME]_[PARAM]` environment variables into workloads that list the database in [`connectTo`](/configuration/connecting-resources).

Local clients connect directly on your machine; Lambda and Batch clients in AWS reach local containers through the dev network with a cloud-to-machine round trip.

## Relational databases

### PostgreSQL

Runs a `postgres` container tagged with your configured engine version, using your configured credentials and `dbName` (default `postgres`).


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('db', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    })
  });

  return {
    resources: {
      mainDb
    }
  };
});
```


Starts `postgres:16`. Local referenceable parameters: `host`, `port`, `dbName`, `connectionString`, and `jdbcConnectionString`.

### MySQL and MariaDB

Runs `mysql` or `mariadb` tagged with your configured engine version. Without `dbName`, the database defaults to `mysql` for `root` or `app` for a non-root `masterUserName`.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEngineMysql, $Secret } from 'stacktape';
export default defineConfig(() => {
  const appDb = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('db', 'password')
    },
    engine: new RdsEngineMysql({
      version: '8.4',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    })
  });

  return {
    resources: {
      appDb
    }
  };
});
```


Local referenceable parameters: `host`, `port`, `dbName`, `connectionString`, and `jdbcConnectionString`.

### Aurora engines

Aurora engines map to standard containers locally:

| Aurora engine type | Local container |
|---|---|
| `aurora-postgresql`, `aurora-postgresql-serverless-v2` | PostgreSQL |
| `aurora-mysql`, `aurora-mysql-serverless-v2` | MySQL |

Use `dev.remote: true` to test Aurora-specific features such as ACU scaling, multi-AZ failover, reader endpoints, and automatic pause.

### Oracle and SQL Server

RDS Oracle (`oracle-ee`, `oracle-se2`) and SQL Server (`sqlserver-ee`, `sqlserver-se`, `sqlserver-ex`, `sqlserver-web`) have no local container emulation. Set `dev.remote: true` to use the deployed RDS instance.

## Redis

Dev mode runs `valkey/valkey` for `valkey` and `valkey-serverless`, and `redis` for `redis`, tagged with `engine.properties.version`. Valkey defaults to the latest supported version for the selected engine; Redis OSS requires an explicit version. Two ElastiCache versions map to compatible images: Redis `7.1` uses `7.2`, and Valkey `8.2` uses `8.1`.

- `valkey-serverless` runs in single-node cluster mode (`--cluster-enabled yes`, all 16,384 hash slots on one node), so multi-slot commands fail with `CROSSSLOT` locally as they do on AWS. Multi-node failover isn't emulated.
- Standalone `valkey` and `redis` run without cluster mode.
- Local connections use plain `redis://` (no TLS).


Example (TypeScript):

```typescript
import { defineConfig, Redis, ValkeyServerlessEngine, $Secret } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new ValkeyServerlessEngine({})
  });

  return {
    resources: {
      cache
    }
  };
});
```


Local [referenceable parameters](/configuration/referenceable-parameters): `host`, `port`, `connectionString`, `sharding` (`disabled`), and `username` (`default`, when a password is set).

## DynamoDB

All local DynamoDB tables in a stage share one `amazon/dynamodb-local` container (`-sharedDb`). Tables with a `primaryKey` are created automatically on startup; readiness is checked with an HTTP `ListTables` request every 300 ms, up to 30 seconds.


Example (TypeScript):

```typescript
import { defineConfig, DynamoDbTable } from 'stacktape';
export default defineConfig(() => {
  const tasks = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'pk', type: 'string' },
      sortKey: { name: 'sk', type: 'string' }
    }
  });

  return {
    resources: {
      tasks
    }
  };
});
```


Local referenceable parameters: `endpoint` (`http://127.0.0.1:<port>`), `name`, and `arn` (`arn:aws:dynamodb:local:000000000000:table/<name>`). Pass `endpoint` to your AWS SDK DynamoDB client for local access.

Dev mode creates the table with its primary key only. Set `dev.remote: true` to test Streams, Global Tables, TTL, or on-demand backups against AWS.

## OpenSearch

Runs `opensearchproject/opensearch:2.17.0` as a single node with the security plugin disabled and a 512 MB JVM heap. Set `dev.remote: true` to test the deployed domain's version, multi-node behavior, or security settings.

Local referenceable parameters: `domainEndpoint` (`http://127.0.0.1:<port>`) and `arn` (`arn:aws:es:local:000000000000:domain/local-opensearch`).

## Using remote databases

Switch to deployed AWS databases when you need AWS-only behavior (Aurora failover or ACU scaling, DynamoDB Streams, Global Tables, TTL, backups, OpenSearch security plugins), realistic data volumes, or shared state across a team.

For a single session, pass `--remote-resources` (comma-separated for multiple):

```bash
stacktape dev --stage local --region eu-west-1 --remote-resources mainDb
```

```bash
stacktape dev --stage local --region eu-west-1 --remote-resources mainDb,cache
```

For a persistent setting, add `dev.remote: true` in your config:


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('db', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    dev: {
      remote: true
    }
  });

  return {
    resources: {
      mainDb
    }
  };
});
```


## Resetting local data

Data persists across sessions under `.stacktape/dev-data/<stage>/`. Add `.stacktape/` to your `.gitignore` so local database files aren't committed.

To wipe and recreate databases prepared during startup, run:

```bash
stacktape dev --stage local --region eu-west-1 --fresh-db
```

Know what `--fresh-db` deletes before running it:

- **Scope:** deletes data, schema, and local credential/identity files for every database prepared at startup, including databases prepared for deployed-workload relay connections (which can include unselected resources). Unprepared databases are untouched, and stage passwords can still be reused.
- **DynamoDB Local shares one storage directory:** `.stacktape/dev-data/<stage>/dynamodb-local/data/`. Preparing any local DynamoDB table with `--fresh-db` wipes every persisted table in that directory, even unselected ones. To clear items from one table while keeping its schema, use the [local reset endpoint](/using-with-ai/agent-mode-in-dev#reset-and-seed-local-databases) or MCP `reset_db` with the table's `resource` name and `confirm: true`.
- **Manual cleanup:** relational databases, Redis, and OpenSearch store data under `.stacktape/dev-data/<stage>/<resourceName>/data/`. Stop dev mode before deleting those directories by hand.

## FAQ

### Does local database data persist when I restart dev mode?

Yes. Data stays in `.stacktape/dev-data/<stage>/` across restarts until you pass `--fresh-db` or delete the directory manually. See [Resetting local data](#resetting-local-data) for `--fresh-db` scope and shared DynamoDB Local storage.

### Can I run multiple stages locally at the same time?

Yes. Each stage and Git worktree gets its own container names, data directory, and host ports, so `stacktape dev --stage dev-alice` and `stacktape dev --stage dev-bob` run side by side. If deployed Lambda functions in the same stage connect to local databases, only one session can receive their traffic unless you pass [`--take-over`](/cli/dev#--take-over).

### Why does dev mode warn that my database keeps the password `localdevpassword`?

Older Stacktape versions used the fixed password `localdevpassword` (or the literal `$Secret(...)` directive text), which the database stored inside its data directory. Start dev mode once with `--fresh-db` to switch to a generated password (this deletes the database's local data).

### How do I connect to the local database with a GUI tool?

Connect to `127.0.0.1` on the port from the injected `connectTo` environment variables or referenceable parameters. Use `postgres` (PostgreSQL) or `root` (MySQL/MariaDB) as the default user, and read any generated password from `.stacktape/dev-data/<stage>/<resourceName>/password`.

### Can I use the local database for running migrations?

Yes. Point your migration tool (such as `npx prisma migrate dev`) at the injected connection string or `localhost:<port>`, and schema changes persist in the mounted data directory.
