# Local Databases

Stacktape [dev mode](/local-development/dev-mode-overview) runs supported databases locally in Docker. You don't need an AWS database for those resources. Dev-stack resources and the [dev network](/local-development/debugging-lambda-functions#the-dev-network) can still incur AWS charges. Local data persists between sessions, and workloads receive connection settings automatically. Set `dev.remote: true` on a resource to connect to its deployed AWS database instead.

Docker must be running to start local database containers.

## When to use local databases

Local databases are the default for day-to-day development and keep each developer's data isolated. Local clients connect directly on your machine; Lambda and Batch clients in AWS reach them through the dev network with a cloud-to-machine round trip. Use local databases for application logic, migrations, and prototypes, and test cloud-specific behavior against deployed resources.

## When NOT to use local databases

Switch to [remote (deployed) databases](#using-remote-databases) when your work depends on AWS behavior that local containers do not replicate: Aurora multi-AZ failover, DynamoDB Streams, OpenSearch security plugins, or engine-specific query plans. Use remote databases when you need realistic data volumes or shared state across a team.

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
| [MongoDB Atlas](/resources/databases/mongodb-atlas) | Not supported; third-party managed service |
| [Upstash Redis](/resources/databases/upstash-redis) | Not supported; third-party managed service |

For [relational databases](/resources/databases/relational-database), local containers use literal credentials from your config. Locally, `credentials.masterUserName` defaults to `postgres` for PostgreSQL and `root` for MySQL and MariaDB. When `credentials.masterUserPassword` is omitted or uses a directive such as `$Secret('db', 'password')`, dev mode generates a password for each local database without fetching the deployed secret. It stores the password in `.stacktape/dev-data/<stage>/<resourceName>/password`, readable only by your user. New data for the same project, stage, and resource reuses that password across worktrees on your machine, so switching worktrees doesn't require updating the dev stack.

A Redis `defaultUserPassword` set via a directive gets a generated password the same way; Redis without a password runs without authentication. The container, deployed dev functions, and local workloads all receive the same password through injected connection info. Deploy-only settings like `instanceSize` are ignored locally.

Aurora engines run as standard PostgreSQL or MySQL containers locally. For most application queries, you can use the same SQL client and connection string format.

## How it works

When you run [`stacktape dev`](/cli/dev), Stacktape starts Docker containers for the local databases in your config:

1. **Container naming:** each container name includes the project, stage, resource, and a short hash of the project directory, so multiple stages, projects, and Git worktrees can run in parallel without colliding.
2. **Port allocation:** dev mode picks an available host port and binds it to `127.0.0.1` only, so other machines on your network cannot reach the database. The assigned port is reflected in the injected connection info.
3. **Data persistence:** a host data directory is mounted into each container so data survives restarts.
4. **Readiness checks:** Stacktape polls each container until it accepts connections, then marks it ready for workloads.
5. **Connection information:** referenceable parameters (`host`, `port`, `connectionString`, and others) resolve to the local container for `$ResourceParam()`. Workloads that list the database in `connectTo` receive the matching `STP_[RESOURCE_NAME]_[PARAM]` environment variables described in [Connecting resources](/configuration/connecting-resources).

## Relational databases

### PostgreSQL

Dev mode runs a local `postgres` container tagged with your configured engine version, using your configured credentials and `dbName` (default `postgres`).


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('db', 'password')"
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    })
  });

  return {
    resources: { mainDb }
  };
});
```


This example starts `postgres:16`. Referenceable parameters available locally are `host`, `port`, `dbName`, `connectionString`, and `jdbcConnectionString`.

### MySQL and MariaDB

Dev mode runs `mysql` for the `mysql` engine and `mariadb` for the `mariadb` engine, tagged with your configured engine version. If `dbName` is omitted, the database defaults to `mysql` for `root` or `app` for a non-root `masterUserName`.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEngineMysql } from 'stacktape';
export default defineConfig(() => {
  const appDb = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('db', 'password')"
    },
    engine: new RdsEngineMysql({
      version: '8.4',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    })
  });

  return {
    resources: { appDb }
  };
});
```


Referenceable parameters available locally are `host`, `port`, `dbName`, `connectionString`, and `jdbcConnectionString`.

