# Relational Database

A `relational-database` provisions a managed SQL database on AWS RDS or Aurora. Stacktape sets up the database, credentials, network access, backups, logging, and maintenance windows. AWS handles patching, automated backups, and recovery.

Standard RDS starts around $12/month (`db.t4g.micro`). Provisioned Aurora bills per instance. Aurora Serverless v2 bills per ACU-hour and can pause when idle with the default `minCapacity: 0`.

## When to use

Use a relational database when your app needs ACID transactions, relational joins, or standard PostgreSQL, MySQL, MariaDB, Oracle, or SQL Server clients.

For most new projects, pick **Aurora Serverless v2**. It scales compute automatically for traffic spikes and can pause between connections on any stage. Pick **standard RDS** when you need MariaDB, Oracle, or SQL Server, or when steady traffic makes a fixed monthly instance price easier to predict.

## When NOT to use

Relational databases bring schema migrations, connection pooling, and capacity sizing. If your access pattern doesn't need SQL relations:

- **Key-value or document lookups**: use a [DynamoDB table](/resources/databases/dynamodb) for single-digit-millisecond reads at any scale with no capacity planning.
- **Caching or ephemeral state**: use [Redis](/resources/databases/redis) or [Upstash Redis](/resources/databases/upstash-redis) for sessions, rate limiting, and caches.
- **Full-text search**: use [OpenSearch](/resources/databases/opensearch) for faceted search and relevance scoring.
- **MongoDB**: use [MongoDB Atlas](/resources/databases/mongodb-atlas) if your team already runs on MongoDB.

If you need SQL but have long idle periods, Aurora Serverless v2 can pause when nothing is connected. You still pay for storage while it's paused.

## Basic example

This example creates a standard RDS PostgreSQL 16 database on a `db.t4g.micro` instance. Store the password in a [Stacktape secret](/configuration/secrets) with `$Secret()` so credentials stay out of your config file.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('database', 'password')"
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    })
  });

  return {
    resources: { mainDatabase }
  };
});
```


The instance has 2 vCPUs and 1 GB of RAM and costs about $12/month. The initial database is `defdb` and `masterUserName` defaults to `db_master_user`. With the default `internet` access mode, anyone with credentials can connect.

## Engine types

Stacktape supports three engine families backed by different AWS RDS tiers.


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

Standard RDS runs a single database instance with a fixed size. You pick an instance class (CPU/memory) and pay hourly. AWS handles patching, automated backups, and recovery. Available engine types: `postgres`, `mysql`, `mariadb`, `oracle-ee`, `oracle-se2`, `sqlserver-ee`, `sqlserver-ex`, `sqlserver-se`, and `sqlserver-web`. The corresponding TypeScript classes are `RdsEnginePostgres`, `RdsEngineMysql`, `RdsEngineMariadb`, `RdsEngineOracleEE`, `RdsEngineOracleSE2`, `RdsEngineSqlServerEE`, `RdsEngineSqlServerEX`, `RdsEngineSqlServerSE`, and `RdsEngineSqlServerWeb`.

Use RDS when you need MariaDB, Oracle, or SQL Server (which Aurora doesn't support), or when you want predictable hourly pricing on a single fixed instance without ACU math.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('database', 'password')"
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    })
  });

  return {
    resources: { mainDatabase }
  };
});
```


The `instanceSize` determines CPU, memory, and network capacity. Common choices:

| Instance | vCPU | RAM | Approximate cost |
|----------|------|-----|-----------------|
| `db.t4g.micro` | 2 | 1 GB | ~$12/month |
| `db.t4g.medium` | 2 | 4 GB | ~$50/month |
| `db.r6g.large` | 2 | 16 GB | ~$180/month |

