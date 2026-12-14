# MongoDbAtlasAccessibility API Reference

Resource type: `mongo-db-atlas-cluster`

## TypeScript definition

```typescript
type MongoDbAtlasAccessibility = {
  /** Network access mode. */
  accessibilityMode: "internet" | "scoping-workloads-in-vpc" | "vpc" | "whitelisted-ips-only";
  /** IP addresses or CIDR ranges allowed to access the cluster (e.g., your office IP). */
  whitelistedIps?: Array<string>;
};
```

## Property: `accessibilityMode`

- Required: yes
- Type: `string: "internet" | "scoping-workloads-in-vpc" | "vpc" | "whitelisted-ips-only"`
- Default: `internet`

Network access mode.

**`internet`**: Accessible from anywhere (credentials still required).
**`vpc`**: Only from resources in your VPC + any `whitelistedIps`.
**`scoping-workloads-in-vpc`**: Like `vpc`, but also requires security-group access via `connectTo`.
**`whitelisted-ips-only`**: Only from IP addresses listed in `whitelistedIps`.

## Property: `whitelistedIps`

- Required: no
- Type: `Array<string>`

IP addresses or CIDR ranges allowed to access the cluster (e.g., your office IP).

No effect in `internet` mode. In `vpc`/`scoping-workloads-in-vpc`, adds access for IPs outside the VPC.
In `whitelisted-ips-only`, these are the only IPs that can connect.
