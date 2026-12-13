# Security and Data Protection Guardrails

Security and data-protection guardrails verify safety settings before deployment, including database access modes, stack and database deletion protection, automated backups, dead-letter queues, WAF, redundant container instances, and custom domains. Configure them in the [Stacktape Console](/stacktape-console/console-overview), scoped to **Every stage** or **Production stages** only.

## How security guardrails work

Guardrails block non-compliant configurations before AWS changes happen. [Alarms](/observability/alarms) monitor running infrastructure and alert you at runtime.

| Aspect | Guardrails | Alarms |
|--------|-----------|--------|
| **Purpose** | Prevent non-compliant configurations | Detect runtime anomalies |
| **Timing** | Before infrastructure changes | Runtime |
| **Action** | Blocks the operation | Sends notification |

## Security guardrail definitions

Guardrails are managed in the Stacktape Console, not in `stacktape.ts`. The eight `require-*` guardrails below use an `enabled` toggle, and `database-engine-restriction` uses an `allowedEngines` allowlist. Each one also accepts an optional `scope` (`EVERY_STAGE` by default, or `PRODUCTION_STAGES`).

```typescript
// require-* guardrails — enabled toggle
{ type: 'require-vpc-databases', properties: { enabled: true } }
{ type: 'require-stack-termination-protection', properties: { enabled: true } }
{ type: 'require-deletion-protection', properties: { enabled: true } }
{ type: 'require-data-backups', properties: { enabled: true } }
{ type: 'require-dead-letter-queue', properties: { enabled: true } }
{ type: 'require-waf', properties: { enabled: true } }
{ type: 'require-multiple-container-instances', properties: { enabled: true } }
{ type: 'require-custom-domain', properties: { enabled: true } }

// Restriction guardrails — allowlist
{ type: 'database-engine-restriction', properties: { allowedEngines: ['postgres', 'aurora-postgresql'] } }
```

See the [guardrails overview](/guardrails/overview) for all 18 guardrail types.

## When to use

- **Multi-developer teams:** catch a missing dead-letter queue or a database set to `internet` access even if a reviewer misses it.
- **Compliance baselines (SOC 2, HIPAA, PCI-DSS):** enforce network isolation, backups, and deletion protection consistently across projects.
- **Production protection with flexible dev stages:** scope strict rules (WAF, two instances, termination protection, custom domains) to **Production stages** so dev and preview stages stay cheap and fast.

## When NOT to use

Skip security guardrails during early solo prototyping when speed matters more than policy enforcement. Turn them on once a project has shared production data.

## Require VPC databases

`require-vpc-databases` requires [relational databases](/resources/databases/relational-database) and [OpenSearch domains](/resources/databases/opensearch) to set `accessibility.accessibilityMode` to `'vpc'` or `'scoping-workloads-in-vpc'` (the default is `'internet'`). DynamoDB and Redis are not checked. [Aurora DSQL](/resources/databases/dsql) currently uses its public service endpoint in Stacktape, so any stack containing `dsql-database` fails this guardrail closed until Stacktape manages its PrivateLink endpoint.

**When to enable:** Use this on production stages or wherever databases need restricted access. For relational databases, the guardrail checks the mode only. It doesn't check `accessibility.whitelistedIps` or require `accessibility.forceDisablePublicIp: true`.

**When the default is fine:** Non-production stages with test data where direct local access is convenient (scope the guardrail to **Production stages** only).

This [relational database](/resources/databases/relational-database) uses the `vpc` access mode.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    accessibility: {
      accessibilityMode: 'vpc'
    }
  });

  return {
    resources: { mainDatabase }
  };
});
```


See [relational databases](/resources/databases/relational-database) for all accessibility modes and [connecting resources](/configuration/connecting-resources) for wiring workloads to private databases.

## Require deletion protection

`require-deletion-protection` requires every [relational database](/resources/databases/relational-database) and [Aurora DSQL database](/resources/databases/dsql) to have deletion protection enabled. To delete a protected database, first adjust the guardrail and redeploy with protection disabled.

On relational databases, `deletionProtection: true` passes on every stage. With `deletionProtection: 'production'`, Stacktape checks the config's stage type first, then the Console's, then the stage name. An ambiguous name such as `main` defaults to protected. If the setting resolves to `false` on a stage covered by the guardrail, the deploy fails.

**When to enable:** Enable on production stages, or on every stage that holds data you cannot recreate.

**When the default is fine:** Ephemeral dev or preview stages with throwaway test data.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    deletionProtection: true
  });

  return {
    resources: { mainDatabase }
  };
});
```