The `t` family suits variable workloads with occasional CPU spikes. On RDS for PostgreSQL, sustained CPU usage above the baseline can incur extra [CPU credit charges](https://aws.amazon.com/rds/postgresql/pricing/) on `db.t4g` and `db.t3` instances. For steady production traffic, monitor CPU and memory on `db.t4g.medium` and consider a memory-optimized `r` instance if utilization stays high.

### Aurora

Aurora is a clustered PostgreSQL- or MySQL-compatible engine. AWS replicates storage across three availability zones automatically and can promote a read replica if the primary instance fails. Available engine types: `aurora-postgresql` (`AuroraEnginePostgresql`) and `aurora-mysql` (`AuroraEngineMysql`).

Use provisioned Aurora when you need fast failover, read replicas that share cluster storage, or higher throughput than standard RDS. For small development databases, consider standard RDS or Aurora Serverless v2.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, AuroraEnginePostgresql } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('database', 'password')"
    },
    engine: new AuroraEnginePostgresql({
      version: '16',
      instances: [{ instanceSize: 'db.r6g.large' }, { instanceSize: 'db.r6g.large' }]
    })
  });

  return {
    resources: { mainDatabase }
  };
});
```


The first entry in `instances` is the primary (writer). Further entries add read replicas. The [reader endpoint](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Endpoints.Reader.html) balances new connections across replicas. If you have no replicas, it connects to the writer. Adding readers increases read capacity and gives Aurora a failover target.

### Aurora Serverless v2

Aurora Serverless v2 scales compute automatically between `minCapacity` and `maxCapacity`, in 0.5-ACU steps (1 ACU is about 2 GB of RAM). You pay only for capacity used. Available engine types: `aurora-postgresql-serverless-v2` (`AuroraServerlessV2EnginePostgresql`) and `aurora-mysql-serverless-v2` (`AuroraServerlessV2EngineMysql`).

Aurora Serverless v2 fits most new projects because it handles traffic spikes without manual resizing and can save on compute during quiet periods. The tradeoff is variable monthly bills. Keep the default `minCapacity: 0` in development and staging so idle databases pause. In production, set `minCapacity` to `0.5` or higher so the first query never waits for a resume, and set `maxCapacity` above your expected peak.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, AuroraServerlessV2EnginePostgresql } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('database', 'password')"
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
    resources: { mainDatabase }
  };
});
```


The `minCapacity` (default `0`) controls how far down the database scales during idle periods. With `0`, the database pauses about 5 minutes after the last connection closes. Compute charges stop while paused, but storage charges continue. The first connection after a pause waits about 15 seconds for it to resume. With `0.5` or more it never pauses. Pausing needs Aurora PostgreSQL 13.15, 14.12, 15.7, 16.3 or newer, or Aurora MySQL 3.08 or newer; an older version needs `minCapacity: 0.5`. A database does not pause while something stays connected to it, for example an RDS Proxy or a client that keeps its connection pool open, or while it replicates to another database. `maxCapacity` (default `10`) caps compute per instance. For example, `16` gives each instance up to about 32 GB of RAM.

