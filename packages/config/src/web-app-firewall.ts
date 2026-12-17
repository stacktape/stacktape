import type { ResourceOverrides } from './shared';
/**
 * #### Protects your APIs and websites from common attacks (SQL injection, XSS, bots, DDoS).
 *
 * ---
 *
 * Attach to an Application Load Balancer, a Cognito user pool or a CloudFront distribution.
 * To protect an HTTP API Gateway, attach the firewall to its CDN.
 */
export interface WebAppFirewall {
  type: 'web-app-firewall';
  properties?: WebAppFirewallProps;
  overrides?: ResourceOverrides;
}


export interface WebAppFirewallProps {
  /**
   * #### Use `cdn` for CloudFront and `regional` for ALBs or user pools. A scope mismatch can fail during deployment.
   */
  scope: 'regional' | 'cdn';
  /**
   * #### What happens when no rule matches a request.
   *
   * ---
   *
   * - **`Allow`** (recommended): Allow all traffic, block only what rules catch.
   * - **`Block`**: Block all traffic, allow only what rules explicitly permit (returns 403).
   *
   * @default Allow
   */
  defaultAction?: 'Allow' | 'Block';
  /**
   * #### Firewall rules: managed rule groups (AWS presets), custom rule groups, or rate-based rules.
   *
   * ---
   *
   * If omitted, Stacktape uses `AWSManagedRulesCommonRuleSet` + `AWSManagedRulesKnownBadInputsRuleSet` by default.
   */
  rules?: (ManagedRuleGroup | CustomRuleGroup | RateBasedStatement)[];
  /**
   * #### Stacktape ignores custom response bodies when creating or updating the web ACL.
   */
  customResponseBodies?: CustomResponseBodies;
  /**
   * #### Seconds a solved CAPTCHA stays valid before requiring re-verification.
   *
   * @default 300
   */
  captchaImmunityTime?: number;
  /**
   * #### Seconds a solved challenge stays valid before requiring re-verification.
   *
   * @default 300
   */
  challengeImmunityTime?: number;
  /**
   * #### Stacktape ignores token domains when creating or updating the web ACL.
   */
  tokenDomains?: string[];
  /**
   * #### Disable CloudWatch metrics for the firewall.
   *
   * @default false
   */
  disableMetrics?: boolean;
  /**
   * #### Save samples of matched requests for inspection in the AWS WAF console.
   *
   * @default true
   */
  sampledRequestsEnabled?: boolean;
}


export interface CommonRuleProps {
  /**
   * #### Evaluation order. Lower = evaluated first. Must be unique across all rules.
   */
  priority: number;
  /*
   * #### The name of the rule.
   *
   * ---
   *
   * - For a `managed-rule-group`, this is the name of the rule group used along with the `vendorName`.
   * - For other rule types, this is an arbitrary value used to identify the rule.
   */
  name: string;
  /**
   * #### Disable CloudWatch metrics for this rule.
   *
   * @default false
   */
  disableMetrics?: boolean;
  /**
   * #### Save samples of requests matching this rule for inspection in the WAF console.
   *
   * @default false
   */
  sampledRequestsEnabled?: boolean;
}


/** #### Check requests against rules maintained by AWS or a vendor. */
export interface ManagedRuleGroup {
  type: 'managed-rule-group';
  properties: ManagedRuleGroupProps;
}


export interface ManagedRuleGroupProps extends CommonRuleProps {
  /**
   * #### Vendor name (e.g., `AWS` for AWS-managed rules).
   */
  vendorName: string;
  /**
   * #### Rules within this group to skip (by rule name). Useful for disabling false positives.
   */
  excludedRules?: string[];
  /**
   * #### `None` = apply normally, `Count` = log matches without blocking (dry-run mode).
   */
  overrideAction?: 'None' | 'Count';
}


/** #### Check requests against a rule group you created in AWS WAF. */
export interface CustomRuleGroup {
  type: 'custom-rule-group';
  properties: CustomRuleGroupProps;
}


export interface CustomRuleGroupProps extends CommonRuleProps {
  /**
   * #### ARN of the custom WAF rule group.
   */
  arn: string;
  /**
   * #### Set this explicitly for a custom rule group. Use `None` to apply the rules or `Count` to count matches without blocking.
   */
  overrideAction?: 'None' | 'Count';
}


/** #### Limit the number of requests from one IP address in a 5-minute window. */
export interface RateBasedStatement {
  type: 'rate-based-rule';
  properties: RateBasedStatementProps;
}


export interface RateBasedStatementProps extends CommonRuleProps {
  /**
   * #### Request limit per IP over five minutes, from 10 to 2,000,000,000.
   */
  limit: number;
  /**
   * #### Set this explicitly. AWS WAF requires `IP` for the direct client address or `FORWARDED_IP` for the first address in a header.
   */
  aggregateBasedOn?: 'IP' | 'FORWARDED_IP';
  /**
   * #### Header and fallback settings when using `FORWARDED_IP` aggregation.
   */
  forwardedIPConfig?: ForwardedIPConfig;
  /**
   * #### Action when the rate limit is exceeded. AWS WAF rejects `Allow` for rate-based rules.
   *
   * ---
   *
   * - `Block`: Return 403 (most common for rate limiting).
   * - `Count`: Log only, don't block (useful for testing thresholds).
   * - `Captcha`/`Challenge`: Verify the client is human.
   *
   * @default Block
   */
  action?: 'Allow' | 'Block' | 'Count' | 'Captcha' | 'Challenge';
}


export interface ForwardedIPConfig {
  /**
   * #### How to treat a malformed IP address. If the header is missing, AWS WAF skips the rule.
   */
  fallbackBehavior: 'MATCH' | 'NO_MATCH';
  /**
   * #### HTTP header containing the client IP (e.g., `X-Forwarded-For`).
   */
  headerName: string;
}


export interface CustomResponseBodies {
  [key: string]: {
    /**
     * #### MIME type: `application/json`, `text/plain`, or `text/html`.
     */
    contentType: string;
    /**
     * #### Response body content.
     */
    content: string;
  };
}
