# CdnLoadBalancerOrigin API Reference

Resource type: `cdn`

## TypeScript definition

```typescript
type CdnLoadBalancerOrigin = {
  /** Name of the `application-load-balancer` resource to route to. */
  loadBalancerName: string;
  /** Listener port on the load balancer. Only needed if using custom listeners. */
  listenerPort?: number;
  /** Explicit origin domain. Only needed if the ALB has no `customDomains` and uses `customCertificateArns`. */
  originDomainName?: string;
};
```

## Property: `loadBalancerName`

- Required: yes
- Type: `string`

Name of the `application-load-balancer` resource to route to.

## Property: `listenerPort`

- Required: no
- Type: `number`

Listener port on the load balancer. Only needed if using custom listeners.

## Property: `originDomainName`

- Required: no
- Type: `string`

Explicit origin domain. Only needed if the ALB has no `customDomains` and uses `customCertificateArns`.
