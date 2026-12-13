# Destroying Stacks

[`stacktape delete`](/cli/delete) removes a stage's deployment artifacts and deletes its AWS CloudFormation stack. Before deleting anything, Stacktape checks any applicable organization [guardrails](/guardrails/overview), asks for confirmation (unless `--yes` is passed), and verifies that stack termination protection and resource deletion protection are off.

## How deletion works

`stacktape delete` runs in this order:

1. **Load stack and check guardrails**: reads the deployed stack's details, loads organization guardrails when connected to the Console, and rejects the command if a guardrail blocks deletion (or if an unfinished database resize is in progress).
2. **Confirm deletion**: prompts for confirmation unless `--yes` is passed. Aborting exits without changing anything.
3. **Check termination protection**: if `deploymentConfig.terminationProtection` is enabled on the stack, stops with an error. You must redeploy with `terminationProtection: false` before deleting.
4. **Check deletion protection**: if any resource has deletion protection enabled (such as a database with `deletionProtection: true`), lists those resources, prints the AWS CLI command to disable protection on a database, and stops before deleting anything. Stacktape never turns deletion protection off during a delete, so deleting directly through CloudFormation preserves protected databases too.
5. **Run `beforeDelete` hooks**: if a config file is loaded, runs configured `beforeDelete` [hooks](/configuration/hooks-and-scripts) before deleting artifacts or stack resources.
6. **Clean up deployment artifacts**: Stacktape removes deployment files and images while it starts scaling down ECS services and disabling CloudFront distributions. It removes the remaining stage records once CloudFormation accepts the request.
7. **Delete the CloudFormation stack**: CloudFormation removes the stack's resources in dependency order.
8. **Delete slow resources early**: once CloudFormation starts deleting, Stacktape begins deleting RDS instances, Aurora instances, DynamoDB tables, node-based Redis and Valkey caches, OpenSearch domains, load balancers, and Lambda function URLs directly so they don't wait for services, functions, and CDNs that reference them. It skips any resource whose `DeletionPolicy` isn't `Delete`, that has deletion protection on, or that has read or cross-region replicas, plus any load balancer referenced by an unrecognized resource. Early deletion is skipped entirely when the stack has a `before:delete` deployment script, a custom resource, or a CloudFormation service role (`cloudformationRoleArn`). If the delete fails or is interrupted, Stacktape lists any data stores it already started deleting without final snapshots. If CloudFormation refuses the delete (for example because another stack imports an output), Stacktape skips early deletion and reports CloudFormation's reason. Deployment artifacts may already be gone.
9. **Finish when only free resources remain**: once only resources eligible for background deletion remain (disabled CloudFront distributions, ECS services with stopped tasks, VPC Lambda network interfaces, empty networks, IAM roles, log groups), the command exits and lists what AWS is still removing in the background. Databases, DynamoDB tables, caches, NAT gateways, SNS topics, non-empty buckets, function URLs, and custom resources are waited on until gone. Dev-mode stages always wait until deletion finishes completely.
10. **Run `afterDelete` hooks**: the CLI runs these hooks before it exits, even if AWS is still finishing background cleanup.


> **Warning:** `stacktape delete` has no undo. Export the data you need or verify that you have a backup outside the resources you're deleting. S3 versioning alone won't protect data if the bucket and all its versions are removed.


## Using the CLI

Pass the project name, stage, and region to [`stacktape delete`](/cli/delete):

```bash
stacktape delete --project my-app --stage dev --region eu-west-1
```

`stacktape delete` does not require a config file when you pass `--project`, `--stage`, and `--region` (note that `beforeDelete` and `afterDelete` hooks run only when a config file is loaded). See the [`stacktape delete` CLI reference](/cli/delete) for all flags.

## Termination protection

