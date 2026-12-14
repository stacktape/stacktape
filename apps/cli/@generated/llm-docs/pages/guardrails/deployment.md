# Deployment Guardrails

Deployment guardrails restrict where and how your team deploys: allowed stages, AWS regions, CLI commands, resource types, and maximum resources per stack. Configure them in the Console under **Security → Guardrails** (**Deployment restrictions**, **Resource limits**, and **Database restrictions** sections).

| Console rule | Field | Policy style | What it controls |
|---|---|---|---|
| [Stage restriction](#stage-restriction) | **Allowed stages** | Allowlist | Permitted stage names (always applies to every stage) |
| [Region restriction](#region-restriction) | **Allowed regions** | Allowlist | Permitted AWS regions |
| [Command restriction](#command-restriction) | **Blocked commands** | Blocklist | Disallowed CLI commands |
| [Blocked resource types](#resource-type-restriction) | **Blocked resource types** | Blocklist | Banned Stacktape resource types |
| [Stacktape resource count limit](#resource-count-limit) | **Max resources per stack** | Threshold | Maximum Stacktape resources in one stack |

Every rule on this page except **Stage restriction** can be scoped under **Applies to** for **Production stages** or **Every stage**. See [Guardrails overview](/guardrails/overview) for all 18 rules and Console permissions.


## Stage restriction

**Stage restriction** (`stage-restriction`) allows only exact stage names listed in **Allowed stages** (for example, `production`, `staging`, `dev`). Any other stage name stops before deployment, preventing accidental typos like `prod` vs `prd` from creating orphaned stacks. Because this rule names the allowed stages itself, it always applies to every stage.

Skip this rule if your team deploys dynamic per-branch preview stages (see [stacks-per-git-branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern)), which would be blocked by a fixed list.

## Region restriction

**Region restriction** (`region-restriction`) allows only AWS regions chosen in **Allowed regions** (for example, `eu-west-1`, `eu-central-1`). Operations targeting any other region fail before touching AWS, which keeps stacks inside approved regions for data residency or cost control.

## Command restriction

**Command restriction** (`command-restriction`) blocks selected CLI commands from running against covered stages. You can block:

- `deploy`, `delete`, `dev`, `rollback`
- `deployment-script run` (`deployment-script:run`), `script run` (`script:run`), and `stack recover` (`cf:rollback`)

`diff` and `validate` cannot be blocked so developers can still diagnose issues. [`diff`](/cli/diff) still checks other active guardrails before producing a preview. [`validate`](/cli/validate#validation-levels) does not load organization guardrails.

A common setup is blocking `delete` on **Production stages** so deleting a production stack requires an Owner or Admin to adjust the rule first. Because command restriction only runs inside Stacktape, pair it with **Protect stacks from deletion** ([Security guardrails](/guardrails/security-and-data-protection#require-stack-termination-protection)) to also block deletion through the AWS Console and AWS API.

## Resource type restriction

**Blocked resource types** (`resource-type-restriction`, under **Database restrictions** in the Console) blocks any Stacktape resource type selected in **Blocked resource types**, such as `open-search-domain` or `redis`. Legacy rules listing `redis-cluster` continue to block `redis`. See [Resources](/configuration/resources) for every resource type.

## Resource count limit

**Stacktape resource count limit** (`resource-count-limit`, under **Resource limits** in the Console) caps declared Stacktape resources in a stack via **Max resources per stack** (`1` to `10,000`). The count includes resources Stacktape adds for self-hosted Convex (its buckets and container workloads).

This is an architecture ceiling to keep stacks focused and deploys fast, not a CloudFormation quota check. One Stacktape resource can synthesize dozens of CloudFormation resources.

## Typical production baseline

Guardrails stack independently: a deploy must pass every active rule covering its stage.

| Console rule | Example setting | Scope |
|---|---|---|
| **Stage restriction** | `production`, `staging`, `dev` | Every stage |
| **Region restriction** | `eu-west-1` | Every stage |
| **Command restriction** | `delete` | Production stages |
| [**Protect stacks from deletion**](/guardrails/security-and-data-protection) | Enabled | Production stages |
| **Stacktape resource count limit** | `30` | Every stage |
| [**Protect databases from deletion**](/guardrails/security-and-data-protection) | Enabled | Production stages |
| [**Function memory limit**](/guardrails/resource-limits) | `2048 MB` | Every stage |

## FAQ

### Should I use guardrails or AWS IAM to restrict deployments?

Use both. AWS IAM and Organizations SCPs restrict AWS API calls at the account level; Stacktape guardrails enforce Stacktape-level policies IAM can't express, such as allowed stage names, banned Stacktape resource types, and resource count ceilings.

### Can I use stage restriction with PR preview stages?

No. **Stage restriction** requires exact stage names, so it blocks dynamic branch-based stage names. Skip it if you use [stacks-per-git-branch previews](/ci-cd-and-gitops/stacks-per-git-branch-pattern).

### How does the resource count limit relate to CloudFormation limits?

**Max resources per stack** counts declared Stacktape resources, not the synthesized CloudFormation resources underneath. CloudFormation template validation still enforces AWS's own resource limits separately.
