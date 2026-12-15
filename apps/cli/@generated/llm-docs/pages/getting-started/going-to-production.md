# Going to production

Run through these checks before sending production traffic to your stack.

## 1. Separate production stage or AWS account

Deploy production with `--stage production` (or set `stackConfig: { stageType: 'production' }` if you use another stage name like `main`). Production stages get their own VPC by default. For full IAM and billing isolation, connect a dedicated production account under **Configuration → AWS accounts** and target it with `--aws-account <name>`.

Preview changes before updating an existing stack and confirm there are no unintended database replacements:

```bash
npx stacktape diff --project my-app --stage production --region eu-west-1
```

## 2. Lock databases to your VPC

Standard RDS instances default to `accessibilityMode: 'internet'`. Set `accessibilityMode` to `'vpc'` (reachable inside the VPC) or `'scoping-workloads-in-vpc'` (reachable only by workloads listed in `connectTo`). For private access from your machine, use [bastion tunnels](/cli/bastion-tunnel) or [SQL queries through a bastion](/cli/query-sql).

Check security posture in the Console under **Security → Overview** and **Security → Exposure**, or locally before deploying with `npx stacktape validate --stage production --region eu-west-1` (`validate` can exit `0` even with a `HIGH` finding, so read its output).

## 3. Turn on deletion protection and backups

Enable stack `terminationProtection`, database `deletionProtection: 'production'`, and `automatedBackupRetentionDays` (defaults to 1 day; up to 35):


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';

export default defineConfig(({ stage, isProd }) => {
  const database = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('db-password-' + stage) },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }),
    accessibility: { accessibilityMode: 'scoping-workloads-in-vpc' },
    deletionProtection: 'production',
    automatedBackupRetentionDays: 7
  });

  return {
    deploymentConfig: { terminationProtection: isProd },
    resources: {
      database
    }
  };
});
```


See [Destroying stacks](/deployment-and-lifecycle/destroying-stacks#termination-protection) for how the two locks work.

## 4. Keep credentials in Secrets Manager

Reference passwords, API keys, and signing tokens with `$Secret(...)` using stage-specific names (such as `db-password-production`), never plaintext in `stacktape.ts`. Stacktape can generate missing database passwords on first deploy; create application secrets beforehand:

**In the Console:** open **Configuration → Secrets**, pick the production AWS account and region, and click **New secret**.

**In the CLI:**

```bash
npx stacktape secret set stripe-key-production --region eu-west-1
```

See [Secrets](/configuration/secrets).

## 5. Attach custom domains and TLS

**In the Console:** open **Configuration → Domains**, click **Add domain**, and follow the Route 53 DNS and ACM certificate steps.

**In the CLI:**

```bash
npx stacktape domain add --region eu-west-1
```

Once the certificate shows **Issued**, add `customDomains: [{ domainName: 'api.example.com' }]` to your web service, API gateway, or CDN and deploy. Route 53 adds AWS hosted-zone and DNS-query charges. See [Custom domains](/resources/networking/custom-domains).

## 6. Configure alarms and alert channels

1. In the Console, open **Alerting → Channels** and connect Slack, email, webhook, or another target.
2. Add [`alarms` to your resources](/observability/alarms#defining-alarms-on-resources) and route them to `console-channel` or `slack-app` (or inline channels).
3. Verify active alarms under **Alerting → Alarms** or with `npx stacktape alarm list --project my-app --stage production --region eu-west-1`.

## 7. Set an account budget

In the Console, open **Costs → Budgets**, click **New budget**, and create a monthly [budget](/managing-costs/budgets) for your production account. Budgets alert at 80% and 100% of actual and forecast spend by default (workloads keep running after an alert).

## 8. Enable gradual deployments

[Lambda functions and ECS services](/deployment-and-lifecycle/gradual-deployments) support canary and linear rollouts. For a web service, switch from the default HTTP API Gateway (which cannot shift traffic) to an Application Load Balancer (roughly $29/month plus usage, depending on region):


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  JsBundleImagePackaging,
  WebServiceAlbLoadBalancing
} from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: 'src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    loadBalancing: new WebServiceAlbLoadBalancing({}),
    deployment: { strategy: 'Canary10Percent5Minutes' },
    customDomains: [{ domainName: 'api.example.com' }]
  });

  return {
    resources: {
      api
    }
  };
});
```


With `Canary10Percent5Minutes`, 10% of traffic shifts to the new version for 5 minutes before the rest moves over.

## 9. Turn on organization guardrails

In the Console, open **Security → Guardrails** to block deploys that violate rules — such as public SQL/OpenSearch databases, missing database deletion protection or stack termination protection, or unapproved AWS regions. See [Guardrails](/guardrails/overview).

A deploy that breaks a rule stops before anything changes in AWS:

```text
$ stacktape deploy --stage production --region eu-west-1
[x] GUARDRAIL Error

Blocked by the organization guardrail "Protect databases from deletion". Database `mainDb` must enable
`deletionProtection`.

Hints:
  → Change the configuration, or ask an organization admin to change the guardrail in the Stacktape Console.
```
