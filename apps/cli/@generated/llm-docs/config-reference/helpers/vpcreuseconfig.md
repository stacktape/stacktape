# VpcReuseConfig API Reference

## TypeScript definition

```typescript
type VpcReuseConfig = {
  /** Project name of the stack whose VPC you want to share. */
  projectName?: string;
  /** Stage of the stack whose VPC you want to share. */
  stage?: string;
  /** Direct VPC ID to reuse (e.g., `vpc-1234567890abcdef0`). */
  vpcId?: string;
};
```

## Property: `projectName`

- Required: no
- Type: `string`

Project name of the stack whose VPC you want to share.

Must be used together with `stage`. Cannot be combined with `vpcId`.

## Property: `stage`

- Required: no
- Type: `string`

Stage of the stack whose VPC you want to share.

Must be used together with `projectName`. Cannot be combined with `vpcId`.

## Property: `vpcId`

- Required: no
- Type: `string`

Direct VPC ID to reuse (e.g., `vpc-1234567890abcdef0`).

Use this to connect to a VPC not managed by Stacktape. Cannot be combined
with `projectName`/`stage`.

The VPC must use a private CIDR range (10.x, 172.16-31.x, or 192.168.x)
and have at least 3 public subnets (subnets with a route to an Internet Gateway).
