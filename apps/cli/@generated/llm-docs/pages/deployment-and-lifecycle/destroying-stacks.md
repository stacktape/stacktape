# Destroying Stacks

Deleting a stage removes its deployment artifacts and tears down its AWS CloudFormation stack. Before anything is deleted, Stacktape checks your organization's [guardrails](/guardrails/overview), asks for confirmation, and verifies that stack termination protection and resource deletion protection are off.


> **Warning:** Deleting a stage has no undo. Export any data you need or confirm you have a backup outside the stack first. S3 versioning won't save objects once the bucket and its versions are deleted.


## Deleting from the Console

Open **Projects** in the Stacktape Console, select your project and stage, and go to its **Settings** tab. Under **Delete this stage**:

- **Git-connected projects**: click **Delete stage**. A confirmation dialog lists the data stores and resources that will be permanently deleted alongside what stays untouched (secrets, shared email identities, DNS zones/certificates, and **Activity** history). Confirm to run the delete and watch live logs.
- **Projects without a connected repo**: click **Show terminal command** to copy the prefilled CLI command.

Deleting a production stage in the Console requires an **Owner** or **Admin** role.


## Deleting from the CLI

Run [`stacktape delete`](/cli/delete) with `--project`, `--stage`, and `--region`:

```bash
stacktape delete --project my-app --stage dev --region eu-west-1
```

You don't need the config file on disk when you pass those flags, though `beforeDelete` and `afterDelete` hooks only run when a config file is loaded. Pass `--yes` in non-interactive pipelines to skip the confirmation prompt.

## How deletion works

1. **Preflight checks**: checks organization [guardrails](/guardrails/overview) (blocking if a **Command restriction** forbids `delete` or if a database resize is in progress), asks for confirmation, and stops if `terminationProtection` or any resource's `deletionProtection` is enabled. Stacktape never disables deletion protection automatically, and prints the AWS CLI command to turn it off on a protected database.
2. **Pre-delete hooks & artifact cleanup**: runs `beforeDelete` [hooks](/configuration/hooks-and-scripts) (if a config is loaded), removes deployment S3 files, ECR images, and superseded shared Lambda layers while scaling down ECS services and disabling CloudFront distributions.
3. **CloudFormation delete + early slow-resource delete**: starts deleting the CloudFormation stack. Once CloudFormation accepts the delete, Stacktape also starts deleting slow standalone resources directly (RDS/Aurora instances, DynamoDB tables, node-based Redis/Valkey caches, OpenSearch domains, load balancers, and Lambda function URLs) so they don't wait on services or CDNs that reference them.
   - Early deletion skips resources with a non-`Delete` `DeletionPolicy`, deletion protection, or read/cross-region replicas, plus load balancers referenced by unrecognized resources.
   - Early deletion is skipped completely if the stack has a `before:delete` deployment script, a custom resource, or `cloudformationRoleArn`.
   - If CloudFormation refuses the delete (for example, another stack imports an output), early deletion doesn't run, though deployment artifacts may already be gone.
4. **Fast exit during background cleanup**: once only free-to-drain resources remain (disabled CloudFront distributions, stopped ECS services, VPC Lambda ENIs, empty networks, IAM roles, log groups), Stacktape runs `afterDelete` hooks and exits while listing what AWS is still finishing in the background. Databases, DynamoDB tables, caches, NAT gateways, SNS topics, non-empty buckets, function URLs, custom resources, and all dev-mode stages are waited on until gone. A new deploy to the same stage waits for background cleanup to finish.

Retained resources, RDS final snapshots, and shared resources are listed in CLI output (and can still bill until removed). If CloudFront replicas delay Lambda@Edge cleanup in `us-east-1`, Stacktape prints the commands to delete the function later.

## Termination protection

Set `deploymentConfig.terminationProtection: true` on production stages to block accidental deletion at the CloudFormation level (in both Stacktape and the AWS Console). It costs nothing; leave it off on short-lived dev or PR stages so they can be deleted in one step.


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
      terminationProtection: true
    }
  };
});
```


To delete a protected stack later, redeploy with `terminationProtection: false`, then delete the stage.

### Organization guardrails

To enforce protection across projects, open **Security → Guardrails** in the Console and enable:

- **Command restriction**: block `delete` on production stages (or all stages).
- **Protect stacks from deletion**: require `terminationProtection: true` in every matching config.
- **Protect databases from deletion**: require `deletionProtection` on relational and Aurora DSQL databases. `true` always passes; `'production'` passes on stages it protects.

## Handling failed deletions

If CloudFormation can't delete a resource, the stack enters `DELETE_FAILED`. If that happens during background cleanup after the CLI exited, the next deploy reports the error and the next delete retries it. Check the failing resource in the AWS Console (or `aws cloudformation describe-stack-events`), fix the blocker, and delete again:

| Cause | Fix |
|-------|-----|
| S3 bucket has objects added outside Stacktape | Empty the bucket, then retry delete |
| AWS-level deletion protection is enabled | Disable protection in AWS Console or AWS CLI, then retry |
| Security group is referenced by another stack | Delete or update the dependent stack first |
| IAM role is referenced by an external policy | Remove the external reference, then retry |
| Unhandled error in a `before:delete` deployment script | Fix or catch the error in the script, then retry |

## When to delete vs keep

Running container services, provisioned databases, Lambda provisioned concurrency, and DynamoDB storage keep billing without traffic.

| Scenario | What to do | Why |
|----------|------------|-----|
| Merged PR preview stage | Delete automatically | Automate teardown on PR close in [Git deployments](/ci-cd-and-gitops/gitops-with-console) |
| Idle dev stage | Delete or enable [sleeping stages](/managing-costs/sleeping-stages) | Redeploys from config in minutes |
| Staging between releases | Keep or schedule sleep | Avoids reseeding test data every release |
| Replaced production stage | Keep until new stage is verified | Preserves a fast fallback |

## FAQ

### Can I delete a stack without the original config file?

Yes. Pass `--project`, `--stage`, and `--region` to `stacktape delete` (or delete from the stage's **Settings** tab in the Console). `beforeDelete` and `afterDelete` hooks only run when a config file is loaded.

### What happens to my data when I delete a stack? Can I recover it?

Stacktape can't undo a deletion. Recovery depends on backups kept outside the stack or retained RDS snapshots, so export anything you need beforehand (or in a `beforeDelete` hook).

### Does stack deletion cost anything?

CloudFormation doesn't charge for deleting a stack, and resource billing stops once resources finish deleting. Retained RDS final snapshots keep incurring snapshot storage charges until deleted.

### What is the difference between deleting a stack and rolling back?

Deleting tears down the entire stack and its resources. [Rolling back](/deployment-and-lifecycle/rollbacks) restores a running stack to an earlier release without destroying it.
