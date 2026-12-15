# Rollbacks

Stacktape supports two rollback paths depending on your stack's state: **version rollback** (in the Console or via [`stacktape rollback`](/cli/rollback)) re-deploys an earlier working release from stored artifacts, and **CloudFormation rollback** ([`stacktape stack recover`](/cli/cf-rollback)) unwinds a stack stuck in a failed update. Neither needs your local source code or config file.

## When to use each rollback type

| Scenario | How to recover | What it does |
|---|---|---|
| Last deploy succeeded but has a bug | Console (**Roll back to this**) or `stacktape rollback` | Re-deploys an earlier release's template and artifacts as a new version |
| Deploy failed and you want to fix and continue | `stacktape deploy` | Continues from `CREATE_FAILED` or `UPDATE_FAILED`, keeping what succeeded |
| Update failed and you want to undo it | `stacktape stack recover` | Runs CloudFormation rollback and deletes the failed deploy's artifacts |
| First deploy failed and you want to remove it | `stacktape delete` | Deletes the stack and everything the failed deploy created |

## Version rollback

Version rollback re-deploys an earlier release's CloudFormation template and reuses its stored Lambda bundles (S3) and container images (ECR) without rebuilding. Rolling back from `v000005` to `v000003` creates `v000006` with `v000003`'s template instead of rewriting history.

### In the Console

1. Open **Projects → `<project>` → `<stage>` → Activity**.
2. Click **Roll back to this** on the earlier succeeded deploy you want to restore. (You can also open the current live deploy's page and click **Roll back to previous**, or open any earlier deploy and click **Roll back to this deploy**.)
3. Review **Now running**, **Goes back to**, and **What goes back** (the configuration diff between the two releases) in the confirmation dialog.
4. Click **Roll back**. The Console opens the rollback's **Logs** tab as it runs.

If a Git push rule deploys this stage, the next push to that branch deploys over the rollback.


### With the CLI

Roll back one stored version (undoes the latest deploy):

```bash
stacktape rollback --stage production --region eu-west-1
```

Roll back to a specific version or step back multiple releases:

```bash
stacktape rollback --stage production --region eu-west-1 --target-version v000003
```

```bash
stacktape rollback --stage production --region eu-west-1 --rollback-steps 3
```

List available stored versions before rolling back:

```bash
stacktape rollback --stage production --region eu-west-1 --list-versions
```

Passing the current version restores that release, which repairs workloads left on mixed code after a failed fast deployment.

### What version rollback checks and restores

Every deploy that changes the stack (including fast deployments) records a numbered release (`v000001`, `v000002`, …). When you roll back, Stacktape:

1. **Verifies stored artifacts and safety:** confirms the target template, Lambda zips, and ECR images still exist. Blocks releases that enable `sleep` or all-Spot capacity unless the stage is confirmed non-production, and asks for confirmation if the rollback would delete or replace a durable workflow with active runs.
2. **Warns on non-replayed features:** prints warnings for features rollback can't replay:
   - **State-embedding directives (`$File` and similar) and custom directives:** rollback deploys the values baked in at the original deploy time.
   - **TypeScript transforms and `afterDeploy` [hooks](/configuration/hooks-and-scripts):** not re-run during rollback.
   - **[Release commands](/deployment-and-lifecycle/release-commands):** rollback neither runs nor reverses database migrations.
3. **Updates the stack and bucket syncs:** patches the deployment version, updates the CloudFormation stack, and restores synced S3 bucket files from the target version's manifest.

A rollback moves the code and the configuration back, but the database schema stays where the last migration left it:


> Picture: An example: v000003 runs until v000004 deploys with a migration, then v000005. Rolling back creates v000006, which runs the code and configuration of v000003. The database schema changes once, at v000004, and stays changed after the rollback.


### Artifact retention

By default, Stacktape keeps **25 previous versions** (plus the current release) in S3 and ECR. Once older artifacts are cleaned up, you can't roll back to them. Adjust the retention window with `deploymentConfig.previousVersionsToKeep`:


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
    resources: {
      api
    },
    deploymentConfig: {
      previousVersionsToKeep: 20
    }
  };
});
```


## CloudFormation rollback

[`stacktape stack recover`](/cli/cf-rollback) is a CLI command that runs CloudFormation's native rollback on a stack stuck in `UPDATE_FAILED` or `UPDATE_ROLLBACK_FAILED`, then deletes artifacts uploaded by the failed deploy.

```bash
stacktape stack recover --stage production --region eu-west-1
```

By default, a failed deploy leaves created resources in place so the next `stacktape deploy` can continue from where it stopped (unless [automatic rollback](/deployment-and-lifecycle/deploying-stacks#automatic-rollback) is on). Use `stack recover` only when you want to undo a failed update instead of fixing forward:

- **Failed first deploy (`CREATE_FAILED`):** run [`stacktape delete`](/cli/delete) directly; rolling back a failed creation leaves an empty `ROLLBACK_COMPLETE` stack you still have to delete.
- **Stuck rollback (`UPDATE_ROLLBACK_FAILED`):** pass `--resources-to-skip` with the blocking CloudFormation logical IDs, then inspect those resources before deploying again. If a resource was deleted outside CloudFormation or references a missing AMI, you may need to finish recovery in the AWS Console.

## FAQ

### What happens to my database during a rollback?

Rolling back does not reverse database migrations or run [release commands](/deployment-and-lifecycle/release-commands), though an `after:deploy` [deployment script](/deployment-and-lifecycle/deployment-scripts-and-hooks) can still run if CloudFormation creates or updates its custom resource. Make sure the older code works with your current database schema and handle data changes separately.

### Can I roll forward after a rollback?

Yes. Rolling back from `v000005` to `v000003` creates `v000006`, so the next normal deploy continues forward from `v000006` (and you can still roll back to any other retained version).

### Why can't I roll back to an old version?

A version is only restorable while its template, Lambda zips, and ECR images are still retained (25 older versions by default). Raise `deploymentConfig.previousVersionsToKeep` if you need a longer rollback window.
