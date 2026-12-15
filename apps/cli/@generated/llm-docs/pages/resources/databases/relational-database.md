# Relational Database

A `relational-database` provisions a managed SQL database on AWS RDS or Aurora. Stacktape configures credentials, networking, backups, CloudWatch logs, and maintenance windows; AWS handles patching and automated backups.

Standard RDS starts around $12/month (`db.t4g.micro`). Provisioned Aurora bills per instance. Aurora Serverless v2 bills per ACU-hour and pauses when idle with the default `minCapacity: 0`.

## When to use

Pick a relational database for ACID transactions, relational joins, or standard PostgreSQL, MySQL, MariaDB, Oracle, and SQL Server clients:

- **Aurora Serverless v2 (default choice for new projects)**: scales compute automatically for traffic spikes and pauses between connections when `minCapacity` is `0` (storage still bills while paused).
- **Standard RDS**: use for MariaDB, Oracle, or SQL Server, or when steady traffic makes a fixed monthly instance price easier to budget.

## When NOT to use

- **Key-value or document lookups**: use a [DynamoDB table](/resources/databases/dynamodb) for single-digit-millisecond reads without capacity planning.
- **Caching or ephemeral state**: use [Redis](/resources/databases/redis) or [Upstash Redis](/resources/databases/upstash-redis).
- **Full-text search**: use [OpenSearch](/resources/databases/opensearch).
- **MongoDB**: use [MongoDB Atlas](/resources/databases/mongodb-atlas).

## Basic example

Create a secret for the database password first in the Console under **Configuration → Secrets** (**New secret**), or with [`stacktape secret set`](/cli/secret-set). Reference it with `$Secret()` so credentials stay out of Git.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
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
      mainDatabase
    }
  };
});
```


This creates a PostgreSQL 16 RDS instance (2 vCPUs, 1 GB RAM, ~$12/month) with initial database `defdb`, username `db_master_user`, and `internet` accessibility.

## Engine types

Stacktape supports three AWS RDS engine families:


## Feature Comparison

| Feature | RDS | Aurora | Aurora Serverless v2 |
| --- | --- | --- | --- |
| Scaling | Fixed instance | Fixed instances | Auto (0–10 ACUs by default) |
| High availability | Multi-AZ (doubles cost) | Built-in (3-AZ replication) | Built-in (3-AZ replication) |
| Read replicas | yes | yes | yes |
| Starting cost | ~$12/month | Per instance | Pay per ACU-hour |
| PostgreSQL | yes | yes | yes |
| MySQL | yes | yes | yes |
| MariaDB, Oracle, SQL Server | yes | no | no |
| Best for | Predictable workloads, non-Aurora engines | High-performance production | Most new projects |


### Standard RDS

Standard RDS runs a fixed-size instance billed hourly. Supported engines: `postgres` (`RdsEnginePostgres`), `mysql` (`RdsEngineMysql`), `mariadb` (`RdsEngineMariadb`), `oracle-ee` (`RdsEngineOracleEE`), `oracle-se2` (`RdsEngineOracleSE2`), `sqlserver-ee` (`RdsEngineSqlServerEE`), `sqlserver-ex` (`RdsEngineSqlServerEX`), `sqlserver-se` (`RdsEngineSqlServerSE`), and `sqlserver-web` (`RdsEngineSqlServerWeb`).


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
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
      mainDatabase
    }
  };
});
```


Common instance sizes:

| Instance | vCPU | RAM | Approximate cost |
|----------|------|-----|-----------------|
| `db.t4g.micro` | 2 | 1 GB | ~$12/month |
| `db.t4g.medium` | 2 | 4 GB | ~$50/month |
| `db.r6g.large` | 2 | 16 GB | ~$180/month |