## Require stack termination protection

`require-stack-termination-protection` requires `deploymentConfig.terminationProtection: true`. CloudFormation rejects deletion of a protected stack whether someone runs Stacktape, the AWS Console, or the AWS API.

**When to enable:** Enable on production stages where deleting the stack would cause an outage or data loss. To intentionally delete a protected stack, disable or adjust the guardrail, redeploy with `terminationProtection: false`, and then delete the stack.

```typescript
{
  deploymentConfig: { terminationProtection: true },
  resources: { /* ... */ }
}
```

## Require recoverable data stores

`require-data-backups` checks the backup settings Stacktape can verify from configuration:

| Resource | Required configuration |
|---|---|
| Relational database | `automatedBackupRetentionDays` must not be `0` (omitting it uses the non-zero AWS default) |
| Aurora DSQL database | Fails closed: Stacktape cannot configure or verify its separate AWS Backup plan yet |
| DynamoDB table | `enablePointInTimeRecovery: true` |
| EFS filesystem | `backupEnabled: true` |

**When to enable:** Enable on production stages or wherever resources hold data you can't recreate. DynamoDB point-in-time recovery and EFS backups add storage cost, and this guardrail verifies configuration only, not that restores have been tested.

## Require dead-letter queue

`require-dead-letter-queue` requires every [SQS queue](/resources/messaging/sqs-queue) in the stack to configure a `redrivePolicy`, except queues named in another queue's `redrivePolicy.targetSqsQueueName` in the same stack (like `deadLetterQueue` below). A queue used only as a dead-letter queue by another stack is not recognized and still needs its own `redrivePolicy`.

**When to enable:** Enable when queues carry business events (orders, payments, notifications) that must not disappear after exhausting retries.

**When the default is fine:** Best-effort queues where occasional dropped messages are acceptable.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue } from 'stacktape';
export default defineConfig(() => {
  const deadLetterQueue = new SqsQueue({});

  const orderQueue = new SqsQueue({
    redrivePolicy: {
      targetSqsQueueName: 'deadLetterQueue',
      maxReceiveCount: 3
    }
  });

  return {
    resources: { deadLetterQueue, orderQueue }
  };
});
```


After repeated delivery failures, SQS moves the message to the dead-letter queue so you can inspect it. `maxReceiveCount` sets the number of receives before that happens. Attach an [alarm](/observability/alarms) to the dead-letter queue so you know when messages land there.

## Require WAF

`require-waf` requires every directly configured [application load balancer](/resources/networking/application-load-balancer), and every application load balancer generated for web and private services, to set `useFirewall` referencing a [web application firewall](/resources/security/web-application-firewall). Fixed internal load balancers without a configurable firewall setting (currently self-hosted Convex) are ignored.

**When to enable:** Enable on production stages for public-facing APIs handling user input, authentication, or sensitive data.

**When the default is fine:** Internal-only services, development stages, or low-traffic internal tools where AWS WAF's per-rule and per-request charges aren't justified.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const apiFirewall = new WebAppFirewall({ scope: 'regional' });

  const loadBalancer = new ApplicationLoadBalancer({
    useFirewall: 'apiFirewall'
  });

  return {
    resources: { apiFirewall, loadBalancer }
  };
});
```


See the [web application firewall page](/resources/security/web-application-firewall) for configuring WAF rules.

## Require multiple container instances

`require-multiple-container-instances` requires `scaling.minInstances` of at least `2` on web services, private services, worker services, and multi-container workloads. Fixed internal workloads (currently self-hosted Convex) are ignored because their instance count cannot be changed.

**Tradeoff:** Two instances can keep a service running when one task fails, but both still depend on the same downstream services. Raising the minimum from one to two doubles the minimum compute allocation for identical tasks. Scope this guardrail to **Production stages** to keep a single instance in development.

## Require custom domain

`require-custom-domain` requires [web services](/resources/compute/web-service) and [hosting buckets](/resources/frontend/static-hosting) to configure at least one entry in `customDomains`. The guardrail doesn't check which domain you use.

**When to enable:** Enable on **Production stages** when each web service and hosting bucket needs a custom domain.

**When the default is fine:** Development and preview stages, where auto-generated URLs avoid DNS and certificate setup.


Example (TypeScript):

```typescript
import { defineConfig, WebService, JsBundleImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts'
    }),
    resources: {
      cpu: 0.25,
      memory: 512
    },
    customDomains: [
      {
        domainName: 'api.example.com'
      }
    ]
  });

  return {
    resources: { api }
  };
});
```