### Aurora engines

Aurora engines map to standard PostgreSQL or MySQL containers locally:

| Aurora engine type | Local container |
|---|---|
| `aurora-postgresql`, `aurora-postgresql-serverless-v2` | PostgreSQL |
| `aurora-mysql`, `aurora-mysql-serverless-v2` | MySQL |

Use `dev.remote: true` to test Aurora-specific features such as ACU scaling, multi-AZ replication, reader endpoints, and automatic pause.

### Oracle and SQL Server

RDS Oracle (`oracle-ee`, `oracle-se2`) and SQL Server (`sqlserver-ee`, `sqlserver-se`, `sqlserver-ex`, `sqlserver-web`) have no local container emulation. Set `dev.remote: true` to connect to the deployed RDS instance during development.

## Redis

Dev mode runs `valkey/valkey` for `valkey` and `valkey-serverless` engines, and `redis` for the `redis` engine. The image tag comes from `engine.properties.version`. Valkey defaults to the latest supported version for the selected engine. Redis OSS requires an explicit version. Two ElastiCache versions map to compatible images: Redis `7.1` uses `7.2` and Valkey `8.2` uses `8.1`.

For `valkey-serverless`, the container runs in single-node cluster mode (`--cluster-enabled yes` with all 16,384 hash slots assigned to the node), so commands touching keys in different slots fail with `CROSSSLOT` locally as they do on AWS. Multi-node failover is not emulated. Standalone `valkey` and `redis` engines run without cluster mode. Local connections use plain `redis://` (no TLS).


Example (TypeScript):

```typescript
import { defineConfig, Redis } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: "$Secret('redis', 'password')",
    engine: { type: 'valkey-serverless' }
  });

  return {
    resources: { cache }
  };
});
```


The local [referenceable parameters](/configuration/referenceable-parameters) are `host`, `port`, `connectionString`, `sharding` (`disabled`), and `username` (`default`, when a password is set).

## DynamoDB

All local DynamoDB tables in a stage share one `amazon/dynamodb-local` container started with `-sharedDb`. Tables with a `primaryKey` in your config are created automatically on startup.

Readiness is checked with an HTTP `ListTables` request every 300 ms, up to 30 seconds.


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
    resources: { tasks }
  };
});
```


Referenceable parameters available locally are `endpoint` (`http://127.0.0.1:<port>`), `name` (the table name), and `arn` (`arn:aws:dynamodb:local:000000000000:table/<name>`). Pass `endpoint` to your AWS SDK DynamoDB client for local access.


> **Warning:** Dev mode creates the table with its primary key. Use `dev.remote: true` to test Streams, Global Tables, TTL, or on-demand backups against AWS.


## OpenSearch

Dev mode runs `opensearchproject/opensearch:2.17.0` as a single node with the security plugin disabled and a 512 MB JVM heap. To test the deployed domain's version, multi-node behavior, or security settings, use `dev.remote: true`.

Referenceable parameters available locally are `domainEndpoint` (`http://127.0.0.1:<port>`) and `arn` (`arn:aws:es:local:000000000000:domain/local-opensearch`).

## Using remote databases

To connect to the deployed AWS resource instead of running a local container, pass `--remote-resources` on the CLI or set `dev.remote: true` on the resource in your config.

Switch one resource to remote for a single session:

```bash
stacktape dev --stage local --region eu-west-1 --remote-resources mainDb
```

To switch multiple resources, separate names with commas:

```bash
stacktape dev --stage local --region eu-west-1 --remote-resources mainDb,cache
```

