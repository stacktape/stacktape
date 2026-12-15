# MongoDbAtlasClusterProps API Reference

Resource type: `mongo-db-atlas-cluster`

## TypeScript definition

```typescript
import type { MongoDbAdminUserCredentials, MongoDbAutoScaling, MongoDbBiConnector, MongoDbReplication } from 'stacktape';

type MongoDbAtlasClusterProps = {
  /** Instance size. M2/M5 = shared (cheapest). M10+ = dedicated (more features, auto-scaling, backups). */
  clusterTier: "M10" | "M100" | "M140" | "M2" | "M20" | "M200" | "M200 Low-CPU (R200)" | "M200_NVME" | "M30" | "M300" | "M300 Low-CPU (R300)" | "M40" | "M40 Low-CPU (R40)" | "M400" | "M400 Low-CPU (R400)" | "M400_NVME" | "M40_NVME" | "M5" | "M50" | "M50 Low-CPU (R50)" | "M50_NVME" | "M60" | "M60 Low-CPU (R60)" | "M60_NVME" | "M700" | "M700 Low-CPU (R700)" | "M80" | "M80 Low-CPU (R80)" | "M80_NVME";
  /** Admin user for direct database access (e.g., from your local machine or admin tools). */
  adminUserCredentials?: MongoDbAdminUserCredentials;
  /** Auto-scale tier and/or storage based on CPU/memory usage. Set min/max tier to control costs. */
  autoScaling?: MongoDbAutoScaling;
  /** BI Connector for SQL-based access to MongoDB data. CPU-intensive — may degrade M10/M20 performance. */
  biConnector?: MongoDbBiConnector;
  /** Disk size in GB. Not available for shared tiers (M2/M5). M10+ auto-scales storage by default. */
  diskSizeGB?: number;
  /** Enable daily snapshots (18:00 UTC). M10+ only — M2/M5 get automatic snapshots with different rules. */
  enableBackups?: boolean;
  /** Restore to any second within the last 7 days. Requires `enableBackups: true` and M10+. */
  enablePointInTimeRecovery?: boolean;
  /** Number of shards. More than 1 enables sharded mode for horizontal scaling. Requires M30+. */
  numShards?: number;
  /** Node count configuration: electable, read-only, and analytics nodes. Default: 3 electable nodes. */
  replication?: MongoDbReplication;
  /** MongoDB engine version. */
  version?: "5.0" | "6.0" | "7.0";
};
```

## Property: `clusterTier`

- Required: yes
- Type: `string: "M10" | "M100" | "M140" | "M2" | "M20" | "M200" | "M200 Low-CPU (R200)" | "M200_NVME" | "M30" | "M300" | "M300 Low-CPU (R300)" | "M40" | "M40 Low-CPU (R40)" | "M400" | "M400 Low-CPU (R400)" | "M400_NVME" | "M40_NVME" | "M5" | "M50" | "M50 Low-CPU (R50)" | "M50_NVME" | "M60" | "M60 Low-CPU (R60)" | "M60_NVME" | "M700" | "M700 Low-CPU (R700)" | "M80" | "M80 Low-CPU (R80)" | "M80_NVME"`

Instance size. M2/M5 = shared (cheapest). M10+ = dedicated (more features, auto-scaling, backups).

## Property: `adminUserCredentials`

- Required: no
- Type: `MongoDbAdminUserCredentials`

Admin user for direct database access (e.g., from your local machine or admin tools).

Not required for app-to-database access via `connectTo` — that's handled automatically.

## Property: `autoScaling`

- Required: no
- Type: `MongoDbAutoScaling`

Auto-scale tier and/or storage based on CPU/memory usage. Set min/max tier to control costs.

Scales up when CPU or memory exceeds 75% for 1 hour. Scales down when both are below 50% for 24 hours.

## Property: `biConnector`

- Required: no
- Type: `MongoDbBiConnector`

BI Connector for SQL-based access to MongoDB data. CPU-intensive — may degrade M10/M20 performance.

## Property: `diskSizeGB`

- Required: no
- Type: `number`

Disk size in GB. Not available for shared tiers (M2/M5). M10+ auto-scales storage by default.

## Property: `enableBackups`

- Required: no
- Type: `boolean`

Enable daily snapshots (18:00 UTC). M10+ only — M2/M5 get automatic snapshots with different rules.

## Property: `enablePointInTimeRecovery`

- Required: no
- Type: `boolean`

Restore to any second within the last 7 days. Requires `enableBackups: true` and M10+.

## Property: `numShards`

- Required: no
- Type: `number`
- Default: `1`

Number of shards. More than 1 enables sharded mode for horizontal scaling. Requires M30+.

## Property: `replication`

- Required: no
- Type: `MongoDbReplication`

Node count configuration: electable, read-only, and analytics nodes. Default: 3 electable nodes.

## Property: `version`

- Required: no
- Type: `string: "5.0" | "6.0" | "7.0"`
- Default: `7.0`

MongoDB engine version.
