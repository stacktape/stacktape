# Going to production

Use these checks before sending traffic to your production stack. Run the commands with credentials for the production account.

## 1. Separate production stage or AWS account

Use `--stage production`. If you use another name such as `main`, set `stackConfig: { stageType: 'production' }`. When the stack needs a VPC, production gets its own by default. To isolate IAM permissions and billing, deploy to a separate AWS account.

Before updating an existing stack, review [the change set](/deployment-and-lifecycle/previewing-changes). To build the template, `diff` checks `$Secret()` and `$SsmParam()` references. It can prompt you to create missing values in AWS and generate missing database passwords.

```bash
npx stacktape diff --project my-app --stage production --region eu-west-1
```

Check that [the stage](/configuration/stages-and-environments#production-and-non-production-stages) is in the intended account and `diff` shows no unintended replacements, especially for databases.

## 2. Lock databases to your VPC

For a standard RDS instance, the default `accessibilityMode` is `internet`. Set it to `vpc` to restrict access to the VPC, or `scoping-workloads-in-vpc` to limit access to workloads that use `connectTo`. For private access from your machine, see [bastion tunnels](/cli/bastion-tunnel) and [SQL queries through a bastion](/cli/query-sql).

Check that public access is off in RDS and read the security posture output from `npx stacktape validate --stage production --region eu-west-1`. `validate` can exit with code 0 even when it reports a `HIGH` finding, such as a production database reachable from the internet. Signed-in deploys also enforce organization guardrails.

## 3. Turn on deletion protection and backups

In your TypeScript config, set `deploymentConfig.terminationProtection` to `stage === 'production'` if you use that stage name. On the [database](/resources/databases/relational-database), set `deletionProtection: 'production'` and choose `automatedBackupRetentionDays` (1 day by default, up to 35):

```ts configExample="fragment"
const database = new RelationalDatabase({
  // ...credentials, accessibility, and engine
  deletionProtection: 'production',
  automatedBackupRetentionDays: 7
});

return {
  deploymentConfig: { terminationProtection: stage === 'production' },
  resources: { database }
};
```

Check termination protection in CloudFormation and deletion protection and backup retention in RDS. [Destroying stacks](/deployment-and-lifecycle/destroying-stacks#termination-protection) explains how the two locks work.

## 4. Keep credentials in Secrets Manager

Reference passwords, API keys, and signing tokens with `$Secret(...)` using stage-specific names (such as `db-password-production`), never plaintext in `stacktape.ts`. Stacktape can generate missing database passwords on first deploy. Create application secrets in the target account and region beforehand.

```bash
npx stacktape secret set stripe-key-production --region eu-west-1
```

Check that secret values are absent from Git and the template produced by `npx stacktape synth --stage production --region eu-west-1`. See [Secrets](/configuration/secrets).

## 5. Attach custom domains and TLS

Run [domain setup](/cli/domain-add) for your root domain. Follow the DNS instructions to set up the Route 53 hosted zone and request ACM certificates (including `us-east-1` for CloudFront).

```bash
npx stacktape domain add --region eu-west-1
```

Wait until ACM shows **Issued**, then add `customDomains: [{ domainName: 'api.example.com' }]` to your web service, API gateway, or CDN. Route 53 adds AWS hosted-zone and DNS-query charges.

Deploy and check that `https://api.example.com` serves your app with a valid TLS certificate. See [Custom domains](/resources/networking/custom-domains).

## 6. Configure alarms with a notification channel

Add [`alarms` to your resources](/observability/alarms#defining-alarms-on-resources). Set `notificationChannels` to choose who gets a message. Inline channels (`slack`, `ms-teams`, `discord`, `email`, `webhook`) work from your AWS account. The `console-channel` and `slack-app` targets require the Console. Console notification rules can also route incident alerts.

Run `npx stacktape alarm list --project my-app --stage production --region eu-west-1` and test that a notification reaches the intended channel.

## 7. Set an account budget

Under **Costs → Budgets** in the Console, create a monthly [budget](/managing-costs/budgets) for the whole production account. By default it alerts at 80% and 100% of actual and forecast spend. Check the [alert channel](/observability/alert-channels) on the budget. Workloads keep running after an alert.

Without the Console, set up a budget in AWS Billing and Cost Management.

## 8. Enable gradual deployments

[Lambda functions and ECS services](/deployment-and-lifecycle/gradual-deployments) support canary and linear deployments. For a web service, switch from the default HTTP API Gateway (which can't shift traffic) to an Application Load Balancer (roughly $18/month plus usage, depending on region). The web service’s HTTPS listener needs a certificate. If you haven’t configured a domain, the Console supplies a `*.stacktape-app.com` domain and certificate. Without the Console, configure [your own custom domain](/resources/networking/custom-domains).

```ts configExample="fragment"
const api = new WebService({
  // ...packaging and resources
  loadBalancing: { type: 'application-load-balancer' },
  deployment: { strategy: 'Canary10Percent5Minutes' },
  customDomains: [{ domainName: 'api.example.com' }]
});
```

With `Canary10Percent5Minutes`, check that 10% of traffic reaches the new version for five minutes before the rest switches over.

## 9. Turn on organization guardrails

In the Console, choose [organization guardrails](/guardrails/overview) to keep SQL and OpenSearch private, require database deletion protection and stack termination protection, or restrict AWS regions.

Check that a signed-in deployment with a test configuration that violates a rule fails validation before updating the stack.
