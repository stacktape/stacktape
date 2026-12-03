# Relational Database

A Stacktape relational database provisions a fully managed SQL database on AWS. Stacktape provisions the database, configures credentials, network access, backup retention, and maintenance windows. AWS RDS or Aurora runs the database operations — patching, automated backups, and recovery. You pick an engine (PostgreSQL, MySQL, MariaDB, or others) and deploy.

**Pricing context:** RDS instances start at ~$12/month (`db.t4g.micro`). Aurora instances start at ~$35/month (`db.t3.small`). Aurora Serverless v2 bills per ACU-hour with no minimum instance commitment.

## When to use

Use a Stacktape relational database when your application needs a traditional SQL database with ACID transactions, relational data modeling, or compatibility with PostgreSQL, MySQL, or MariaDB client libraries. This covers most web applications, APIs, and backend services that store structured data.

**Aurora Serverless v2** is the recommended engine for most new projects. It auto-scales compute, handles traffic spikes without manual intervention, and costs less than fixed instances during low-usage periods. If your workload is steady and predictable, standard RDS with a fixed instance size gives simpler cost forecasting.

## When NOT to use

A relational database adds operational weight — schema migrations, connection pooling, and capacity planning. Consider alternatives when the data model doesn't need relational semantics:

- **Key-value or document access patterns** — use a [DynamoDB table](/resources/databases/dynamodb) for single-digit-millisecond reads at any scale with zero capacity planning.
- **Caching or ephemeral data** — use [Redis](/resources/databases/redis) for session storage, rate limiting, or caching layers.
- **Full-text search** — use [OpenSearch](/resources/databases/opensearch) for search-heavy workloads with facets and relevance scoring.
- **MongoDB compatibility** — use [MongoDB Atlas](/resources/databases/mongodb-atlas) if your team already uses MongoDB or needs a document database.

If your data model is genuinely relational but you need to minimize fixed cost, Aurora Serverless v2 with the default `minCapacity: 0` pauses when nothing is connected, and then bills for storage only.

## Basic example

The simplest relational database configuration uses standard RDS with a fixed instance size. Store the password in a [Stacktape secret](/configuration/secrets) using the `$Secret()` directive to keep it out of your config file.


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


This creates a PostgreSQL 16 database on a `db.t4g.micro` instance (~$12/month, 2 vCPU, 1 GB RAM). The default `masterUserName` is `db_master_user`. The default accessibility mode is `internet`, which lets anyone with credentials connect — fine for development.


