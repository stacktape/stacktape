# WebServiceNlbLoadBalancingPort API Reference

Resource type: `web-service`

## TypeScript definition

```typescript
type WebServiceNlbLoadBalancingPort = {
  /** Public port exposed by the load balancer. */
  port: number;
  /** Port on the container that receives the traffic. Defaults to `port`. */
  containerPort?: number;
  /** Protocol: `TLS` (encrypted) or `TCP` (raw). */
  protocol?: "TCP" | "TLS";
};
```

## Property: `port`

- Required: yes
- Type: `number`

Public port exposed by the load balancer.

## Property: `containerPort`

- Required: no
- Type: `number`

Port on the container that receives the traffic. Defaults to `port`.

## Property: `protocol`

- Required: no
- Type: `string: "TCP" | "TLS"`
- Default: `TLS`

Protocol: `TLS` (encrypted) or `TCP` (raw).
