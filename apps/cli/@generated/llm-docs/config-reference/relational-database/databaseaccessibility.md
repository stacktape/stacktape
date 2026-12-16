# DatabaseAccessibility API Reference

Resource type: `relational-database`

## TypeScript definition

```typescript
type DatabaseAccessibility = {
  /** Controls who can connect to your database. */
  accessibilityMode: "internet" | "scoping-workloads-in-vpc" | "vpc" | "whitelisted-ips-only";
  /** Remove the database's public IP entirely (VPC-only access). */
  forceDisablePublicIp?: boolean;
  /** IP addresses or CIDR ranges allowed to connect (e.g., `203.0.113.50/32`). */
  whitelistedIps?: Array<string>;
};
```

## Property: `accessibilityMode`

- Required: yes
- Type: `string: "internet" | "scoping-workloads-in-vpc" | "vpc" | "whitelisted-ips-only"`
- Default: `internet`

Controls who can connect to your database.

**`internet`** (default) allows connections from any IPv4 address.
**`vpc`** allows traffic from the VPC.
**`scoping-workloads-in-vpc`** allows traffic from workloads that list the database in `connectTo`.
**`whitelisted-ips-only`** allows traffic only from addresses in `whitelistedIps`.

`whitelistedIps` adds access in every mode. Direct internet access also requires a public IP.
The `require-vpc-databases` guardrail requires `vpc` or `scoping-workloads-in-vpc`, including for Aurora Serverless v2.

## Property: `forceDisablePublicIp`

- Required: no
- Type: `boolean`

Remove the database's public IP entirely (VPC-only access).

For Aurora, this can only be set at creation time and cannot be changed later.

## Property: `whitelistedIps`

- Required: no
- Type: `Array<string>`

IP addresses or CIDR ranges allowed to connect (e.g., `203.0.113.50/32`).

In `vpc`/`scoping-workloads-in-vpc`: adds external IPs on top of VPC access (e.g., your office).
In `whitelisted-ips-only`: only these IPs can connect.
No effect in `internet` mode.
