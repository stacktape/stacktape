# RateBasedStatementProps API Reference

Resource type: `web-app-firewall`

## TypeScript definition

```typescript
import type { ForwardedIPConfig } from 'stacktape';

type RateBasedStatementProps = {
  /** Request limit per IP over five minutes, from 10 to 2,000,000,000. */
  limit: number;
  name: string;
  /** Evaluation order. Lower = evaluated first. Must be unique across all rules. */
  priority: number;
  /** Action when the rate limit is exceeded. AWS WAF rejects `Allow` for rate-based rules. */
  action?: "Allow" | "Block" | "Captcha" | "Challenge" | "Count";
  /** Set this explicitly. AWS WAF requires `IP` for the direct client address or `FORWARDED_IP` for the first address in a header. */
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

Request limit per IP over five minutes, from 10 to 2,000,000,000.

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

Action when the rate limit is exceeded. AWS WAF rejects `Allow` for rate-based rules.

`Block`: Return 403 (most common for rate limiting).
`Count`: Log only, don't block (useful for testing thresholds).
`Captcha`/`Challenge`: Verify the client is human.

## Property: `aggregateBasedOn`

- Required: no
- Type: `string: "FORWARDED_IP" | "IP"`

Set this explicitly. AWS WAF requires `IP` for the direct client address or `FORWARDED_IP` for the first address in a header.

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
