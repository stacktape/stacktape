# RdsEngineProperties API Reference

Resource type: `relational-database`

## TypeScript definition

```typescript
import type { RdsEnginePrimaryInstance, RdsEngineReadReplica, RdsEngineStorage } from 'stacktape';

type RdsEngineProperties = {
  /** The primary (writer) instance. Handles all write operations. */
  primaryInstance: RdsEnginePrimaryInstance;
  /** Engine version: a release line such as `17` (PostgreSQL) or `8.4` (MySQL), or a full version such as `17.9`. */
  version: string;
  /** Name of the database created on initialization. For Oracle, this is the SID. Not applicable to SQL Server. */
  dbName?: string;
  /** Skip automatic minor version upgrades (e.g., 16.4 → 16.5). */
  disableAutoMinorVersionUpgrade?: boolean;
  /** Port the database listens on. Defaults: PostgreSQL 5432, MySQL/MariaDB 3306, Oracle 1521, SQL Server 1433. */
  port?: number;
  /** Read replicas to offload read traffic from the primary instance. */
  readReplicas?: Array<RdsEngineReadReplica>;
  /** Storage configuration. Auto-scales up when free space is low. */
  storage?: RdsEngineStorage;
};
```

## Property: `primaryInstance`

- Required: yes
- Type: `RdsEnginePrimaryInstance`

The primary (writer) instance. Handles all write operations.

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

Name of the database created on initialization. For Oracle, this is the SID. Not applicable to SQL Server.

## Property: `disableAutoMinorVersionUpgrade`

- Required: no
- Type: `boolean`
- Default: `false`

Skip automatic minor version upgrades (e.g., 16.4 → 16.5).

## Property: `port`

- Required: no
- Type: `number`

Port the database listens on. Defaults: PostgreSQL 5432, MySQL/MariaDB 3306, Oracle 1521, SQL Server 1433.

## Property: `readReplicas`

- Required: no
- Type: `Array<RdsEngineReadReplica>`

Read replicas to offload read traffic from the primary instance.

Each replica gets its own endpoint. Data is replicated asynchronously from the primary.

## Property: `storage`

- Required: no
- Type: `RdsEngineStorage`

Storage configuration. Auto-scales up when free space is low.
