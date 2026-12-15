# LambdaDeploymentConfig API Reference

Resource type: `function`

## TypeScript definition

```typescript
type LambdaDeploymentConfig = {
  /** How traffic shifts from the old version to the new one. */
  strategy: "AllAtOnce" | "Canary10Percent10Minutes" | "Canary10Percent15Minutes" | "Canary10Percent30Minutes" | "Canary10Percent5Minutes" | "Linear10PercentEvery10Minutes" | "Linear10PercentEvery1Minute" | "Linear10PercentEvery2Minutes" | "Linear10PercentEvery3Minutes";
  /** Function to run after all traffic has shifted (e.g., post-deploy validation). */
  afterTrafficShiftFunction?: string;
  /** Function to run before traffic shifting begins (e.g., smoke tests). */
  beforeAllowTrafficFunction?: string;
};
```

## Property: `strategy`

- Required: yes
- Type: `string: "AllAtOnce" | "Canary10Percent10Minutes" | "Canary10Percent15Minutes" | "Canary10Percent30Minutes" | "Canary10Percent5Minutes" | "Linear10PercentEvery10Minutes" | "Linear10PercentEvery1Minute" | "Linear10PercentEvery2Minutes" | "Linear10PercentEvery3Minutes"`

How traffic shifts from the old version to the new one.

**Canary**: Send 10% of traffic first, then all traffic after a wait period.
**Linear**: Shift 10% of traffic at regular intervals.
**AllAtOnce**: Instant switch (no gradual rollout).

## Property: `afterTrafficShiftFunction`

- Required: no
- Type: `string`

Function to run after all traffic has shifted (e.g., post-deploy validation).

Must signal success/failure to CodeDeploy.

## Property: `beforeAllowTrafficFunction`

- Required: no
- Type: `string`

Function to run before traffic shifting begins (e.g., smoke tests).

Must signal success/failure to CodeDeploy. If it fails, the deployment rolls back.
