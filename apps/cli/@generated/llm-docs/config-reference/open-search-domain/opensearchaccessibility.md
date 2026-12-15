# OpenSearchAccessibility API Reference

Resource type: `open-search-domain`

## TypeScript definition

```typescript
type OpenSearchAccessibility = {
  /** How the domain can be reached. */
  accessibilityMode: "internet" | "scoping-workloads-in-vpc" | "vpc";
};
```

## Property: `accessibilityMode`

- Required: yes
- Type: `string: "internet" | "scoping-workloads-in-vpc" | "vpc"`
- Default: `internet`

How the domain can be reached.

**`internet`**: Accessible from anywhere (still requires IAM credentials).
**`vpc`**: Only accessible from resources inside your VPC (functions with `joinDefaultVpc: true`, containers, batch jobs).
**`scoping-workloads-in-vpc`**: Like `vpc`, but also requires security-group access via `connectTo`.

**Cannot be changed after creation** — switching between internet and VPC modes requires a new domain.
