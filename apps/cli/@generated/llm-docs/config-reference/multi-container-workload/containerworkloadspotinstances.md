# ContainerWorkloadSpotInstances API Reference

Resource type: `multi-container-workload`

## TypeScript definition

```typescript
type ContainerWorkloadSpotInstances = {
  /** How many instances ECS places on normal (on-demand) capacity first. The rest run on Spot.

At least 1, and not more than `scaling.minInstances`. */
  onDemandInstances: number;
};
```

## Property: `onDemandInstances`

- Required: yes
- Type: `number`

How many instances ECS places on normal (on-demand) capacity first. The rest run on Spot.

At least 1, and not more than `scaling.minInstances`.
