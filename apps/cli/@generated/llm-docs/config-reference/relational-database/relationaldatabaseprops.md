# RelationalDatabaseProps API Reference

Resource type: `relational-database`

## TypeScript definition

```typescript
import type { AuroraEngine, AuroraServerlessV2Engine, DatabaseAccessibility, DatabaseAutoResize, DevModeConfig, RdsEngine, RelationalDatabaseAlarm, RelationalDatabaseCredentials, RelationalDatabaseLogging } from 'stacktape';

type RelationalDatabaseProps = {
  /** Master user credentials (username and password). */
  credentials: RelationalDatabaseCredentials;
  /** Database engine: what type of database and how it runs. */
  engine: RelationalDatabaseEngine;
  /** Who can connect to this database (network-level access control). */
  accessibility?: DatabaseAccessibility;
  /** Alarms for this database (merged with global alarms from the Stacktape Console). */
  alarms?: Array<RelationalDatabaseAlarm>;
  /** Let Stacktape keep the instance size right, within the sizes you allow. */
  autoResize?: DatabaseAutoResize;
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

### Example 1 (yaml)

```yaml
resources:
mainDatabase:
  type: relational-database
  properties:
    credentials:
      masterUserName: db_master_user
      masterUserPassword: $Secret('mainDatabase', 'password')
    engine:
      type: postgres
      properties:
        version: '16'
        primaryInstance:
          instanceSize: db.t4g.micro
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';

export default defineConfig(() => {
const mainDatabase = new RelationalDatabase({
  credentials: {
    masterUserName: 'db_master_user',
    masterUserPassword: $Secret('mainDatabase', 'password')
  },
  engine: {
    type: 'postgres',
    properties: {
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }
  }
});
return { resources: { mainDatabase } };
});
```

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

### Example 1 (yaml)

```yaml
resources:
mainDatabase:
  type: relational-database
  properties:
    credentials:
      masterUserPassword: $Secret('mainDatabase', 'password')
    engine:
      type: aurora-postgresql-serverless-v2
      properties:
        version: '16'
        minCapacity: 0.5
        maxCapacity: 8
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';

export default defineConfig(() => {
const mainDatabase = new RelationalDatabase({
  credentials: { masterUserPassword: $Secret('mainDatabase', 'password') },
  engine: {
    type: 'aurora-postgresql-serverless-v2',
    properties: {
      version: '16',
      minCapacity: 0.5,
      maxCapacity: 8
    }
  }
});
return { resources: { mainDatabase } };
});
```

## Property: `accessibility`

- Required: no
- Type: `DatabaseAccessibility`

Who can connect to this database (network-level access control).

Default is `internet` — anyone with credentials can connect (fine for development).
For production, use `scoping-workloads-in-vpc` to restrict access to only resources
that list this database in their `connectTo`.

### Example 1 (yaml)

```yaml
resources:
mainDatabase:
  type: relational-database
  properties:
    credentials:
      masterUserPassword: $Secret('mainDatabase', 'password')
    accessibility:
      accessibilityMode: scoping-workloads-in-vpc
    engine:
      type: postgres
      properties:
        version: '16'
        primaryInstance:
          instanceSize: db.t4g.micro
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';

export default defineConfig(() => {
const mainDatabase = new RelationalDatabase({
  credentials: { masterUserPassword: $Secret('mainDatabase', 'password') },
  accessibility: { accessibilityMode: 'scoping-workloads-in-vpc' },
  engine: {
    type: 'postgres',
    properties: {
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }
  }
});
return { resources: { mainDatabase } };
});
```

## Property: `alarms`

- Required: no
- Type: `Array<RelationalDatabaseAlarm>`

Alarms for this database (merged with global alarms from the Stacktape Console).

### Example 1 (yaml)

```yaml
resources:
mainDatabase:
  type: relational-database
  properties:
    credentials:
      masterUserPassword: $Secret('mainDatabase', 'password')
    alarms:
      - trigger:
          type: database-cpu-utilization
          properties:
            thresholdPercent: 85
        notificationChannels:
          - type: email
            properties:
              sender: alerts@example.com
              recipient: ops@example.com
    engine:
      type: postgres
      properties:
        version: '16'
        primaryInstance:
          instanceSize: db.t4g.medium
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';

export default defineConfig(() => {
const mainDatabase = new RelationalDatabase({
  credentials: { masterUserPassword: $Secret('mainDatabase', 'password') },
  alarms: [
    {
      trigger: {
        type: 'database-cpu-utilization',
        properties: { thresholdPercent: 85 }
      },
      notificationChannels: [
        {
          type: 'email',
          properties: { sender: 'alerts@example.com', recipient: 'ops@example.com' }
        }
      ]
    }
  ],
  engine: {
    type: 'postgres',
    properties: {
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.medium' }
    }
  }
});
return { resources: { mainDatabase } };
});
```

## Property: `autoResize`

- Required: no
- Type: `DatabaseAutoResize`

Let Stacktape keep the instance size right, within the sizes you allow.

Once a day Stacktape looks at the last 14 days of CPU, free memory and connections. When the database would fit
the next smaller size, or needs the next larger one, it plans the move for the quietest hour of the week (a move
up: of the next day). A move pauses writes for seconds, not minutes. After a move down it watches the database for
24 hours and moves it back if it gets worse. It plans at most one move every 3 days, and never goes below
`smallest` or above `largest`.

While this is on, the size the database runs on wins: `instanceSize` is only the size it is created with.

For PostgreSQL, MySQL, MariaDB and Aurora with fixed instance sizes. Not for Aurora Serverless v2, Oracle or SQL
Server.

### Example 1 (yaml)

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
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';

export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('mainDatabase', 'password') },
    engine: {
      type: 'postgres',
      properties: { version: '17', primaryInstance: { instanceSize: 'db.t4g.medium' } }
    },
    autoResize: { smallest: 'db.t4g.small', largest: 'db.t4g.xlarge' }
  });
  return { resources: { mainDatabase } };
});
```

