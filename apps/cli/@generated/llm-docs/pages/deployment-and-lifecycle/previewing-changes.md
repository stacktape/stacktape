# Previewing Changes

[`stacktape diff`](/cli/diff) shows what a deployment would create, update, replace, or remove in an existing AWS stack. It never executes the CloudFormation change set, but it can create secrets and SSM parameters or restore secrets scheduled for deletion.

## When to use diff

`diff` pays off when a bad deploy is expensive: production stages, stacks with databases, or stacks shared across a team.

- **Pre-production deploys:** catch accidental replacements of databases, queues, or load balancers before you apply them.
- **PR reviews:** run `diff` in CI and post the output on the pull request so reviewers see infrastructure changes next to the code diff.
- **Verifying config changes:** see how Stacktape properties map to AWS resources before changing a live stack.

## When NOT to use diff

For a development stage where you can iterate directly, [`stacktape deploy`](/cli/deploy) is faster. `diff` still runs the packaging step and creates a CloudFormation change set, so running it before every small dev change adds unnecessary wait time.

`diff` also requires an already-deployed stack to compare against. For a first deployment to a new stage, run `stacktape deploy` directly.

## Running a preview

Pass the stage and region of a [deployed stack](/deployment-and-lifecycle/deploying-stacks):

```bash
stacktape diff --stage production --region eu-west-1
```

To point to a specific config file:

```bash
stacktape diff --stage production --region eu-west-1 --config ./infra/stacktape.ts
```

See the [`diff` CLI reference](/cli/diff) for all flags. You can save a default stage, region, and AWS profile with [`stacktape defaults set`](/cli/defaults-configure) so you don't have to pass them every time.

## How diff works

`diff` prepares a change set much like [`deploy`](/deployment-and-lifecycle/deploying-stacks), but stops after reading the CloudFormation change set instead of executing it.


## Flow
1. **Validate & prepare**: Parse config, validate guardrails, create any missing secrets and SSM parameters
2. **Package workloads**: Bundle Lambda code and build container images (caching avoids unnecessary rebuilds)
3. **Resolve & generate**: Resolve all resources and produce a new CloudFormation template
4. **Upload & validate**: Upload the template to S3 and validate it with CloudFormation
5. **Create change set**: Ask CloudFormation to compare old vs new template and report what would change
6. **Display results**: Compute a normalized template diff, filter internal churn, and show meaningful resource changes


### What the command does and does not modify

`diff` never executes the CloudFormation change set, so it does not create, update, replace, or delete resources in your stack.

Before it shows the changes, `diff` can write to AWS.

- **Secrets:** restores referenced secrets scheduled for deletion and can generate missing database credentials. In an interactive run, Stacktape asks before generating credentials. For other missing `$Secret` values, it prompts in a terminal and stops in non-interactive or agent runs.
- **SSM parameters:** prompts to create missing `$SsmParam` entries in a terminal (or stops in non-interactive and agent runs).
- **Workload packaging:** packages workloads and reuses cached builds when possible.
- **Temporary preview template:** uploads the generated CloudFormation template to the stack's deployment bucket for validation and change-set creation, then deletes that temporary object when finished.

### Template normalization

Before printing the diff, Stacktape normalizes the old and new templates to strip internal deployment-version metadata and update-forcing properties. This filters out changes such as a new deployment version on an otherwise unchanged stack.

### Change set creation

Stacktape creates a CloudFormation change set with property-level detail enabled so AWS reports which resources will change, which will be replaced, and which replacements are conditional. It is the same evaluation CloudFormation uses during a real update, without executing the update.

## Reading the output

`diff` shows the estimated monthly cost when available, then lists each affected Stacktape resource with its action, up to three highlights, and any replacement warnings. If the last deploy left the stack in a failed state, Stacktape skips the cost comparison with the deployed version.

### Actions

| Symbol | Label | Meaning |
| --- | --- | --- |
| `+` | **new** | Resource exists in your config but not in the deployed stack. |
| `~` | **updated** | The Stacktape resource changes. Check the warnings because CloudFormation may still replace individual child resources. |
| `!` | **replaced** | CloudFormation will create a new physical resource and retire the old one. This can cause downtime or data loss on stateful resources. |
| `-` | **removed** | Resource exists in the deployed stack but not in your config and will be deleted. |

### Highlights

Each changed resource lists up to three highlights for its most important child-resource changes. Lambda functions, ECS services and task definitions, DynamoDB tables, and API Gateway V2 APIs rank first, followed by additions, removals, and replacements. In the terminal, remaining child changes are rolled into a count (for example, `+ 4 more changed child resources`).

A highlight names the AWS resource type and what changed. `Lambda::Function: Code, MemorySize` means the function's code and memory changed. `ECS::TaskDefinition added` means a new task definition was added.

### Replacement warnings

When CloudFormation reports that a property change requires replacing a resource instead of updating it in place, `diff` prints a warning under that resource:

- **Will replace:** CloudFormation determined the resource must be replaced. On stateful resources, creating a new physical resource and retiring the old one can cause downtime or data loss.
- **May replace:** CloudFormation cannot know whether replacement is required until deploy time, because it depends on the resolved values during the update.


