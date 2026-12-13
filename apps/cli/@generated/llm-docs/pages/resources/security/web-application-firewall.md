# Web Application Firewall

A Stacktape web application firewall (WAF) creates an AWS WAFv2 web ACL to filter HTTP/HTTPS traffic before it reaches your load balancers, auth pools, or CloudFront distributions. When you omit `rules`, Stacktape applies two AWS-managed rule groups (`AWSManagedRulesCommonRuleSet` and `AWSManagedRulesKnownBadInputsRuleSet`) by default.

[AWS WAF pay-as-you-go pricing](https://aws.amazon.com/waf/pricing/) through January 2027 starts at $5 per month per web ACL, $1 per month per rule or rule group, and $0.60 per million requests inspected. Premium protections can cost extra.

## When to use

Use a WAF on public endpoints that handle untrusted traffic:

- **[Application Load Balancers](/resources/networking/application-load-balancer) and [web services](/resources/compute/web-service):** protect against SQL injection, XSS, and request flooding with a `regional` firewall (or a `cdn` firewall when fronted by CloudFront).
- **[User auth pools](/resources/security/user-auth-pool#firewall):** attach a `regional` firewall to inspect requests to Cognito endpoints and add per-IP rate limiting.
- **CloudFront-attached resources:** protect [static hosting](/resources/frontend/static-hosting), SSR web apps, and CDN-enabled [buckets](/resources/storage/s3-bucket), [ALBs](/resources/networking/application-load-balancer), [HTTP API Gateways](/resources/networking/http-api-gateway), or [Lambda functions](/resources/compute/lambda-function) at the edge with a `cdn` firewall.
- **Rate limiting:** cap requests per IP in a 5-minute window to block scraping or abuse.

## When NOT to use

- **Internal-only services:** a [private service](/resources/compute/private-service) or [worker service](/resources/compute/worker-service) with no public endpoint gets no benefit from a WAF.
- **Low-traffic side projects:** the monthly cost may not be worth it when API Gateway throttling and AWS Shield Standard (free Layer 3/4 protection on all AWS accounts) are enough.
- **Layer 3/4 network filtering:** AWS WAF inspects HTTP/HTTPS (Layer 7) only. It does not replace security groups, NACLs, or Shield.
- **[Network Load Balancers](/resources/networking/network-load-balancer) or direct [HTTP API Gateways](/resources/networking/http-api-gateway):** NLBs run at Layer 4 and do not support WAF. AWS HTTP API Gateways only support WAF through CloudFront (`cdn.useFirewall` with `scope: 'cdn'`), not regional WAF.

## Basic example

Setting only `scope` creates a WAF with `defaultAction: 'Allow'` and two AWS-managed rule groups (`AWSManagedRulesCommonRuleSet` and `AWSManagedRulesKnownBadInputsRuleSet`):


Example (TypeScript):

```typescript
import { defineConfig, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'regional'
  });

  return {
    resources: { firewall }
  };
});
```


`scope` is required and determines which AWS layer the firewall protects: `'regional'` for ALBs, ALB-backed web services, and user auth pools, or `'cdn'` for CloudFront distributions.

## Scope

Choose the scope that matches your attachment target. You cannot change `scope` on an already deployed firewall; create a new firewall resource instead.

| Scope | What it protects | Supported targets |
|---|---|---|
| `regional` | Regional AWS resources in your stack's region | [Application Load Balancers](/resources/networking/application-load-balancer), [web services](/resources/compute/web-service) (ALB-backed), [user auth pools](/resources/security/user-auth-pool) |
| `cdn` | CloudFront distributions at edge locations worldwide | [Static hosting](/resources/frontend/static-hosting), SSR web apps (`NextjsWeb`, `AstroWeb`, `NuxtWeb`, `RemixWeb`, `SvelteKitWeb`, `SolidStartWeb`, `TanStackWeb`), and CDN-enabled [buckets](/resources/storage/s3-bucket), [ALBs](/resources/networking/application-load-balancer), [HTTP API Gateways](/resources/networking/http-api-gateway), [Lambda functions](/resources/compute/lambda-function), and [web services](/resources/compute/web-service) |

AWS WAF requires CloudFront web ACLs to live in `us-east-1`. Stacktape handles this automatically: a `scope: 'cdn'` firewall is created in `us-east-1` even when your stack is deployed in another region.

A `regional` firewall inspects traffic once it reaches the ALB or Cognito pool in your region. A `cdn` firewall inspects requests at CloudFront edge locations before they reach your origin. A scope mismatch can cause deployment to fail.

## Rules

Three rule types are supported: managed rule groups, rate-based rules, and custom rule groups. When `rules` is omitted, Stacktape applies `AWSManagedRulesCommonRuleSet` (priority `0`) and `AWSManagedRulesKnownBadInputsRuleSet` (priority `1`). If you set `rules`, list every rule group you want enforced because Stacktape does not append the defaults to a custom list.

Every rule requires a unique `priority` (lower numbers run first) and a `name`. For managed rule groups, `name` must match the AWS or Marketplace rule group name paired with `vendorName`.

### Managed rule groups

Managed rule groups are pre-built rule sets maintained by AWS or AWS Marketplace vendors for categories such as XSS, SQL injection, IP reputation, and bot control.


Example (TypeScript):

```typescript
import { defineConfig, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'regional',
    rules: [
      {
        type: 'managed-rule-group',
        properties: {
          name: 'AWSManagedRulesCommonRuleSet',
          vendorName: 'AWS',
          priority: 1
        }
      },
      {
        type: 'managed-rule-group',
        properties: {
          name: 'AWSManagedRulesKnownBadInputsRuleSet',
          vendorName: 'AWS',
          priority: 2
        }
      },
      {
        type: 'managed-rule-group',
        properties: {
          name: 'AWSManagedRulesSQLiRuleSet',
          vendorName: 'AWS',
          priority: 3
        }
      }
    ]
  });

  return {
    resources: { firewall }
  };
});
```


For AWS-managed rule groups, set `vendorName` to `'AWS'`. For non-AWS managed rule groups, provide the vendor name expected by AWS WAF.

**Commonly used AWS-managed rule groups:**

| Rule group | Purpose |
|---|---|
| `AWSManagedRulesCommonRuleSet` | General protection: XSS, path traversal, file inclusion, size constraints |
| `AWSManagedRulesKnownBadInputsRuleSet` | Known-bad request patterns and exploit payloads |
| `AWSManagedRulesSQLiRuleSet` | SQL injection patterns in query strings, body, cookies, headers |
| `AWSManagedRulesAmazonIpReputationList` | IPs flagged by Amazon threat intelligence |
| `AWSManagedRulesBotControlRuleSet` | Bot detection and categorization (additional per-request pricing) |


> **Tip:** AWS updates managed rule group contents independently of Stacktape releases. Verify detailed rule coverage in the [AWS WAF managed rule group documentation](https://docs.aws.amazon.com/waf/latest/developerguide/aws-managed-rule-groups-list.html).


**Disabling individual rules:** if a managed rule causes false positives, add its name to `excludedRules` instead of removing the whole group. You can find rule names in the AWS WAF console's sampled requests view or in the AWS documentation.

**Dry-run mode:** set `overrideAction: 'Count'` to count matches without blocking while testing a new rule group, then switch back to `'None'` (the default) to enforce it.

### Rate-based rules

Rate-based rules apply an approximate per-IP limit over a rolling five-minute window (default action: `'Block'`).


Example (TypeScript):

```typescript
import { defineConfig, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'regional',
    rules: [
      {
        type: 'managed-rule-group',
        properties: {
          name: 'AWSManagedRulesCommonRuleSet',
          vendorName: 'AWS',
          priority: 1
        }
      },
      {
        type: 'rate-based-rule',
        properties: {
          name: 'rateLimiter',
          priority: 10,
          limit: 2000,
          aggregateBasedOn: 'IP',
          action: 'Block'
        }
      }
    ]
  });

  return {
    resources: { firewall }
  };
});
```


[AWS WAF accepts](https://docs.aws.amazon.com/waf/latest/APIReference/API_RateBasedStatement.html) a `limit` of 10 to 2,000,000,000 requests per evaluation window. Stacktape uses the five-minute default, so `2000` is roughly 6–7 requests per second. Test with `action: 'Count'` before enforcing `'Block'`.

Use `'Block'` (the default, returns 403), `'Count'` (count matches), `'Captcha'` (show a CAPTCHA), or `'Challenge'` (silent browser check). [AWS WAF rejects `'Allow'` for rate-based rules](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based-request-limiting.html).

Set `aggregateBasedOn` explicitly to `'IP'` for the direct client IP or `'FORWARDED_IP'` for the first IP in a proxy header. If you omit `forwardedIPConfig` with `'FORWARDED_IP'`, Stacktape uses `headerName: 'X-Forwarded-For'` and `fallbackBehavior: 'NO_MATCH'`. The [fallback](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-forwarded-ip-address.html) applies to malformed IPs. AWS WAF skips the rule entirely when the header is missing.

### Custom rule groups

Custom rule groups reference an existing AWS WAF rule group by ARN, such as one created in the AWS Console or shared by another team.


Example (TypeScript):

```typescript
import { defineConfig, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'regional',
    rules: [
      {
        type: 'custom-rule-group',
        properties: {
          name: 'teamSharedRules',
          priority: 5,
          overrideAction: 'None',
          arn: 'arn:aws:wafv2:eu-west-1:123456789012:regional/rulegroup/my-shared-rules/abc123'
        }
      }
    ]
  });

  return {
    resources: { firewall }
  };
});
```


Set `overrideAction` explicitly on custom rule groups. Use `'Count'` to test or `'None'` to enforce the group's actions.

## Default action

`defaultAction` decides what happens to requests that match no rule:

- **`'Allow'` (default):** traffic passes unless a rule blocks it (blocklist mode). Keep this for most applications.
- **`'Block'`:** requests return 403 unless a rule explicitly allows them (allowlist mode).

## Attaching to resources

Define the firewall as its own resource, then reference its name from the target resource. The firewall's `scope` must match the target.

### Regional attachment

Set `useFirewall: '<firewallName>'` on a regional target using a `scope: 'regional'` firewall:

| Target | Property | Notes |
|---|---|---|
| [Application Load Balancer](/resources/networking/application-load-balancer) | `useFirewall` | Protects all traffic routed through the ALB |
| [Web service](/resources/compute/web-service) | `useFirewall` | Protects an ALB-backed web service directly |
| [User Auth Pool](/resources/security/user-auth-pool#firewall) | `useFirewall` | Apply the linked example's `ResourceArn` override so the association receives the pool ARN. |

### CDN attachment

Use a `scope: 'cdn'` firewall for CloudFront distributions:

- On [buckets](/resources/storage/s3-bucket), [ALBs](/resources/networking/application-load-balancer), [HTTP API Gateways](/resources/networking/http-api-gateway), [Lambda functions](/resources/compute/lambda-function), and [web services](/resources/compute/web-service) with CDN enabled, set `cdn.useFirewall`.
- On [static hosting](/resources/frontend/static-hosting) and SSR web apps (`NextjsWeb`, `AstroWeb`, `NuxtWeb`, `RemixWeb`, `SvelteKitWeb`, `SolidStartWeb`, `TanStackWeb`), set top-level `useFirewall`.


> **Warning:** The firewall's `scope` must match how it is attached. A `regional` firewall cannot attach to a CloudFront distribution, and a `cdn` firewall cannot attach directly to a regional ALB, web service, or user auth pool.


## Custom response bodies

AWS WAF returns a generic 403 response by default. The following example shows the `customResponseBodies` syntax, but Stacktape currently ignores this setting.


Example (TypeScript):

```typescript
import { defineConfig, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'regional',
    customResponseBodies: {
      blockedResponse: {
        contentType: 'application/json',
        content: '{"error": "Request blocked by firewall", "code": "WAF_BLOCKED"}'
      }
    }
  });

  return {
    resources: { firewall }
  };
});
```


Each entry maps a key to a `contentType` and `content`. Stacktape doesn't send `customResponseBodies` or `tokenDomains` to AWS WAF, and its rules have no response body selector. For custom block responses, define an `AWS::WAFv2::WebACL` via [raw CloudFormation resources](/resources/advanced/raw-cloudformation-resources).

## CAPTCHA and challenge immunity

When a `'Captcha'` or `'Challenge'` rule triggers, AWS WAF issues a token after the client passes verification so they are not challenged again during the immunity window:

- **`captchaImmunityTime`:** seconds a solved CAPTCHA stays valid (default: `300`, 5 minutes).
- **`challengeImmunityTime`:** seconds a solved silent challenge stays valid (default: `300`, 5 minutes).

## Metrics and request sampling

CloudWatch metrics are enabled by default at both the firewall and rule level (`disableMetrics` defaults to `false`). Leave metrics enabled in production so you can see rule hits and blocked traffic.

Request sampling (`sampledRequestsEnabled`) saves samples of matched requests for inspection in the AWS WAF console. At the firewall level, `sampledRequestsEnabled` defaults to `true`; on individual rules, it defaults to `false` (set `sampledRequestsEnabled: true` on a rule to inspect samples for that rule).

## Referenceable parameters


## Referenceable Parameters: `web-app-firewall`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `arn` | Arn of the `web-app-firewall`. | `$ResourceParam("<<resource-name>>", "arn")` |
| `scope` | Scope of the `web-app-firewall` (`regional` or `cdn`). | `$ResourceParam("<<resource-name>>", "scope")` |


Use [`$ResourceParam`](/configuration/directives) (for example, `$ResourceParam('firewall', 'arn')`) to pass the WAF ARN into [CloudFormation overrides](/configuration/overrides-and-escape-hatches) or [stack outputs](/configuration/variables-and-reuse).

## API Reference


### Definition: `WebAppFirewallProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/web-app-firewall` with definition name `WebAppFirewallProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `scope` | yes | `string: "cdn" \| "regional"` | - |
| `captchaImmunityTime` | no | `number` | `300` |
| `challengeImmunityTime` | no | `number` | `300` |
| `customResponseBodies` | no | `CustomResponseBodies` | - |
| `defaultAction` | no | `string: "Allow" \| "Block"` | `Allow` |
| `disableMetrics` | no | `boolean` | `false` |
| `rules` | no | `Array<managed-rule-group \| custom-rule-group \| rate-based-rule>` | - |
| `sampledRequestsEnabled` | no | `boolean` | `true` |
| `tokenDomains` | no | `Array<string>` | - |


## FAQ

### What rules does Stacktape apply by default?

When `rules` is omitted, Stacktape applies `AWSManagedRulesCommonRuleSet` and `AWSManagedRulesKnownBadInputsRuleSet`. If you define `rules`, include every rule group you want enforced; Stacktape does not add the defaults automatically.

### How much does AWS WAF cost?

Through January 2027, the default web ACL and two managed rule groups cost about $7 per month before requests. AWS lists a different pricing model from February 2027. See [AWS WAF pricing](https://aws.amazon.com/waf/pricing/) and [managing costs](/managing-costs/overview).

### What's the difference between regional and cdn scope?

A `regional` firewall inspects traffic in your stack's AWS region on an ALB, ALB-backed web service, or user auth pool. A `cdn` firewall inspects traffic at CloudFront edge locations before requests reach your origin, and works with static hosting, SSR web apps, and CDN-enabled buckets, ALBs, HTTP API Gateways, Lambda functions, and web services.

### How do I test WAF rules without blocking real traffic?

Set `overrideAction: 'Count'` on managed or custom rule groups, or `action: 'Count'` on rate-based rules. Enable `sampledRequestsEnabled: true` on the rules you are testing to review matched requests in the AWS WAF console before switching to `'None'` or `'Block'`.

### Can I use third-party managed rule groups from AWS Marketplace?

Yes. Subscribe to the rule group in the AWS Marketplace, then reference it with `type: 'managed-rule-group'`, `vendorName`, and `name`. Marketplace rule groups carry additional vendor subscription fees.

### How do I handle false positives from managed rule groups?

Enable `sampledRequestsEnabled: true` on the managed rule group to see which rule is matching legitimate requests in the AWS WAF console, then add that rule's name to `excludedRules`.

### Why is my CloudFront-attached firewall failing to deploy?

Check that the firewall uses `scope: 'cdn'` and is attached to a CloudFront-backed target (via `cdn.useFirewall` or top-level `useFirewall` on static hosting and SSR web resources). CloudFront requires a `cdn` firewall. Stacktape rejects changes to `scope` on a deployed firewall. You do not need to deploy your stack in `us-east-1`: Stacktape automatically creates `cdn`-scoped firewalls in `us-east-1`.
