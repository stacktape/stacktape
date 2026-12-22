# AWS permissions

Connecting an AWS account creates one CloudFormation stack in `eu-west-1` (`stacktape-<connectionId>`) with an IAM role and a private S3 bucket for daily cost reports. New connections get **Limited access**: the role can create, change, and delete the AWS resources a deploy needs, with a deny-list policy that is also the permissions boundary on every IAM role Stacktape creates. Existing connections keep `AdministratorAccess` until you switch them. You can delete the stack at any time; Stacktape uses temporary STS credentials, never static keys ([setup guide](/stacktape-console/connecting-your-aws-account)).

Everything the Console does in your account uses temporary credentials:


> Picture: What happens when you restart a service from the Console. 1: you click Restart. 2: Stacktape asks AWS STS for the role stacktape-connectionId with your connection's external ID. 3: AWS returns temporary credentials. 4: Stacktape restarts the api service with them. 5: CloudTrail in your account records the call with your Stacktape user ID.


## What the connection stack creates

Although the CloudFormation stack lives in `eu-west-1`, IAM roles are global, so your projects can deploy to any supported AWS region. Connecting an account is free, and the IAM role has no AWS charge.

- **IAM role (`stacktape-<connectionId>`)**: trusts only Stacktape's AWS account (`977946299200`) when `sts:ExternalId` matches your unique connection ID (an identifier, not a password), and allows `sts:SetSourceIdentity` matching `stp-*` for named CloudTrail auditing.
- **Limited access policy (`stacktape-<connectionId>-limits`)**: created on `DEPLOY` connections. It allows AWS actions except the deny list below, and is attached to `stacktape-<connectionId>` as both its managed policy and its permissions boundary. CloudFormation retains this policy when the stack is deleted so IAM roles Stacktape created keep their boundary while they exist.
- **Cost report bucket (`stacktape-cur-<connectionId>`)**: private S3 bucket (all public access blocked, 30-day expiration lifecycle) where AWS delivers daily Cost and Usage Reports (`.csv.gz`), with a bucket policy for AWS billing and Stacktape.
- **Inline policy (`StacktapeReporting`)**: grants access to the cost report bucket, CloudFormation stack listing/describe calls, Cost and Usage Report definition management (`stacktape-report-<connectionId>*`), `ec2:DescribeRegions`, and Cost Explorer cost allocation tags.
- **Connection custom resource (`StacktapeHandleConnection`)**: notifies Stacktape on stack create, update, and delete.

## What Stacktape uses the role for

- **Deploy and manage stacks**: create, update, roll back, and delete CloudFormation stacks for your resources.
- **Read operational data**: fetch CloudWatch logs and metrics for the Console and CLI, and read CloudTrail management events live for the [Audit log](/stacktape-console/audit-log).
- **Read cost reports**: read daily Cost and Usage Reports from `stacktape-cur-<connectionId>` for per-project and per-resource costs.

## Connection modes

Each connection stack sets the `StacktapeConnectionMode` CloudFormation parameter to one of three modes:

- **`DEPLOY` (Can deploy, limited access)**: default for new connections. Attaches `stacktape-<connectionId>-limits` as both the role's managed policy and its permissions boundary, plus `StacktapeReporting`. Every IAM role Stacktape creates carries `stacktape-<connectionId>-limits` as its permissions boundary too, so nothing created through Stacktape can do more than the connection role. Deploying through a limited connection requires **Stacktape CLI 4.3.0 or later**.
- **`PRIVILEGED` (Can deploy)**: existing deploy connections created before Limited access. Attaches AWS's `AdministratorAccess` managed policy plus `StacktapeReporting`. Owners and Admins can switch an existing connection to Limited access anytime via **Limit Stacktape's access** in the row menu on **AWS accounts** (`/aws-accounts`, under **Configuration**). Running apps keep running, and each stack's IAM roles get the boundary on that stack's next deploy.
- **`BASIC` (Read-only)**: attaches `ReadOnlyAccess` plus `StacktapeReporting`. Stacktape reads logs, metrics, and costs, but can't deploy. Owners and Admins can upgrade a read-only account anytime via **Allow deploys** on **AWS accounts** (`/aws-accounts`), which switches it to `DEPLOY` (Limited access).

### What Limited access denies

The `stacktape-<connectionId>-limits` policy allows `*` except these denied actions:

- **IAM users, groups, and long-lived credentials**: creating, updating, deleting, tagging, or changing policies on IAM users and groups; creating or managing access keys, console login profiles, service-specific credentials, SSH public keys, signing certificates, and MFA devices; creating or updating IAM Roles Anywhere trust anchors; making IAM Identity Center (SSO) and Identity Store changes; and accepting or associating IAM delegation requests.
- **Account and AWS Organizations changes**: closing the account; changing account contacts, email address, name, alias, password policy, SAML providers, STS regional preferences, or region opt-in settings; changing AWS Organizations structure, membership, or policies; and using Organizations root access (`sts:AssumeRoot`).
- **Billing, payments, and commitments**: modifying billing, payment, tax, or invoicing settings, or redeeming and transferring credits; buying reserved instances (EC2, RDS, ElastiCache, Redshift, OpenSearch, DynamoDB, MemoryDB, MediaLive, and MediaConnect), Savings Plans, AWS Marketplace subscriptions, Shield Advanced subscriptions, Bedrock provisioned model throughput, SageMaker training plans, Outposts orders, or support plan schedules; and transferring Route 53 domains to another AWS account, retrieving transfer auth codes, or disabling domain transfer lock. Registering new domains in Route 53 stays allowed so the Console can buy domains.
- **Weakening CloudTrail**: stopping CloudTrail logging, deleting or updating trails and event selectors, and deleting, updating, or stopping ingestion on CloudTrail event data stores.
- **Bypassing the limits or reaching other accounts**: creating an IAM role, adding policies to a role, updating its trust policy, or setting a different permissions boundary without `stacktape-<connectionId>-limits` as its permissions boundary; removing a permissions boundary from any role; creating, deleting, or changing versions of `stacktape-<connectionId>-limits`; changing `stacktape-<connectionId>` itself (its policies, trust policy, settings, or tags); and assuming IAM roles in other AWS accounts.