The example sets `minCapacity: 0.5` to keep the writer running and `accessibilityMode: 'vpc'` to restrict access to the VPC. Like standard RDS and provisioned Aurora, Aurora Serverless v2 defaults to `internet` and supports all four [accessibility modes](#accessibility).

### Aurora Serverless v1 is retired

AWS retired Aurora Serverless v1 on 31 March 2025, and Stacktape v4 no longer deploys it. The `aurora-postgresql-serverless` and `aurora-mysql-serverless` engine types fail validation with a migration error. Use the Serverless v2 engines above. Serverless v2 pauses when idle only with `minCapacity: 0`, which is the default; with a higher minimum it scales down to that. To move a deployed v1 database, follow [Upgrading from v3](/deployment-and-lifecycle/upgrading-from-v3/#aurora-serverless-v1).

## Database name and port

The `dbName` property sets the initial database created on launch. It defaults to `defdb` for all engines except SQL Server. For Oracle engines, `dbName` sets the SID and can be at most 8 characters. SQL Server does not accept `dbName`; setting it fails validation.

The `port` property overrides the default listening port. Leave it unset unless external tooling requires a specific port:

| Engine | Default port |
|--------|-------------|
| PostgreSQL, Aurora PostgreSQL | 5432 |
| MySQL, MariaDB, Aurora MySQL | 3306 |
| Oracle | 1521 |
| SQL Server | 1433 |

Aurora Serverless v2 does not expose a configurable `port` property and uses the engine's default port.

## Supported versions

The `version` property sets the engine version. For PostgreSQL, MySQL, MariaDB, and Aurora, pass a release line such as `'17'` (PostgreSQL) or `'8.4'` (MySQL) unless you need an exact minor version. AWS then runs a current minor version of that line and avoids breakage when old minor versions are retired; an already-deployed database keeps its running minor version when you switch config to its release line. Oracle and SQL Server require a full version.

Example full versions:

| Engine | Example versions |
|--------|-----------------|
| PostgreSQL (RDS) | `18.1`, `17.7`, `16.11` |
| MySQL (RDS) | `8.4.8`, `8.0.45` |
| MariaDB (RDS) | `11.8.5`, `11.4.9`, `10.11.15` |
| Aurora PostgreSQL | `17.7`, `16.11`, `15.15` |
| Aurora MySQL | `8.0.mysql_aurora.3.11.1` |
| Aurora PostgreSQL Serverless v2 | `16.11`, `15.15`, `14.20` |
| Aurora MySQL Serverless v2 | `8.0.mysql_aurora.3.11.1` |

Minor version upgrades apply automatically during the maintenance window. Set `disableAutoMinorVersionUpgrade: true` on the engine to manage minor upgrades yourself.

## Accessibility

Four network access modes control which hosts can reach the database port. All engines default to `internet`. If the `require-vpc-databases` guardrail is enabled, you must choose `vpc` or `scoping-workloads-in-vpc`.

| Mode | Who can connect | Best for |
|------|----------------|----------|
| `internet` (default) | Anyone with credentials | Development, quick prototyping |
| `vpc` | Resources in the same VPC + whitelisted IPs | Shared dev environments |
| `scoping-workloads-in-vpc` | Workloads with this DB in `connectTo` and any whitelisted IPs | Production |
| `whitelisted-ips-only` | Only listed IP addresses/CIDRs | External-only access |

For production, use `scoping-workloads-in-vpc` to limit access to workloads that list the database in [`connectTo`](/configuration/connecting-resources). The example also allows one external IP address. Clients still need credentials in every mode.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('database', 'password')"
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
    resources: { mainDatabase }
  };
});
```


In `vpc` and `scoping-workloads-in-vpc` modes, `whitelistedIps` adds external IP addresses on top of VPC access (for example, your office or CI runner). In `whitelisted-ips-only` mode, only listed IPs can connect. `whitelistedIps` has no effect in `internet` mode.

Set `forceDisablePublicIp: true` to remove the database's public IP completely (VPC-only access). For Aurora, this can only be set at creation time and cannot be changed later.

## Credentials

Every relational database requires a `masterUserPassword`. `masterUserName` defaults to `db_master_user`. Store the password in a [Stacktape secret](/configuration/secrets) using `$Secret()` so it stays out of version control.


> **Warning:** Changing `masterUserName` after the database is created **replaces the database and deletes all data**. Choose a username before your first deploy and do not change it afterward.


Avoid special characters in both username and password (`[]{}(),;?*=!@`), because they can break connection string parsing in many database drivers and ORMs.

## High availability and read replicas

**Standard RDS** supports `multiAz: true` on `primaryInstance`, which keeps a standby replica in a second availability zone for automatic failover and shorter maintenance interruptions. Budget roughly twice the single-instance price. You can also add `readReplicas` to offload read traffic on `postgres`, `mysql`, `mariadb`, `oracle-ee`, and `sqlserver-ee`. Each replica gets its own endpoint, replicates asynchronously, and bills at its own instance price.

**Aurora** replicates storage across three availability zones by default. Add entries to `instances` to create read replicas that serve read traffic and take over automatically if the primary fails.

**Aurora Serverless v2** also replicates storage across three AZs. `serverlessReadersCount` defaults to `0` (writer only). Each reader uses the cluster's capacity range. Its [promotion tier](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2-administration.html) determines whether it scales with the writer or independently.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('database', 'password')"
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
    resources: { mainDatabase }
  };
});
```


## Changing the instance size

To move a database to a larger or smaller machine, change `instanceSize` in the config and deploy. An Aurora database can move between a fixed size and Serverless v2 the same way, by changing its engine type. The data stays where it is. Only the machine the database runs on changes.

The change can happen in two ways.

**Plain resize.** AWS restarts the database on the new size, and it accepts no connections until it is back. On small test databases we measured 113 to 152 seconds (RDS PostgreSQL, RDS MySQL and an Aurora cluster with one instance). This is what a deploy does when you don't choose otherwise in CI.

**Resize with a short pause.** Stacktape prepares the new size next to the running database and switches over at the end:

- **Aurora**: Stacktape adds a temporary instance of the new size, switches writes to it, changes the original instance while it serves no writes, switches writes back and deletes the temporary instance. Writes pause at each of the two switches: up to 8 seconds each when we measured it on Aurora PostgreSQL and on Aurora MySQL with a reader, 20 seconds at most together. The resize takes 30 to 40 minutes, and CloudFormation then needs about 10 more minutes to record the new size, without touching the database.
- **RDS for PostgreSQL, MySQL and MariaDB**: Stacktape asks AWS to build a copy of the database on the new size (an AWS Blue/Green deployment), waits until the copy has caught up and switches to it. The copy takes over the database's name and endpoint. Writes paused for 13 to 16 seconds when we measured it, on PostgreSQL (single-AZ and Multi-AZ) and MySQL. The resize takes 20 to 30 minutes.

We measured these pauses on small databases without load, with a client that wrote a row every 200 ms. A busy or large database can pause for longer. Open connections are closed at each switch, so your application has to reconnect, which most database clients and connection pools do on their own.

### How to use it

When a deploy changes only the size of a database, `stacktape deploy` shows both ways with their pauses and asks which one to use. A deploy that cannot ask (CI, `--agent`) resizes the plain way unless you pass the flag:

```bash
stacktape deploy --stage production --region eu-west-1 --database-resize short-pause
```

`--database-resize plain` skips the question. On a stage that is not known to be non-production, `--yes` does not answer it: only the flag or your answer starts the short-pause resize. When you pass `--database-resize short-pause` and the short pause is not possible, the deploy stops before it changes anything and says why. Pass `--database-resize plain` to restart the database on the new size instead. To change only the size without deploying anything else, use [`stacktape database resize`](/cli/database-resize).

The resize takes the new size from the template the deploy builds, after [overrides](/configuration/overrides-and-escape-hatches) and transforms. After the resize the deploy continues as usual, and CloudFormation records the new size without touching the database again.

### What stays afterwards, and what it costs

- **Aurora**: nothing stays. You pay for the temporary instance while the resize runs.
- **RDS**: you pay for the copy while AWS builds it, and the previous instance is kept after the switch under the name `<database>-old1`. It bills at its normal price until it is deleted: by `stacktape database resize --finish` at any time, or by the first deploy after 24 hours. A stage you rarely deploy keeps paying for it until one of them runs. The CloudWatch log groups RDS created for it and for the copy are deleted with it. Its automated backups stay for the database's `automatedBackupRetentionDays`, and AWS bills their storage until then.

The previous instance is kept because the new one starts its own backup history when it is created. A restore to a point in time before the switch needs the previous instance or its backups. Deletion protection and tags are checked on the new instance and set again if the copy came without them.

### When the plain resize is used instead

The deploy says which of these applies:

- The engine is Oracle or SQL Server. AWS has no Blue/Green deployments for them.
- IAM database authentication is on. The switch gives an RDS database a new resource ID, which IAM policies for `rds-db:connect` name, so applications could not sign in until the policies change. On Aurora the short pause was not tested with IAM sign-in.
- The engine version is too old: PostgreSQL before 12.16, 13.12, 14.9, 15.4 or 16.1, MySQL before 5.7, MariaDB before 10.2.
- Automated backups are off (`automatedBackupRetentionDays: 0`). AWS needs them to build the copy.
- The database has a read replica in another region, a replica of a replica, or an RDS Proxy in front of it.
- A read replica would keep a different size than the primary gets. AWS restarts such a replica's copy during the switch and then leaves the old replica in place. Change the replica's `instanceSize` together with the primary's to use the short pause.
- Changes wait for the database's maintenance window, or parameter changes wait for a restart. The resize would apply them at the same moment.
- The deploy changes more of the database than its size, for example storage, version or the number of replicas. Deploy the size change on its own to use the short pause.
- Only a read replica or an Aurora reader changes size. The primary keeps serving while AWS restarts it, so there is nothing to shorten.
- AWS does not offer the new size for this engine version in this region.
- The instance from the previous resize is still kept. Delete it with `stacktape database resize --finish` first.

### If the resize stops in the middle

The resize can be stopped at any point: a closed terminal, a cancelled CI job, a lost connection. Every step first reads from AWS what is already done, so running the deploy or `stacktape database resize` again continues from there. `stacktape database resize --finish` continues it to the sizes it was started for. `stacktape database resize --status` shows what is in progress.

The database serves throughout. In the middle of an Aurora resize the temporary instance may be the one that serves writes, and the cluster endpoint points at it. An RDS database runs on its previous instance until the switch and on the new one after it. To undo a resize that has not finished, set the size back in the config and run the command again.

