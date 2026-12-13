# Deployment Guardrails

Deployment guardrails restrict where and how your team deploys: allowed stage names, allowed AWS regions, blocked CLI commands, banned resource types, and maximum resources per stack. Unlike [alarms](/observability/alarms) that react at runtime, guardrails stop non-compliant operations before AWS resources change.

| Guardrail | Key property | What it controls |
|---|---|---|
| [Stage restriction](#stage-restriction) | `allowedStages` | Which stage names can be used |
| [Region restriction](#region-restriction) | `allowedRegions` | Which AWS regions can be targeted |
| [Command restriction](#command-restriction) | `blockedCommands` | Which CLI commands are blocked |
| [Resource type restriction](#resource-type-restriction) | `blockedResourceTypes` | Which Stacktape resource types are banned |
| [Resource count limit](#resource-count-limit) | `maxResources` | Maximum Stacktape resources per stack |

For the other 13 guardrail types (security, backups, compute limits, and database rules), see [Guardrails overview](/guardrails/overview), [Security and data protection](/guardrails/security-and-data-protection), [Resource limits](/guardrails/resource-limits), and [Database guardrails](/guardrails/databases).

## Where guardrails are configured

Guardrails live in the [Stacktape Console](/stacktape-console/console-overview) under your organization settings, not in `stacktape.ts`. They apply whenever a team member runs a guarded CLI command while connected to the Console.

Every deployment guardrail on this page except **Stage restriction** can be scoped to **Every stage** (the default) or **Production stages** only.

## When to use deployment guardrails

Enable deployment guardrails once more than one person deploys or you run production workloads:

- **Multiple people deploy:** a misspelled stage name creates an orphaned stack that keeps billing AWS until someone finds and deletes it.
- **Compliance and data residency:** enforce EU-only or approved AWS regions at deploy time instead of relying on memory.
- **Protecting production:** pair CloudFormation termination protection with a command restriction blocking `delete` on production stages.

## When NOT to use deployment guardrails

Skip deployment guardrails while prototyping alone. Spin up throwaway stages freely at first, then turn on guardrails once you have a `production` stage and shared conventions.

## Stage restriction

Stage restriction (`stage-restriction`) allows only stage names listed in `allowedStages` (for example, `["production", "staging", "dev"]`). Any other stage name is blocked before deployment starts. Because this guardrail names the permitted stages itself, it always applies to every stage.

Without it, `prod`, `production`, and `prd` can end up as three separate stacks in AWS.

### When to use

- **Enforce naming conventions:** standardize on `production`, `staging`, and `dev`.
- **Stop ad-hoc stage sprawl:** prevent forgotten test stacks from accumulating AWS costs.
- **Controlled release pipelines:** allow only stages that match your release workflow.

### When to skip

Skip stage restriction if your team deploys per-developer or per-branch preview stages (see [stacks-per-git-branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern)), because a fixed list will block dynamic branch stage names.

## Region restriction

Region restriction (`region-restriction`) allows only AWS regions listed in `allowedRegions` (for example, `["eu-west-1", "eu-central-1"]`). Operations targeting any other region fail before changing infrastructure.

### When to use

- **Data residency:** restrict the AWS regions teams can target with Stacktape.
- **Cost control:** stay in regions with lower AWS pricing or existing reserved capacity.
- **Operational simplicity:** keep stacks in one or two regions your team actively monitors.

### When to skip

Skip region restriction if your team deploys across many regions on purpose to stay close to users.

## Command restriction

Command restriction (`command-restriction`) can block `deploy`, `delete`, `dev`, `deployment-script run`, `script run`, `rollback`, and `stack recover`. The three multiword commands use the identifiers `deployment-script:run`, `script:run`, and `cf:rollback` in `blockedCommands`.

You can't add `diff` or `validate` to `blockedCommands`. [`diff`](/cli/diff) still checks other guardrails and can stop before it produces a preview. [`validate`](/cli/validate#validation-levels) doesn't load organization guardrails. With `--thorough`, validating a template larger than 51,200 bytes requires write access to the stack's deployment bucket. The CLI deletes the temporary object afterward. If the bucket doesn't exist yet, it skips the CloudFormation check.

Command restriction is enforced by Stacktape only. To block deletion through the AWS Console and AWS API too, deploy the stack with `deploymentConfig.terminationProtection: true`. **Protect stacks from deletion** (`require-stack-termination-protection`) requires that setting.

A common setup is to block `delete` on production stages so removing a stack requires an admin to update the guardrail first.

### When to use

- **Add a review step before stack deletion:** add `delete` to `blockedCommands` on production stages.
- **Restrict high-impact operations:** block commands such as `rollback` or `dev` on production stages if your workflow handles them through CI only.

### When to skip

Skip command restriction on small teams where every developer needs direct access to all CLI commands.

## Resource type restriction

Resource type restriction (`resource-type-restriction`) blocks any Stacktape resource type listed in `blockedResourceTypes` (for example, `["open-search-domain", "redis"]`). Legacy guardrails listing `redis-cluster` continue to block `redis`.

### Resource type identifiers

Use the `type` string from each resource definition (such as `open-search-domain`, `redis`, or `batch-job`). See [Resources](/configuration/resources) for every resource type identifier.

### When to use

- **Cost governance:** block expensive managed services like `open-search-domain` or `redis` until approved.
- **Standardization:** keep teams on AWS services your organization already knows how to operate.
- **Security review:** block new service categories until they clear compliance review.

### When to skip

Skip this guardrail if your team is small and already agrees on which services to use.

## Resource count limit

Resource count limit (`resource-count-limit`) caps the number of Stacktape resources in a stack via `maxResources` (up to `10,000`). The count includes resources Stacktape adds for self-hosted Convex, such as its buckets and container workloads.

`maxResources` is an architecture limit, not a CloudFormation quota check: one Stacktape resource can synthesize dozens of CloudFormation resources.

### When to use

- **Prevent monolithic stacks:** keep teams splitting large systems into smaller, focused stacks.
- **Faster deploys and rollbacks:** fewer resources per stack mean shorter CloudFormation updates and a smaller blast radius when something fails.

### When to skip

Skip it or set a high ceiling if your architecture legitimately puts many Lambda functions, queues, and tables in one stack.

## Combining guardrails

Guardrails stack independently: a deploy must pass every active guardrail that applies to its stage. A typical production policy combines deployment guardrails with security and resource-limit guardrails:

| Guardrail | Configuration | Purpose |
|---|---|---|
| Stage restriction | `allowedStages: ["production", "staging", "dev"]` | Enforce naming conventions |
| Region restriction | `allowedRegions: ["eu-west-1"]` | Data residency |
| Command restriction | `blockedCommands: ["delete"]` (production stages) | Stacktape-level deletion check |
| [Stack termination protection](/guardrails/security-and-data-protection) | `enabled: true` (production stages) | Block deletion at the CloudFormation layer |
| Resource count limit | `maxResources: 30` | Prevent monolithic stacks |
| [Require deletion protection](/guardrails/security-and-data-protection) | `enabled: true` (production stages) | Protect database data |
| [Function memory limit](/guardrails/resource-limits) | `maxMemoryMB: 2048` | Cap compute sizing |


## Feature Comparison

| Feature | Stage restriction | Region restriction | Command restriction | Resource type restriction | Resource count limit |
| --- | --- | --- | --- | --- | --- |
| Policy style | Allow-list | Allow-list | Block-list | Block-list | Threshold |
| Scope | Stage name | AWS region | CLI command | Resource type | Entire stack |
| Best for | Naming conventions | Data residency | Protecting production | Cost governance | Architecture discipline |


## FAQ

### What is the difference between guardrails and alarms?

Guardrails stop non-compliant operations before AWS resources change. [Alarms](/observability/alarms) watch running infrastructure and alert you when metrics cross thresholds.

### Should I use guardrails or IAM to restrict deployments?

Use both for different layers. AWS IAM and Organizations SCPs control which AWS API calls an identity can make. Stacktape guardrails enforce Stacktape-level rules that IAM can't express, such as allowed stage names, banned Stacktape resource types, and resource count caps.

### What happens when a guardrail is violated?

The CLI rejects the command before applying the change and names the guardrail and failing value. Update your config or flags to comply, or ask an organization admin to adjust the guardrail in the Console.

### Can I use different guardrails for different stages?

Every deployment guardrail except **Stage restriction** can be scoped to **Production stages** only or to **Every stage**. There is no custom per-stage expression beyond that split. For details on how Stacktape classifies production stages, see [Guardrails overview](/guardrails/overview#how-guardrails-work).

### How does resource count limit relate to AWS CloudFormation limits?

`maxResources` counts Stacktape resources, not the CloudFormation resources synthesized from them. CloudFormation template validation still enforces AWS's own template resource limits.

### What stage names should I standardize on?

Use `production`, `staging`, and `dev`, and skip `allowedStages` if you use per-branch preview stages (see [stacks-per-git-branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern)). Pick one spelling (`production` instead of mixing `prod` and `prd`) and enforce it early.
