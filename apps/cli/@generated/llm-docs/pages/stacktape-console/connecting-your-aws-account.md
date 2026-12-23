# Connecting Your AWS Account

Stacktape deploys into your own AWS account through a cross-account IAM role created by one CloudFormation stack in `eu-west-1`. New connections get **Limited access** (deploy permissions with a deny list and permissions boundary); existing connections keep administrator access until you switch them. Stacktape assumes temporary STS credentials automatically—no static AWS access keys to store or rotate—and your projects can deploy to any supported AWS region.

Connecting an account is free and changes nothing already running in AWS. For the exact resources and IAM policies created, see [AWS permissions](/for-ctos/aws-permissions). For the data the Console stores, see [What leaves your AWS account](/for-ctos/what-leaves-your-aws-account). (Using the CLI without a Stacktape account? See [Without a Stacktape account](/without-an-account/overview).)

## Connect from the Console

Requires **Owner** or **Admin** (`org:manage-aws-accounts`).

1. Open **AWS accounts** (`/aws-accounts`) under **Configuration** in the sidebar. (If you have no accounts yet, the form opens directly; otherwise click **Connect an AWS account**.)
2. Enter an **Account name** your team recognizes (for example `production` or `client-acme`—you also pass this to `--aws-account` in the CLI).
3. Click **Open AWS CloudFormation**. AWS opens a pre-filled Quick Create Stack page in `eu-west-1`. Tick the IAM acknowledgement checkbox and click **Create stack**.
4. Return to the Console. Stack creation takes about a minute; the Console polls automatically (and immediately when you return to the tab) and flips the row to **Connected**.


> **Warning:** Keep the connection stack in `eu-west-1` (the Quick Create link selects it automatically). Your projects can still deploy to any supported AWS region.


### Connect from the CLI

If you already have local AWS credentials for the account, run [`stacktape connect`](/cli/connect). It signs you in, connects that AWS account, and brings existing Stacktape stacks in the account into the Console without a redeploy. On an already connected account, you can also run **Find existing stacks** from its row menu on `/aws-accounts`.

## Access modes

Each connected account uses one of three `StacktapeConnectionMode` values in its CloudFormation stack:

- **Can deploy, limited access (`DEPLOY`)**: default for new connections. Stacktape can create, change, and delete the AWS resources your projects need, but its policy (`stacktape-<connectionId>-limits`) denies creating IAM users or access keys, buying reserved instances or savings plans, changing billing or invoices, closing the account, changing account contacts or AWS Organizations, turning off CloudTrail, assuming roles in other AWS accounts, and changing its own permissions. Every IAM role Stacktape creates carries the same policy as its permissions boundary. Deploying through a limited connection needs **Stacktape CLI 4.3.0 or later**.
- **Can deploy (`PRIVILEGED`)**: existing deploy connections created before Limited access, which keep `AdministratorAccess` until you switch them.
- **Read-only (`BASIC`)**: uses `ReadOnlyAccess` so Stacktape can show logs, metrics, and costs without deploying. Clicking **Allow deploys** on a read-only account updates it to Limited access (`DEPLOY`).

Stacktape's role can still use IAM roles that already existed in the account before Stacktape, so connect a separate AWS account if you want full separation. Also, a nested CloudFormation stack (`AWS::CloudFormation::Stack` in `cloudformationResources`) whose child template creates IAM roles is refused unless that child template sets `stacktape-<connectionId>-limits` as the `PermissionsBoundary` on those roles. For the full deny list, see [AWS permissions](/for-ctos/aws-permissions).

### Switching an existing connection to Limited access

Requires **Owner** or **Admin** (`org:manage-aws-accounts`). Your running apps keep running during and after the change.

1. Open **AWS accounts** (`/aws-accounts`), open the row menu for an account showing **Can deploy**, and choose **Limit Stacktape's access**.
2. Click **Open connection stack in AWS**. AWS CloudFormation opens the connection stack's update in `eu-west-1` with the current template filled in. Choose **Next**.
3. Change one parameter, `StacktapeConnectionMode`, to `DEPLOY` (AWS marks it "Do not edit", but this is the one change to make). Choose **Next** twice.
4. At the bottom, check the box allowing CloudFormation to create IAM resources, then choose **Submit**.
5. Return to the Console. About a minute later the dialog shows **Access limited** and the row changes to **Can deploy, limited access**.

Once AWS finishes the update, Stacktape's role loses administrator access. Deploying to that account then requires **Stacktape CLI 4.3.0 or later**, and each stack's IAM roles get the permissions boundary on that stack's next deploy. Switching a connection back to `PRIVILEGED` and then to `DEPLOY` again fails in CloudFormation because the retained `stacktape-<connectionId>-limits` policy already exists; if you ever need Limited access again after switching back, create a new connection instead.

## Connection states