A deploy does not start CloudFormation while a resize is unfinished. In a terminal it asks whether to finish it; in CI it stops and names the flag. A deploy without the database in its config, a rollback and a stack delete stop until the resize is finished. If the database was deleted outside Stacktape in the middle of a resize, `stacktape database resize --finish` removes the record of that resize. If a resized database ends on another size than the deploy's template holds (because the config changed in the middle), the deploy stops and names both sizes.

Deleting the stack deletes a kept previous instance and the kept backups of earlier ones only after CloudFormation has deleted the database. A delete that CloudFormation refuses leaves them. A kept previous instance still uses the database's subnet, parameter and security groups, and kept MySQL or MariaDB backups use its option group, so CloudFormation fails to delete those first. The delete then deletes what was kept, waits until AWS has removed it, and asks CloudFormation once more. This takes a few extra minutes. When the delete fails for another reason after the database is gone, what was kept is deleted anyway, and a later `stacktape delete` finds anything that remains by its tags.

### Limits

- Right after an RDS switch the new instance loads its storage from a snapshot as it is read. Data that was not read yet can be slower for a while. We have not measured this on large databases.
- With MySQL and MariaDB, AWS copies changes row by row. Tables without a primary key slow the copy down.
- If the deploy uses [automatic rollback](/cli/deploy#--auto-rollback) and fails after the resize, CloudFormation rolls back and returns the database to its previous size the plain way.

## Connecting from workloads

Use [`connectTo`](/configuration/connecting-resources) to inject the database's [referenceable parameters](#referenceable-parameters) as environment variables (`STP_<RESOURCE_NAME>_<PARAM>`). In `scoping-workloads-in-vpc` mode, Stacktape also adds a security group rule for the workload. In `whitelisted-ips-only` mode, the client's IP must be on the list.

For a database named `mainDatabase`, workloads and scripts receive `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_JDBC_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, `STP_MAIN_DATABASE_PORT`, and (on non-SQL Server engines) `STP_MAIN_DATABASE_DB_NAME`.

Aurora clusters also inject `STP_MAIN_DATABASE_HOSTS`, `STP_MAIN_DATABASE_READER_CONNECTION_STRING`, `STP_MAIN_DATABASE_READER_JDBC_CONNECTION_STRING`, `STP_MAIN_DATABASE_READER_HOST`, and `STP_MAIN_DATABASE_READER_PORT`.

Standard RDS with read replicas also injects `STP_MAIN_DATABASE_READ_REPLICA_HOSTS`, `STP_MAIN_DATABASE_READ_REPLICA_CONNECTION_STRINGS`, `STP_MAIN_DATABASE_READ_REPLICA_JDBC_CONNECTION_STRINGS`, and per-replica ports.

When the database uses `vpc` or `scoping-workloads-in-vpc` accessibility, Lambda functions must also set `joinDefaultVpc: true` or config validation fails.


Example (TypeScript):

```typescript
import {
  defineConfig,
  RelationalDatabase,
  RdsEnginePostgres,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('database', 'password')"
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
    resources: { mainDatabase, api }
  };
});
```


Inside your handler, read the connection string from the environment:

```typescript
import { Client } from 'pg';

const client = new Client({
  connectionString: process.env.STP_MAIN_DATABASE_CONNECTION_STRING
});
await client.connect();
```

The PostgreSQL connection string above includes the credentials, host, port, and database name. SQL Server connection strings omit the database name. For individual fields or custom variable names, use the injected variables or [`$ResourceParam()`](/configuration/directives).

## Storage

Storage settings apply to standard RDS only. Aurora manages storage automatically, and its [storage limit](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/CHAP_Limits.html) depends on the engine version.

Standard RDS uses `gp3` storage with `storage.initialSize` defaulting to `20` GB and auto-scaling up to `storage.maxSize` (`200` GB by default). AWS bills for allocated storage at your region's rate. Stacktape enables encryption at rest for Aurora and standard RDS. It disables encryption for the entire RDS database if you use `sqlserver-ex` or if the primary or any replica uses `db.t2.micro`, `db.m1.*`, or `db.m2.*`.

For write-heavy workloads or larger datasets, raise `initialSize` to avoid frequent storage auto-scaling, which can briefly slow I/O. Set `maxSize` to cap storage spend and stop runaway growth.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('database', 'password')"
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
    resources: { mainDatabase }
  };
});
```


## Logging