Sustained CPU above baseline on `db.t4g` and `db.t3` PostgreSQL instances can incur extra [CPU credit charges](https://aws.amazon.com/rds/postgresql/pricing/); move steady high-CPU production workloads to memory-optimized `r` instances.

### Aurora

Provisioned Aurora runs clustered PostgreSQL (`aurora-postgresql` / `AuroraEnginePostgresql`) or MySQL (`aurora-mysql` / `AuroraEngineMysql`) with 3-AZ replicated storage and fast failover to read replicas.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, AuroraEnginePostgresql, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    engine: new AuroraEnginePostgresql({
      version: '16',
      instances: [{ instanceSize: 'db.r6g.large' }, { instanceSize: 'db.r6g.large' }]
    })
  });

  return {
    resources: {
      mainDatabase
    }
  };
});
```


The first entry in `instances` is the writer; additional entries are read replicas balanced behind the [reader endpoint](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Endpoints.Reader.html) (which falls back to the writer when no replicas exist).

### Aurora Serverless v2

Aurora Serverless v2 (`aurora-postgresql-serverless-v2` / `AuroraServerlessV2EnginePostgresql` and `aurora-mysql-serverless-v2` / `AuroraServerlessV2EngineMysql`) scales in 0.5-ACU steps (1 ACU ≈ 2 GB RAM) between `minCapacity` (default `0`) and `maxCapacity` (default `10` per instance).


Example (TypeScript):

```typescript
import {
  defineConfig,
  RelationalDatabase,
  AuroraServerlessV2EnginePostgresql,
  $Secret
} from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    engine: new AuroraServerlessV2EnginePostgresql({
      version: '16',
      minCapacity: 0.5,
      maxCapacity: 16
    }),
    accessibility: {
      accessibilityMode: 'vpc'
    }
  });

  return {
    resources: {
      mainDatabase
    }
  };
});
```


One ACU (about 2 GB of memory) costs the same as a `db.t4g.small` instance with 2 GB when it works about 6 hours a day:


Key scaling behavior:

- **Dev and staging (`minCapacity: 0`, default)**: pauses about 5 minutes after the last connection closes. Compute stops billing (storage still bills), and the next connection waits ~15 seconds to resume.
- **Production (`minCapacity: 0.5` or higher)**: never pauses, avoiding resume latency on cold requests.
- **Pause requirements**: Aurora PostgreSQL 13.15, 14.12, 15.7, 16.3+, or Aurora MySQL 3.08+ (older versions require `minCapacity: 0.5`). An RDS Proxy, open connection pool, or active replication keeps the cluster from pausing.
- **Networking**: defaults to `internet` accessibility like RDS and provisioned Aurora; the example sets `accessibilityMode: 'vpc'`.

### Aurora Serverless v1 is retired

AWS retired Aurora Serverless v1 on 31 March 2025. `aurora-postgresql-serverless` and `aurora-mysql-serverless` fail validation in Stacktape v4; use Serverless v2 above or follow [Upgrading from v3](/deployment-and-lifecycle/upgrading-from-v3/#aurora-serverless-v1).

## Database name and port

`dbName` sets the initial database created on launch (default `defdb`). For Oracle, `dbName` sets the SID (max 8 characters). SQL Server rejects `dbName`.

`port` overrides the engine default (not exposed on Aurora Serverless v2):

| Engine | Default port |
|--------|-------------|
| PostgreSQL, Aurora PostgreSQL | 5432 |
| MySQL, MariaDB, Aurora MySQL | 3306 |
| Oracle | 1521 |
| SQL Server | 1433 |

## Supported versions

For PostgreSQL, MySQL, MariaDB, and Aurora, pass a release line such as `'17'` or `'8.4'` unless you need a pinned minor version; AWS selects a current minor version for new databases and keeps existing ones on their running minor version. Oracle and SQL Server require a full version.

| Engine | Example full versions |
|--------|-----------------------|
| PostgreSQL (RDS) | `18.1`, `17.7`, `16.11` |
| MySQL (RDS) | `8.4.8`, `8.0.45` |
| MariaDB (RDS) | `11.8.5`, `11.4.9`, `10.11.15` |
| Aurora PostgreSQL | `17.7`, `16.11`, `15.15` |
| Aurora MySQL | `8.0.mysql_aurora.3.11.1` |
| Aurora PostgreSQL Serverless v2 | `16.11`, `15.15`, `14.20` |
| Aurora MySQL Serverless v2 | `8.0.mysql_aurora.3.11.1` |

AWS applies minor upgrades automatically during the maintenance window unless you set `disableAutoMinorVersionUpgrade: true` on the engine.

## Accessibility

All engines default to `internet`. When the **Keep SQL and OpenSearch private** (`require-vpc-databases`) guardrail is enabled under **Security → Guardrails**, you must use `vpc` or `scoping-workloads-in-vpc`.

| Mode | Who can connect | Best for |
|------|----------------|----------|
| `internet` (default) | Anyone with credentials | Development, prototyping |
| `vpc` | Resources in the same VPC + `whitelistedIps` | Shared dev environments |
| `scoping-workloads-in-vpc` | Workloads with this DB in `connectTo` + `whitelistedIps` | Production |
| `whitelisted-ips-only` | Only listed IPs/CIDRs | External-only access |


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    accessibility: {
      accessibilityMode: 'scoping-workloads-in-vpc',
      whitelistedIps: ['203.0.113.50/32']
    }
  });

  return {
    resources: {
      mainDatabase
    }
  };
});
```


