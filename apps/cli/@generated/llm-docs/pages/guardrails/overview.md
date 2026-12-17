# Guardrails Overview

Guardrails are organization-wide rules you configure in the [Stacktape Console](/stacktape-console/console-overview) under **Security → Guardrails**. The CLI checks every active rule before modifying AWS resources, including deploys triggered from the Console. A CLI without a login or an API key doesn't load guardrails; see [using Stacktape without an account](/without-an-account/overview).


## Guardrails vs alarms and security scanning

| | Guardrails | [Security scanning](/stacktape-console/security-scanning) | [Alarms](/observability/alarms) |
|---|---|---|---|
| **When** | Before AWS changes | Configuration during each deploy, packages after it | At runtime |
| **Action** | Blocks the deploy | Reports findings without blocking | Sends an alert |
| **Scope** | Organization (every stage or production stages) | Organization / stage | Per resource, per stack |
| **Managed in** | Console (**Security → Guardrails**) | Console (**Security → Overview**) | Stacktape config |

To turn a recurring security finding into a blocking rule, open the finding under **Security → Overview** and choose **Turn on guardrail** from its menu (Owners and Admins).

## How guardrails work

When anyone in your organization runs a guarded command (`deploy`, `delete`, `dev`, `deployment-script run`, `script run`, `rollback`, `stack recover`, or `diff`), the CLI fetches active guardrails and validates the operation before touching AWS. Resource checks require a loaded config; commands without one (such as `rollback`) still enforce stage, region, and command rules. If a rule fails, the CLI stops and names the guardrail and failing resource or parameter.

```text
[x] GUARDRAIL Error

Blocked by the organization guardrail "Protect databases from deletion". Database mainDb must enable deletionProtection.

Hints:
  → Change the configuration, or ask an organization admin to change the guardrail in the Stacktape Console.
```

### Stage scoping

Every guardrail except **Stage restriction** can apply to **Every stage** or **Production stages** only. A stage counts as production if any of these is true:

1. The current config sets `stackConfig.stageType: 'production'`.
2. Its last successful deploy recorded `production`.
3. The stage is marked `production` in the Console.
4. When unset, its name contains a production token (`prod`, `production`, `prd`, or `live`) without a non-production token (such as `dev`, `staging`, `pre`).

Setting `stackConfig.stageType: 'non-production'` in `stacktape.ts` does not bypass a production guardrail on a stage that the Console or stage name marks as production.

## Managing guardrails in the Console

Open **Security → Guardrails** in the Console. Once at least one rule is active, switch between **On** (active rules) and **All rules** (the full catalog).

- **Toggle rules:** flip the switch, choose **Applies to** (**Production stages** or **Every stage**), review which deployed stacks would currently fail based on reported findings, and click **Turn on guardrail**. Click **Edit** next to an active rule's scope to change it, or flip the switch off to disable it.
- **Value rules:** flip the switch to open the inline editor, enter the allowed values or limits, choose **Applies to** (where available), and click **Turn on**. For sizing limits, the editor previews which deployed stacks exceed the value you type. Click **Edit** on an active rule to **Save** changes or **Turn off** the rule.
- **Permissions:** every member with security view access can read active guardrails (so developers can see what blocked a deploy); **Owners and Admins** can change them on desktop. See [Team and access control](/stacktape-console/team-and-access-control).

## All 18 guardrails

