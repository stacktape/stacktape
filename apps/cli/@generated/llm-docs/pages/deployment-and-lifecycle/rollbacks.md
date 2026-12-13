# Rollbacks

Stacktape has two rollback commands for different failure states: [`stacktape rollback`](/cli/rollback) re-deploys an earlier working version from stored deployment artifacts, and [`stacktape stack recover`](/cli/cf-rollback) runs CloudFormation's rollback flow on a stack stuck in a failed state. Neither needs your local source code or config file; version rollback reuses stored templates and packaged artifacts instead of rebuilding from your working tree.

## When to use each rollback type

| Scenario | Command | What it does |
|----------|---------|--------------|
| Last deploy succeeded but introduced a bug | `stacktape rollback` | Re-deploys a previous version's CloudFormation template as a new version |
| Deploy failed and you want to continue from the failure | `stacktape deploy` | Fixes and continues a stack left in `CREATE_FAILED` or `UPDATE_FAILED`, keeping what the failed deploy created |
| Update failed and you want to undo it instead | `stacktape stack recover` | Runs CloudFormation rollback and cleans up the failed deploy's artifacts |
| First deploy failed and you want to remove it | `stacktape delete` | Deletes the stack and everything the failed deploy created |
| You want to go back several releases | `stacktape rollback --rollback-steps 3` | Targets an older stored version by stepping back N versions |

## Version rollback

[`stacktape rollback`](/cli/rollback) re-deploys a previous version's CloudFormation template and reuses its stored Lambda zips and container images. It creates a new deployment version rather than rewriting history. Use it when your stack is healthy (the last deploy finished) but the new code or config is broken.

### How it works

A deployment that changes the stack records a release (`v000001`, `v000002`, and so on), including a fast deployment. Stacktape stores templates and Lambda bundles in the deployment bucket and container images in Amazon ECR.

1. **Resolves the target version:** uses `--target-version` if given, or steps back `--rollback-steps` stored versions (default: `1`, skipping releases already removed by retention). Passing the current version restores that release, which repairs workloads left on different code after a failed fast deployment.
2. **Checks capacity:** Stacktape blocks a release that enables `sleep` or can run every instance of a service on Spot unless it can confirm the stage is non-production.
3. **Verifies stored artifacts:** checks the template and its referenced artifacts. If the rollback would delete or replace a durable workflow with runs in progress, Stacktape warns that those runs will fail and requires confirmation.
4. **Checks rollback safety:** inspects the deployed stack's rollback safety metadata and warns about features that don't replay on rollback (`$File` and other state-embedding directives, TypeScript transforms, `afterDeploy` hooks and custom directives). It also checks the local config, if present, for `releaseCommand`.
5. **Deploys the old template:** downloads the target template, patches its deployment version output, uploads it, and updates the CloudFormation stack.
6. **Restores bucket-synced content:** restores synced S3 bucket files from the target version's manifest. If that restore fails, Stacktape warns that static websites may need a fresh deploy from the original commit.

Rolling back from `v000005` to `v000003` creates `v000006` with `v000003`'s template. The next normal deploy continues from `v000006`.

### Basic usage

Roll back one stored version (undoes the most recent deploy):

```bash
stacktape rollback --stage production --region eu-west-1
```

Roll back to a specific version:

```bash
stacktape rollback --stage production --region eu-west-1 --target-version v000003
```

Roll back multiple steps:

```bash
stacktape rollback --stage production --region eu-west-1 --rollback-steps 3
```

### Listing available versions

Check which versions are still stored before rolling back:

```bash
stacktape rollback --stage production --region eu-west-1 --list-versions
```

This prints the current version and every version with a stored template in the deployment bucket. Stacktape still verifies that the selected version's artifacts are intact before starting the rollback.

### Artifact retention

