# AWS credentials

Without a Stacktape account, the CLI authenticates directly to AWS using local credentials on your machine. If `aws sts get-caller-identity` already works in your terminal, you can usually deploy right away.

With a Stacktape account, you connect your AWS account in the Console instead — no local `~/.aws` setup is needed. See [Connecting your AWS account](/stacktape-console/connecting-your-aws-account).

## Check which account you deploy to

Verify which AWS account and IAM principal a profile points to before deploying:

```bash
aws sts get-caller-identity --profile my-dev-account
```

This prints the 12-digit `Account` ID and IAM `Arn`. (A valid identity still needs IAM permissions to create the resources in your config.)

## Set up local credentials

### AWS IAM Identity Center (SSO)

Configure a named SSO profile once, then sign in whenever your session expires:

```bash
aws configure sso --profile my-dev-account
aws sso login --profile my-dev-account
```

Pass `--profile my-dev-account` to Stacktape commands, or click **Sign in to AWS** in the `init` wizard if the AWS CLI is installed.

### IAM access keys

Save IAM user keys locally in `~/.aws/credentials` with [`npx stacktape aws-profile create`](/cli/aws-profile-create) (or paste them under **With an access key** in the `init` wizard — keys stay in `~/.aws` and are never sent to Stacktape):

```bash
npx stacktape aws-profile create
```

Run [`npx stacktape aws-profile list`](/cli/aws-profile-list) to inspect saved profiles. Never commit keys to Git or inline them in shell history.

## How the CLI picks credentials

Without a Console login, the CLI checks credentials in this order:


1. `--profile <name>` (`-p`) on the command
2. `AWS_PROFILE` environment variable
3. Environment credentials (`AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY`, plus `AWS_SESSION_TOKEN` for temporary keys; `AWS_WEB_IDENTITY_TOKEN_FILE` for OIDC; or `AWS_CONTAINER_CREDENTIALS_*`) — these suppress a saved Stacktape default profile
4. Default profile saved with [`npx stacktape defaults set`](/cli/defaults-configure)
5. Standard AWS SDK chain (`default` profile in `~/.aws`, SSO, assumed roles, instance profiles)

Stacktape picks the AWS **region** in this order: `--region` (`-r`), `region` in your config, `AWS_DEFAULT_REGION`, the default from `npx stacktape defaults set`, then your AWS profile. During `init`, `AWS_REGION` is also checked, falling back to `eu-west-1`.

`npx stacktape init` has no `--profile` or `--region` flag — set `AWS_PROFILE` beforehand or pick a profile on the wizard's Deploy step.

## Permissions needed

Your IAM user or role needs permission to manage CloudFormation stacks and the AWS resources in your config, including IAM roles, networking, and CloudWatch log groups Stacktape creates for them. Ask your AWS administrator for a deployment role in a development account if access is centrally managed.

## Common errors and fixes

| Error | Cause | Fix |
| --- | --- | --- |
| `Could not load AWS credentials from ...` or `Could not find the AWS account of ...` | Missing credentials or profile, or expired SSO / temporary session | Configure a profile above, pass `--profile <name>`, or run `aws sso login --profile <name>` |
| `AccessDenied` during deploy | Valid identity, but IAM policy or SCP blocks an action | Check the denied action with your AWS administrator (including organization SCPs) |
