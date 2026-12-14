# ContainerHealthCheck API Reference

Resource type: `multi-container-workload`

## TypeScript definition

```typescript
type ContainerHealthCheck = {
  /** Command to check health. E.g., `["CMD-SHELL", "curl -f http://localhost/ || exit 1"]`. Exit 0 = healthy. */
  healthCheckCommand: Array<string>;
  /** Seconds between health checks (5-300). */
  intervalSeconds?: number;
  /** Consecutive failures before marking unhealthy (1-10). */
  retries?: number;
  /** Grace period (seconds) before counting failures. Gives the container time to start (0-300). */
  startPeriodSeconds?: number;
  /** Seconds before a check is considered failed (2-60). */
  timeoutSeconds?: number;
};
```

## Property: `healthCheckCommand`

- Required: yes
- Type: `Array<string>`

Command to check health. E.g., `["CMD-SHELL", "curl -f http://localhost/ || exit 1"]`. Exit 0 = healthy.

## Property: `intervalSeconds`

- Required: no
- Type: `number`
- Default: `30`

Seconds between health checks (5-300).

## Property: `retries`

- Required: no
- Type: `number`
- Default: `3`

Consecutive failures before marking unhealthy (1-10).

## Property: `startPeriodSeconds`

- Required: no
- Type: `number`

Grace period (seconds) before counting failures. Gives the container time to start (0-300).

## Property: `timeoutSeconds`

- Required: no
- Type: `number`
- Default: `5`

Seconds before a check is considered failed (2-60).