Database logs go to CloudWatch and stay for 90 days by default. Allowed and default log types depend on the engine:

| Engine | Allowed `logTypes` | Exported by default |
|--------|-------------------|---------------------|
| PostgreSQL (RDS) | `postgresql`, `upgrade` | `postgresql` |
| Aurora PostgreSQL | `postgresql` | `postgresql` |
| MySQL, MariaDB, Aurora MySQL | `audit`, `error`, `general`, `slowquery` | `audit`, `error`, `slowquery` |
| Oracle | `alert`, `audit`, `listener`, `trace` | `alert`, `listener` |
| SQL Server (`sqlserver-ex`) | `error` | `error` |
| SQL Server (`ee`, `se`, `web`) | `agent`, `error` | `agent`, `error` |

PostgreSQL and Aurora PostgreSQL support `engineSpecificOptions`:
- `log_min_duration_statement` (default `10000` ms): logs queries slower than this threshold. Set `1000` (1 second) in production to catch slow queries without flooding logs.
- `log_statement` (default `ddl`): controls which statements are logged. `none` turns statement logging off, `ddl` logs schema changes such as `CREATE`, `ALTER`, and `DROP`, `mod` adds data changes such as `INSERT`, `UPDATE`, and `DELETE`, and `all` includes reads. Use `mod` or `all` only when the audit trail justifies the extra log volume.
- `log_connections`, `log_disconnections`, and `log_lock_waits`: track connections and lock contention. When you specify RDS PostgreSQL `version: '18'` or a full `18.x` version, Stacktape enables `log_connections` unless you set it to `false`.

MySQL, MariaDB, and Aurora MySQL support `long_query_time` (default `10` seconds, `-1` to disable slow-query logging) and `server_audit_events` (default `['QUERY_DDL']`). Supported audit events are `CONNECT`, `QUERY`, `QUERY_DDL`, `QUERY_DML`, `QUERY_DML_NO_SELECT`, and `QUERY_DCL`. `QUERY` and `QUERY_DML` log every data operation and generate heavy log volume, so reserve them for short-term audits.

View logs with [`stacktape logs`](/cli/logs) or in the Stacktape Console.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('database', 'password')"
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
    resources: { mainDatabase }
  };
});
```


Set `logging.disabled: true` to turn off CloudWatch logging completely (useful on cost-sensitive dev stages). You can also send logs to external destinations with [log forwarding](/observability/log-forwarding).

## Alarms

Built-in database alarms monitor CPU utilization, free memory, free storage, connection count, and read/write I/O latency. Alarms can notify via Slack, MS Teams, email, Discord, or webhook. See [alarms](/observability/alarms) and [alert channels](/observability/alert-channels) for notification setup.

Available database alarm triggers:

| Trigger type | Threshold unit | What it monitors |
|-------------|---------------|-----------------|
| `database-cpu-utilization` | Percent | CPU usage |
| `database-free-memory` | MB | Available RAM |
| `database-free-storage` | MB | Available disk space |
| `database-connection-count` | Count | Active connections |
| `database-read-latency` | Seconds | Read I/O latency |
| `database-write-latency` | Seconds | Write I/O latency |

At minimum, set up a `database-free-storage` alarm on every production database. Running out of storage causes the database to become read-only and can be difficult to recover from quickly.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: "$Secret('database', 'password')"
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    alarms: [
      {
        trigger: {
          type: 'database-cpu-utilization',
          properties: { thresholdPercent: 80 }
        }
      },
      {
        trigger: {
          type: 'database-free-storage',
          properties: { thresholdMB: 1000 }
        }
      }
    ]
  });

  return {
    resources: { mainDatabase }
  };
});
```


