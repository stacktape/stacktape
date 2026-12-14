# WebServiceAlbLoadBalancingProps API Reference

Resource type: `web-service`

## TypeScript definition

```typescript
type WebServiceAlbLoadBalancingProps = {
  /** Seconds between health checks. */
  healthcheckInterval?: number;
  /** Path the load balancer pings to check container health. */
  healthcheckPath?: string;
  /** Seconds before a health check is considered failed. */
  healthcheckTimeout?: number;
};
```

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
