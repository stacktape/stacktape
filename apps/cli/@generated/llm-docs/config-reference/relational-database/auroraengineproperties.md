# AuroraEngineProperties API Reference

Resource type: `relational-database`

## TypeScript definition

```typescript
import type { AuroraEngineInstance } from 'stacktape';

type AuroraEngineProperties = {
  /** Cluster instances. First = primary (writer), rest = read replicas. */
  instances: Array<AuroraEngineInstance>;
  /** Engine version: a release line such as `17` (PostgreSQL) or `8.4` (MySQL), or a full version such as `17.9`. */
  version: string;
  /** Name of the initial database. */
  dbName?: string;
  /** Skip automatic minor version upgrades (e.g., 16.4 → 16.5). */
  disableAutoMinorVersionUpgrade?: boolean;
  /** Port. Defaults: aurora-mysql 3306, aurora-postgresql 5432. */
  port?: number;
};
```

## Property: `instances`

- Required: yes
- Type: `Array<AuroraEngineInstance>`

Cluster instances. First = primary (writer), rest = read replicas.

Reads are load-balanced across all instances. If the primary fails,
a replica is automatically promoted (usually within 30 seconds).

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

## Property: `port`

- Required: no
- Type: `number`

Port. Defaults: aurora-mysql 3306, aurora-postgresql 5432.