Alternatively, set `dev.remote: true` on the resource in your config for a persistent setting:


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres } from 'stacktape';
export default defineConfig(() => {
  const mainDb = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('db', 'password')"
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
    resources: { mainDb }
  };
});
```


### When to use remote databases

- **Real data:** reproducing an issue that depends on existing records or realistic volume.
- **Aurora-specific behavior:** testing failover, reader endpoints, or serverless ACU scaling.
- **DynamoDB features:** testing Streams, Global Tables, TTL, and backups against AWS.
- **Shared state:** when multiple developers need to read and write the same development database.

## Resetting local data

Data persists across sessions in host directories mounted into the containers. Use `--fresh-db` to reset databases that startup prepares:

```bash
stacktape dev --stage local --region eu-west-1 --fresh-db
```

`--fresh-db` deletes data, schema and local password/identity files when startup prepares a database. This includes selected databases and databases prepared for deployed-workload relay connections, which can include unselected resources. Databases never prepared are untouched; this is not a stage-wide wipe. The stage password can be reused, so it does not promise a new password.

Relational databases, Redis and OpenSearch store data under `.stacktape/dev-data/<stage>/<resourceName>/data/`. Stop dev mode before manually removing one of these data directories.

All DynamoDB Local tables share `.stacktape/dev-data/<stage>/dynamodb-local/data/`. Preparing any local DynamoDB table with `--fresh-db` removes every persisted table in that storage, even tables not selected this time. For a table-specific item reset that preserves schema, use the [local reset endpoint](/using-with-ai/agent-mode-in-dev#reset-and-seed-local-databases) or MCP `reset_db` with the table's `resource` name and `confirm: true`.


> **Tip:** Add `.stacktape/` to your `.gitignore` to avoid committing local database data to version control.


## Databases without local emulation

| Resource | Local support | Alternative |
|---|---|---|
| RDS Oracle / SQL Server | No | Set `dev.remote: true` to use the deployed RDS instance |
| [Aurora DSQL](/resources/databases/dsql) | No | Uses the deployed AWS cluster |
| [MongoDB Atlas](/resources/databases/mongodb-atlas) | No | Uses the deployed MongoDB Atlas cluster |
| [Upstash Redis](/resources/databases/upstash-redis) | No | Uses the deployed Upstash instance |

## FAQ

### Does local database data persist when I restart dev mode?

Yes. Local data survives restarts. `--fresh-db` resets databases prepared during startup, including relay dependencies, and removes their local credential and identity files. DynamoDB Local tables share storage, so resetting it removes every persisted table there. See [Resetting local data](#resetting-local-data).

### Can I run multiple stages locally at the same time?

Yes. Each stage gets its own container name and non-conflicting host port, so `stacktape dev --stage dev-alice` and `stacktape dev --stage dev-bob` can run in parallel. Two Git worktrees of the same project can also run the same stage in parallel, each with its own data directory, containers, and ports. When the stage's deployed Lambda functions use local databases, only one session can receive their connections, so a second session refuses to start unless you pass [`--take-over`](/cli/dev#--take-over).

### Why does dev mode warn that my database keeps the password `localdevpassword`?

Earlier Stacktape versions gave local databases without a configured password the fixed password `localdevpassword`, and databases with a `$Secret` password got the directive text itself. Because the database stores its password inside its data directory, existing data keeps working with that password and dev mode warns about it. Start dev mode once with `--fresh-db` to switch to a generated password (this deletes the database's local data).

### How do I connect to the local database with a GUI tool?

Connect to `localhost` on the port from the injected connection string or referenceable parameters. For PostgreSQL, the local username defaults to `postgres`; for MySQL and MariaDB it defaults to `root`. If your config has no literal password, read the generated password from `.stacktape/dev-data/<stage>/<resourceName>/password`. For Redis, use the injected `redis://` connection string. DynamoDB Local and OpenSearch use HTTP endpoints.

### Does local DynamoDB support Streams and Global Tables?

Stacktape's local table setup configures the primary key only. Set `dev.remote: true` on the [DynamoDB table](/resources/databases/dynamodb) to test Streams or Global Tables against AWS.

### How does Stacktape handle Aurora Serverless locally?

Aurora Serverless v2 maps to a standard PostgreSQL or MySQL container locally. ACU scaling and automatic failover are AWS-only features; test them against a deployed stage.

### Can I use the local database for running migrations?

Yes. Workloads listing the database in `connectTo` receive the connection string in their environment. Point your migration tool at that connection string. Run migrations from startup code, a local command (such as `npx prisma migrate dev`), or a client connected to `localhost:<port>`. Schema changes persist in the mounted data directory.

### Where can I find the actual port a local database is using?

Dev mode picks an available host port for each container, so it may differ from the database's default port. The assigned port is in the resource's referenceable parameters and in the `connectTo` environment variables injected into your workloads.
