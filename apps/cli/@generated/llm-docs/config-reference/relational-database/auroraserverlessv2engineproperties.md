# AuroraServerlessV2EngineProperties API Reference

Resource type: `relational-database`

## TypeScript definition

```typescript
type AuroraServerlessV2EngineProperties = {
  /** Engine version: a release line such as `17` (PostgreSQL) or `8.4` (MySQL), or a full version such as `17.9`. */
  version: string;
  /** Name of the initial database. */
  dbName?: string;
  /** Skip automatic minor version upgrades (e.g., 16.4 → 16.5). */
  disableAutoMinorVersionUpgrade?: boolean;
  /** Maximum ACUs (0.5-128 in 0.5 increments). Caps your scaling and cost. */
  maxCapacity?: number;
  /** Minimum ACUs (0-128 in 0.5 increments). 0 pauses the database when it is idle. ~1 ACU ≈ 2 GB RAM. */
  minCapacity?: number;
  /** Number of reader instances in the Aurora Serverless v2 cluster. */
  serverlessReadersCount?: number;
};
```

## Property: `version`

- Required: yes
- Type: `string`

Engine version: a release line such as `17` (PostgreSQL) or `8.4` (MySQL), or a full version such as `17.9`.

Name the release line unless you need one exact minor version. AWS then runs a current minor version of that line
and applies new ones in the maintenance window. A full version pins the minor version, and AWS retires old minor
versions, after which a new database can no longer be created with it. PostgreSQL, MySQL, MariaDB and Aurora accept
a release line; Oracle and SQL Server need a full version.

A database that is already deployed keeps the version it has when you switch its config to the release line.

## Property: `dbName`

- Required: no
- Type: `string`
- Default: `defdb`

Name of the initial database.

## Property: `disableAutoMinorVersionUpgrade`

- Required: no
- Type: `boolean`
- Default: `false`

Skip automatic minor version upgrades (e.g., 16.4 → 16.5).

## Property: `maxCapacity`

- Required: no
- Type: `number`
- Default: `10`

Maximum ACUs (0.5-128 in 0.5 increments). Caps your scaling and cost.

## Property: `minCapacity`

- Required: no
- Type: `number`
- Default: `0`

Minimum ACUs (0-128 in 0.5 increments). 0 pauses the database when it is idle. ~1 ACU ≈ 2 GB RAM.

With the default 0, the database pauses after about 5 idle minutes and costs nothing for compute while paused; the
first connection after a pause waits about 15 seconds for it to resume. Set 0.5 or more to keep it running. The
database scales up instantly under load.

## Property: `serverlessReadersCount`

- Required: no
- Type: `number`
- Default: `0`

Number of reader instances in the Aurora Serverless v2 cluster.

Aurora Serverless v2 always has one writer instance. This value adds additional readers
(`0` means writer only, `2` means writer + 2 readers).