`whitelistedIps` adds external CIDRs (such as an office or CI runner) on top of VPC access in `vpc` and `scoping-workloads-in-vpc` modes, and has no effect in `internet` mode. Set `forceDisablePublicIp: true` to drop the public IP completely (for Aurora, this can only be set at creation time).

## Credentials

Every database requires `masterUserPassword`; `masterUserName` defaults to `db_master_user`. Create the secret in **Configuration → Secrets** (**New secret**) or with [`stacktape secret set`](/cli/secret-set), then reference it via `$Secret()`.


> **Warning:** Changing `masterUserName` after the database is created **replaces the database and deletes all data**. Pick it before the first deploy.


Avoid `[]{}(),;?*=!@` in usernames and passwords because many drivers and ORMs misparse them in connection strings.

## High availability and read replicas

- **Standard RDS**: set `multiAz: true` on `primaryInstance` for automatic failover across two AZs (roughly doubles instance cost). Add `readReplicas` on `postgres`, `mysql`, `mariadb`, `oracle-ee`, and `sqlserver-ee`; each replica has its own endpoint and bills separately.
- **Aurora**: replicates storage across 3 AZs by default. Additional entries in `instances` act as read replicas and failover targets.
- **Aurora Serverless v2**: replicates storage across 3 AZs. Set `serverlessReadersCount` (default `0`) to add readers sharing the cluster's capacity range; each reader's [promotion tier](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2-administration.html) controls whether it scales with the writer or independently.

