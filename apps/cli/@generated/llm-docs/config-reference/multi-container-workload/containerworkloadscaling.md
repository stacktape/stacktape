# ContainerWorkloadScaling API Reference

Resource type: `multi-container-workload`

## TypeScript definition

```typescript
import type { ContainerWorkloadScalingPolicy } from 'stacktape';

type ContainerWorkloadScaling = {
  /** Maximum running instances. Traffic is distributed across all instances. */
  maxInstances?: number;
  /** Minimum running instances. Set to 0 is not supported — minimum is 1. */
  minInstances?: number;
  /** When to scale: CPU and/or memory utilization targets. */
  scalingPolicy?: ContainerWorkloadScalingPolicy;
};
```

## Property: `maxInstances`

- Required: no
- Type: `number`
- Default: `1`

Maximum running instances. Traffic is distributed across all instances.

## Property: `minInstances`

- Required: no
- Type: `number`
- Default: `1`

Minimum running instances. Set to 0 is not supported — minimum is 1.

## Property: `scalingPolicy`

- Required: no
- Type: `ContainerWorkloadScalingPolicy`

When to scale: CPU and/or memory utilization targets.
