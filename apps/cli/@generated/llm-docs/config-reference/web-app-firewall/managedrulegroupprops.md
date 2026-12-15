# ManagedRuleGroupProps API Reference

Resource type: `web-app-firewall`

## TypeScript definition

```typescript
type ManagedRuleGroupProps = {
  name: string;
  /** Evaluation order. Lower = evaluated first. Must be unique across all rules. */
  priority: number;
  /** Vendor name (e.g., `AWS` for AWS-managed rules). */
  vendorName: string;
  /** Disable CloudWatch metrics for this rule. */
  disableMetrics?: boolean;
  /** Rules within this group to skip (by rule name). Useful for disabling false positives. */
  excludedRules?: Array<string>;
  /** `None` = apply normally, `Count` = log matches without blocking (dry-run mode). */
  overrideAction?: "Count" | "None";
  /** Save samples of requests matching this rule for inspection in the WAF console. */
  sampledRequestsEnabled?: boolean;
};
```

## Property: `name`

- Required: yes
- Type: `string`

## Property: `priority`

- Required: yes
- Type: `number`

Evaluation order. Lower = evaluated first. Must be unique across all rules.

## Property: `vendorName`

- Required: yes
- Type: `string`

Vendor name (e.g., `AWS` for AWS-managed rules).

## Property: `disableMetrics`

- Required: no
- Type: `boolean`
- Default: `false`

Disable CloudWatch metrics for this rule.

## Property: `excludedRules`

- Required: no
- Type: `Array<string>`

Rules within this group to skip (by rule name). Useful for disabling false positives.

## Property: `overrideAction`

- Required: no
- Type: `string: "Count" | "None"`

`None` = apply normally, `Count` = log matches without blocking (dry-run mode).

## Property: `sampledRequestsEnabled`

- Required: no
- Type: `boolean`
- Default: `false`

Save samples of requests matching this rule for inspection in the WAF console.
