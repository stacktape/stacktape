# ContainerWorkloadScalingPolicy API Reference

Resource type: `multi-container-workload`

## TypeScript definition

```typescript
type ContainerWorkloadScalingPolicy = {
  /** Scale out when avg CPU exceeds this %, scale in when it drops below. */
  keepAvgCpuUtilizationUnder?: number;
  /** Scale out when avg memory exceeds this %, scale in when it drops below. */
  keepAvgMemoryUtilizationUnder?: number;
};
```

## Property: `keepAvgCpuUtilizationUnder`

- Required: no
- Type: `number`
- Default: `80`

Scale out when avg CPU exceeds this %, scale in when it drops below.

## Property: `keepAvgMemoryUtilizationUnder`

- Required: no
- Type: `number`
- Default: `80`

Scale out when avg memory exceeds this %, scale in when it drops below.
