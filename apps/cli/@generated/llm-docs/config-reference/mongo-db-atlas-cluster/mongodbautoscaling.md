# MongoDbAutoScaling API Reference

Resource type: `mongo-db-atlas-cluster`

## TypeScript definition

```typescript
type MongoDbAutoScaling = {
  /** Prevent automatic disk expansion. By default, storage grows when usage hits 90%. Storage never scales down. */
  disableDiskScaling?: boolean;
  /** Prevent automatic scale-down. The cluster can only scale up, never back down to a smaller tier. */
  disableScaleDown?: boolean;
  /** Highest tier the cluster can scale up to. Set a ceiling to control maximum costs. */
  maxClusterTier?: "M10" | "M100" | "M140" | "M20" | "M200" | "M200 Low-CPU (R200)" | "M200_NVME" | "M30" | "M300" | "M300 Low-CPU (R300)" | "M40" | "M40 Low-CPU (R40)" | "M400 Low-CPU (R400)" | "M400_NVME" | "M40_NVME" | "M50" | "M50 Low-CPU (R50)" | "M50_NVME" | "M60" | "M60 Low-CPU (R60)" | "M60_NVME" | "M700 Low-CPU (R700)" | "M80" | "M80 Low-CPU (R80)" | "M80_NVME";
  /** Lowest tier the cluster can scale down to. Prevents unexpected cost increases from always scaling up. */
  minClusterTier?: "M10" | "M100" | "M140" | "M20" | "M200" | "M200 Low-CPU (R200)" | "M200_NVME" | "M30" | "M300" | "M300 Low-CPU (R300)" | "M40" | "M40 Low-CPU (R40)" | "M400 Low-CPU (R400)" | "M400_NVME" | "M40_NVME" | "M50" | "M50 Low-CPU (R50)" | "M50_NVME" | "M60" | "M60 Low-CPU (R60)" | "M60_NVME" | "M700 Low-CPU (R700)" | "M80" | "M80 Low-CPU (R80)" | "M80_NVME";
};
```

## Property: `disableDiskScaling`

- Required: no
- Type: `boolean`

Prevent automatic disk expansion. By default, storage grows when usage hits 90%. Storage never scales down.

## Property: `disableScaleDown`

- Required: no
- Type: `boolean`

Prevent automatic scale-down. The cluster can only scale up, never back down to a smaller tier.

## Property: `maxClusterTier`

- Required: no
- Type: `string: "M10" | "M100" | "M140" | "M20" | "M200" | "M200 Low-CPU (R200)" | "M200_NVME" | "M30" | "M300" | "M300 Low-CPU (R300)" | "M40" | "M40 Low-CPU (R40)" | "M400 Low-CPU (R400)" | "M400_NVME" | "M40_NVME" | "M50" | "M50 Low-CPU (R50)" | "M50_NVME" | "M60" | "M60 Low-CPU (R60)" | "M60_NVME" | "M700 Low-CPU (R700)" | "M80" | "M80 Low-CPU (R80)" | "M80_NVME"`

Highest tier the cluster can scale up to. Set a ceiling to control maximum costs.

## Property: `minClusterTier`

- Required: no
- Type: `string: "M10" | "M100" | "M140" | "M20" | "M200" | "M200 Low-CPU (R200)" | "M200_NVME" | "M30" | "M300" | "M300 Low-CPU (R300)" | "M40" | "M40 Low-CPU (R40)" | "M400 Low-CPU (R400)" | "M400_NVME" | "M40_NVME" | "M50" | "M50 Low-CPU (R50)" | "M50_NVME" | "M60" | "M60 Low-CPU (R60)" | "M60_NVME" | "M700 Low-CPU (R700)" | "M80" | "M80 Low-CPU (R80)" | "M80_NVME"`

Lowest tier the cluster can scale down to. Prevents unexpected cost increases from always scaling up.