Set `deploymentConfig.terminationProtection: true` to block accidental stack deletion at the AWS CloudFormation level. When enabled, both `stacktape delete` and the AWS Console refuse to delete the stack until you redeploy with `terminationProtection: false`.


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
      terminationProtection: true
    }
  };
});
```


To delete a protected stack later, redeploy with `terminationProtection: false`, then run `stacktape delete`.

## When to use termination protection

Enable `terminationProtection: true` on any stage carrying production data or live traffic. It costs nothing and requires one deliberate redeploy before deletion. Leave it off on short-lived dev or PR preview stages so they can be torn down in one command.

## Lifecycle hooks

When a config file is loaded, `stacktape delete` runs [`beforeDelete` hooks](/configuration/hooks-and-scripts) before removing deployment artifacts. After a successful delete operation, `afterDelete` runs before the CLI exits. AWS may still be completing background cleanup. Without a config file, neither hook runs.

## Guardrails

When connected to the Stacktape Console, the CLI checks organization [guardrails](/guardrails/overview) before anything is deleted, whether or not a config file is present. A `command-restriction` guardrail blocking `delete` stops the command immediately.

## What gets deleted

`stacktape delete` removes:

- **Deployment artifacts**: the stage's deployment S3 bucket contents, ECR images, and superseded shared Lambda layers.
- **CloudFormation-managed resources**: the resources in the stack template, subject to their deletion policies.

The CLI lists resources AWS is still deleting and shared resources it retained. Retained resources and snapshots can still incur charges. If CloudFront replicas prevent Lambda@Edge cleanup in `us-east-1`, the CLI prints commands to check and delete the function later. A new deploy to the same stage waits for background deletion to finish.

## Handling failed deletions

If CloudFormation cannot delete a resource (for example, an S3 bucket populated outside Stacktape, a failing `before:delete` deployment script, or AWS-level deletion protection), the stack enters `DELETE_FAILED`. If that happens during background cleanup after `stacktape delete` already exited, the next `stacktape deploy` reports CloudFormation's error and the next `stacktape delete` retries it.

Inspect stack events in the AWS Console or with `aws cloudformation describe-stack-events`, resolve the blocker, and run `stacktape delete` again.

Common causes of deletion failures:

| Cause | Fix |
|-------|-----|
| S3 bucket has objects added outside Stacktape | Empty the bucket manually, then retry delete |
| Resource has deletion protection enabled at the AWS level | Disable protection via the AWS Console or AWS CLI, then retry |
| Security group is referenced by a resource in another stack | Delete or update the dependent stack first |
| IAM role is referenced by an external policy | Remove the external reference, then retry |

## When to delete vs. when to keep

| Scenario | Recommendation | Why |
|----------|---------------|-----|
| PR preview stage after merge | Delete immediately | Always-on resources keep billing until removed |
| Development stage unused for weeks | Delete (or use [sleeping stages](/managing-costs/sleeping-stages)) | Redeploys from config in minutes |
| Staging environment between releases | Keep (or schedule sleep) | Avoids reseeding test data on every release |
| Production stage being replaced | Keep until the new stage is verified | Preserves a fast fallback path |

Running [web services](/resources/compute/web-service), [private services](/resources/compute/private-service), [worker services](/resources/compute/worker-service), and provisioned [database instances](/resources/databases/relational-database) can keep billing without traffic. So can [Lambda provisioned concurrency](/resources/compute/lambda-function) and [DynamoDB storage](/resources/databases/dynamodb).

Automate preview cleanup on branch delete or PR close using the [stacks per git branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern).

## FAQ

### Can I delete a stack without the original config file?

Yes. Pass `--project`, `--stage`, and `--region` to `stacktape delete`. The `beforeDelete` and `afterDelete` hooks defined in the config file won't run.

### What happens to my data when I delete a stack? Can I recover it?

Stacktape can't undo a deletion. Recovery depends on what you retained, such as a database snapshot or a backup outside the stack. Export anything you need first, or run an export in a `beforeDelete` [hook](/configuration/hooks-and-scripts).

### How do I prevent team members from accidentally deleting production?

Set `deploymentConfig.terminationProtection: true` on production so deleting requires a deliberate redeploy with `terminationProtection: false`. For organization-wide enforcement, configure a `command-restriction` or `require-stack-termination-protection` [guardrail](/guardrails/overview) in the Stacktape Console.

### Does stack deletion cost anything?

CloudFormation does not charge for deleting a stack, and resource billing stops once resources finish deleting. Any retained RDS final snapshots can incur RDS snapshot storage charges until you delete them.

### What if my stack is stuck in DELETE_FAILED?

Read the failing resource and error in CloudFormation events (`aws cloudformation describe-stack-events` or the AWS Console), fix the underlying blocker (such as emptying a non-empty bucket or removing a cross-stack reference), and run `stacktape delete` again.

### What is the difference between deleting a stack and rolling back?

Deleting tears down the entire stack and its resources. [Rolling back](/deployment-and-lifecycle/rollbacks) restores a stack to a previous release while keeping it running.