### Known limits of Limited access

- **Pre-existing IAM roles**: IAM roles that already existed in the account before Stacktape are outside these limits, and Stacktape's role can still pass or assume them. Connect a separate AWS account if you want full separation.
- **Nested CloudFormation stacks**: a nested stack (`AWS::CloudFormation::Stack` in `cloudformationResources`) whose child template creates IAM roles is refused unless that child template sets `stacktape-<connectionId>-limits` as the `PermissionsBoundary` on those roles.
- **Switching back and forth**: if you switch a connection from `DEPLOY` back to `PRIVILEGED` and later try to switch to `DEPLOY` again, CloudFormation fails because the retained `stacktape-<connectionId>-limits` policy already exists. Create a new connection instead.

## How long access lasts

Sessions in your browser last 15 minutes and are limited by a session policy to the task you requested. Deploys through the Console or a signed-in CLI get the role for one hour at a time, renewed while they run.

## Restricting permissions

Limited access is a deny list on top of broad deploy permissions, not a narrow allow list: Stacktape can still create, change, and delete your application resources and read data inside them. If your organization needs tighter limits:

- **Switch existing connections to Limited access**: on connections that still have `AdministratorAccess`, open **AWS accounts** (`/aws-accounts`) and choose **Limit Stacktape's access** from the row menu.
- **AWS Service Control Policies (SCPs)**: in an AWS Organizations member account, attach SCPs to restrict regions, deny specific deletions, or block services.
- **Separate AWS accounts per stage**: connect a stricter production account (which also isolates pre-existing IAM roles) and a looser dev account, then restrict Developers and Viewers per account on [Members](/stacktape-console/team-and-access-control).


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

Your deployed application stacks keep running untouched in AWS. On a Limited access connection, the `stacktape-<connectionId>-limits` policy stays in your account while roles created through Stacktape still carry it as their permissions boundary, even though Stacktape's own role is deleted.

## Connection states

| Status in Console (API) | Meaning |
| --- | --- |
| **Connected** (`ACTIVE`) | Role is reachable; shows **Can deploy, limited access**, **Can deploy** (existing connections with `AdministratorAccess`), or **Read-only**. |
| **Connecting**, **Setup not finished**, or **Could not connect** (`PENDING`) | AWS hasn't confirmed the stack yet. Check **Status** and click **Finish setup** if shown. |
| **No access** (`BLOCKED`) | Stacktape can't assume the role. Check the role/trust policy in AWS, or click **Disconnect** and reconnect if the role was deleted. |

## Auditing Stacktape activity

Filter CloudTrail management events for `stacktape-<connectionId>` or open the Console's [Audit log](/stacktape-console/audit-log). Console actions started by a person set `SourceIdentity` (`stp-<userId>`) on current connection templates; CLI sessions record the user in the role session name; background jobs carry no user identity. A few people at Stacktape who run the service can technically use the role; their changes show up in your CloudTrail, though not always with a person's name, and a second person's approval isn't required yet. CloudTrail keeps management events for 90 days; reads of S3 objects appear only if you turn on data events.

## FAQ

### Why does Stacktape need broad deploy access?

New connections don't attach `AdministratorAccess`—they use **Limited access**, which blocks creating IAM users or access keys, billing changes, closing the account, Organizations changes, weakening CloudTrail, changing its own permissions, and creating IAM roles without the same boundary, while still letting deploys work. A Stacktape config can provision any mix of AWS services (Lambda, ECS, RDS, S3, CloudFront, VPC, IAM, EventBridge, and custom CloudFormation/CDK), so a static allow list breaks as soon as you add a new resource type. Existing connections keep `AdministratorAccess` until you switch them with **Limit Stacktape's access**. Use AWS Organizations SCPs and separate AWS accounts if you need tighter guardrails.

### Do my deployed apps get deleted if I revoke access?

No. Disconnecting removes only Stacktape's `stacktape-<connectionId>` stack; your application stacks keep running in AWS and remain manageable directly in CloudFormation.

### Can Stacktape access other AWS accounts I own?

On a **Limited access** connection, the policy explicitly denies `sts:AssumeRole` for IAM roles in any other AWS account. On an existing connection that still uses `AdministratorAccess`, the role exists only in the connected account, but if another of your accounts trusts that whole account, the role can use that trust too.

### What permissions do I need to connect an account?

In Stacktape, you need **Owner** or **Admin** (`org:manage-aws-accounts`). In AWS, your signed-in identity needs permission to create the CloudFormation stack, IAM role, and S3 bucket in `eu-west-1`.

## Related features

- [Connecting your AWS account](/stacktape-console/connecting-your-aws-account)
- [Team and access control](/stacktape-console/team-and-access-control)
- [Audit log](/stacktape-console/audit-log)
- [Managing costs](/managing-costs/overview)
- [Guardrails](/guardrails/overview)
