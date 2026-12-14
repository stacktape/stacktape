# NetworkLoadBalancerListener API Reference

Resource type: `network-load-balancer`

## TypeScript definition

```typescript
type NetworkLoadBalancerListener = {
  /** Port this listener accepts traffic on. */
  port: number;
  /** `TCP` (raw) or `TLS` (encrypted). TLS requires a certificate (auto-created with `customDomains` or via `customCertificateArns`). */
  protocol: "TCP" | "TLS";
  /** ARNs of your own ACM certificates. Not needed if using `customDomains` or TCP protocol. */
  customCertificateArns?: Array<string>;
  /** Restrict access to specific IP addresses/CIDRs. Default: all IPs allowed. */
  whitelistIps?: Array<string>;
};
```

## Property: `port`

- Required: yes
- Type: `number`

Port this listener accepts traffic on.

## Property: `protocol`

- Required: yes
- Type: `string: "TCP" | "TLS"`

`TCP` (raw) or `TLS` (encrypted). TLS requires a certificate (auto-created with `customDomains` or via `customCertificateArns`).

## Property: `customCertificateArns`

- Required: no
- Type: `Array<string>`

ARNs of your own ACM certificates. Not needed if using `customDomains` or TCP protocol.

## Property: `whitelistIps`

- Required: no
- Type: `Array<string>`

Restrict access to specific IP addresses/CIDRs. Default: all IPs allowed.
