# AWS Permissions Needed

Connecting an AWS account to the Stacktape Console deploys one CloudFormation stack in `eu-west-1` that creates a cross-account IAM role and a private S3 bucket for daily AWS cost reports. Stacktape assumes that role with short-lived STS credentials instead of static access keys. For the step-by-step setup, see [Connecting your AWS account](/stacktape-console/connecting-your-aws-account).

## Overview

When you connect an AWS account, Stacktape opens a pre-filled AWS CloudFormation Quick Create link in `eu-west-1`. The stack creates these resources:

- **IAM role (`stacktape-<connectionId>`)**: assumed by Stacktape's AWS account (`977946299200`) with `sts:ExternalId` set to your unique connection ID and permission to set a `stp-*` source identity for CloudTrail.
- **Cost report S3 bucket (`stacktape-cur-<connectionId>`)**: a private bucket with all public access blocked and a 30-day object expiration lifecycle rule where AWS delivers daily Cost and Usage Reports (`.csv.gz`).
- **Bucket policy**: lets AWS billing deliver reports and grants Stacktape access to the report bucket.
- **Reporting inline policy (`StacktapeReporting`)**: grants the role access to the cost report bucket, `cloudformation:DescribeStacks` / `ListStackResources` / `ListStacks`, Cost and Usage Report definition management (`cur:PutReportDefinition`, `ModifyReportDefinition`, `DeleteReportDefinition` for `stacktape-report-<connectionId>*`), `ec2:DescribeRegions`, and Cost Explorer cost allocation tag management.
- **Connection custom resource (`StacktapeHandleConnection`)**: calls Stacktape during stack creation, updates, and deletion to manage the connection and its cost report.

Connecting an account is free, and the IAM role itself has no AWS charge. Although the connection stack lives in `eu-west-1`, IAM roles are global, so your projects can deploy to any supported AWS region.

## What Stacktape does in your account

Stacktape assumes the connection role to:

- **Deploy and manage stacks**: create, update, roll back, and delete CloudFormation stacks for your resources ([Lambda functions](/resources/compute/lambda-function), [containers](/resources/compute/web-service), [databases](/resources/databases/relational-database), networking, and secrets).
- **Read operational data**: fetch CloudWatch logs and metrics for the Console and CLI ([`stacktape logs`](/cli/logs), [`stacktape metrics`](/cli/metrics)), and read AWS CloudTrail management events live for the [Audit log](/stacktape-console/audit-log).
- **Read cost reports**: read daily AWS Cost and Usage Reports from `stacktape-cur-<connectionId>` to show per-project and per-resource costs.

## Connection mode

The connection template supports two modes:

- **`PRIVILEGED` (Can deploy)**: attaches AWS's `AdministratorAccess` managed policy alongside `StacktapeReporting`. Connections started from the Console use `PRIVILEGED` automatically. The form has no mode selector.
- **`BASIC` (Read-only)**: attaches `ReadOnlyAccess` alongside `StacktapeReporting`. Stacktape can read logs, metrics, and costs and manage cost reporting, but it can't deploy your applications. Owners and Admins can upgrade a read-only connection later with **Allow deploys** on the **AWS accounts** page.

## Security model

### Cross-account role assumption

Stacktape never asks for long-lived IAM user access keys. The trust policy on `stacktape-<connectionId>` allows only Stacktape's AWS account (`977946299200`) to call `sts:AssumeRole`, and only when `sts:ExternalId` matches the unique `StacktapeConnectionId` for that connection. That blocks confused-deputy attacks across customers. The trust policy also allows `sts:SetSourceIdentity` when `sts:SourceIdentity` matches `stp-*`.

### CloudFormation-managed lifecycle

CloudFormation manages the role, policies, and report bucket in `eu-west-1`. You can inspect its template and IAM policies directly in AWS CloudFormation, and deleting the stack removes the role and policy together.

## Restricting permissions

If your organization requires tighter boundaries than `AdministratorAccess`:

### AWS Service Control Policies (SCPs)

In an AWS Organizations member account, apply SCPs to limit what Stacktape's role can do. For example, you can restrict allowed AWS regions, deny deletion of specific resource types, or block specific services.


> **Warning:** If an SCP blocks an action needed by a resource in your stack, deployments fail with `AccessDenied`. Test SCP changes in a non-production account first.


