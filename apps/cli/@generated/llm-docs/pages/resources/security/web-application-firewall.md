# Web Application Firewall

A Stacktape `WebAppFirewall` creates an AWS WAFv2 web ACL to filter HTTP/HTTPS traffic before it reaches your load balancers, auth pools, or CloudFront distributions. When `rules` is omitted, Stacktape applies two AWS-managed rule groups by default (`AWSManagedRulesCommonRuleSet` and `AWSManagedRulesKnownBadInputsRuleSet`).

[AWS WAF pay-as-you-go pricing](https://aws.amazon.com/waf/pricing/) through January 2027 starts at $5/month per web ACL, $1/month per rule or rule group, and $0.60 per million requests inspected. Premium protections cost extra.

## When to use

- **Public [ALBs](/resources/networking/application-load-balancer) and [web services](/resources/compute/web-service):** block SQL injection, XSS, and flooding with a `regional` firewall (or a `cdn` firewall behind CloudFront).
- **[User auth pools](/resources/security/user-auth-pool#firewall):** rate-limit and filter requests to Cognito endpoints with a `regional` firewall.
- **CloudFront-fronted resources:** protect [static hosting](/resources/frontend/static-hosting), SSR apps, and CDN-enabled [buckets](/resources/storage/s3-bucket), [ALBs](/resources/networking/application-load-balancer), [HTTP API Gateways](/resources/networking/http-api-gateway), or [Lambda functions](/resources/compute/lambda-function) at the edge with a `cdn` firewall.
- **Rate limiting:** cap per-IP requests over a rolling 5-minute window to stop scraping or abuse.

## When NOT to use

- **Internal services:** [private services](/resources/compute/private-service) and [worker services](/resources/compute/worker-service) have no public endpoint.
- **Low-traffic side projects:** API Gateway throttling and free AWS Shield Standard (Layer 3/4) are often enough without the monthly WAF fee.
- **Layer 3/4 filtering:** AWS WAF inspects HTTP/HTTPS (Layer 7) only. It does not replace security groups, NACLs, or Shield.
- **[Network Load Balancers](/resources/networking/network-load-balancer) or direct [HTTP API Gateways](/resources/networking/http-api-gateway):** NLBs run at Layer 4 and do not support WAF. HTTP API Gateways only support WAF through CloudFront (`cdn.useFirewall` with `scope: 'cdn'`).

## Basic example

Setting only `scope` creates a firewall with `defaultAction: 'Allow'` and the two default AWS-managed rule groups:


Example (TypeScript):

```typescript
import { defineConfig, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'regional'
  });

  return {
    resources: {
      firewall
    }
  };
});
```


## Scope

`scope` is required and cannot be changed on an already deployed firewall (create a new firewall resource instead).

| Scope | Deployed in | Supported targets |
|---|---|---|
| `regional` | Your stack's region | [Application Load Balancers](/resources/networking/application-load-balancer), ALB-backed [web services](/resources/compute/web-service), [user auth pools](/resources/security/user-auth-pool) |
| `cdn` | `us-east-1` automatically (AWS requirement for CloudFront) | [Static hosting](/resources/frontend/static-hosting), SSR web apps (`NextjsWeb`, `AstroWeb`, `NuxtWeb`, `RemixWeb`, `SvelteKitWeb`, `SolidStartWeb`, `TanStackWeb`), and CDN-enabled [buckets](/resources/storage/s3-bucket), [ALBs](/resources/networking/application-load-balancer), [HTTP API Gateways](/resources/networking/http-api-gateway), [Lambda functions](/resources/compute/lambda-function), and [web services](/resources/compute/web-service) |

The scope decides where requests are stopped. A `cdn` firewall filters at CloudFront, before the request reaches your region; a `regional` one stands at the load balancer or user pool itself. An HTTP API takes only the first:


> Picture: A firewall with scope cdn, deployed in us-east-1, filters requests at CloudFront, in front of a static site and an HTTP API. A firewall with scope regional, deployed in eu-west-1, filters requests at an application load balancer and a user auth pool.


## Rules

Stacktape supports three rule types: managed rule groups, rate-based rules, and custom rule groups. Omitting `rules` applies `AWSManagedRulesCommonRuleSet` (priority `0`) and `AWSManagedRulesKnownBadInputsRuleSet` (priority `1`). Once you define `rules`, list every rule group you want, because Stacktape does not append defaults to a custom list.

Every rule needs a unique `priority` (lower numbers run first) and a `name`.

### Managed rule groups

Pre-built rule sets maintained by AWS (`vendorName: 'AWS'`) or AWS Marketplace vendors. AWS updates their contents independently of Stacktape releases; check the [AWS managed rule groups list](https://docs.aws.amazon.com/waf/latest/developerguide/aws-managed-rule-groups-list.html) for exact coverage.


Example (TypeScript):

```typescript
import { defineConfig, WebAppFirewall, ManagedRuleGroup } from 'stacktape';

export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'regional',
    rules: [
      new ManagedRuleGroup({
        name: 'AWSManagedRulesCommonRuleSet',
        vendorName: 'AWS',
        priority: 1
      }),
      new ManagedRuleGroup({
        name: 'AWSManagedRulesKnownBadInputsRuleSet',
        vendorName: 'AWS',
        priority: 2
      }),
      new ManagedRuleGroup({
        name: 'AWSManagedRulesSQLiRuleSet',
        vendorName: 'AWS',
        priority: 3
      })
    ]
  });

  return {
    resources: {
      firewall
    }
  };
});
```


Common AWS-managed rule groups:

| Rule group | Purpose |
|---|---|
| `AWSManagedRulesCommonRuleSet` | XSS, path traversal, file inclusion, size constraints |
| `AWSManagedRulesKnownBadInputsRuleSet` | Known-bad request patterns and exploit payloads |
| `AWSManagedRulesSQLiRuleSet` | SQL injection in query strings, bodies, cookies, and headers |
| `AWSManagedRulesAmazonIpReputationList` | IPs flagged by Amazon threat intelligence |
| `AWSManagedRulesBotControlRuleSet` | Bot detection (carries additional per-request fees) |

- **False positives:** add the offending rule name (found in AWS WAF sampled requests) to `excludedRules` instead of removing the whole group.
- **Dry-run testing:** set `overrideAction: 'Count'` to log matches without blocking, then switch to `'None'` to enforce.

### Rate-based rules

Enforce an approximate per-IP `limit` (10 to 2,000,000,000) over a rolling five-minute window (so `2000` is ~6–7 requests/second).


Example (TypeScript):

```typescript
import { defineConfig, WebAppFirewall, ManagedRuleGroup, RateBasedRule } from 'stacktape';

export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'regional',
    rules: [
      new ManagedRuleGroup({
        name: 'AWSManagedRulesCommonRuleSet',
        vendorName: 'AWS',
        priority: 1
      }),
      new RateBasedRule({
        name: 'rateLimiter',
        priority: 10,
        limit: 2000,
        aggregateBasedOn: 'IP',
        action: 'Block'
      })
    ]
  });

  return {
    resources: {
      firewall
    }
  };
});
```


- **`action`:** `'Block'` (default, returns 403), `'Count'` (dry run), `'Captcha'`, or `'Challenge'` (silent browser check). [AWS WAF rejects `'Allow'` on rate-based rules](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based-request-limiting.html).
- **`aggregateBasedOn`:** `'IP'` for the direct client IP or `'FORWARDED_IP'` for the first IP in a proxy header. Omitting `forwardedIPConfig` with `'FORWARDED_IP'` defaults to `headerName: 'X-Forwarded-For'` and `fallbackBehavior: 'NO_MATCH'` (for malformed IPs; missing headers skip the rule).

### Custom rule groups

Reference an existing AWS WAF rule group by `arn` and set `overrideAction` to `'Count'` (test) or `'None'` (enforce):


Example (TypeScript):

```typescript
import { defineConfig, WebAppFirewall, CustomRuleGroup } from 'stacktape';

export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'regional',
    rules: [
      new CustomRuleGroup({
        name: 'teamSharedRules',
        priority: 5,
        overrideAction: 'None',
        arn: 'arn:aws:wafv2:eu-west-1:123456789012:regional/rulegroup/my-shared-rules/abc123'
      })
    ]
  });

  return {
    resources: {
      firewall
    }
  };
});
```


## Default action

- **`'Allow'` (default):** blocklist mode. Requests pass unless a rule blocks them.
- **`'Block'`:** allowlist mode. Requests return 403 unless a rule explicitly allows them.

## Attaching to resources

### Regional attachment

Create a firewall with `scope: 'regional'`. How you attach it depends on the target.

| Target | Property | Notes |
|---|---|---|
| [Application Load Balancer](/resources/networking/application-load-balancer) | `useFirewall` | Protects all ALB traffic |
| [Web service](/resources/compute/web-service) | `useFirewall` | Protects an ALB-backed web service |
| [User Auth Pool](/resources/security/user-auth-pool#firewall) | `useFirewall` | Protects the Hosted UI and the token endpoints |

### CDN attachment

Use a `scope: 'cdn'` firewall for CloudFront distributions:

- Set `cdn.useFirewall` on CDN-enabled [buckets](/resources/storage/s3-bucket), [ALBs](/resources/networking/application-load-balancer), [HTTP API Gateways](/resources/networking/http-api-gateway), [Lambda functions](/resources/compute/lambda-function), and [web services](/resources/compute/web-service).
- Set top-level `useFirewall` on [static hosting](/resources/frontend/static-hosting) and SSR web apps (`NextjsWeb`, `AstroWeb`, `NuxtWeb`, `RemixWeb`, `SvelteKitWeb`, `SolidStartWeb`, `TanStackWeb`).


> **Warning:** Firewall `scope` must match the target: `regional` cannot attach to CloudFront, and `cdn` cannot attach directly to a regional ALB, web service, or user auth pool.


## Custom response bodies

AWS WAF returns a generic 403 response by default. The syntax below is accepted by the config types, but Stacktape currently ignores `customResponseBodies` and `tokenDomains`:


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
    resources: {
      firewall
    }
  };
});
```


If you need custom block responses, define an `AWS::WAFv2::WebACL` via [raw CloudFormation resources](/resources/advanced/raw-cloudformation-resources).

## CAPTCHA and challenge immunity

After a client solves a `'Captcha'` or `'Challenge'` rule, AWS WAF issues a token valid for:

- **`captchaImmunityTime`:** default `300` seconds (5 minutes).
- **`challengeImmunityTime`:** default `300` seconds (5 minutes).

## Metrics and request sampling

- **CloudWatch metrics:** enabled by default at both firewall and rule levels (`disableMetrics: false`).
- **Request sampling (`sampledRequestsEnabled`):** defaults to `true` on the firewall and `false` on individual rules. Enable it on a specific rule to inspect matched requests in the AWS WAF console.

## Referenceable parameters


## Referenceable Parameters: `web-app-firewall`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `arn` | Arn of the `web-app-firewall`. | `$ResourceParam("<<resource-name>>", "arn")` |
| `scope` | Scope of the `web-app-firewall` (`regional` or `cdn`). | `$ResourceParam("<<resource-name>>", "scope")` |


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

### How much does AWS WAF cost?

Through January 2027, the default web ACL plus two managed rule groups costs about $7/month before request charges ($0.60 per million requests). Track actual spend under **Costs** → **AWS spend** in the Stacktape Console, and check [AWS WAF pricing](https://aws.amazon.com/waf/pricing/) for the February 2027 pricing update.

### How do I test rules or fix false positives without blocking real traffic?

Set `overrideAction: 'Count'` (rule groups) or `action: 'Count'` (rate-based rules) with `sampledRequestsEnabled: true` to review matches in the AWS WAF console first. If a managed rule flags legitimate traffic, add its rule name to `excludedRules` before switching back to `'None'` or `'Block'`.

### Can I use third-party managed rule groups from AWS Marketplace?

Yes. Subscribe to the rule group in AWS Marketplace, then pass its `vendorName` and `name` to `ManagedRuleGroup`. Marketplace groups carry separate vendor fees.

### Why is my CloudFront-attached firewall failing to deploy?

Confirm the firewall uses `scope: 'cdn'` and is attached via `cdn.useFirewall` (or top-level `useFirewall` on static hosting and SSR resources). Stacktape automatically deploys `cdn` firewalls in `us-east-1`, and rejects changing `scope` on an existing firewall.
