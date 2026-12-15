# AWS permissions

Connecting an AWS account creates one CloudFormation stack in `eu-west-1` (`stacktape-<connectionId>`) with an `AdministratorAccess` IAM role by default and a private S3 bucket for daily cost reports. You can delete it at any time; Stacktape uses temporary STS credentials, never static keys ([setup guide](/stacktape-console/connecting-your-aws-account)).

Everything the Console does in your account uses temporary credentials:


> Picture: What happens when you restart a service from the Console. 1: you click Restart. 2: Stacktape asks AWS STS for the role stacktape-connectionId with your connection's external ID. 3: AWS returns temporary credentials. 4: Stacktape restarts the api service with them. 5: CloudTrail in your account records the call with your Stacktape user ID.


## What the connection stack creates

Although the CloudFormation stack lives in `eu-west-1`, IAM roles are global, so your projects can deploy to any supported AWS region. Connecting an account is free, and the IAM role has no AWS charge.

- **IAM role (`stacktape-<connectionId>`)**: trusts only Stacktape's AWS account (`977946299200`) when `sts:ExternalId` matches your unique connection ID (an identifier, not a password), and allows `sts:SetSourceIdentity` matching `stp-*` for named CloudTrail auditing.
- **Cost report bucket (`stacktape-cur-<connectionId>`)**: private S3 bucket (all public access blocked, 30-day expiration lifecycle) where AWS delivers daily Cost and Usage Reports (`.csv.gz`), with a bucket policy for AWS billing and Stacktape.
- **Inline policy (`StacktapeReporting`)**: grants access to the cost report bucket, CloudFormation stack listing/describe calls, Cost and Usage Report definition management (`stacktape-report-<connectionId>*`), `ec2:DescribeRegions`, and Cost Explorer cost allocation tags.
- **Connection custom resource (`StacktapeHandleConnection`)**: notifies Stacktape on stack create, update, and delete.

## What Stacktape uses the role for

- **Deploy and manage stacks**: create, update, roll back, and delete CloudFormation stacks for your resources.
- **Read operational data**: fetch CloudWatch logs and metrics for the Console and CLI, and read CloudTrail management events live for the [Audit log](/stacktape-console/audit-log).
- **Read cost reports**: read daily Cost and Usage Reports from `stacktape-cur-<connectionId>` for per-project and per-resource costs.

## Connection modes

- **`PRIVILEGED` (Can deploy)**: attaches AWS's `AdministratorAccess` managed policy plus `StacktapeReporting`. Every connection started from the Console uses `PRIVILEGED` automatically.
- **`BASIC` (Read-only)**: attaches `ReadOnlyAccess` plus `StacktapeReporting`. Stacktape reads logs, metrics, and costs, but can't deploy. Owners and Admins can upgrade a read-only account anytime via **Allow deploys** on **AWS accounts** (`/aws-accounts`, under **Configuration**).

## How long access lasts

Sessions in your browser last 15 minutes and are limited by a session policy to the task you requested. Deploys through the Console or a signed-in CLI get the role for one hour at a time, renewed while they run.

## Restricting permissions

If your organization needs tighter limits than `AdministratorAccess`:

- **AWS Service Control Policies (SCPs)**: in an AWS Organizations member account, attach SCPs to restrict regions, deny specific deletions, or block services.
- **Separate AWS accounts per stage**: connect a stricter production account and a looser dev account, then restrict Developers and Viewers per account on [Members](/stacktape-console/team-and-access-control).


> **Warning:** If an SCP blocks an action a stack resource requires, deploys fail with `AccessDenied`. Test SCP changes in a non-production account first.


## Revoking access

1. **In the Console (recommended)**: Owners and Admins open **AWS accounts** (`/aws-accounts`) under **Configuration** and click **Disconnect account** in the row menu. Stacktape attempts to empty the cost report bucket and deletes `stacktape-<connectionId>` in `eu-west-1`. (Blocked while Git deployments target the account or a build runner is active/retiring.)
2. **In AWS CloudFormation**: delete `stacktape-<connectionId>` in `eu-west-1` and verify completion (empty `stacktape-cur-<connectionId>` first if it contains reports, because [CloudFormation can't delete a nonempty bucket](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-s3-bucket.html)).

### Cut off access immediately

In an emergency, do this in AWS before you delete the stack:

1. Remove Stacktape's account from the role's trust policy, so no new session can start.
2. Choose [**Revoke active sessions**](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_revoke-sessions.html) on the role to end the open ones.
3. Remove the statement for Stacktape's account from the policy of the `stacktape-cur-<connectionId>` bucket.

IAM changes can take a moment to apply. When you delete the stack later, remove the `AWSRevokeOlderSessions` policy from the role first, because IAM can't delete a role that still has an added policy.

Your deployed application stacks keep running untouched in AWS.

## Connection states

| Status in Console (API) | Meaning |
| --- | --- |
| **Connected** (`ACTIVE`) | Role is reachable; shows **Can deploy** (`PRIVILEGED`) or **Read-only** (`BASIC`). |
| **Connecting**, **Setup not finished**, or **Could not connect** (`PENDING`) | AWS hasn't confirmed the stack yet. Check **Status** and click **Finish setup** if shown. |
| **No access** (`BLOCKED`) | Stacktape can't assume the role. Check the role/trust policy in AWS, or click **Disconnect** and reconnect if the role was deleted. |

## Auditing Stacktape activity

Filter CloudTrail management events for `stacktape-<connectionId>` or open the Console's [Audit log](/stacktape-console/audit-log). Console actions started by a person set `SourceIdentity` (`stp-<userId>`) on current connection templates; CLI sessions record the user in the role session name; background jobs carry no user identity. A few people at Stacktape who run the service can technically use the role; their changes show up in your CloudTrail, though not always with a person's name, and a second person's approval isn't required yet. CloudTrail keeps management events for 90 days; reads of S3 objects appear only if you turn on data events.

## FAQ

### Why does Stacktape need `AdministratorAccess`?

A Stacktape config can provision any mix of AWS services (Lambda, ECS, RDS, S3, CloudFront, VPC, IAM, EventBridge, and custom CloudFormation/CDK). A narrow static policy breaks as soon as you add a new resource type; use AWS Organizations SCPs if you need hard guardrails.

### Do my deployed apps get deleted if I revoke access?

No. Disconnecting removes only Stacktape's `stacktape-<connectionId>` stack; your application stacks keep running in AWS and remain manageable directly in CloudFormation.

### Can Stacktape access other AWS accounts I own?

Not by default. The IAM role exists only in the AWS account where you create the connection stack. If another of your accounts trusts that whole account, the role can use that trust too.

### What permissions do I need to connect an account?

In Stacktape, you need **Owner** or **Admin** (`org:manage-aws-accounts`). In AWS, your signed-in identity needs permission to create the CloudFormation stack, IAM role, and S3 bucket in `eu-west-1`.

## Related features

- [Connecting your AWS account](/stacktape-console/connecting-your-aws-account)
- [Team and access control](/stacktape-console/team-and-access-control)
- [Audit log](/stacktape-console/audit-log)
- [Managing costs](/managing-costs/overview)
- [Guardrails](/guardrails/overview)
