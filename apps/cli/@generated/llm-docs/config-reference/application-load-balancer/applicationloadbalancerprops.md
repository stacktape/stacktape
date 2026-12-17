# ApplicationLoadBalancerProps API Reference

Resource type: `application-load-balancer`

## TypeScript definition

```typescript
import type { ApplicationLoadBalancerAlarm, ApplicationLoadBalancerCdnConfiguration, ApplicationLoadBalancerListener } from 'stacktape';

type ApplicationLoadBalancerProps = {
  /** Alarms for this load balancer (merged with global alarms from the Stacktape Console). */
  alarms?: Array<ApplicationLoadBalancerAlarm>;
  /** Put a CDN (CloudFront) in front of this load balancer for caching and lower latency worldwide. */
  cdn?: ApplicationLoadBalancerCdnConfiguration;
  /** Custom domains. */
  customDomains?: ApplicationLoadBalancerCustomDomains;
  /** Global alarm names to exclude from this load balancer. */
  disabledGlobalAlarms?: Array<string>;
  /** `internet` (public) or `internal` (VPC-only). Internal ALBs are not reachable from the internet. */
  interface?: "internal" | "internet";
  /** Custom listeners (port + protocol). Defaults to HTTPS on 443 + HTTP on 80 (redirecting to HTTPS). */
  listeners?: Array<ApplicationLoadBalancerListener>;
  /** Name of a `web-app-firewall` resource to protect this load balancer from common web exploits. */
  useFirewall?: string;
};

/** Union choices used by the properties above. */
type ApplicationLoadBalancerCustomDomains =
  | string[]
  | DomainConfiguration[];
```

## Property: `alarms`

- Required: no
- Type: `Array<ApplicationLoadBalancerAlarm>`

Alarms for this load balancer (merged with global alarms from the Stacktape Console).

## Property: `cdn`

- Required: no
- Type: `ApplicationLoadBalancerCdnConfiguration`

Put a CDN (CloudFront) in front of this load balancer for caching and lower latency worldwide.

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

## Property: `disabledGlobalAlarms`

- Required: no
- Type: `Array<string>`

Global alarm names to exclude from this load balancer.

## Property: `interface`

- Required: no
- Type: `string: "internal" | "internet"`
- Default: `internet`

`internet` (public) or `internal` (VPC-only). Internal ALBs are not reachable from the internet.

## Property: `listeners`

- Required: no
- Type: `Array<ApplicationLoadBalancerListener>`

Custom listeners (port + protocol). Defaults to HTTPS on 443 + HTTP on 80 (redirecting to HTTPS).

## Property: `useFirewall`

- Required: no
- Type: `string`

Name of a `web-app-firewall` resource to protect this load balancer from common web exploits.