See [custom domains](/resources/networking/custom-domains) for DNS and certificate setup.

## Database engine restriction

`database-engine-restriction` allows only [relational database](/resources/databases/relational-database) engine identifiers listed in `allowedEngines` (for example, `["postgres", "aurora-postgresql"]`). Any other engine type is blocked.

**When to enable:** Standardize on engines your team operates and has runbooks for, or enforce compliance-approved database technologies.

**When the default is fine:** Small teams exploring different engines where a convention is enough.

See [database guardrails](/guardrails/databases) for this rule alongside `database-instance-restriction`.

## Resource type restriction (security use)

`resource-type-restriction` blocks any Stacktape resource type listed in `blockedResourceTypes` (for example, `["open-search-domain", "redis"]`). See [deployment guardrails](/guardrails/deployment#resource-type-restriction) for details.

## Combining security guardrails

| Guardrail | What it enforces | Typical scope |
|-----------|-----------------|-----------------|
| `require-vpc-databases` | VPC access modes for relational databases and OpenSearch. Blocks DSQL until PrivateLink is supported | Production stages (or every stage for regulated orgs) |
| `require-stack-termination-protection` | CloudFormation termination protection on the stack | Production stages |
| `require-deletion-protection` | Deletion protection on relational and DSQL databases | Production stages |
| `require-data-backups` | Automated RDS backups, DynamoDB PITR, EFS backups; blocks unverifiable DSQL backups | Production stages |
| `require-dead-letter-queue` | `redrivePolicy` on SQS queues | Every stage or production stages |
| `require-waf` | WAF attached to configurable application load balancers | Production stages |
| `require-multiple-container-instances` | `scaling.minInstances >= 2` on container services | Production stages |
| `require-custom-domain` | `customDomains` on web services and hosting buckets | Production stages |
| `database-engine-restriction` | Approved relational database engines only | Every stage |
| `resource-type-restriction` | Ban unapproved resource types | Every stage |


> **Tip:** Start by enabling `require-vpc-databases`, `require-stack-termination-protection`, `require-deletion-protection`, and `require-data-backups` on **Production stages**. Add WAF, dead-letter queues, and multiple container instances where their cost matches the workload.


## Related guardrails

- **Deployment guardrails:** `stage-restriction`, `region-restriction`, `command-restriction`, and `resource-type-restriction`. See [deployment guardrails](/guardrails/deployment).
- **Resource limit guardrails:** `function-memory-limit`, `function-timeout-limit`, `container-resource-limit`, and `resource-count-limit`. See [resource limit guardrails](/guardrails/resource-limits).
- **Database guardrails:** `database-engine-restriction` and `database-instance-restriction`. See [database guardrails](/guardrails/databases).

See [guardrails overview](/guardrails/overview) for all 18 guardrails.

## FAQ

### What is VPC-only database accessibility?

For relational databases, `vpc` allows connections from the VPC. `scoping-workloads-in-vpc` limits access to workloads such as [Lambda functions](/resources/compute/lambda-function) that reference the database through [`connectTo`](/configuration/connecting-resources). Both modes allow additional IPs through `whitelistedIps`. To remove the public IP, set `accessibility.forceDisablePublicIp: true`. For local access, use a [bastion host](/resources/security/bastion-host) with [`stacktape bastion tunnel`](/cli/bastion-tunnel).

### What does the require-waf guardrail actually protect against?

The guardrail only verifies that configurable [application load balancers](/resources/networking/application-load-balancer) reference a [web application firewall](/resources/security/web-application-firewall). What gets blocked (SQL injection, XSS, bots, rate limits, geo-blocking) depends on the rules configured on that firewall.

### Do security guardrails add cost to my AWS bill?

AWS charges depend on the resources you configure. WAF rules and requests, DynamoDB point-in-time recovery, and EFS backups can all add charges. Running a second container instance also increases the minimum compute allocation.

### When should I use guardrails instead of code reviews?

Use both. Code reviews catch application logic and design issues; guardrails catch binary configuration rules (VPC access, deletion protection, dead-letter queues) reliably even when a PR is reviewed in a hurry.

### What is the difference between deletion protection and backups?

Deletion protection (`require-deletion-protection`) stops AWS from deleting the database resource itself. Backups (`require-data-backups`) let you recover from corrupted or accidentally overwritten data inside a running database.

### Can I restrict which database engines my team uses?

Yes. Configure `database-engine-restriction` with an `allowedEngines` list (for example, `["postgres", "aurora-postgresql"]`). Any other relational database engine is blocked before deploy. See [database guardrails](/guardrails/databases).
