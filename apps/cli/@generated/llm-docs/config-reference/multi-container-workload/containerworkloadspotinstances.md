# ContainerWorkloadSpotInstances API Reference

Resource type: `multi-container-workload`

## TypeScript definition

```typescript
type ContainerWorkloadSpotInstances = {
  /** How many instances always run on normal (on-demand) capacity. The rest run on Spot.

At least 1, and not more than `scaling.minInstances`. */
  onDemandInstances: number;
};
```

## Property: `onDemandInstances`

- Required: yes
- Type: `number`

How many instances always run on normal (on-demand) capacity. The rest run on Spot.

At least 1, and not more than `scaling.minInstances`.