With `multiAz: true`, every write also goes to a standby in a second zone, which takes over under the same endpoint:


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.r6g.large',
        multiAz: true
      },
      readReplicas: [{ instanceSize: 'db.r6g.large' }]
    })
  });

  return {
    resources: {
      mainDatabase
    }
  };
});
```


## Changing the instance size

Change `instanceSize` in config and deploy (or switch an Aurora database between fixed instances and Serverless v2 by changing its engine type). Your data stays intact; only the compute changes.


| Method | Measured write pause (small idle DB) | Total time | How it works |
|--------|--------------------------------------|------------|--------------|
| **Plain resize** | 113–152 s | A few minutes | AWS restarts the database on the new size. Default in non-interactive CI unless `--database-resize short-pause` is passed. |
| **Short-pause (Aurora)** | Up to 8 s per switch (≤ 20 s total) | 30–40 min (+ ~10 min CFN sync) | Adds a temporary instance of the new size, fails over writes, resizes the original, switches back, and deletes the temporary instance. |
| **Short-pause (RDS PostgreSQL, MySQL, MariaDB)** | 13–16 s | 20–30 min | AWS Blue/Green builds a copy on the new size and swaps endpoints. |

Busy or large databases can pause longer than these measurements (taken with a client writing every 200 ms). Open connections close at each switch, so clients must reconnect.

### How to use it

When a deploy changes only the database size, `stacktape deploy` asks which method to use. In CI or `--agent` mode, pass the flag explicitly (`--yes` never picks `short-pause`):

```bash
stacktape deploy --stage production --region eu-west-1 --database-resize short-pause
```

- Pass `--database-resize plain` to skip the prompt and restart directly.
- If `--database-resize short-pause` cannot run, the deploy stops before changing anything and prints the reason.
- To resize without deploying other changes, run [`stacktape database resize`](/cli/database-resize). The resize reads the target size from the synthesized template after [overrides](/configuration/overrides-and-escape-hatches).

### What stays afterwards, and what it costs

- **Aurora**: nothing remains; you pay for the temporary instance while the resize runs.
- **RDS**: AWS keeps the previous instance as `<database>-old1` after switchover so you can still restore to points before the switch. **It keeps billing at its normal rate** until deleted by `stacktape database resize --finish` or by the first deploy after 24 hours. Deletion cleans up its RDS CloudWatch log groups, while automated backups stay (and bill storage) until `automatedBackupRetentionDays` expires.

### When the plain resize is used instead

Short-pause resize is skipped when:

- The engine is Oracle or SQL Server, or IAM database authentication is enabled.
- The engine version is older than PostgreSQL 12.16 / 13.12 / 14.9 / 15.4 / 16.1, MySQL 5.7, or MariaDB 10.2.
- Automated backups are disabled (`automatedBackupRetentionDays: 0`).
- The database has a cross-region read replica, a replica of a replica, an RDS Proxy, or a read replica whose `instanceSize` would differ from the primary's.
- Only a read replica or Aurora reader is changing size (the primary already stays up).
- Pending maintenance/parameter restarts exist, other database properties (storage, version, replica count) change in the same deploy, the new size isn't available for that engine/region, or an old `<database>-old1` instance from a prior resize is still kept (run `stacktape database resize --finish` first).

### If the resize stops in the middle

Every step reads current state from AWS, so re-running `stacktape deploy` or `stacktape database resize` resumes safely (`--status` shows progress; `--finish` completes it to the target size or cleans up if the DB was deleted outside Stacktape). To undo an unfinished resize, revert `instanceSize` in config and re-run.

Deploy, rollback, and `stacktape delete` stop until an unfinished resize is finished. On `stacktape delete`, any kept `<database>-old1` instance and retained backups are deleted after CloudFormation removes the primary database, which adds a few minutes.

### Limits

- Right after an RDS switchover, unread storage blocks lazy-load from a snapshot and can be slower briefly.
- On MySQL and MariaDB, tables without a primary key slow down row-by-row Blue/Green replication.
- If [automatic rollback](/cli/deploy#--auto-rollback) triggers after a resize, CloudFormation restores the previous size using a plain restart.

## Connecting from workloads

In the Console, open **Projects → `<project>` → `<stage>` → `<database>`** and click **Connect** for copyable snippets under **From your app**, **From your laptop**, and **Run one query** (`stacktape query sql`).

In config, add the database to [`connectTo`](/configuration/connecting-resources). Stacktape injects `STP_<RESOURCE_NAME>_<PARAM>` environment variables and, in `scoping-workloads-in-vpc` mode, adds the security group rule. For a database named `mainDatabase`:

- **All engines**: `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_JDBC_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, `STP_MAIN_DATABASE_PORT`, and `STP_MAIN_DATABASE_DB_NAME` (omitted on SQL Server).
- **Aurora clusters**: also injects `STP_MAIN_DATABASE_HOSTS`, `STP_MAIN_DATABASE_READER_CONNECTION_STRING`, `STP_MAIN_DATABASE_READER_JDBC_CONNECTION_STRING`, `STP_MAIN_DATABASE_READER_HOST`, and `STP_MAIN_DATABASE_READER_PORT`.
- **Standard RDS with read replicas**: also injects `STP_MAIN_DATABASE_READ_REPLICA_HOSTS`, `STP_MAIN_DATABASE_READ_REPLICA_CONNECTION_STRINGS`, `STP_MAIN_DATABASE_READ_REPLICA_JDBC_CONNECTION_STRINGS`, and per-replica ports.