By default, Stacktape keeps **25 previous versions** in the deployment bucket (plus the current release). Once older artifacts are cleaned up, you can no longer roll back to those versions. Adjust the window with `deploymentConfig.previousVersionsToKeep`:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    })
  });

  return {
    resources: { api },
    deploymentConfig: {
      previousVersionsToKeep: 20
    }
  };
});
```


Raise `previousVersionsToKeep` if you need a longer rollback window; lower it if you deploy frequently with large artifacts and want less S3 and ECR storage usage.

### Rollback safety warnings

After verifying artifacts, Stacktape prints non-blocking warnings if the deployed stack uses features that rollback can't replay:

- **State-embedding directives (`$File` and similar):** the template bakes in the values from the original deploy. If the file changed since then, rollback deploys the old content.
- **TypeScript transforms:** transforms aren't stored in the CloudFormation template and may need manual review after rollback.
- **`afterDeploy` hooks:** [hooks](/configuration/hooks-and-scripts) (such as post-deploy scripts or cache warming) don't run again during rollback.
- **Custom directives:** their values were resolved at the original deploy time.
- **Release commands:** when your local config defines a [`releaseCommand`](/deployment-and-lifecycle/release-commands), Stacktape warns that rollback neither runs nor reverses it.

Deployments that predate rollback safety metadata still proceed with a general warning that any of the features above may need manual follow-up. Because rollback runs a normal CloudFormation stack update, it can still fail for CloudFormation reasons.

## CloudFormation rollback

[`stacktape stack recover`](/cli/cf-rollback) runs CloudFormation's rollback flow on a stack stuck in a failed state and deletes the artifacts uploaded during the failed deploy. It returns the stack to its last working CloudFormation state rather than targeting a numbered version.

### When to use stack recover

By default, a failed deployment keeps what it created and leaves the stack in `CREATE_FAILED` or `UPDATE_FAILED` unless [automatic rollback](/deployment-and-lifecycle/deploying-stacks#automatic-rollback) is enabled. Running `stacktape deploy` again continues from the failure.

Use `stacktape stack recover` when you want to undo a failed update (`UPDATE_FAILED` or `UPDATE_ROLLBACK_FAILED`) instead of continuing it. For a failed first deployment, run [`stacktape delete`](/cli/delete) directly. Rolling back a failed creation leaves an empty `ROLLBACK_COMPLETE` stack that you still have to delete.

You don't need `stack recover` if:

- The stack is healthy and you want an earlier release: use `stacktape rollback`.
- The stack already rolled back automatically on its own.

Only `UPDATE_ROLLBACK_FAILED` accepts `--resources-to-skip`. Pass the CloudFormation logical IDs that block the rollback, then inspect the skipped resources before deploying again.

### Basic usage

```bash
stacktape stack recover --stage production --region eu-west-1
```

Once CloudFormation finishes rolling back, Stacktape deletes the deployment artifacts uploaded during the failed deploy.

## FAQ

### What's the difference between `stacktape rollback` and `stacktape stack recover`?

`stacktape rollback` re-deploys a chosen earlier version as a new version on a healthy stack. `stacktape stack recover` triggers CloudFormation's native rollback on a stack left in `UPDATE_FAILED` or `UPDATE_ROLLBACK_FAILED`, then cleans up artifacts from the failed deploy.

### What happens to my database during a rollback?

`stacktape rollback` does not reverse database migrations or run [release commands](/deployment-and-lifecycle/release-commands). A [deployment script](/deployment-and-lifecycle/deployment-scripts-and-hooks) triggered by `after:deploy` can run when CloudFormation creates or updates its custom resource. Check that the old code works with the current schema and handle any necessary data changes separately.

### How do I know which version to roll back to?

Run `stacktape rollback --list-versions` to list stored versions (`v000001`, `v000002`, and so on) alongside the current version. For most incidents, rolling back one step (the default) undoes the last deploy.

### Can I roll forward after a rollback?

Yes. Rolling back from `v000005` to `v000003` creates `v000006`. From there you can deploy normally with [`stacktape deploy`](/cli/deploy) or roll back again to any stored version.

### Why can't I roll back to an old version?

A version is only a valid target while its template and referenced artifacts are available in S3 and ECR. Once cleanup removes them (after 25 older versions by default), `stacktape rollback` can't restore that version. Increase `deploymentConfig.previousVersionsToKeep` if you need a longer window.

### Does CloudFormation rollback always succeed?

No. CloudFormation rollback can fail if someone deleted a resource outside CloudFormation or if the previous configuration references something that no longer exists (such as a deleted AMI). If the stack reaches `UPDATE_ROLLBACK_FAILED`, you can retry with `--resources-to-skip`. You may need to recover it in the AWS Console or AWS CLI before deploying again.
