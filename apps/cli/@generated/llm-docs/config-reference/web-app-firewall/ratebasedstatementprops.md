# RateBasedStatementProps API Reference

Resource type: `web-app-firewall`

## TypeScript definition

```typescript
import type { ForwardedIPConfig } from 'stacktape';

type RateBasedStatementProps = {
  /** Max requests per IP in a 5-minute window. Range: 100–20,000,000. Exceeding triggers the `action`. */
  limit: number;
  name: string;
  /** Evaluation order. Lower = evaluated first. Must be unique across all rules. */
  priority: number;
  /** What to do when the rate limit is exceeded. */
  action?: "Allow" | "Block" | "Captcha" | "Challenge" | "Count";
  /** `IP` = direct client IP, `FORWARDED_IP` = IP from a header (e.g., `X-Forwarded-For` behind a proxy). */
  aggregateBasedOn?: "FORWARDED_IP" | "IP";
  /** Disable CloudWatch metrics for this rule. */
  disableMetrics?: boolean;
  /** Header and fallback settings when using `FORWARDED_IP` aggregation. */
  forwardedIPConfig?: ForwardedIPConfig;
  /** Save samples of requests matching this rule for inspection in the WAF console. */
  sampledRequestsEnabled?: boolean;
};
```

## Property: `limit`

- Required: yes
- Type: `number`

Max requests per IP in a 5-minute window. Range: 100–20,000,000. Exceeding triggers the `action`.

## Property: `name`

- Required: yes
- Type: `string`

## Property: `priority`

- Required: yes
- Type: `number`

Evaluation order. Lower = evaluated first. Must be unique across all rules.

## Property: `action`

- Required: no
- Type: `string: "Allow" | "Block" | "Captcha" | "Challenge" | "Count"`
- Default: `Block`

What to do when the rate limit is exceeded.

`Block`: Return 403 (most common for rate limiting).
`Count`: Log only, don't block (useful for testing thresholds).
`Captcha`/`Challenge`: Verify the client is human.

## Property: `aggregateBasedOn`

- Required: no
- Type: `string: "FORWARDED_IP" | "IP"`

`IP` = direct client IP, `FORWARDED_IP` = IP from a header (e.g., `X-Forwarded-For` behind a proxy).

## Property: `disableMetrics`

- Required: no
- Type: `boolean`
- Default: `false`

Disable CloudWatch metrics for this rule.

## Property: `forwardedIPConfig`

- Required: no
- Type: `ForwardedIPConfig`

Header and fallback settings when using `FORWARDED_IP` aggregation.

## Property: `sampledRequestsEnabled`

- Required: no
- Type: `boolean`
- Default: `false`

Save samples of requests matching this rule for inspection in the WAF console.