Each alarm trigger supports optional `evaluation` settings to control the evaluation window and avoid alerting on brief spikes. Define alarms in the database config and deploy to apply changes. [Export legacy Console rules](/observability/alarms#migrating-legacy-console-alarm-rules) into config; `disabledGlobalAlarms` excludes named legacy rules during migration.

## Backups and maintenance

AWS takes daily automated backups. `automatedBackupRetentionDays` sets how many days to keep them (default `1`, range `0`–`35`). Set `0` to disable automated backups on standard RDS; Aurora requires `1` or higher. In production, raise this to at least `7` so you can still recover if data corruption is noticed days later.

`preferredMaintenanceWindow` sets when AWS applies patches and minor upgrades (for example, `Sun:02:00-Sun:04:00` in UTC). Pick a quiet period because the database may be briefly unavailable. Multi-AZ and Aurora can shorten the interruption. By default, Stacktape targets Sunday 02:00–04:00 using a fixed offset for the region, falling back to UTC. The daily 30-minute backup window starts an hour before the maintenance start time.

Set `deletionProtection` to prevent accidental deletion of the database. `true` protects it on every stage. `production` protects it on production stages only, so previews, dev and test stages stay deletable; this is what `stacktape init` writes. A stage counts as not production when `stackConfig.stageType` is `non-production`, when a non-production type was chosen in the Stacktape Console, or when its name says so (`dev`, `staging`, `test`, `preview`, `pr-12`). A stage whose name says neither, such as `main`, is protected. A name alone never removes protection from a database that is already protected: that takes `stackConfig.stageType` or the type chosen in the Console.

While a database is protected, `stacktape delete` stops before deleting anything. It names the database and prints the AWS command that turns the protection off, for example `aws rds modify-db-instance --db-instance-identifier <id> --no-deletion-protection --apply-immediately --region <region>`. Run it and delete again, or deploy with `deletionProtection: false` first. A deploy cannot remove or replace a protected database.

## Dev mode

The `dev` property controls how this database behaves during [`stacktape dev`](/local-development/dev-mode-overview). By default, databases run locally in Docker during dev mode. Set `dev.remote` to `true` to connect to the real deployed resource instead (must be deployed first). Using `remote: true` is useful when local emulation doesn't match production behavior closely enough, or when you need to work with real data. See [local databases](/local-development/local-databases) for details on how local database emulation works.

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

Use Aurora Serverless v2 for most new projects: it auto-scales compute for traffic spikes and can pause when idle with the default `minCapacity: 0`. Use standard RDS when you need MariaDB, Oracle, or SQL Server (not supported by Aurora), or when steady traffic makes a fixed instance price (~$12/month for `db.t4g.micro`) easier to forecast.

### How do I run database migrations with Stacktape?

Define a `local-script` in `scripts` with `connectTo` pointing to the database, then call it from `hooks.afterDeploy` using `scriptName`. Stacktape injects the database connection variables into the script automatically. For VPC-only databases, use `local-script-with-bastion-tunneling` through a [bastion host](/resources/security/bastion-host) (or run migrations from a workload's [`releaseCommand`](/deployment-and-lifecycle/release-commands)). See [hooks and scripts](/configuration/hooks-and-scripts) for the full setup.

### How much does a Stacktape relational database cost?

Standard RDS starts around $12/month (`db.t4g.micro`) and scales by instance class, such as `db.t4g.medium` (~$50/month) or `db.r6g.large` (~$180/month). AWS bills allocated storage separately, and `multiAz: true` roughly doubles the instance price. Provisioned Aurora bills for each writer and reader. Aurora Serverless v2 bills per ACU-hour between `minCapacity` and `maxCapacity`. At `0` ACUs, compute charges stop and storage charges continue.

### Can I connect to my Stacktape database from my local machine?

Yes. All engines default to `internet` accessibility, so you can connect from anywhere with credentials. For VPC-restricted databases (`vpc` or `scoping-workloads-in-vpc`), either tunnel through a [bastion host](/resources/security/bastion-host) with [`stacktape bastion tunnel`](/cli/bastion-tunnel), or add your IP to `accessibility.whitelistedIps` if the database still has a public IP.

### How do I back up and restore my database?

AWS takes daily automated backups and keeps them for `automatedBackupRetentionDays` (default `1`, minimum `1` for Aurora, maximum `35`). Use at least `7` in production. To restore a snapshot, create a new database from it in the AWS console. If `deletionProtection` is enabled (`true` on any stage or `production` on a production stage), `stacktape delete` stops until you run the AWS CLI command it prints or deploy with `deletionProtection: false` first.

### How do I choose the right RDS instance size?

Start with `db.t4g.micro` (2 vCPU, 1 GB RAM, ~$12/month) for dev and testing, and `db.t4g.medium` (2 vCPU, 4 GB RAM, ~$50/month) for small production workloads. These burstable instances can incur CPU credit charges under sustained load. For consistent production load, use the memory-optimized `r` family starting at `db.r6g.large` (2 vCPU, 16 GB RAM, ~$180/month). Watch CPU and memory with [alarms](#alarms) and [resize the instance](#changing-the-instance-size) when utilization stays high.
