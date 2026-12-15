# Security and Data Protection Guardrails

Security and data-protection guardrails verify safety settings before deploy so a rushed PR can't ship a public database, missing backups, or an unprotected stack. Turn them on in the Console under **Security → Guardrails**, scoped to **Production stages** or **Every stage**.


| Console rule | Console section | What it enforces | Typical scope |
|---|---|---|---|
| [Keep SQL and OpenSearch private](#require-vpc-databases) | Security & data protection | VPC access mode on relational databases and OpenSearch; blocks DSQL | Production stages |
| [Protect stacks from deletion](#require-stack-termination-protection) | Security & data protection | `deploymentConfig.terminationProtection: true` | Production stages |
| [Protect databases from deletion](#require-deletion-protection) | Security & data protection | `deletionProtection` on relational and Aurora DSQL databases | Production stages |
| [Require recoverable data stores](#require-recoverable-data-stores) | Security & data protection | RDS automated backups, DynamoDB PITR, EFS backups; blocks DSQL | Production stages |
| [Require dead-letter queue](#require-dead-letter-queue) | Security & data protection | `redrivePolicy` on SQS queues | Every stage or production |
| [Require WAF on application load balancers](#require-waf) | Security & data protection | `useFirewall` on configurable ALBs | Production stages |
| [Require two container instances](#require-multiple-container-instances) | Reliability | `scaling.minInstances >= 2` on configurable container services | Production stages |
| [Require custom domains](#require-custom-domain) | Deployment restrictions | `customDomains` on web services and hosting buckets | Production stages |

Start by enabling **Keep SQL and OpenSearch private**, **Protect stacks from deletion**, **Protect databases from deletion**, and **Require recoverable data stores** on **Production stages**. Add WAF, dead-letter queues, and two container instances where their cost matches the workload. See [Guardrails overview](/guardrails/overview) for all 18 rules.

## Require VPC databases

**Keep SQL and OpenSearch private** (`require-vpc-databases`) requires [relational databases](/resources/databases/relational-database) and [OpenSearch domains](/resources/databases/opensearch) to set `accessibility.accessibilityMode` to `'vpc'` or `'scoping-workloads-in-vpc'` (default is `'internet'`). DynamoDB and Redis are not checked. [Aurora DSQL](/resources/databases/dsql) uses a public service endpoint in Stacktape today, so any stack with `dsql-database` fails this rule closed.

The rule checks `accessibilityMode` only. It does not inspect `accessibility.whitelistedIps` or require `accessibility.forceDisablePublicIp: true`. Scope it to **Production stages** if developers connect directly to dev databases without a [bastion tunnel](/cli/bastion-tunnel).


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
    resources: {
      mainDatabase
    }
  };
});
```


See [relational databases](/resources/databases/relational-database) for all accessibility modes and [connecting resources](/configuration/connecting-resources) for wiring workloads to private databases.

## Require deletion protection

**Protect databases from deletion** (`require-deletion-protection`) requires deletion protection on every [relational database](/resources/databases/relational-database) and [Aurora DSQL database](/resources/databases/dsql). To delete a protected database later, adjust the guardrail and redeploy with protection disabled first.

On relational databases, `deletionProtection: true` passes everywhere. With `deletionProtection: 'production'`, Stacktape checks the config's stage type first, then the Console's, then the stage name (ambiguous names like `main` default to protected); if it resolves to `false` on a covered stage, the deploy fails.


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
    resources: {
      mainDatabase
    }
  };
});
```


## Require stack termination protection

**Protect stacks from deletion** (`require-stack-termination-protection`) requires `deploymentConfig.terminationProtection: true`. CloudFormation rejects deletion of a protected stack from Stacktape, the AWS Console, and the AWS API until you disable the guardrail, redeploy with `terminationProtection: false`, and then delete it.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/api.ts' })
  });

  return {
    deploymentConfig: { terminationProtection: true },
    resources: {
      api
    }
  };
});
```


## Require recoverable data stores

**Require recoverable data stores** (`require-data-backups`) checks the backup settings Stacktape can verify from configuration:

| Resource | Required configuration |
|---|---|
| Relational database | `automatedBackupRetentionDays` must not be `0` (omitting it uses the non-zero AWS default) |
| Aurora DSQL database | Fails closed: Stacktape cannot configure or verify its separate AWS Backup plan yet |
| DynamoDB table | `enablePointInTimeRecovery: true` |
| EFS filesystem | `backupEnabled: true` |

DynamoDB point-in-time recovery and EFS backups add storage charges, and this guardrail checks configuration only, not that restores have been tested.

## Require dead-letter queue

**Require dead-letter queue** (`require-dead-letter-queue`) requires every [SQS queue](/resources/messaging/sqs-queue) in the stack to configure `redrivePolicy`, except queues named in another queue's `redrivePolicy.targetSqsQueueName` in the same stack (a DLQ referenced only from another stack isn't recognized). Attach an [alarm](/observability/alarms) to the dead-letter queue so failed messages don't go unnoticed.


Example (TypeScript):

```typescript
import { defineConfig, SqsQueue } from 'stacktape';
export default defineConfig(() => {
  const deadLetterQueue = new SqsQueue({});

  const orderQueue = new SqsQueue({
    redrivePolicy: {
      targetSqsQueueName: deadLetterQueue,
      maxReceiveCount: 3
    }
  });

  return {
    resources: {
      deadLetterQueue,
      orderQueue
    }
  };
});
```


## Require WAF

**Require WAF on application load balancers** (`require-waf`) requires every directly configured [application load balancer](/resources/networking/application-load-balancer) and every ALB generated for web and private services to reference a [web application firewall](/resources/security/web-application-firewall) via `useFirewall`. Fixed internal load balancers without a firewall setting (such as self-hosted Convex) are ignored. AWS WAF bills per web ACL, rule, and request, so scope this to **Production stages** when dev stages don't need it.


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const apiFirewall = new WebAppFirewall({ scope: 'regional' });

  const loadBalancer = new ApplicationLoadBalancer({
    useFirewall: apiFirewall
  });

  return {
    resources: {
      apiFirewall,
      loadBalancer
    }
  };
});
```


## Require multiple container instances

**Require two container instances** (`require-multiple-container-instances`, under **Reliability** in the Console) requires `scaling.minInstances` of at least `2` on `web-service`, `private-service`, `worker-service`, and `multi-container-workload` resources (ignoring fixed internal workloads such as self-hosted Convex). Raising the minimum from one to two doubles baseline compute cost, so scope this rule to **Production stages**.

## Require custom domain

**Require custom domains** (`require-custom-domain`, under **Deployment restrictions** in the Console) requires [web services](/resources/compute/web-service) and [hosting buckets](/resources/frontend/static-hosting) to configure at least one entry in `customDomains` (without checking which domain). Scope to **Production stages** so dev and preview stages can keep auto-generated URLs.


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
    resources: {
      api
    }
  };
});
```


See [custom domains](/resources/networking/custom-domains) for DNS and certificate setup.

## Database engine and resource type restrictions

For restricting relational database engines (**Allowed database engines**) and provisioned sizes (**Allowed database instance sizes**), see [Database guardrails](/guardrails/databases). To ban specific Stacktape resource types (**Blocked resource types**), see [Deployment guardrails](/guardrails/deployment#resource-type-restriction).

## FAQ

### What does the require-waf guardrail actually protect against?

It verifies that every configurable [application load balancer](/resources/networking/application-load-balancer) references a [web application firewall](/resources/security/web-application-firewall). What gets blocked (SQL injection, XSS, bots, rate limits, geo-blocking) depends on the rules configured on that firewall.

### Do security guardrails add cost to my AWS bill?

The guardrails themselves are free, but the AWS features they enforce can add charges: AWS WAF rules and requests, DynamoDB point-in-time recovery, EFS backups, and running at least two container instances. Scope cost-adding rules to **Production stages** to keep dev cheap.

### What is the difference between deletion protection and backups?

Deletion protection (`require-deletion-protection`) blocks AWS from deleting the database resource itself. Backups (`require-data-backups`) let you restore corrupted or overwritten data inside a running database.
