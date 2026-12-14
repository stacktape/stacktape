# CustomRuleGroupProps API Reference

Resource type: `web-app-firewall`

## TypeScript definition

```typescript
type CustomRuleGroupProps = {
  /** ARN of the custom WAF rule group. */
  arn: string;
  name: string;
  /** Evaluation order. Lower = evaluated first. Must be unique across all rules. */
  priority: number;
  /** Disable CloudWatch metrics for this rule. */
  disableMetrics?: boolean;
  /** `None` = apply normally, `Count` = log matches without blocking (dry-run mode). */
  overrideAction?: "Count" | "None";
  /** Save samples of requests matching this rule for inspection in the WAF console. */
  sampledRequestsEnabled?: boolean;
};
```

## Property: `arn`

- Required: yes
- Type: `string`

ARN of the custom WAF rule group.

## Property: `name`

- Required: yes
- Type: `string`

## Property: `priority`

- Required: yes
- Type: `number`

Evaluation order. Lower = evaluated first. Must be unique across all rules.

## Property: `disableMetrics`

- Required: no
- Type: `boolean`
- Default: `false`

Disable CloudWatch metrics for this rule.

## Property: `overrideAction`

- Required: no
- Type: `string: "Count" | "None"`

`None` = apply normally, `Count` = log matches without blocking (dry-run mode).

## Property: `sampledRequestsEnabled`

- Required: no
- Type: `boolean`
- Default: `false`

Save samples of requests matching this rule for inspection in the WAF console.
