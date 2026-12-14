# LoadBalancerHealthCheck API Reference

Resource type: `multi-container-workload`

## TypeScript definition

```typescript
type LoadBalancerHealthCheck = {
  /** Health check port. Defaults to the traffic port. */
  healthCheckPort?: number;
  /** Health check protocol. ALB defaults to `HTTP`, NLB defaults to `TCP`. */
  healthCheckProtocol?: "HTTP" | "TCP";
  /** Seconds between health checks. */
  healthcheckInterval?: number;
  /** Path the load balancer pings to check container health. */
  healthcheckPath?: string;
  /** Seconds before a health check is considered failed. */
  healthcheckTimeout?: number;
};
```

## Property: `healthCheckPort`

- Required: no
- Type: `number`

Health check port. Defaults to the traffic port.

## Property: `healthCheckProtocol`

- Required: no
- Type: `string: "HTTP" | "TCP"`

Health check protocol. ALB defaults to `HTTP`, NLB defaults to `TCP`.

## Property: `healthcheckInterval`

- Required: no
- Type: `number`
- Default: `5`

Seconds between health checks.

## Property: `healthcheckPath`

- Required: no
- Type: `string`
- Default: `/`

Path the load balancer pings to check container health.

## Property: `healthcheckTimeout`

- Required: no
- Type: `number`
- Default: `4`

Seconds before a health check is considered failed.
