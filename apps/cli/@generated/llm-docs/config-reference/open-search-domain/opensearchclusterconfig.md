# OpenSearchClusterConfig API Reference

Resource type: `open-search-domain`

## TypeScript definition

```typescript
type OpenSearchClusterConfig = {
  /** Number of data nodes. More nodes = more storage capacity and query throughput. */
  instanceCount: number;
  /** Instance type for data nodes (e.g., `t3.medium.search`, `r6g.large.search`). */
  instanceType: string;
  /** Number of dedicated master nodes. Must be odd (3, 5, or 7) for quorum. */
  dedicatedMasterCount?: number;
  /** Instance type for dedicated master nodes (e.g., `m5.large.search`). Manages cluster state, not data. */
  dedicatedMasterType?: string;
  /** Disable Multi-AZ replication. Not recommended — reduces availability and data durability. */
  multiAzDisabled?: boolean;
  /** Enable Multi-AZ with a standby AZ for highest availability (99.99% SLA). */
  standbyEnabled?: boolean;
  /** Number of warm (UltraWarm) nodes for lower-cost storage of older data. */
  warmCount?: number;
  /** Instance type for warm (UltraWarm) nodes — cheaper storage for infrequently accessed data. */
  warmType?: string;
};
```

## Property: `instanceCount`

- Required: yes
- Type: `number`

Number of data nodes. More nodes = more storage capacity and query throughput.

## Property: `instanceType`

- Required: yes
- Type: `string`

Instance type for data nodes (e.g., `t3.medium.search`, `r6g.large.search`).

Data nodes store data and handle queries. For production, pair with dedicated master nodes.

## Property: `dedicatedMasterCount`

- Required: no
- Type: `number`

Number of dedicated master nodes. Must be odd (3, 5, or 7) for quorum.

## Property: `dedicatedMasterType`

- Required: no
- Type: `string`

Instance type for dedicated master nodes (e.g., `m5.large.search`). Manages cluster state, not data.

Recommended for clusters with 3+ data nodes to prevent split-brain. Use an odd count (3, 5, or 7).

## Property: `multiAzDisabled`

- Required: no
- Type: `boolean`
- Default: `false`

Disable Multi-AZ replication. Not recommended — reduces availability and data durability.

Multi-AZ is auto-enabled for clusters with 2+ nodes. It distributes nodes across availability zones
so the cluster survives an AZ outage.

## Property: `standbyEnabled`

- Required: no
- Type: `boolean`
- Default: `false`

Enable Multi-AZ with a standby AZ for highest availability (99.99% SLA).

Distributes nodes across 3 AZs with one as standby. The standby takes over instantly during failures
without re-balancing. Requires: version 1.3+, 3 dedicated master + data nodes, GP3/SSD instances.

## Property: `warmCount`

- Required: no
- Type: `number`

Number of warm (UltraWarm) nodes for lower-cost storage of older data.

## Property: `warmType`

- Required: no
- Type: `string`

Instance type for warm (UltraWarm) nodes — cheaper storage for infrequently accessed data.

Data on warm nodes is still searchable but with higher query latency. Great for retaining old logs
or time-series data at lower cost.