Lambda functions connecting to a `vpc` or `scoping-workloads-in-vpc` database must also set `joinDefaultVpc: true`, or validation fails.


Example (TypeScript):

```typescript
import {
  defineConfig,
  RelationalDatabase,
  RdsEnginePostgres,
  LambdaFunction,
  JsBundleLambdaPackaging,
  $Secret
} from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    })
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts'
    }),
    memory: 1024,
    timeout: 30,
    connectTo: [mainDatabase]
  });

  return {
    resources: {
      mainDatabase,
      api
    }
  };
});
```


```typescript
import { Client } from 'pg';

const client = new Client({
  connectionString: process.env.STP_MAIN_DATABASE_CONNECTION_STRING
});
await client.connect();
```

Use [resource parameters](/configuration/referenceable-parameters) such as `mainDatabase.host` and `mainDatabase.port` if you need individual fields under custom variable names.

## Storage

Storage settings apply to standard RDS only; Aurora manages storage automatically up to its [engine limit](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/CHAP_Limits.html).

Standard RDS uses `gp3` storage starting at `storage.initialSize: 20` GB and auto-scaling up to `storage.maxSize: 200` GB. Encryption at rest is enabled by default for Aurora and standard RDS, except when using `sqlserver-ex` or instance classes `db.t2.micro`, `db.m1.*`, or `db.m2.*` on any primary or replica.

Raise `initialSize` on write-heavy workloads to avoid frequent auto-scaling I/O pauses, and set `maxSize` to cap storage spend.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.medium'
      },
      storage: {
        initialSize: 50,
        maxSize: 500
      }
    })
  });

  return {
    resources: {
      mainDatabase
    }
  };
});
```


## Logging

Open the database's **Logs** tab in the Console to read database logs, and open the **Queries** tab to inspect slow statements (plus busiest statements when Performance Insights is enabled). From the CLI, run [`stacktape logs`](/cli/logs).

CloudWatch retains database logs for `90` days by default:

| Engine | Allowed `logTypes` | Exported by default |
|--------|-------------------|---------------------|
| PostgreSQL (RDS) | `postgresql`, `upgrade` | `postgresql` |
| Aurora PostgreSQL | `postgresql` | `postgresql` |
| MySQL, MariaDB, Aurora MySQL | `audit`, `error`, `general`, `slowquery` | `audit`, `error`, `slowquery` |
| Oracle | `alert`, `audit`, `listener`, `trace` | `alert`, `listener` |
| SQL Server (`sqlserver-ex`) | `error` | `error` |
| SQL Server (`ee`, `se`, `web`) | `agent`, `error` | `agent`, `error` |

Engine-specific options under `logging.engineSpecificOptions`:

- **PostgreSQL / Aurora PostgreSQL**: `log_min_duration_statement` (default `10000` ms; set `1000` in production to catch slow queries), `log_statement` (default `ddl`; `none`, `ddl`, `mod`, `all`), plus `log_connections`, `log_disconnections`, and `log_lock_waits`. RDS PostgreSQL `18` / `18.x` enables `log_connections` by default unless set to `false`.
- **MySQL / MariaDB / Aurora MySQL**: `long_query_time` (default `10` s, `-1` disables) and `server_audit_events` (default `['QUERY_DDL']`; supports `CONNECT`, `QUERY`, `QUERY_DDL`, `QUERY_DML`, `QUERY_DML_NO_SELECT`, `QUERY_DCL`). Avoid `QUERY` and `QUERY_DML` outside short-term audits because they log every data operation.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    logging: {
      retentionDays: 30,
      engineSpecificOptions: {
        log_min_duration_statement: 1000,
        log_statement: 'mod'
      }
    }
  });

  return {
    resources: {
      mainDatabase
    }
  };
});
```


