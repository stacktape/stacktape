# Connecting Your AWS Account

Stacktape deploys into your own AWS account through a cross-account IAM role created by a single CloudFormation stack. Once connected, Stacktape assumes short-lived credentials automatically, with no static AWS access keys to store or rotate. Your projects can deploy to any supported AWS region.

## Overview

Open **AWS accounts** (`/aws-accounts`) in the Stacktape Console to connect and manage AWS accounts for your organization. Each row shows the account name and AWS account ID, status and access mode (**Can deploy** or **Read-only**), project count, regions, and when it was added. You can connect multiple AWS accounts to one organization, such as separate production and development accounts.

Connecting an account is free, and it changes nothing already running in your account. AWS charges for the infrastructure you deploy and for S3 usage in the cost report bucket. For the exact CloudFormation resources and IAM permissions created, see [AWS permissions](/stacktape-console/aws-permissions).

If you already deploy with the CLI without an account, you can connect from the terminal instead: [`stacktape connect`](/cli/open-source-cli#connect-the-console-later) signs you in, connects the AWS account of your current AWS credentials, and prints a link to your projects in the Console. The Stacktape stacks already in that account appear as projects and stages, without a redeploy.

The Console needs a connected account; the open-source CLI does not. Without a Stacktape account, the CLI deploys with your own AWS credentials. See [Use the CLI without an account](/cli/open-source-cli).

## Walkthrough

Connecting an AWS account requires `org:manage-aws-accounts` (Owners and Admins).

1. **Open the connection form.** Go to **AWS accounts** (`/aws-accounts`). If the organization has no accounts yet, the form opens directly on the page; otherwise click **Connect an AWS account**.
2. **Name the account.** Enter a label for Stacktape, such as `production` or `client-acme`.
3. **Create the stack in AWS.** Click **Open AWS CloudFormation**. AWS opens a pre-filled Quick Create Stack page in `eu-west-1`. Tick the box acknowledging that the stack creates IAM resources, then click **Create stack**.
4. **Return to the Console.** Stack creation takes about a minute. The Console checks for completion automatically (every 3 seconds for the first 10 minutes, then every 30 seconds up to an hour, and immediately when you switch back to the tab) and flips the status to **Connected** once AWS reports back.

> **Warning:** The connection CloudFormation stack must stay in **eu-west-1** (the link targets `eu-west-1` automatically). Your projects and stacks can still deploy to any supported AWS region.

## Connection States

| State (UI / API) | Meaning | Action needed |
|------------------|---------|---------------|
| **Connected** (`ACTIVE`) | Stacktape can assume the role. Also shows **Can deploy** (`PRIVILEGED`) or **Read-only** (`BASIC`). | None. If **Update available** appears, click it to update the stack for named audit logs; if **Allow deploys** appears on a read-only account, click it to upgrade access. |
| **Connecting** or **Setup not finished** (`PENDING`) | AWS hasn't confirmed the connection. After 3 minutes, the label changes to **Setup not finished**. | Choose **Finish setup** to reopen AWS CloudFormation, or remove the unfinished attempt. |
| **Could not connect** (`PENDING`) | The setup failed. | Check **Status** for the reason. Choose **Finish setup** if available. If the account is already connected elsewhere, remove this attempt. |
| **No access** (`BLOCKED`) | Stacktape can't assume the role. | Check the role and trust policy in AWS. If the role was deleted, choose **Disconnect** and connect the account again. |

## Common Tasks

### Connecting multiple AWS accounts

Click **Connect an AWS account** on `/aws-accounts` and repeat the flow for each AWS account (for example, one account per client or separate dev and production accounts). Each account gets its own CloudFormation stack and IAM role.

### Choosing the account for a CLI command

CLI commands that work with a deployed stack, such as `deploy`, `delete` and `rollback`, run in one connected account. The CLI picks it in this order:

1. `--aws-account <name>`, the account's name in the Console.
2. The account your local AWS credentials belong to: `--profile`, then `AWS_PROFILE`, then `AWS_ACCESS_KEY_ID` in the environment. The CLI reads the account ID from the profile's `sso_account_id` or `role_arn` when it can, and otherwise asks AWS STS.
3. The default saved with [`stacktape defaults set`](/cli/defaults-configure).
4. Your organization's only connected account.

If the local credentials belong to an account that is not connected, the command stops before it changes anything and lists the connected accounts. It also stops when their account cannot be determined, for example when an SSO session has expired, and when a profile and environment keys point to different accounts. To deploy anyway, pass `--aws-account`, unset the profile, or connect the account.

`--aws-account` takes precedence over a profile; the CLI prints a line saying the profile is ignored. AWS credentials in environment variables are still used for the deployment when they are set, so they must belong to the selected account.

Each of these commands prints the account it uses, for example `AWS credentials loaded via Stacktape for account production (222222222222)`.

### Revoking access

You can revoke Stacktape's access in either of two ways:

- **Disconnect in the Stacktape Console**: open the row menu on `/aws-accounts` and click **Disconnect account**. Stacktape starts deleting its connection stack in `eu-west-1` and stops deploying to or reading from the account. Apps already deployed there keep running.
- **Delete the connection stack in AWS**: delete `stacktape-<connectionId>` in AWS CloudFormation (`eu-west-1`). Verify that deletion completes. If the cost report bucket still contains reports, [CloudFormation can't delete it](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-s3-bucket.html).

### Checking which regions an account uses

The **Regions** column shows the primary regions from a one-time scan of CloudTrail activity, EC2 instances, and Lambda functions. Hover over the first region to see the rest. **None** means the scan found no primary regions. **Not checked** means the scan hasn't run.

## Troubleshooting

### Account stuck in PENDING

If the status changes from **Connecting** to **Setup not finished** after 3 minutes:

1. Click **Finish setup** and check whether you clicked **Create stack** in AWS CloudFormation (`eu-west-1`).
2. If you already created it, open AWS CloudFormation in `eu-west-1`, find `stacktape-<connectionId>`, and check its **Events** tab for the error. Delete the failed stack in AWS, then open AWS again from **Finish setup**.
3. If you want to start over, remove the unfinished attempt from the row menu.

### Cannot delete a connected AWS account

Stacktape blocks disconnecting an account while:

- one or more projects target it in their Git deployments (remove those Git deployment rules first; the error names the projects),
- a build runner job is currently running in that account, or
- Stacktape is still retiring a Git deployment runner in that account.

### Account shows BLOCKED

Read the **Status** cell for the account. If it says **Cannot reach it**, check the role and trust policy in AWS. If it says **Role deleted in AWS**, choose **Disconnect** and connect the account again.

### "You do not have permission to manage AWS accounts"

Connecting and disconnecting accounts requires `org:manage-aws-accounts` (Owners and Admins). Ask an Owner or Admin to connect the account or update your role. See [Team and access control](/stacktape-console/team-and-access-control).

## Related Features

- [AWS permissions](/stacktape-console/aws-permissions): exact CloudFormation resources and IAM policies created
- [Organizations, projects, and stages](/stacktape-console/organizations-projects-and-stages): how connected accounts relate to projects and stages
- [GitOps with Console](/ci-cd-and-gitops/gitops-with-console): auto-deploy to connected accounts on push
- [Quickstart](/getting-started/quickstart): deploy and delete your first test stage

## FAQ

### Do I need to create AWS access keys for Stacktape?

No. Stacktape assumes the cross-account IAM role with temporary STS credentials.

### Can I deploy to any AWS region after connecting?

The connection stack lives in `eu-west-1`. You can deploy projects in any supported region your account has enabled.

### Is connecting my AWS account free?

Stacktape doesn't charge for connecting an account. AWS charges for the resources you deploy and for S3 usage in the cost report bucket.

### How do I revoke Stacktape's access to my AWS account?

Click **Disconnect account** in the Console (which also starts deleting the connection stack in `eu-west-1`), or delete the `stacktape-<connectionId>` stack directly in AWS CloudFormation. Your deployed application stacks stay untouched and keep running.

### Why can't I see "Connect an AWS account"?

Only Owners and Admins (`org:manage-aws-accounts`) can connect or disconnect AWS accounts. Other roles see a note naming who can connect accounts instead of the button. See [Team and access control](/stacktape-console/team-and-access-control).

### Why won't my account stay connected (stuck in PENDING)?

**Setup not finished** (`PENDING`) means the CloudFormation stack in `eu-west-1` has not reported completion back to Stacktape. Click **Finish setup** to reopen AWS CloudFormation, or inspect `stacktape-<connectionId>` in AWS CloudFormation's `eu-west-1` Events tab if creation failed.

### Why can't I delete a connected AWS account?

Disconnecting is blocked while Git deployments target the account, a build runner job is active, or a runner is still being retired. Remove the listed Git deployment rules or wait for the runner, then disconnect again.