## Property: `automatedBackupRetentionDays`

- Required: no
- Type: `number`
- Default: `1`

Days to keep automated daily backups (0-35). Set to 0 to disable (RDS only).

### Example 1 (yaml)

```yaml
resources:
mainDatabase:
  type: relational-database
  properties:
    credentials:
      masterUserPassword: $Secret('mainDatabase', 'password')
    automatedBackupRetentionDays: 7
    engine:
      type: postgres
      properties:
        version: '16'
        primaryInstance:
          instanceSize: db.t4g.medium
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';

export default defineConfig(() => {
const mainDatabase = new RelationalDatabase({
  credentials: { masterUserPassword: $Secret('mainDatabase', 'password') },
  automatedBackupRetentionDays: 7,
  engine: {
    type: 'postgres',
    properties: {
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.medium' }
    }
  }
});
return { resources: { mainDatabase } };
});
```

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

### Example 1 (yaml)

```yaml
resources:
mainDatabase:
  type: relational-database
  properties:
    credentials:
      masterUserPassword: $Secret('mainDatabase', 'password')
    deletionProtection: true
    engine:
      type: postgres
      properties:
        version: '16'
        primaryInstance:
          instanceSize: db.t4g.medium
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';

export default defineConfig(() => {
const mainDatabase = new RelationalDatabase({
  credentials: { masterUserPassword: $Secret('mainDatabase', 'password') },
  deletionProtection: true,
  engine: {
    type: 'postgres',
    properties: {
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.medium' }
    }
  }
});
return { resources: { mainDatabase } };
});
```

## Property: `dev`

- Required: no
- Type: `DevModeConfig`

Dev mode: runs locally in Docker by default. Set `remote: true` to use the deployed database.

### Example 1 (yaml)

```yaml
resources:
mainDatabase:
  type: relational-database
  properties:
    credentials:
      masterUserPassword: $Secret('mainDatabase', 'password')
    dev:
      remote: true
    engine:
      type: postgres
      properties:
        version: '16'
        primaryInstance:
          instanceSize: db.t4g.micro
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';

export default defineConfig(() => {
const mainDatabase = new RelationalDatabase({
  credentials: { masterUserPassword: $Secret('mainDatabase', 'password') },
  dev: { remote: true },
  engine: {
    type: 'postgres',
    properties: {
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }
  }
});
return { resources: { mainDatabase } };
});
```

## Property: `disabledGlobalAlarms`

- Required: no
- Type: `Array<string>`

Global alarm names to exclude from this database.

### Example 1 (yaml)

```yaml
resources:
mainDatabase:
  type: relational-database
  properties:
    credentials:
      masterUserPassword: $Secret('mainDatabase', 'password')
    disabledGlobalAlarms:
      - db-cpu-high
    engine:
      type: postgres
      properties:
        version: '16'
        primaryInstance:
          instanceSize: db.t4g.medium
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';

export default defineConfig(() => {
const mainDatabase = new RelationalDatabase({
  credentials: { masterUserPassword: $Secret('mainDatabase', 'password') },
  disabledGlobalAlarms: ['db-cpu-high'],
  engine: {
    type: 'postgres',
    properties: {
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.medium' }
    }
  }
});
return { resources: { mainDatabase } };
});
```

## Property: `logging`

- Required: no
- Type: `RelationalDatabaseLogging`

Database logging (connections, slow queries, errors).

Logs are sent to CloudWatch and retained for 90 days by default.
Available log types vary by engine.

### Example 1 (yaml)

```yaml
resources:
mainDatabase:
  type: relational-database
  properties:
    credentials:
      masterUserPassword: $Secret('mainDatabase', 'password')
    logging:
      retentionDays: 30
      logTypes:
        - postgresql
    engine:
      type: postgres
      properties:
        version: '16'
        primaryInstance:
          instanceSize: db.t4g.medium
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';

export default defineConfig(() => {
const mainDatabase = new RelationalDatabase({
  credentials: { masterUserPassword: $Secret('mainDatabase', 'password') },
  logging: {
    retentionDays: 30,
    logTypes: ['postgresql']
  },
  engine: {
    type: 'postgres',
    properties: {
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.medium' }
    }
  }
});
return { resources: { mainDatabase } };
});
```

## Property: `preferredMaintenanceWindow`

- Required: no
- Type: `string`

When maintenance (patching, upgrades) happens. Format: `Sun:02:00-Sun:04:00` (UTC).

The database may be briefly unavailable during this window.
Use multi-AZ or Aurora to minimize downtime.

### Example 1 (yaml)

```yaml
resources:
mainDatabase:
  type: relational-database
  properties:
    credentials:
      masterUserPassword: $Secret('mainDatabase', 'password')
    preferredMaintenanceWindow: Sun:02:00-Sun:04:00
    engine:
      type: postgres
      properties:
        version: '16'
        primaryInstance:
          instanceSize: db.t4g.medium
```

### Example 2 (typescript)

```typescript
import { RelationalDatabase, defineConfig, $Secret } from 'stacktape';

export default defineConfig(() => {
const mainDatabase = new RelationalDatabase({
  credentials: { masterUserPassword: $Secret('mainDatabase', 'password') },
  preferredMaintenanceWindow: 'Sun:02:00-Sun:04:00',
  engine: {
    type: 'postgres',
    properties: {
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.medium' }
    }
  }
});
return { resources: { mainDatabase } };
});
```