| Console rule | Category | What it enforces | Details |
|---|---|---|---|
| **Stage restriction** | Deployment restrictions | Allows only listed stage names | [Deployment guardrails](/guardrails/deployment#stage-restriction) |
| **Region restriction** | Deployment restrictions | Allows only listed AWS regions | [Deployment guardrails](/guardrails/deployment#region-restriction) |
| **Command restriction** | Deployment restrictions | Blocks selected CLI commands (`diff` and `validate` always allowed) | [Deployment guardrails](/guardrails/deployment#command-restriction) |
| **Require custom domains** | Deployment restrictions | Requires `customDomains` on web services and hosting buckets | [Security & data protection](/guardrails/security-and-data-protection#require-custom-domain) |
| **Keep SQL and OpenSearch private** | Security & data protection | Requires VPC access mode on relational databases and OpenSearch; blocks Aurora DSQL | [Security & data protection](/guardrails/security-and-data-protection#require-vpc-databases) |
| **Protect stacks from deletion** | Security & data protection | Requires `deploymentConfig.terminationProtection: true` | [Security & data protection](/guardrails/security-and-data-protection#require-stack-termination-protection) |
| **Protect databases from deletion** | Security & data protection | Requires `deletionProtection` on relational and Aurora DSQL databases | [Security & data protection](/guardrails/security-and-data-protection#require-deletion-protection) |
| **Require recoverable data stores** | Security & data protection | Requires RDS backups, DynamoDB PITR, and EFS backups; blocks Aurora DSQL | [Security & data protection](/guardrails/security-and-data-protection#require-recoverable-data-stores) |
| **Require dead-letter queue** | Security & data protection | Requires `redrivePolicy` on SQS queues (excluding target DLQs in the same stack) | [Security & data protection](/guardrails/security-and-data-protection#require-dead-letter-queue) |
| **Require WAF on application load balancers** | Security & data protection | Requires `useFirewall` on configurable application load balancers | [Security & data protection](/guardrails/security-and-data-protection#require-waf) |
| **Require two container instances** | Reliability | Requires `scaling.minInstances >= 2` on configurable container services | [Security & data protection](/guardrails/security-and-data-protection#require-multiple-container-instances) |
| **Function memory limit** | Resource limits | Caps Lambda and edge function `memory` (`128`–`10240 MB`) | [Resource limits](/guardrails/resource-limits#function-memory-limit) |
| **Function timeout limit** | Resource limits | Caps Lambda and edge function `timeout` (`1`–`900s`) | [Resource limits](/guardrails/resource-limits#function-timeout-limit) |
| **Container resource limit** | Resource limits | Caps container vCPU (up to `192`) and memory (`1`–`786432 MB`) | [Resource limits](/guardrails/resource-limits#container-resource-limit) |
| **Stacktape resource count limit** | Resource limits | Caps declared Stacktape resources per stack (`1`–`10000`) | [Resource limits](/guardrails/resource-limits#resource-count-limit) |
| **Allowed database engines** | Database restrictions | Allowlist of relational database engine types | [Database guardrails](/guardrails/databases#engine-restriction) |
| **Allowed database instance sizes** | Database restrictions | Allowlist of provisioned RDS and Aurora instance classes | [Database guardrails](/guardrails/databases#instance-restriction) |
| **Blocked resource types** | Database restrictions | Blocklist of any Stacktape resource type | [Deployment guardrails](/guardrails/deployment#resource-type-restriction) |

Start with security and deletion rules scoped to **Production stages** once multiple people deploy or you run production data. Skip guardrails while solo prototyping before conventions settle.

## FAQ

### What happens when a guardrail blocks a deploy?

The CLI stops before changing AWS resources and prints the guardrail's title, the failing resource or parameter, and what to change. Fix `stacktape.ts` or your command flags and deploy again, or ask an Owner or Admin to adjust the rule in **Security → Guardrails**.

### Can I apply stricter rules to production than development stages?

Yes. Every guardrail except **Stage restriction** can be set to **Production stages** only, keeping dev and preview stages fast and inexpensive while enforcing full protection in production.

### Do guardrails block changes made directly in the AWS Console?

No. Guardrails run in the Stacktape CLI (including Console-triggered deploys). To also block stack deletion from the AWS Console or AWS API, turn on **Protect stacks from deletion** so stacks deploy with CloudFormation `terminationProtection: true`. For limits that AWS itself enforces, see [Who can change production](/for-ctos/who-can-change-production).