### Separate accounts per stage

For example, connect a production account with stricter SCPs and a development account with fewer restrictions. Each account gets its own connection and IAM role. You can limit Developers and Viewers to specific accounts on the [Members](/stacktape-console/team-and-access-control) page.

## Revoking access

You can revoke Stacktape's access in either of two ways:

- **Disconnect the account in the Stacktape Console**: Owners and Admins choose **Disconnect account** on `/aws-accounts`. Stacktape tries to empty the cost report bucket and requests deletion of the connection stack in `eu-west-1`.
- **Delete the CloudFormation stack in AWS**: delete `stacktape-<connectionId>` in `eu-west-1`. Check that deletion completes. [CloudFormation can't delete a nonempty S3 bucket](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-s3-bucket.html).

Disconnecting in the Console is blocked while Git deployments target the account, a build runner job is active in it, or a runner is still being removed. Remove the Git deployment rules that target the account or wait for the runner to finish.

## Connection states

| State (UI / API) | Meaning |
|------------------|---------|
| **Connecting**, **Setup not finished**, or **Could not connect** (`PENDING`) | AWS hasn't confirmed the connection. Check the reason in **Status** and choose **Finish setup** if available. |
| **Connected** (`ACTIVE`) | The role is reachable. The row also shows **Can deploy** (`PRIVILEGED`) or **Read-only** (`BASIC`). |
| **No access** (`BLOCKED`) | Check the role and trust policy in AWS. If the role was deleted, disconnect and reconnect the account. |

## Auditing Stacktape activity

Look for `stacktape-<connectionId>` in CloudTrail management events or open the [Audit log](/stacktape-console/audit-log). With the current connection template, Console sessions started by a person can include `SourceIdentity` (`stp-<userId>`). CLI sessions identify the person in the role session name. Background sessions have no user identity. [CloudTrail data events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-data-events-with-cloudtrail.html) require separate logging.

## Related features

- [Connecting your AWS account](/stacktape-console/connecting-your-aws-account): step-by-step setup and CLI account selection
- [Team and access control](/stacktape-console/team-and-access-control): Owners and Admins (`org:manage-aws-accounts`) connect and manage accounts; Developers and Viewers can be scoped per account
- [Audit log](/stacktape-console/audit-log): Stacktape events and live CloudTrail events in one view
- [Managing costs](/managing-costs/overview): see how Stacktape uses AWS cost reports
- [Guardrails](/guardrails/overview): organization-wide deployment rules layered on top of AWS permissions

## FAQ

### Why does Stacktape need broad AWS permissions?

A Stacktape config can provision any mix of CloudFormation resources across Lambda, ECS, RDS, S3, CloudFront, API Gateway, IAM, VPC, EventBridge, and raw CloudFormation or CDK constructs. A narrow static policy breaks as soon as you add a new resource type, so `PRIVILEGED` connections attach `AdministratorAccess`.

### Is connecting my AWS account free?

Yes. Stacktape does not charge for connecting an account, and the IAM role has no AWS cost. AWS charges for the resources you deploy and for S3 usage in the cost report bucket. Its lifecycle rule expires reports after 30 days.

### Can I restrict what Stacktape can do in my account?

Yes. Apply AWS Service Control Policies (SCPs) to a member account in AWS Organizations to enforce a hard ceiling on regions, services, or actions.

### Do my deployed resources get deleted if I revoke access?

No. Disconnecting requests deletion of Stacktape's connection stack (`stacktape-<connectionId>`). Your application stacks stay untouched and keep running in your AWS account, and you can manage or delete them directly in AWS CloudFormation.

### Can Stacktape access other AWS accounts I own?

No. The IAM role exists only in the account where you create the connection stack. Connecting another AWS account requires a separate connection stack in that account.

### Why is the connection stack created in eu-west-1?

IAM roles are global AWS resources, so creating the connection stack in one fixed region (`eu-west-1`) keeps the setup predictable while allowing your projects to deploy to any supported AWS region.

### What permission do I need to connect an AWS account?

In Stacktape, you need `org:manage-aws-accounts` (Owners and Admins). In AWS, your signed-in IAM user or role needs permission to create the CloudFormation stack, IAM role, and S3 bucket in `eu-west-1`.
