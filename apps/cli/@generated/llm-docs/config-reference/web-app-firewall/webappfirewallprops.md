# WebAppFirewallProps API Reference

Resource type: `web-app-firewall`

## TypeScript definition

```typescript
import type { CustomResponseBodies, CustomRuleGroup, ManagedRuleGroup, RateBasedStatement } from 'stacktape';

type WebAppFirewallProps = {
  /** `cdn` for CloudFront-attached resources, `regional` for ALBs, User Pools, or direct API Gateways. */
  scope: "cdn" | "regional";
  /** Seconds a solved CAPTCHA stays valid before requiring re-verification. */
  captchaImmunityTime?: number;
  /** Seconds a solved challenge stays valid before requiring re-verification. */
  challengeImmunityTime?: number;
  /** Custom response bodies for `Block` actions. Map of key → content type + body. */
  customResponseBodies?: CustomResponseBodies;
  /** What happens when no rule matches a request. */
  defaultAction?: "Allow" | "Block";
  /** Disable CloudWatch metrics for the firewall. */
  disableMetrics?: boolean;
  /** Firewall rules: managed rule groups (AWS presets), custom rule groups, or rate-based rules. */
  rules?: Array<WebAppFirewallRules>;
  /** Save samples of matched requests for inspection in the AWS WAF console. */
  sampledRequestsEnabled?: boolean;
  /** Domains accepted in WAF tokens. Enables token sharing across multiple protected websites. */
  tokenDomains?: Array<string>;
};

/** Union choices used by the properties above. */
type WebAppFirewallRules =
  | ManagedRuleGroup
  | CustomRuleGroup
  | RateBasedStatement;
```

## Property: `scope`

- Required: yes
- Type: `string: "cdn" | "regional"`

`cdn` for CloudFront-attached resources, `regional` for ALBs, User Pools, or direct API Gateways.

## Property: `captchaImmunityTime`

- Required: no
- Type: `number`
- Default: `300`

Seconds a solved CAPTCHA stays valid before requiring re-verification.

## Property: `challengeImmunityTime`

- Required: no
- Type: `number`
- Default: `300`

Seconds a solved challenge stays valid before requiring re-verification.

## Property: `customResponseBodies`

- Required: no
- Type: `CustomResponseBodies`

Custom response bodies for `Block` actions. Map of key → content type + body.

## Property: `defaultAction`

- Required: no
- Type: `string: "Allow" | "Block"`
- Default: `Allow`

What happens when no rule matches a request.

**`Allow`** (recommended): Allow all traffic, block only what rules catch.
**`Block`**: Block all traffic, allow only what rules explicitly permit (returns 403).

## Property: `disableMetrics`

- Required: no
- Type: `boolean`
- Default: `false`

Disable CloudWatch metrics for the firewall.

## Property: `rules`

- Required: no
- Type: `Array<managed-rule-group | custom-rule-group | rate-based-rule>`

Firewall rules: managed rule groups (AWS presets), custom rule groups, or rate-based rules.

If omitted, Stacktape uses `AWSManagedRulesCommonRuleSet` + `AWSManagedRulesKnownBadInputsRuleSet` by default.

Choices:
- `managed-rule-group` (`ManagedRuleGroup`) — Check requests against rules maintained by AWS or a vendor.. Properties: `vendorName: string`, `excludedRules?: Array<string>`, `overrideAction?: string: "Count" | "None"`, `priority: number`, `name: string`, `disableMetrics?: boolean`, `sampledRequestsEnabled?: boolean`.
- `custom-rule-group` (`CustomRuleGroup`) — Check requests against a rule group you created in AWS WAF.. Properties: `arn: string`, `overrideAction?: string: "Count" | "None"`, `priority: number`, `name: string`, `disableMetrics?: boolean`, `sampledRequestsEnabled?: boolean`.
- `rate-based-rule` (`RateBasedStatement`) — Limit the number of requests from one IP address in a 5-minute window.. Properties: `limit: number`, `aggregateBasedOn?: string: "FORWARDED_IP" | "IP"`, `forwardedIPConfig?: ForwardedIPConfig`, `action?: string: "Allow" | "Block" | "Captcha" | "Challenge" | "Count"`, `priority: number`, `name: string`, `disableMetrics?: boolean`, `sampledRequestsEnabled?: boolean`.

## Property: `sampledRequestsEnabled`

- Required: no
- Type: `boolean`
- Default: `false`

Save samples of matched requests for inspection in the AWS WAF console.

## Property: `tokenDomains`

- Required: no
- Type: `Array<string>`

Domains accepted in WAF tokens. Enables token sharing across multiple protected websites.
