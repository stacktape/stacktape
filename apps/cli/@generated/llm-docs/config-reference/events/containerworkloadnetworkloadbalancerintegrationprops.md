# ContainerWorkloadNetworkLoadBalancerIntegrationProps API Reference

## TypeScript definition

```typescript
type ContainerWorkloadNetworkLoadBalancerIntegrationProps = {
  /** The container port that will receive traffic from the load balancer. */
  containerPort: number;
  /** The port of the listener that will forward traffic to this integration. */
  listenerPort: number;
  /** The name of the Network Load Balancer. */
  loadBalancerName: string;
};
```

## Property: `containerPort`

- Required: yes
- Type: `number`

The container port that will receive traffic from the load balancer.

## Property: `listenerPort`

- Required: yes
- Type: `number`

The port of the listener that will forward traffic to this integration.

## Property: `loadBalancerName`

- Required: yes
- Type: `string`

The name of the Network Load Balancer.

This must reference a load balancer defined in your Stacktape configuration.
