# ApplicationLoadBalancerListener API Reference

Resource type: `application-load-balancer`

## TypeScript definition

```typescript
import type { LbRedirect } from 'stacktape';

type ApplicationLoadBalancerListener = {
  /** Port this listener accepts traffic on (e.g., 443 for HTTPS, 80 for HTTP). */
  port: number;
  /** Listener protocol. `HTTPS` requires a TLS certificate (auto-created with `customDomains` or via `customCertificateArns`). */
  protocol: "HTTP" | "HTTPS";
  /** ARNs of your own ACM certificates. Not needed if using `customDomains` (Stacktape creates certs automatically). */
  customCertificateArns?: Array<string>;
  /** Action for requests that don't match any integration. Currently supports `redirect` only. */
  defaultAction?: LbRedirect;
  /** Restrict access to specific IP addresses/CIDRs. Default: all IPs allowed. */
  whitelistIps?: Array<string>;
};
```

## Property: `port`

- Required: yes
- Type: `number`

Port this listener accepts traffic on (e.g., 443 for HTTPS, 80 for HTTP).

## Property: `protocol`

- Required: yes
- Type: `string: "HTTP" | "HTTPS"`

Listener protocol. `HTTPS` requires a TLS certificate (auto-created with `customDomains` or via `customCertificateArns`).

## Property: `customCertificateArns`

- Required: no
- Type: `Array<string>`

ARNs of your own ACM certificates. Not needed if using `customDomains` (Stacktape creates certs automatically).

## Property: `defaultAction`

- Required: no
- Type: `LbRedirect`

Action for requests that don't match any integration. Currently supports `redirect` only.

## Property: `whitelistIps`

- Required: no
- Type: `Array<string>`

Restrict access to specific IP addresses/CIDRs. Default: all IPs allowed.
