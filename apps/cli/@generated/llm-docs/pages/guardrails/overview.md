# Guardrails Overview

Guardrails are organization-level policies configured in the [Stacktape Console](/stacktape-console/console-overview) that block non-compliant deployments before AWS changes happen. They require a Console connection and are enforced by the CLI across your organization, either on every stage or on production stages only.

## Guardrails vs alarms

Guardrails prevent bad configurations before a deploy runs. [Alarms](/observability/alarms) monitor running infrastructure and notify you when metrics cross thresholds.

| | Guardrails | Alarms |
|---|---|---|
| **When** | Before infrastructure changes | After deployment, at runtime |
| **Action** | Blocks the operation | Sends a notification |
| **Scope** | Organization-wide (every stage or production stages) | Per-resource, per-stack |
| **Purpose** | Prevent policy violations | Detect runtime issues |
| **Managed in** | [Stacktape Console](/stacktape-console/console-overview) | Stacktape config or Console |

[Security scanning](/stacktape-console/security-scanning) is a third check: it reports risky settings and vulnerable packages after each deploy without blocking it. An owner or admin can promote a finding's rule into a guardrail from the finding's page.

## How guardrails work

When a developer runs a guarded command (`deploy`, `delete`, `dev`, `deployment-script run`, `script run`, `rollback`, `stack recover`, or `diff`) while connected to the Stacktape Console, the CLI loads the organization's guardrails and checks the operation before modifying AWS resources. Resource checks need a loaded project config. Without one, commands such as `rollback` still check the stage, region, and command. If a policy fails, the command stops and names the guardrail that blocked it.

Every guardrail except **Stage restriction** can be scoped to **Every stage** (the default) or **Production stages** only. A stage counts as production if the current config sets `stackConfig.stageType: 'production'`, if its last successful deploy recorded `production`, if the stage is marked `production` in the Console, or (when unset) if its name contains a production token such as `prod`, `production`, `prd`, or `live` without a non-production token like `dev`, `staging`, or `pre`. Setting `stackConfig.stageType: 'non-production'` in the config does not lift a production guardrail on a stage that the Console or stage name marks as production.

Stacktape has 18 guardrail types, grouped into four areas:

| Section | What it controls |
|---|---|
| [Deployment restrictions](/guardrails/deployment) | Stages, regions, commands, resource types, resource count |
| [Security and data protection](/guardrails/security-and-data-protection) | Network isolation, deletion protection, backups, DLQ, WAF, service redundancy, custom domains |
| [Resource limits](/guardrails/resource-limits) | Function memory/timeout, container CPU/memory, resource count |
| [Database restrictions](/guardrails/databases) | Allowed engines, allowed instance sizes, VPC access, deletion protection |

## Deployment restrictions

These guardrails control where and how your team deploys:

- **Stage restriction:** allows only stage names in `allowedStages` (for example, `["production", "staging"]`).
- **Region restriction:** allows only AWS regions in `allowedRegions` (for example, `["eu-west-1", "us-east-1"]`).
- **Command restriction:** blocks selected commands from `deploy`, `delete`, `dev`, `deployment-script run`, `script run`, `rollback`, and `stack recover`. You can't select `diff` or `validate` here, but `diff` still enforces the other guardrails.
- **Require custom domain:** requires [web services](/resources/compute/web-service) and [hosting buckets](/resources/frontend/static-hosting) to configure `customDomains`.

For details, see [Deployment guardrails](/guardrails/deployment).

## Security and data protection

These guardrails are on/off toggles that enforce network isolation, deletion protection, backups, and resilience:

- **Keep SQL and OpenSearch private:** requires [relational databases](/resources/databases/relational-database) and [OpenSearch domains](/resources/databases/opensearch) to use `vpc` or `scoping-workloads-in-vpc` accessibility. Blocks [Aurora DSQL](/resources/databases/dsql) until Stacktape supports its PrivateLink endpoint. Does not check DynamoDB, Redis, or a relational database's public IP and IP allowlist settings.
- **Protect databases from deletion:** requires `deletionProtection` on every [relational database](/resources/databases/relational-database) and [Aurora DSQL database](/resources/databases/dsql).
- **Protect stacks from deletion:** requires `deploymentConfig.terminationProtection: true`, so CloudFormation rejects deletion through Stacktape, the AWS Console, or the AWS API until protection is disabled and redeployed.
- **Require recoverable data stores:** requires automated backups on RDS (`automatedBackupRetentionDays` not set to `0`), point-in-time recovery on DynamoDB (`enablePointInTimeRecovery: true`), and automatic backups on EFS (`backupEnabled: true`). Blocks Aurora DSQL because Stacktape cannot verify its external AWS Backup plan.
- **Require dead-letter queue:** requires every [SQS queue](/resources/messaging/sqs-queue) to set `redrivePolicy`, except queues named as another queue's dead-letter queue in the same stack.
- **Require WAF on application load balancers:** requires `useFirewall` to reference a [web application firewall](/resources/security/web-application-firewall) on directly configured [application load balancers](/resources/networking/application-load-balancer) and application load balancers generated for web and private services. Ignores fixed internal load balancers (such as self-hosted Convex).
- **Require two container instances:** requires `scaling.minInstances` of at least `2` on user-configurable container services (`web-service`, `private-service`, `worker-service`, and `multi-container-workload`). Ignores fixed internal workloads such as self-hosted Convex.