Set `logging.disabled: true` to turn off CloudWatch logging on cost-sensitive dev stages, or send logs externally with [log forwarding](/observability/log-forwarding).

## Alarms

Configure notification destinations under **Alerting → Channels** and monitor firing alarms under **Alerting → Alarms** in the Console (see [alarms](/observability/alarms) and [alert channels](/observability/alert-channels)).

| Trigger type | Threshold unit | What it monitors |
|-------------|---------------|-----------------|
| `database-cpu-utilization` | Percent | CPU usage |
| `database-free-memory` | MB | Available RAM |
| `database-free-storage` | MB | Available disk space |
| `database-connection-count` | Count | Active connections |
| `database-read-latency` | Seconds | Read I/O latency |
| `database-write-latency` | Seconds | Write I/O latency |

Always configure `database-free-storage` in production: a full disk puts the database into read-only mode.


Example (TypeScript):

```typescript
import {
  defineConfig,
  RelationalDatabase,
  RdsEnginePostgres,
  RelationalDatabaseCPUUtilizationTrigger,
  RelationalDatabaseFreeStorageTrigger,
  $Secret
} from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    alarms: [
      {
        trigger: new RelationalDatabaseCPUUtilizationTrigger({ thresholdPercent: 80 })
      },
      {
        trigger: new RelationalDatabaseFreeStorageTrigger({ thresholdMB: 1000 })
      }
    ]
  });

  return {
    resources: {
      mainDatabase
    }
  };
});
```