> **Tip:** For most new projects, **Aurora Serverless v2** is the recommended engine — it auto-scales compute and costs less than a fixed instance during quiet periods. See [Engine types](#engine-types) below.


## Engine types

Stacktape supports three database engine families, each backed by a different AWS service tier. Pick the one that matches your workload's performance, cost, and operational requirements.


## Feature Comparison

| Feature | RDS | Aurora | Aurora Serverless v2 |
| --- | --- | --- | --- |
| Scaling | Fixed instance | Fixed instances | Auto (0–128 ACUs, pauses at 0) |
| High availability | Multi-AZ (doubles cost) | Built-in (3-AZ replication) | Built-in (3-AZ replication) |
| Read replicas | yes | yes | yes |
| Starting cost | ~$12/month | ~$35/month | Pay per ACU-hour |
| PostgreSQL | yes | yes | yes |
| MySQL | yes | yes | yes |
| MariaDB, Oracle, SQL Server | yes | no | no |
| Best for | Predictable workloads, non-Aurora engines | High-performance production | Most new projects |


### Standard RDS

Standard RDS runs a single database instance with a fixed size. You pick an instance class (CPU/memory) and pay hourly. AWS handles patching, automated backups, and recovery. Available engine types: `postgres`, `mysql`, `mariadb`, `oracle-ee`, `oracle-se2`, `sqlserver-ee`, `sqlserver-ex`, `sqlserver-se`, and `sqlserver-web`. The corresponding TypeScript classes are `RdsEnginePostgres`, `RdsEngineMysql`, `RdsEngineMariadb`, `RdsEngineOracleEE`, `RdsEngineOracleSE2`, `RdsEngineSqlServerEE`, `RdsEngineSqlServerEX`, `RdsEngineSqlServerSE`, and `RdsEngineSqlServerWeb`.

Use RDS when you need MariaDB, Oracle, or SQL Server (which Aurora doesn't support), or when you want predictable hourly pricing on a fixed instance. RDS is also simpler to reason about — one instance, one price, no ACU math.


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

The `t` family is burstable — good for development and variable workloads where CPU usage spikes occasionally but averages low. Burstable instances accumulate CPU credits during idle time and spend them during spikes; if your workload sustains high CPU for extended periods, the instance throttles. The `r` family is memory-optimized — better for steady production workloads where you need consistent performance. For production databases handling real traffic, start with `db.t4g.medium` and monitor CPU metrics; move to `r` family if you see sustained utilization above 60%.

### Aurora

Aurora is a high-performance clustered database compatible with PostgreSQL or MySQL. Underneath, AWS Aurora replicates data across three availability zones automatically. If the primary instance fails, a read replica is promoted, usually within 30 seconds. Available engine types: `aurora-postgresql` and `aurora-mysql`, with corresponding classes `AuroraEnginePostgresql` and `AuroraEngineMysql`.

Use Aurora when you need high availability with fast failover, read replicas for distributing query load, or when your workload is large enough that Aurora's performance advantage over standard RDS justifies the higher per-instance cost. Aurora is not worth the premium for small development databases — use RDS or Aurora Serverless v2 instead.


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


The `instances` array defines the cluster topology. The first entry is the primary (writer) instance; subsequent entries are read replicas. Reads are load-balanced across all instances. Aurora instances start at ~$35/month for `db.t3.small`. A two-instance cluster (writer + reader) provides automatic failover — if the primary fails, the reader is promoted in seconds. Adding more readers distributes read traffic but does not improve write performance.

### Aurora Serverless v2

Aurora Serverless v2 scales compute automatically between `minCapacity` and `maxCapacity`, from 0 to 128 ACUs in 0.5-ACU increments (~1 ACU ≈ 2 GB RAM). You pay only for the capacity consumed. Available engine types: `aurora-postgresql-serverless-v2` and `aurora-mysql-serverless-v2`, with corresponding classes `AuroraServerlessV2EnginePostgresql` and `AuroraServerlessV2EngineMysql`.

This is the **recommended engine for most new projects**. It handles traffic spikes without manual intervention and costs less than fixed instances during quiet periods. The tradeoff is less predictable monthly costs — billing depends on actual usage, which varies. For development and staging stages, keep the default `minCapacity` of `0`, so the database pauses when nothing uses it. For production, set `minCapacity` to `0.5` or more so the first query never waits for a resume, and size `maxCapacity` to handle your expected peak traffic with headroom.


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


The `minCapacity` (default `0`) controls how far down the database scales during idle periods. With `0`, the database pauses about 5 minutes after the last connection closed and bills only for storage while paused; the first connection after a pause waits about 15 seconds for it to resume. With `0.5` or more it never pauses. Pausing needs Aurora PostgreSQL 13.15, 14.12, 15.7, 16.3 or newer, or Aurora MySQL 3.08 or newer; an older version needs `minCapacity: 0.5`. A database does not pause while something stays connected to it, for example an RDS Proxy or a client that keeps its connection pool open, or while it replicates to another database. The `maxCapacity` (default `10`) caps both compute scaling and cost. A `maxCapacity` of `16` provides up to ~32 GB RAM — enough for most production workloads. You can add read replicas with `serverlessReadersCount` (default `0`, meaning writer only); each reader scales independently between the same min/max bounds.


> **Info:** Aurora Serverless v2 engines only support `vpc` or `scoping-workloads-in-vpc` accessibility modes. The global default is `internet`, which is not valid for Aurora Serverless v2 — you must set one of the VPC modes explicitly. Standard RDS and provisioned Aurora support all four modes including `internet`.


### Aurora Serverless v1 is retired

AWS retired Aurora Serverless v1 on 31 March 2025, and Stacktape v4 no longer deploys it. The `aurora-postgresql-serverless` and `aurora-mysql-serverless` engine types fail validation with a migration error. Use the Serverless v2 engines above. Serverless v2 pauses when idle only with `minCapacity: 0`, which is the default; with a higher minimum it scales down to that. To move a deployed v1 database, follow [Upgrading from v3](/getting-started/upgrading-from-v3/#aurora-serverless-v1).

## Database name and port

The `dbName` property sets the name of the database created when the instance first launches. For Aurora and Aurora Serverless engines, the default is `defdb`. For standard RDS, no default database is created unless you specify `dbName` explicitly. For Oracle engines, `dbName` sets the SID. The `dbName` property is not applicable to SQL Server engines.

The `port` property overrides the default listening port. Most users should leave `port` unchanged unless integrating with tooling that requires a non-default port. Default ports by engine:

| Engine | Default port |
|--------|-------------|
| PostgreSQL, Aurora PostgreSQL | 5432 |
| MySQL, MariaDB, Aurora MySQL | 3306 |
| Oracle | 1521 |
| SQL Server | 1433 |

Aurora Serverless v2 engines do not expose a configurable `port` property — they use the default port for the underlying engine.

## Supported versions

The `version` property on each engine specifies the database compatibility version. Supported versions are engine-specific and updated by AWS over time. Here are some current examples:

| Engine | Example versions |
|--------|-----------------|
| PostgreSQL (RDS) | `18.1`, `17.7`, `16.11` |
| MySQL (RDS) | `8.4.8`, `8.0.45` |
| MariaDB (RDS) | `11.8.5`, `11.4.9`, `10.11.15` |
| Aurora PostgreSQL | `17.7`, `16.11`, `15.15` |
| Aurora MySQL | `8.0.mysql_aurora.3.11.1` |
| Aurora PostgreSQL Serverless v2 | `16.11`, `15.15`, `14.20` |
| Aurora MySQL Serverless v2 | `8.0.mysql_aurora.3.11.1` |

By default, minor version upgrades are applied automatically (e.g., PostgreSQL 16.10 to 16.11). Set `disableAutoMinorVersionUpgrade: true` on the engine to control upgrade timing manually.

## Accessibility

Stacktape relational databases support four network access modes that control who can connect. The default is `internet`, which is the simplest for development but should be tightened for production.

| Mode | Who can connect | Best for |
|------|----------------|----------|
| `internet` (default) | Anyone with credentials | Development, quick prototyping |
| `vpc` | Resources in the same VPC + whitelisted IPs | Shared dev environments |
| `scoping-workloads-in-vpc` | Only resources with this DB in their `connectTo` | Production |
| `whitelisted-ips-only` | Only listed IP addresses/CIDRs | External-only access |

For production, use `scoping-workloads-in-vpc`. This restricts network access to only the compute resources that explicitly declare a dependency on the database via [`connectTo`](/configuration/connecting-resources). The database is still protected by username/password in all modes — accessibility controls the network layer on top of credentials. If you skip this for production, any client on the internet that guesses the credentials can connect.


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


In `vpc` and `scoping-workloads-in-vpc` modes, `whitelistedIps` adds external IP addresses on top of VPC access — useful for allowing connections from your office or CI environment. In `whitelisted-ips-only` mode, only listed IPs can connect. The `whitelistedIps` option has no effect in `internet` mode.


> **Info:** Aurora Serverless engines only support `vpc` or `scoping-workloads-in-vpc` modes. Standard RDS and provisioned Aurora support all four modes.


The `forceDisablePublicIp` option removes the database's public IP entirely (VPC-only access). For Aurora, this can only be set at creation time and cannot be changed later.

## Credentials

Every relational database requires a `masterUserPassword`. The `masterUserName` defaults to `db_master_user`. Store the password in a [Stacktape secret](/configuration/secrets) using `$Secret()` to keep it out of your config file and version control.


> **Warning:** Changing `masterUserName` after the database is created **replaces the database and deletes all data**. Choose a username before your first deploy and do not change it afterward.


Avoid special characters in both username and password: `[]{}(),;?*=!@`. These characters can cause issues with connection string parsing in many database drivers and ORMs.

## High availability and read replicas

How you achieve high availability depends on your engine type. Each approach has different cost and operational tradeoffs.

**Standard RDS** supports `multiAz` on the primary instance. This creates a standby replica in a second availability zone. If the primary fails, traffic fails over to the standby automatically. Multi-AZ also reduces downtime during maintenance windows. It doubles the instance cost but is worth it for any production database where downtime costs more than the mirror instance price.

**Aurora** replicates data across three availability zones by default. Add read replicas by including more entries in the `instances` array. If the primary fails, a replica is promoted automatically. Unlike RDS multi-AZ, Aurora replicas serve read traffic — you pay for additional instances but get both failover and read scaling.

**Aurora Serverless v2** also replicates across three AZs. Add read replicas with `serverlessReadersCount`. Each reader scales independently, which means idle readers cost very little. This makes Aurora Serverless v2 replicas significantly cheaper than provisioned Aurora replicas at low utilization.

For **standard RDS**, you can also add `readReplicas` to offload read traffic. Each replica gets its own endpoint, and data is replicated asynchronously from the primary. Read replicas are separate instances that add cost proportional to their size.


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

## Automatic resizing

With `autoResize`, Stacktape keeps the database on the right size within the sizes you allow, without you watching it. It moves the database one size at a time, with the short pause described above, at the quietest hour it has seen.

```yaml
resources:
  mainDatabase:
    type: relational-database
    properties:
      credentials:
        masterUserPassword: $Secret('mainDatabase', 'password')
      engine:
        type: postgres
        properties:
          version: '17'
          primaryInstance:
            instanceSize: db.t4g.medium
      autoResize:
        smallest: db.t4g.small
        largest: db.t4g.xlarge
        approval: production
```

`autoResize` works with RDS for PostgreSQL, MySQL and MariaDB. `smallest` and `largest` are sizes of one family (`db.t4g`, `db.m7g`, `db.r7g`, …), and `instanceSize` must be between them. A primary and its read replicas move together and must start on the same size. Aurora, Oracle and SQL Server are not supported: resize those by changing `instanceSize`. A busy Aurora database fills most of its memory with its cache, so its free memory does not show whether another size fits: when we measured it, an Aurora PostgreSQL `db.t4g.medium` that read more data than its memory kept 6–10 % of its memory free, against 60 % idle.

### When it moves

Once a day Stacktape reads the last 14 days of CloudWatch metrics of every instance: the highest CPU of each hour, the lowest free memory and the most connections. Only the time since the last move counts, and it needs at least 7 days of it.

- **One size down** when the next smaller size would have kept CPU under 60 %, a quarter of its memory free and connections under half of the engine's default limit for that size, at the highest points it saw.
- **One size up** when CPU reached 80 % or more in 3 hours of the last 3 days, free memory fell under a tenth, or connections reached 80 % of the default limit.
- **Hours without metrics never count as quiet.** A database that was stopped or paused for more than a tenth of the time gets no proposal. A database that [sleeps](/managing-costs/sleeping-stages) with its stage on weekday awake hours is asleep most of the week, so it is never resized; the deploy says so. Set its size with `instanceSize` instead, or list it in `sleep.keepAwake`.
- At most one planned move every 3 days. Never below `smallest` or above `largest`, never to another family, and only to a size AWS offers for the engine version in the region.

A move is proposed for the quietest hour of the week in the metrics (a move up: the quietest hour of the next day). When a person has to approve it, that hour is at least 12 hours away. The move may start until 2 hours after that hour; when it cannot start in time, nothing happens and Stacktape proposes it again on a later day if it still fits.

Right before it starts, the move is checked again: the database still runs on the size it was proposed for, the bounds and the approval rule still allow it, and for a move down the metrics of the last day still fit the smaller size. Then the database moves like a resize with a short pause: writes paused for 13 to 16 seconds when we measured it, and open connections are closed at the switch.

### Moving back

After a move down Stacktape watches the database for 24 hours. If CPU stays at 80 % or more for 15 minutes, free memory stays under a tenth for 15 minutes, or connections reach 80 % of the default limit, it moves the database back to the size it had, at once. A move back does not wait for the quiet hour or the 3 days, and it is covered by the approval of the move down.

### Approval

`approval` decides when a person must agree before a move:

- `production` (the default): on a stage that is not known to be non-production, every move needs approval. A stage is known to be non-production when `stackConfig.stageType` or the Console says so, or its name says so (`dev`, `staging`, `preview`, …). A name that says nothing, such as `main`, counts as production. When a stage became production and the deploy that said so failed and rolled back, it still counts as production.
- `always`: every move needs approval, on every stage.
- `never`: no approval, also on production.

Approve or refuse in the Stacktape Console, or with the CLI:

```bash
stacktape database proposals --stage production --region eu-west-1
stacktape database approve <proposal-id> --stage production --region eu-west-1
stacktape database reject <proposal-id> --stage production --region eu-west-1
```

An approval is for that one move: this database, these two sizes, until the proposal's time ends. A move down's approval also covers moving it back in the following 24 hours, and the question says so. A move nobody approves before its time does not happen. When a deploy changes the stage to production, moves that did not need approval before need it from that deploy on.

### What it costs

- The move itself: `stacktape database proposals` and the Console show what the new size costs a month more or less, at list prices.
- While a move runs, AWS bills the copy of the database. After the switch, the previous instance is kept for the 24 hours of the watch, at its old size, and then deleted, with the CloudWatch log groups RDS created for it and for the copy. Its automated backups stay until their retention ends and bill their storage until then.
- The checks and the move run as Lambda functions in your AWS account, and read a few CloudWatch metrics a day: cents a month.

### Who decides the size

While `autoResize` is on, the size the database runs on wins. `instanceSize` is only the size the database is created with: a deploy keeps the running size, also when you change `instanceSize`, and so does a rollback to an earlier release. A deploy never changes the size in the stack's CloudFormation template, so a deploy that fails and rolls back cannot resize the database either.

To stop automatic resizing, remove `autoResize`. When the database runs on another size than its `instanceSize` at that moment, the deploy does not resize it back by itself. In a terminal it asks; a deploy that cannot ask stops before it changes anything. To keep the running size, set `instanceSize` to it. To go back to `instanceSize`, answer yes or deploy with `--resize-to-configured-size`. If the stack's template already names that `instanceSize`, CloudFormation would not resize the database: the deploy then stops and asks you to set `instanceSize` to the running size first, and change it in a second deploy. Proposed moves that have not started are dropped.

### If something stops a move

- **A deploy while a move runs.** The deploy finishes the move when you pass `--database-resize short-pause` (in a terminal it asks). Otherwise it stops before CloudFormation changes anything, and Stacktape continues the move within minutes. A rollback or a stack delete waits until the move is finished.
- **A move that cannot finish.** AWS refusing a step, or a step that keeps failing, ends the move with an alert in the Console. Every step reads from AWS what is already done, so `stacktape database resize --finish` finishes it with your credentials. The database serves throughout.
- **A sleeping stage, or a resize you started.** While the database is stopped, or a resize someone started with `stacktape database resize` or a deploy is not finished, a due move waits. It keeps its approval and starts once it can, until its time ends. It never changes the size a resize you started moves to.
- **A deploy that removes `autoResize` and fails.** Until a deploy that removes `autoResize` succeeds, the watch after a move and the approvals stay as they were.
- **A record the CLI cannot update.** Before a deploy, rollback or `dev` update, the CLI clears a move that is over from autoResize's record. When that fails, it warns and goes on; the next command clears it. Until then the stage check may report the move as stuck.

### Limits

- Storage throughput and IOPS are not checked: a smaller size can have less storage bandwidth than the database uses at its busiest.
- Everything in [When the plain resize is used instead](#when-the-plain-resize-is-used-instead) also stops an automatic move: Stacktape does not propose a move the short pause cannot make.
- Every deploy, rollback and delete of a stage with `autoResize` needs the Stacktape version that added it, or a newer one. After a deploy that was killed, no move starts until the next deploy, rollback or delete; the Console says so.

## Connecting from workloads

Use [`connectTo`](/configuration/connecting-resources) to give your compute resources access to a database. Stacktape opens network access (security group rules) and injects environment variables with connection details.

For workload `connectTo`, Stacktape injects `STP_MAIN_DATABASE_CONNECTION_STRING`, `STP_MAIN_DATABASE_HOST`, and `STP_MAIN_DATABASE_PORT`; Aurora also injects `STP_MAIN_DATABASE_READER_CONNECTION_STRING` and `STP_MAIN_DATABASE_READER_HOST`. For scripts in the `scripts` section, script `connectTo` also injects JDBC variants: `STP_MAIN_DATABASE_JDBC_CONNECTION_STRING` and, for Aurora, `STP_MAIN_DATABASE_READER_JDBC_CONNECTION_STRING`. The [`$ResourceParam()`](/configuration/directives) directive exposes all [referenceable parameters](#referenceable-parameters) including `jdbcConnectionString`, `dbName`, and replica-specific endpoints.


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

The auto-generated connection string includes the database credentials and connection details. Most ORMs (Prisma, Drizzle, TypeORM) accept it directly. For cases that need individual parts (host, port, database name), use the [`$ResourceParam()`](/configuration/directives) directive or the dedicated environment variables listed above. All available parameters are listed in the [Referenceable parameters](#referenceable-parameters) section.

## Storage

Storage configuration applies to standard RDS engines only — Aurora manages storage automatically and scales transparently up to 128 TB.

RDS storage defaults to 20 GB initial size (`storage.initialSize`) with auto-scaling up to 200 GB (`storage.maxSize`). When free space is low, AWS automatically expands the volume. You only pay for allocated storage, not the maximum. AWS RDS storage costs a few cents per GB/month (varies by region and storage type).

For write-heavy workloads or larger datasets, increase `initialSize` to avoid frequent auto-scaling events, which can briefly reduce I/O performance. Set `maxSize` to cap storage costs and prevent runaway growth from application bugs or data retention issues.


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

Database logs are sent to CloudWatch and retained for 90 days by default. Available log types depend on the engine:

| Engine | Available log types |
|--------|-------------------|
| PostgreSQL | `postgresql` |
| MySQL / MariaDB | `audit`, `error`, `general`, `slowquery` |
| Oracle | `alert`, `audit`, `listener`, `trace` |
| SQL Server | `agent`, `error` |

PostgreSQL supports fine-grained logging via `engineSpecificOptions`. The `log_min_duration_statement` option (default 10000 ms) logs queries slower than the threshold — set to `1000` (1 second) for production to surface the slowest queries without flooding logs. The `log_statement` option (default `ddl`) controls which SQL statements are logged. For PostgreSQL, `log_statement` can be `none`, `ddl` (CREATE/ALTER/DROP), `mod` (ddl + INSERT/UPDATE/DELETE), or `all`; use `mod` or `all` only when the audit value is worth the extra log volume. Additional options include `log_connections`, `log_disconnections`, and `log_lock_waits` for connection tracking and lock contention debugging.

MySQL supports `server_audit_events` (default `['QUERY_DDL']`) to control what the audit log records. Supported values are `CONNECT`, `QUERY`, `QUERY_DDL`, `QUERY_DML`, `QUERY_DML_NO_SELECT`, and `QUERY_DCL`. Enabling `QUERY` or `QUERY_DML` logs every data operation and can generate significant log volume — use them for short-term audits rather than permanent monitoring. The `long_query_time` option (default 10 seconds) controls slow query detection.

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


Set `logging.disabled` to `true` to disable CloudWatch logging entirely — useful for cost-sensitive dev stages where you don't need persistent logs. You can also forward logs to external services using [log forwarding](/observability/log-forwarding).

## Alarms

Stacktape supports built-in alarm triggers for relational databases. You can monitor CPU utilization, free memory, free storage, connection count, and read/write I/O latency. Alarms can notify via Slack, MS Teams, email, Discord, or webhook. See [alarms](/observability/alarms) for details on setting up [alert channels](/observability/alert-channels).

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

AWS automatically takes daily backups of your database. The `automatedBackupRetentionDays` property controls how many days to keep backups (default `1`, range 0–35). Set to `0` to disable automated backups for RDS engines. For Aurora engines, keep the retention value at `1` or higher. For production databases, increase this to at least `7` — a 1-day retention means you can only recover to yesterday, which is rarely enough when a data corruption issue is discovered days later.

The `preferredMaintenanceWindow` property sets when AWS applies patches and minor version upgrades (format: `Sun:02:00-Sun:04:00` in UTC). The database may be briefly unavailable during this window. Multi-AZ and Aurora reduce downtime during maintenance. Pick a window during your lowest-traffic period.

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
| `autoResize` | no | `DatabaseAutoResize` | - |
| `automatedBackupRetentionDays` | no | `number` | `1` |
| `deletionProtection` | no | `boolean \| string: false \| "production" \| true` | `false` |
| `dev` | no | `DevModeConfig` | - |
| `disabledGlobalAlarms` | no | `Array<string>` | - |
| `logging` | no | `RelationalDatabaseLogging` | - |
| `preferredMaintenanceWindow` | no | `string` | - |


## FAQ

### When should I use Aurora Serverless v2 vs standard RDS?

Aurora Serverless v2 is the best default for most new projects. It auto-scales compute so you don't need to predict traffic, and it costs less than a fixed instance during low-usage periods. Use standard RDS when you need MariaDB, Oracle, or SQL Server (which Aurora doesn't support), or when your workload is steady enough that a fixed instance gives simpler cost forecasting. Standard RDS also starts cheaper at ~$12/month for `db.t4g.micro` vs Aurora Serverless v2's per-ACU-hour pricing.

### How do I run database migrations with Stacktape?

Define a script of type `local-script` in the `scripts` section of your config with `connectTo` set to include the database resource name, then reference the script from `hooks.afterDeploy` using `scriptName`. Stacktape injects the connection string environment variable into your script automatically. For databases behind a VPC, use a script of type `local-script-with-bastion-tunneling` to tunnel through a [bastion host](/resources/security/bastion-host). See [hooks and scripts](/configuration/hooks-and-scripts) for the full setup.

### How much does a Stacktape relational database cost?

Standard RDS starts at ~$12/month for `db.t4g.micro` and scales up with instance size — `db.t4g.medium` (~$50/month) or `db.r6g.large` (~$180/month). Storage is billed separately (a few cents per GB/month for the allocated, not maximum, size) and `multiAz` roughly doubles the instance cost. Aurora instances start at ~$35/month. Aurora Serverless v2 bills per ACU-hour between your `minCapacity` and `maxCapacity` with no fixed instance commitment, so it costs less during quiet periods but has less predictable monthly totals.

### Can I connect to my Stacktape database from my local machine?

Yes. By default, databases use `internet` accessibility mode (except Aurora Serverless, which requires VPC modes), so you can connect from anywhere with the credentials. For VPC-restricted databases, use a [bastion host](/resources/security/bastion-host) and the [`stacktape bastion tunnel`](/cli/bastion-tunnel) command to create a secure tunnel. You can also whitelist your IP address using `accessibility.whitelistedIps` in `vpc` or `scoping-workloads-in-vpc` modes.

### How do I back up and restore my database?

AWS automatically takes daily backups and retains them based on `automatedBackupRetentionDays` (default 1 day, range 0–35); for production, raise this to at least 7 so you can recover from corruption discovered days later. Restoring from a snapshot creates a new database instance and is done through the AWS console, not through Stacktape config. Note that `deletionProtection: true` blocks deletion entirely — you must redeploy with it set to `false` before Stacktape can delete the database.

### How do I choose the right RDS instance size?

Start with `db.t4g.micro` (2 vCPU, 1 GB RAM, ~$12/month) for development and testing. For small production workloads, `db.t4g.medium` (2 vCPU, 4 GB RAM, ~$50/month) handles most low-traffic applications. The `t` family is burstable — cost-effective for variable workloads but throttled under sustained high CPU. For production with consistent traffic, use the `r` family (memory-optimized), starting with `db.r6g.large` (2 vCPU, 16 GB RAM, ~$180/month). Monitor CPU and memory metrics through [alarms](#alarms) and [change the size](#changing-the-instance-size) when you see sustained high utilization.
