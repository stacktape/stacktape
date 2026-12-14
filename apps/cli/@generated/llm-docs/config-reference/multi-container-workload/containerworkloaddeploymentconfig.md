# ContainerWorkloadDeploymentConfig API Reference

Resource type: `multi-container-workload`

## TypeScript definition

```typescript
type ContainerWorkloadDeploymentConfig = {
  /** How traffic shifts to the new version during deployment. */
  strategy: "AllAtOnce" | "Canary10Percent15Minutes" | "Canary10Percent5Minutes" | "Linear10PercentEvery1Minutes" | "Linear10PercentEvery3Minutes";
  /** Lambda function to run after all traffic has shifted (for post-deployment checks). */
  afterTrafficShiftFunction?: string;
  /** Lambda function to run before traffic shifts to the new version (for validation/smoke tests). */
  beforeAllowTrafficFunction?: string;
  /** ALB listener port for test traffic. Only needed with `beforeAllowTrafficFunction` and custom listeners. */
  testListenerPort?: number;
};
```

## Property: `strategy`

- Required: yes
- Type: `string: "AllAtOnce" | "Canary10Percent15Minutes" | "Canary10Percent5Minutes" | "Linear10PercentEvery1Minutes" | "Linear10PercentEvery3Minutes"`

How traffic shifts to the new version during deployment.

`Canary10Percent5Minutes`: 10% first, then all after 5 min.
`Canary10Percent15Minutes`: 10% first, then all after 15 min.
`Linear10PercentEvery1Minutes`: 10% more every minute.
`Linear10PercentEvery3Minutes`: 10% more every 3 minutes.
`AllAtOnce`: Instant switch.

## Property: `afterTrafficShiftFunction`

- Required: no
- Type: `string`

Lambda function to run after all traffic has shifted (for post-deployment checks).

## Property: `beforeAllowTrafficFunction`

- Required: no
- Type: `string`

Lambda function to run before traffic shifts to the new version (for validation/smoke tests).

## Property: `testListenerPort`

- Required: no
- Type: `number`

ALB listener port for test traffic. Only needed with `beforeAllowTrafficFunction` and custom listeners.