Add `evaluation` settings on any trigger to avoid alerting on brief spikes. [Export legacy Console alarm rules](/observability/alarms#migrating-legacy-console-alarm-rules) into config; `disabledGlobalAlarms` excludes named legacy rules during migration.

## Backups and maintenance

Open the database's **Backups** tab in the Console to view the point-in-time restore timeline, copy AWS CLI restore steps for any timestamp or snapshot, or click **Take snapshot** before a risky migration.


- **Automated backups (`automatedBackupRetentionDays`)**: daily backups kept for `1` day by default (range `0`–`35`; Aurora requires at least `1`). Use at least `7` in production.
- **Maintenance window (`preferredMaintenanceWindow`)**: e.g. `Sun:02:00-Sun:04:00` (UTC). Defaults to Sunday 02:00–04:00 using a fixed regional offset (falling back to UTC), with the daily 30-minute backup window starting one hour earlier.
- **Deletion protection (`deletionProtection`)**: `true` protects every stage; `production` (what `stacktape init` writes) protects production stages while keeping `dev`, `staging`, `test`, `preview`, `pr-*`, and stages marked non-production in `stackConfig.stageType` or the Console deletable. Stages with neutral names such as `main` stay protected, and a stage name alone never removes protection from an already-protected database.

When a database is protected, a deploy cannot remove or replace it, and `stacktape delete` stops and prints the `aws rds modify-db-instance ... --no-deletion-protection` command needed to disable protection (or deploy with `deletionProtection: false` first).

## Dev mode

During [`stacktape dev`](/local-development/dev-mode-overview), databases run locally in Docker by default. Set `dev.remote: true` to connect to the deployed database instead. See [local databases](/local-development/local-databases).

## Referenceable parameters


## Referenceable Parameters: `relational-database`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `connectionString` | Fully-formed connection string that can be used to access the primary instance. For aurora databases, this is connectionString to cluster endpoint, which can be used for both reads and writes. Includes **host**, **port**, **username**, **password** and **dbName**. | `$ResourceParam("<<resource-name>>", "connectionString")` |
| `jdbcConnectionString` | Fully-formed connection string in JDBC form that can be used to access the primary instance. Includes **host**, **port**, **username**, **password** and **dbName**. | `$ResourceParam("<<resource-name>>", "jdbcConnectionString")` |
| `host` | Hostname (address) of the primary instance that can be used for both reads and writes. For aurora databases, this is hostname of a cluster endpoint, which can be used for both reads and writes. | `$ResourceParam("<<resource-name>>", "host")` |
| `port` | Port of the database. | `$ResourceParam("<<resource-name>>", "port")` |
| `dbName` | Name of the automatically created database (can be configured using the `dbName` property). | `$ResourceParam("<<resource-name>>", "dbName")` |
| `readerHost` | Hostname (address) used for reads only. (only available for `aurora-postgresql` and `aurora-mysql` engines). If you have multiple instances, it is advised to use readerHost for reads to offload the primary (read/write) host. ReaderHost automatically balances requests between available instances. Connections are auto-balanced among available reader hosts. | `$ResourceParam("<<resource-name>>", "readerHost")` |
| `readerConnectionString` | Same as **connectionString** but targets readerHosts (only available for `aurora-postgresql` and `aurora-mysql` engines). Connections are auto-balanced among available reader hosts. | `$ResourceParam("<<resource-name>>", "readerConnectionString")` |
| `readerJdbcConnectionString` | Same as **readerConnectionString** but in JDBC format (only available for `aurora-postgresql` and `aurora-mysql` engines). | `$ResourceParam("<<resource-name>>", "readerJdbcConnectionString")` |
| `readReplicaHosts` | Comma-separated list of read replica hostnames (only available if read replicas are configured). Read replicas can only be used for read operations. | `$ResourceParam("<<resource-name>>", "readReplicaHosts")` |
| `readReplicaConnectionStrings` | Comma-separated list of connection strings (URLs) used to connect to read replicas (only available when read replicas are configured). Read replicas can only be used for read operations. | `$ResourceParam("<<resource-name>>", "readReplicaConnectionStrings")` |
| `readReplicaJdbcConnectionStrings` | Same as **readReplicaConnectionStrings** but in JDBC format (only available when read replicas are configured). | `$ResourceParam("<<resource-name>>", "readReplicaJdbcConnectionStrings")` |


## API Reference


### Definition: `RelationalDatabaseProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/relational-database` with definition name `RelationalDatabaseProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `credentials` | yes | `RelationalDatabaseCredentials` | - |
| `engine` | yes | `AuroraEngine \| AuroraServerlessV2Engine \| RdsEngine` | - |
| `accessibility` | no | `DatabaseAccessibility` | - |
| `alarms` | no | `Array<RelationalDatabaseAlarm>` | - |
| `automatedBackupRetentionDays` | no | `number` | `1` |
| `deletionProtection` | no | `boolean \| string: false \| "production" \| true` | `false` |
| `dev` | no | `DevModeConfig` | - |
| `disabledGlobalAlarms` | no | `Array<string>` | - |
| `logging` | no | `RelationalDatabaseLogging` | - |
| `preferredMaintenanceWindow` | no | `string` | - |


## FAQ

### When should I use Aurora Serverless v2 vs standard RDS?

Use Aurora Serverless v2 for most new projects so compute scales automatically and pauses when idle (`minCapacity: 0`). Use standard RDS for MariaDB, Oracle, or SQL Server, or when steady load makes a fixed monthly price (~$12/month for `db.t4g.micro`) easier to predict.

### How do I run database migrations with Stacktape?

Define a `local-script` in `scripts` with `connectTo` pointing to the database and trigger it from `hooks.afterDeploy` via `scriptName`, or run migrations from a workload's [`releaseCommand`](/deployment-and-lifecycle/release-commands). For VPC-only databases using local scripts, use `local-script-with-bastion-tunneling` through a [bastion host](/resources/security/bastion-host) (see [hooks and scripts](/configuration/hooks-and-scripts)).

### Can I connect to my Stacktape database from my local machine?

Yes. Open the database in the Console and click **Connect → From your laptop** for the exact connection string or tunnel command. Databases default to `internet` accessibility; for `vpc` or `scoping-workloads-in-vpc`, tunnel via [`stacktape bastion tunnel`](/cli/bastion-tunnel) or add your IP to `accessibility.whitelistedIps` if the database has a public IP.