| Status in Console (API) | Meaning | Next step |
|---|---|---|
| **Connected** (`ACTIVE`) | Role is reachable; shows **Can deploy, limited access**, **Can deploy** (existing connections with `AdministratorAccess`), or **Read-only**. | None. Click **Update available** to update older stacks for named audit logs, **Allow deploys** on read-only accounts, or choose **Limit Stacktape's access** in the row menu on administrator-access accounts. |
| **Connecting** / **Setup not finished** (`PENDING`) | AWS hasn't confirmed the stack yet (flips to **Setup not finished** after 3 minutes). | Click **Finish setup** to reopen AWS CloudFormation, or **Remove** the attempt from the row menu. |
| **Could not connect** (`PENDING`) | Stack creation failed or the AWS account is already connected elsewhere. | Check **Status** for the reason; click **Finish setup** or **Remove**. |
| **No access** (`BLOCKED`) | Stacktape can't assume the role. | Check the role and trust policy in AWS, or click **Disconnect** and reconnect if the role was deleted. |

## Multiple AWS accounts

Click **Connect an AWS account** on `/aws-accounts` to add more accounts (for example separate dev and production accounts, or one per agency client). Each account gets its own CloudFormation stack and IAM role.

The **Regions** column shows primary regions found by a one-time scan of CloudTrail, EC2, and Lambda (hover for the full list; **None** means none found, **Not checked** means the scan hasn't run).

## Choosing the account for a CLI command

CLI commands such as `deploy`, `delete`, and `rollback` pick a connected AWS account in this order:

1. `--aws-account <name>` (the account's name in the Console).
2. The AWS account your local credentials belong to (`--profile`, then `AWS_PROFILE`, then `AWS_ACCESS_KEY_ID`—read from `sso_account_id`/`role_arn` or via STS).
3. The default saved with [`stacktape defaults set`](/cli/defaults-configure).
4. Your organization's only connected account.

If local credentials point to an unconnected account, an expired SSO session, or conflicting profile/environment keys, the command stops before changing anything and lists your connected accounts. Pass `--aws-account`, unset the profile, or connect the account.

`--aws-account` overrides a local profile (the CLI notes the profile is ignored), but AWS credentials in environment variables are still used when set and must belong to the chosen account. Every command prints the account it uses, for example `AWS credentials loaded via Stacktape for account production (222222222222)`.

## Revoking access

- **In the Console (recommended)**: open the row menu on **AWS accounts** (`/aws-accounts`) and click **Disconnect account**. Stacktape requests deletion of `stacktape-<connectionId>` in `eu-west-1` and stops all deploys and reads. Deployed apps keep running untouched. On a Limited access connection, the `stacktape-<connectionId>-limits` policy stays in AWS while deployed IAM roles still carry it as their permissions boundary, while Stacktape's own role is deleted.
- **In AWS CloudFormation**: delete `stacktape-<connectionId>` in `eu-west-1` and confirm it finishes (empty the cost report bucket first if reports remain, because [CloudFormation can't delete a nonempty bucket](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-s3-bucket.html)).

Disconnecting in the Console is blocked while Git deployments target the account, a build runner job is running, or a runner is still retiring. Turn off those Git deployment rules or wait for the runner first.

## Troubleshooting

- **Stuck in Connecting / Setup not finished**: click **Finish setup** to verify you clicked **Create stack** in `eu-west-1`. If you did, inspect `stacktape-<connectionId>`'s **Events** tab in AWS CloudFormation (`eu-west-1`), delete any rolled-back stack, and retry from **Finish setup**.
- **No access (`BLOCKED`)**: if **Status** says **Role deleted in AWS**, click **Disconnect** and connect the account again; if it says **Cannot reach it**, check the role and trust policy in AWS.
- **No "Connect an AWS account" button**: only Owners and Admins (`org:manage-aws-accounts`) can connect or disconnect accounts; other roles see a note naming who can.
- **Deploy refused because the account limits Stacktape's access**: update the Stacktape CLI (and any version pinned in `package.json` or CI) to **4.3.0 or later** and run the command again.

## FAQ

### Do I need to create AWS access keys for Stacktape?

No. Stacktape assumes the cross-account IAM role with short-lived STS credentials.

### Can I deploy to any AWS region after connecting?

Yes. Only the connection stack lives in `eu-west-1`; your projects deploy to any supported region enabled in your AWS account.

### How do I revoke Stacktape's access?

Click **Disconnect account** on **AWS accounts** (`/aws-accounts`) or delete `stacktape-<connectionId>` in AWS CloudFormation (`eu-west-1`). Your deployed application stacks stay untouched and keep running.

### Why can't I disconnect an AWS account?

Disconnecting is blocked while Git deployments target the account or a build runner is active or retiring. Turn off the listed Git deployment rules or wait for the runner to finish, then disconnect again.

## Related features

- [AWS permissions](/for-ctos/aws-permissions)
- [Organizations, projects, and stages](/stacktape-console/organizations-projects-and-stages)
- [GitOps with Console](/ci-cd-and-gitops/gitops-with-console)
- [Quickstart](/getting-started/quickstart)