> **Warning:** Treat both "Will replace" and "May replace" warnings on stateful resources like [relational databases](/resources/databases/relational-database), [DynamoDB tables](/resources/databases/dynamodb), and [Redis caches](/resources/databases/redis) as destructive. Back up your data before deploying.


### No changes detected

If both CloudFormation and Stacktape detect no changes, `diff` prints `NO CHANGES DETECTED`. If CloudFormation reports only internal churn or dependency re-evaluation that affects no Stacktape resource, `diff` prints `NO MEANINGFUL STACKTAPE RESOURCE CHANGES`.

## Agent mode output

With `--agent`, `diff` switches from colorized interactive output to machine-readable JSONL suited for CI scripts and coding assistants.

The terminal JSONL result includes `data.result.changePlan`, a `stacktape.change-plan.v1` object containing target and baseline identifiers, semantic template and workload-build digests, a short plan ID, Stacktape resource-change counts, protected-resource risks, and `aws-change-set` as the evidence source. It excludes the generated template, resolved property values, credentials, and local paths.

- **No changes at all:** prints `NO CHANGES DETECTED`.
- **Internal changes only:** prints a `SUMMARY` line followed by `NO MEANINGFUL STACKTAPE RESOURCE CHANGES`.
- **Meaningful resource changes:** prints a `SUMMARY` line (for example, `SUMMARY: 2 new, 0 removed, 0 replaced, 1 updated`) followed by one block per resource containing its symbol, name, type, action label, up to three highlights, and any `Will replace` or `May replace` lines.

See [Agent mode in dev](/using-with-ai/agent-mode-in-dev) for broader AI workflow context.

## Using preview in CI/CD

Running `diff` on pull requests lets reviewers check infrastructure changes and replacement warnings before merging:

1. Run `stacktape diff --stage production --region eu-west-1 --agent` on the PR branch.
2. Post the output as a PR comment and check for `Will replace` or `May replace` lines.
3. Run [`stacktape deploy`](/cli/deploy) after merge.

### Example: GitHub Actions preview step

Use `--agent` for output that's easier to parse in scripts:

```bash
stacktape diff --stage production --region eu-west-1 --agent
```

For full pipeline examples, see [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) or [GitOps with the Console](/ci-cd-and-gitops/gitops-with-console).

## Preview vs synth

| | `diff` | [`synth`](/cli/synth) |
| --- | --- | --- |
| **Requires deployed stack** | Yes | No |
| **Shows resource-level diff** | Yes (create, update, replace, delete) | No (writes the full template only) |
| **Detects replacements** | Yes (via CloudFormation change set) | No |
| **Packages workloads** | Yes | No |
| **Modifies stack resources** | No | No |
| **Best for** | Pre-deploy safety check | Inspecting the generated CloudFormation template |

Use `diff` to see what will change against a live stack. Use `synth` to inspect the full CloudFormation template locally without needing an existing deployment.

## Troubleshooting

### "Stack does not exist" error

`diff` needs an existing deployed stack to compare against. If the stage hasn't been deployed yet, deploy it first with [`stacktape deploy`](/cli/deploy).

### Preview shows changes you didn't make

Normalized diffing filters out most internal churn, but a few real changes can still show up when you didn't edit that resource directly:

- **Dependency re-evaluation:** CloudFormation may report updates on resources that depend on another resource you changed.
- **Container image digest changes:** rebuilding a container image with a new digest can mark the service's task definition as updated even if source files didn't change.
- **Changed secret or SSM parameter values:** updating a referenced secret or parameter outside Stacktape can cause referencing resources to appear as updated.

### Preview takes a long time

`diff` packages workloads before creating the change set. It can reuse cached builds, but a Docker layer cache miss can slow image builds. See [container packaging](/packaging/overview#container-packaging) for ways to speed up image builds.

## FAQ

### Does diff cost anything?

Budget for packaging time on your machine or CI runner and AWS requests such as the S3 template upload. Stacktape deletes the temporary template after reading the change set. Secrets and parameters it creates stay in your account and may incur charges.

### How is this different from CloudFormation drift detection?

Drift detection checks whether someone modified AWS resources outside CloudFormation (for example, in the AWS Console). `diff` checks what would happen if you deployed your current Stacktape config onto the existing stack.

### What's the difference between "will replace" and "may replace"?

`Will replace` means CloudFormation already knows the resource must be replaced. `May replace` means CloudFormation can't decide until the update runs, because replacement depends on the resolved values. Treat both the same way on stateful resources like [relational databases](/resources/databases/relational-database) and [DynamoDB tables](/resources/databases/dynamodb): back up your data before deploying.

### What's the difference between diff and Terraform plan?

Both preview infrastructure changes before applying them. `diff` uses CloudFormation change sets, so AWS evaluates the diff and replacement risk directly with no local state file to manage. The tradeoff is that `diff` requires an already-deployed stack, while `terraform plan` can preview a first-time apply against empty state.

### Does diff validate my configuration?

Yes. `diff` runs configuration validation, checks organization [guardrails](/guardrails/overview) when connected to the Console, and validates the generated template with CloudFormation before creating the change set.

### When should I use diff vs just deploying?

Use `diff` on production stages, stacks with databases or queues, or any stage where an accidental replacement would hurt. On disposable dev stages, running [`stacktape deploy`](/cli/deploy) directly is faster because you skip the extra change-set round trip.
