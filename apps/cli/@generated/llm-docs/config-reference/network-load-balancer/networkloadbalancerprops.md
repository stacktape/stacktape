# NetworkLoadBalancerProps API Reference

Resource type: `network-load-balancer`

## TypeScript definition

```typescript
import type { NetworkLoadBalancerListener } from 'stacktape';

type NetworkLoadBalancerProps = {
  /** Listeners define which ports and protocols (TCP/TLS) this load balancer accepts traffic on. */
  listeners: Array<NetworkLoadBalancerListener>;
  /** Custom domains. */
  customDomains?: NetworkLoadBalancerCustomDomains;
  /** `internet` (public) or `internal` (VPC-only). */
  interface?: "internal" | "internet";
};

/** Union choices used by the properties above. */
type NetworkLoadBalancerCustomDomains =
  | string[]
  | DomainConfiguration[];
```

## Property: `listeners`

- Required: yes
- Type: `Array<NetworkLoadBalancerListener>`

Listeners define which ports and protocols (TCP/TLS) this load balancer accepts traffic on.

## Property: `customDomains`

- Required: no
- Type: `string[] | DomainConfiguration[]`

Custom domains.

By default, Stacktape creates DNS records and TLS certificates for each domain.
If you manage DNS yourself, set `disableDnsRecordCreation` and provide `customCertificateArn`.

Backward compatible format `string[]` is still supported.

Choices:
- `string[]`
- `DomainConfiguration[]`

## Property: `interface`

- Required: no
- Type: `string: "internal" | "internet"`
- Default: `internet`

`internet` (public) or `internal` (VPC-only).