For details, see [Security and data protection guardrails](/guardrails/security-and-data-protection).

## Resource limits

These guardrails cap compute sizing and stack size:

- **Function memory limit:** caps `memory` (in MB, `128` to `10240`) on [Lambda functions](/resources/compute/lambda-function) and [edge functions](/resources/compute/edge-function) via `maxMemoryMB`. The defaults are `1024 MB` for a function and `128 MB` for an edge function.
- **Function timeout limit:** caps `timeout` (in seconds, `1` to `900`) on [Lambda functions](/resources/compute/lambda-function) and [edge functions](/resources/compute/edge-function) via `maxTimeoutSeconds`. The defaults are `20s` for a function and `3s` for an edge function.
- **Container resource limit:** caps configured vCPU (`maxCpu`, up to `192`) and memory (`maxMemoryMB`, up to `786432`) on container workloads (`web-service`, `private-service`, `worker-service`, and `multi-container-workload`).
- **Stacktape resource count limit:** caps the number of Stacktape resources in a stack via `maxResources` (up to `10000`). This includes resources added for self-hosted Convex, but excludes generated CloudFormation resources.

For details, see [Resource limit guardrails](/guardrails/resource-limits).

## Database restrictions

These guardrails restrict which database engines, provisioned sizes, and resource types can be deployed:

- **Allowed database engines:** allowlist (`allowedEngines`) of permitted [relational database](/resources/databases/relational-database) engine identifiers (for example, `["postgres", "aurora-postgresql"]`).
- **Allowed database instance sizes:** allowlist (`allowedInstanceSizes`) of permitted provisioned RDS and Aurora instance sizes (for example, `["db.t4g.medium", "db.r6g.large"]`). Serverless Aurora v2 is unaffected. Legacy `blockedInstanceSizes` policies stay enforced until replaced.
- **Blocked resource types:** blocklist (`blockedResourceTypes`) accepting any Stacktape resource type, not just databases (for example, `["open-search-domain", "redis"]`). Legacy `redis-cluster` entries still block `redis`.

For details, see [Database guardrails](/guardrails/databases).

## Managing guardrails

Manage guardrails in the [Stacktape Console](/stacktape-console/console-overview) under your organization settings. Enabling a toggle guardrail creates it; disabling it removes it. Value-based guardrails open a form with Save, Cancel, and Remove actions and show an `active` label with a one-line summary once configured.

For organization roles and permissions, see [Team and access control](/stacktape-console/team-and-access-control).

## When to use

- **Multiple developers deploy independently:** prevent accidental public databases, unapproved regions, or missing backups without relying on manual review.
- **Compliance requirements:** enforce region residency, VPC isolation, and deletion protection consistently across projects.
- **Cost control:** cap Lambda and container sizing and allow only reviewed database instance classes.
- **Production standards:** apply stricter rules (WAF, two instances, termination protection, custom domains) to production stages while keeping development stages flexible.

## When NOT to use

- **Solo developers or early prototypes:** when one person deploys and iterates quickly, guardrails add friction before conventions have settled.
- **Without the Stacktape Console:** the standalone open-source CLI does not load organization guardrails.

## FAQ

### What happens when a guardrail is violated?

The CLI blocks the command before modifying AWS resources, prints the guardrail's title and which resource or parameter failed, and tells you how to fix it (update the config or ask an organization admin to change the guardrail in the Console).

### Can I apply different guardrails to production vs development stages?

Yes. Every guardrail except **Stage restriction** can apply to **Production stages** only. See [how guardrails work](#how-guardrails-work) for how the CLI uses the current and last deployed configs, the Console stage type, and the stage name.

### Can guardrails prevent accidental stack deletion?

Yes. Enable **Protect stacks from deletion** (`require-stack-termination-protection`) and deploy with `deploymentConfig.terminationProtection: true`. CloudFormation then blocks deletion through the AWS Console or AWS API too. Blocking `delete` in **Command restriction** adds an earlier Stacktape-only check, but does not stop direct AWS deletion.

### Can I restrict which AWS regions my team deploys to?

Yes. Configure **Region restriction** with an `allowedRegions` list (for example, `["eu-west-1", "us-east-1"]`). Operations targeting any other region fail before changing infrastructure. See [Deployment guardrails](/guardrails/deployment).

### What is the difference between blocking a resource type and blocking a database engine?

**Blocked resource types** bans an entire Stacktape resource type (for example, blocking `redis` stops anyone from adding a Redis cache). **Allowed database engines** is narrower: it allows [relational databases](/resources/databases/relational-database) while restricting which engine identifiers (such as `postgres` or `aurora-postgresql`) they can use.
