# Previewing Changes

[`stacktape diff`](/cli/diff) shows what a deploy would create, update, replace, or remove in an existing AWS stack. It never executes the CloudFormation change set, so live stack resources stay untouched.


## When to use diff

Use `diff` when a mistake is expensive: production stages, stacks with databases, or stacks shared across a team.

- **Before production deploys:** catch accidental replacements of databases, queues, or load balancers before applying them.
- **In pull requests:** run `diff --agent` in CI and post the summary on the PR so reviewers see infrastructure changes next to the code diff.
- **Verifying config edits:** check how Stacktape properties map to AWS changes on a live stack.

Skip `diff` on a first deployment (it needs an existing stack to compare against) and on disposable dev stages, where running [`stacktape deploy`](/cli/deploy) directly is faster.

## Running a preview

Pass the stage and region of a [deployed stack](/deployment-and-lifecycle/deploying-stacks):

```bash
stacktape diff --stage production --region eu-west-1
```

To point to a specific config file:

```bash
stacktape diff --stage production --region eu-west-1 --config ./infra/stacktape.ts
```

Save a default stage and region with [`stacktape defaults set`](/cli/defaults-configure) to omit those flags. See the [`diff` CLI reference](/cli/diff) for all options.

## How diff works

`diff` runs the same validation, packaging, and template generation as [`deploy`](/deployment-and-lifecycle/deploying-stacks), asks CloudFormation for a property-level change set, strips internal deployment-version churn, and stops without executing it.


## Flow
1. **Validate & prepare**: Parse config, check guardrails, prepare any missing secrets and SSM parameters
2. **Package workloads**: Bundle Lambda code and build container images (reuses cached builds)
3. **Resolve & generate**: Resolve resources and produce the new CloudFormation template
4. **Upload & validate**: Upload a temporary template to S3 and validate it with CloudFormation
5. **Create change set**: Ask CloudFormation to compare old vs new template with property-level detail
6. **Display results**: Normalize out internal churn and print meaningful resource changes


### What diff can modify in AWS

`diff` never creates, updates, replaces, or deletes resources in your stack. Before creating the change set, it can still make these AWS calls:

- **Secrets and SSM parameters:** restores referenced secrets scheduled for deletion and can generate missing database credentials (asking first in a terminal). For other missing `$Secret` or `$SsmParam` values, it prompts in a terminal and stops in non-interactive or agent runs.
- **Temporary preview template:** uploads the generated template to the stack's deployment bucket for validation and change-set creation, then deletes that temporary object when finished.

## Reading the output

`diff` prints the estimated monthly cost change when available, then lists each affected Stacktape resource with its action, up to three child-resource highlights, and any replacement warnings. If the last deploy left the stack in a failed state, Stacktape skips the cost comparison.

### Actions

| Symbol | Label | Meaning |
| --- | --- | --- |
| `+` | **new** | Exists in your config, not in the deployed stack. |
| `~` | **updated** | Updated in place, though individual child resources may still be replaced. Check the warnings below it. |
| `!` | **replaced** | CloudFormation creates a new physical resource and retires the old one. Can cause downtime or data loss on stateful resources. |
| `-` | **removed** | Exists in the deployed stack, not in your config; will be deleted. |

### Highlights

Each changed resource lists up to three child-resource highlights, prioritizing Lambda functions, ECS services and task definitions, DynamoDB tables, and API Gateway V2 APIs before additions, removals, and replacements. Remaining child changes collapse into a count (for example, `+ 4 more changed child resources`).

A highlight names the AWS type and what changed: `Lambda::Function: Code, MemorySize` means code and memory changed; `ECS::TaskDefinition added` means a new task definition will be created.

### Replacement warnings

- **Will replace:** CloudFormation determined the resource must be replaced.
- **May replace:** CloudFormation cannot decide until deploy time because replacement depends on resolved values during the update.


> **Warning:** Treat both "Will replace" and "May replace" on stateful resources ([relational databases](/resources/databases/relational-database), [DynamoDB tables](/resources/databases/dynamodb), [Redis caches](/resources/databases/redis)) as destructive, and back up your data before deploying.


### No changes detected

If neither CloudFormation nor Stacktape finds changes, `diff` prints `NO CHANGES DETECTED`. If CloudFormation reports only internal churn or dependency re-evaluation with no Stacktape resource changes, `diff` prints `NO MEANINGFUL STACKTAPE RESOURCE CHANGES`.

## Agent mode and CI/CD

Pass `--agent` for machine-readable JSONL output suited for CI scripts, PR comments, and coding assistants:

```bash
stacktape diff --stage production --region eu-west-1 --agent
```

The final JSONL result includes `data.result.changePlan` (`stacktape.change-plan.v1`) with target and baseline IDs, template and build digests, plan ID, resource-change counts, protected-resource risks, and `aws-change-set` as the evidence source. It excludes the generated template, resolved values, credentials, and local paths.

- **No changes:** prints `NO CHANGES DETECTED`.
- **Internal churn only:** prints `SUMMARY` followed by `NO MEANINGFUL STACKTAPE RESOURCE CHANGES`.
- **Resource changes:** prints `SUMMARY: <counts>` followed by one block per changed resource with its symbol, name, type, action, up to three highlights, and any `Will replace` or `May replace` lines.

In a PR workflow, run `diff --agent` on the branch, post the output on the pull request to flag replacement warnings, and run [`stacktape deploy`](/cli/deploy) after merge. See [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd), [GitOps with the Console](/ci-cd-and-gitops/gitops-with-console), and [Agent mode in dev](/using-with-ai/agent-mode-in-dev).

## Preview vs synth

| | `diff` | [`synth`](/cli/synth) |
| --- | --- | --- |
| **Requires deployed stack** | Yes | No |
| **Shows resource-level diff** | Yes (create, update, replace, delete) | No (writes the full template only) |
| **Detects replacements** | Yes (CloudFormation change set) | No |
| **Packages workloads** | Yes | No |
| **Modifies stack resources** | No | No |
| **Best for** | Pre-deploy safety check | Inspecting the generated CloudFormation template |

## Troubleshooting

- **"Stack does not exist":** `diff` compares against a live stack. Deploy the stage once with [`stacktape deploy`](/cli/deploy) first.
- **Unexpected changes shown:** Usually caused by CloudFormation dependency re-evaluation, a rebuilt container image producing a new digest, or a referenced secret/SSM parameter edited outside Stacktape.
- **Slow preview:** `diff` packages workloads before creating the change set. Docker layer cache misses slow image builds; see [container packaging](/packaging/overview#container-packaging).

## FAQ

### Does diff cost anything?

Stacktape adds no charge. Standard AWS requests (such as the S3 template upload) apply, and Stacktape deletes the temporary preview template afterward; any missing secrets or SSM parameters it creates stay in your account and bill normally.

### How is this different from CloudFormation drift detection?

Drift detection checks whether someone edited AWS resources outside CloudFormation (for example, in the AWS Console). `diff` checks what would change if you deployed your current Stacktape config onto the existing stack.

### What's the difference between diff and Terraform plan?

`diff` uses CloudFormation change sets, so AWS evaluates the diff and replacement risk directly with no state file to manage. The tradeoff is that `diff` requires an already-deployed stack, whereas `terraform plan` can preview a first-time apply against empty state.
