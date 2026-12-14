# NetworkLoadBalancer API Reference

TCP/TLS load balancer for non-HTTP traffic (MQTT, game servers, custom protocols).

Resource type: `network-load-balancer`

## TypeScript definition

```typescript
import type { NetworkLoadBalancerProps } from 'stacktape';

type NetworkLoadBalancer = {
  properties: NetworkLoadBalancerProps;
  /** Escape hatch to modify the underlying CloudFormation resources Stacktape creates. */
  overrides?: unknown;
};
```

## Property: `properties`

- Required: yes
- Type: `NetworkLoadBalancerProps`

## Property: `overrides`

- Required: no
- Type: `unknown`

Escape hatch to modify the underlying CloudFormation resources Stacktape creates.

Each key is the logical ID of one of the resource's CloudFormation child resources, as it appears in the template
(`stacktape synth` writes it). Each path inside it is relative to that child resource's `Properties`: write
`StorageEncrypted`, not `Properties.StorageEncrypted`. Use dot-notation for nested properties.

For example, to reach `Resources.MainTableGlobalTable.Properties.TimeToLiveSpecification.Enabled` in the
synthesized template, use the logical ID `MainTableGlobalTable` and the path `TimeToLiveSpecification.Enabled`.
