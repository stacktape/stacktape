# RelationalDatabaseProps API Reference

Resource type: `relational-database`

## TypeScript definition

```typescript
import type { AuroraEngine, AuroraServerlessV2Engine, DatabaseAccessibility, DevModeConfig, RdsEngine, RelationalDatabaseAlarm, RelationalDatabaseCredentials, RelationalDatabaseLogging } from 'stacktape';

type RelationalDatabaseProps = {
  /** Master user credentials (username and password). */
  credentials: RelationalDatabaseCredentials;
  /** Database engine: what type of database and how it runs. */
  engine: RelationalDatabaseEngine;
  /** Who can connect to this database (network-level access control). */
  accessibility?: DatabaseAccessibility;
  /** Alarms for this database (merged with global alarms from the Stacktape Console). */
  alarms?: Array<RelationalDatabaseAlarm>;
  /** Days to keep automated daily backups (0-35). Set to 0 to disable (RDS only). */
  automatedBackupRetentionDays?: number;
  /** Prevent accidental deletion of the database. Must be disabled before deleting. */
  deletionProtection?: false | "production" | true;
  /** Dev mode: runs locally in Docker by default. Set `remote: true` to use the deployed database. */
  dev?: DevModeConfig;
  /** Global alarm names to exclude from this database. */
  disabledGlobalAlarms?: Array<string>;
  /** Database logging (connections, slow queries, errors). */
  logging?: RelationalDatabaseLogging;
  /** When maintenance (patching, upgrades) happens. Format: `Sun:02:00-Sun:04:00` (UTC). */
  preferredMaintenanceWindow?: string;
};

/** Union choices used by the properties above. */
type RelationalDatabaseEngine =
  | AuroraEngine
  | AuroraServerlessV2Engine
  | RdsEngine;
```

## Property: `credentials`

- Required: yes
- Type: `RelationalDatabaseCredentials`

Master user credentials (username and password).

Included in the auto-generated connection string. Store the password in a Stacktape secret
to avoid exposing it in your config file.

## Property: `engine`

- Required: yes
- Type: `AuroraEngine | AuroraServerlessV2Engine | RdsEngine`

Database engine: what type of database and how it runs.

**RDS** (`postgres`, `mysql`, `mariadb`, etc.): Single-node, fixed-size. Simple and predictable pricing.
**Aurora** (`aurora-postgresql`, `aurora-mysql`): High-performance clustered DB with auto-failover.
Up to 5x faster than standard MySQL / 3x faster than standard PostgreSQL.
**Aurora Serverless v2** (`aurora-postgresql-serverless-v2`): Auto-scales from 0.5 to 128 ACUs.
**Recommended for most new projects** — pay only for what you use.

Choices:
- `AuroraEngine` (`AuroraEngine`) — Aurora: high-performance clustered database with auto-failover.. Properties: `dbName?: string`, `port?: number`, `instances: Array<AuroraEngineInstance>`, `version: string`, `disableAutoMinorVersionUpgrade?: boolean`.
- `AuroraServerlessV2Engine` (`AuroraServerlessV2Engine`) — Aurora Serverless v2: recommended for most new projects.. Properties: `dbName?: string`, `minCapacity?: number`, `maxCapacity?: number`, `serverlessReadersCount?: number`, `version: string`, `disableAutoMinorVersionUpgrade?: boolean`.
- `RdsEngine` (`RdsEngine`) — Standard RDS: single-instance database with predictable pricing.. Properties: `dbName?: string`, `port?: number`, `storage?: RdsEngineStorage`, `primaryInstance: RdsEnginePrimaryInstance`, `readReplicas?: Array<RdsEngineReadReplica>`, `version: string`, `disableAutoMinorVersionUpgrade?: boolean`.

## Property: `accessibility`

- Required: no
- Type: `DatabaseAccessibility`

Who can connect to this database (network-level access control).

Default is `internet` — anyone with credentials can connect (fine for development).
For production, use `scoping-workloads-in-vpc` to restrict access to only resources
that list this database in their `connectTo`.

## Property: `alarms`

- Required: no
- Type: `Array<RelationalDatabaseAlarm>`

Alarms for this database (merged with global alarms from the Stacktape Console).

## Property: `automatedBackupRetentionDays`

- Required: no
- Type: `number`
- Default: `1`

Days to keep automated daily backups (0-35). Set to 0 to disable (RDS only).

## Property: `deletionProtection`

- Required: no
- Type: `boolean | string: false | "production" | true`
- Default: `false`

Prevent accidental deletion of the database. Must be disabled before deleting.

`true`: protected on every stage.
`production`: protected on production stages only, so previews, dev and test stages can be deleted. A stage is
left unprotected only when Stacktape knows it is not production: `stackConfig.stageType: non-production`, a
non-production type chosen in the Stacktape Console, or a name such as `dev`, `staging`, `test`, `preview` or
`pr-12`. A stage whose name says neither (`main`, `acme`) is protected. A name alone never removes protection
from a database that is already protected: that takes `stackConfig.stageType` or the type chosen in the Console.
`false`: not protected.

`stacktape delete` refuses to start while a database is protected. It names the database and the command that
turns the protection off.

## Property: `dev`

- Required: no
- Type: `DevModeConfig`

Dev mode: runs locally in Docker by default. Set `remote: true` to use the deployed database.

## Property: `disabledGlobalAlarms`

- Required: no
- Type: `Array<string>`

Global alarm names to exclude from this database.

## Property: `logging`

- Required: no
- Type: `RelationalDatabaseLogging`

Database logging (connections, slow queries, errors).

Logs are sent to CloudWatch and retained for 90 days by default.
Available log types vary by engine.

## Property: `preferredMaintenanceWindow`

- Required: no
- Type: `string`

When maintenance (patching, upgrades) happens. Format: `Sun:02:00-Sun:04:00` (UTC).

The database may be briefly unavailable during this window.
Use multi-AZ or Aurora to minimize downtime.
