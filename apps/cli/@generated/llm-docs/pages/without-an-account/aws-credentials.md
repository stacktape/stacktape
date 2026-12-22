# AWS credentials

Without a Stacktape account, the CLI authenticates directly to AWS using local credentials on your machine. You do not need the AWS CLI (`aws`) installed: Stacktape signs in to AWS itself from the CLI or the `init` wizard. Existing `~/.aws` profiles also work right away.

With a Stacktape account, you connect your AWS account in the Console instead — no local `~/.aws` setup is needed. See [Connecting your AWS account](/stacktape-console/connecting-your-aws-account).

## Set up local credentials

Run [`npx stacktape aws-profile create`](/cli/aws-profile-create) in a terminal, or sign in directly on the Deploy step of [`npx stacktape init`](/cli/init). Profiles are saved in `~/.aws/config` and `~/.aws/credentials` (and token caches under `~/.aws`), so other AWS tools can use them too. Credentials stay on your computer and are never sent to Stacktape.

### Browser sign-in (root or IAM user)

Sign in on AWS's own sign-in page without creating long-lived access keys:

```bash
npx stacktape aws-profile create --browser-sign-in --profile my-dev-account
```

Or choose **Sign in with your browser** in the `init` wizard. Stacktape caches temporary credentials in `~/.aws/login/cache` and renews them automatically for up to 12 hours. An IAM user needs `signin:AuthorizeOAuth2Access` and `signin:CreateOAuth2Token` (included in `AdministratorAccess`).

When the session ends, Stacktape opens the browser to sign in again automatically in an interactive terminal, or you can run [`npx stacktape aws login --profile my-dev-account`](/cli/aws-login).

### AWS IAM Identity Center (SSO)

Create a named SSO profile once (no `aws` command required):

```bash
npx stacktape aws-profile create --profile my-dev-account
```

Choose **Through my company (IAM Identity Center)**, enter your organization's start URL and SSO region, approve the sign-in in your browser, and pick your AWS account and role. You can also set this up under **Through my company** in the `init` wizard.

Pass `--profile my-dev-account` to Stacktape commands. When the session expires, Stacktape signs in again automatically in an interactive terminal, or you can run [`npx stacktape aws login --profile my-dev-account`](/cli/aws-login) (or click **Sign in to AWS** in the `init` wizard).

### IAM access keys

Save IAM user keys locally in `~/.aws/credentials` with [`npx stacktape aws-profile create`](/cli/aws-profile-create) (choose **With an access key**) or paste them under **With an access key** in the `init` wizard:

```bash
npx stacktape aws-profile create
```

Run [`npx stacktape aws-profile list`](/cli/aws-profile-list) to inspect saved access-key profiles. Never commit keys to Git or inline them in shell history.

## How the CLI picks credentials

Without a Console login, the CLI checks credentials in this order:

1. `--profile <name>` (`-p`) on the command
2. `AWS_PROFILE` environment variable
3. Environment credentials (`AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY`, plus `AWS_SESSION_TOKEN` for temporary keys; `AWS_WEB_IDENTITY_TOKEN_FILE` for OIDC; or `AWS_CONTAINER_CREDENTIALS_*`) — these suppress a saved Stacktape default profile
4. Default profile saved with [`npx stacktape defaults set`](/cli/defaults-configure)
5. Standard AWS SDK chain (`default` profile in `~/.aws`, SSO, browser sign-in, assumed roles, instance profiles)

Stacktape picks the AWS **region** in this order: `--region` (`-r`), `region` in your config, `AWS_DEFAULT_REGION`, the default from `npx stacktape defaults set`, then your AWS profile. During `init`, `AWS_REGION` is also checked, falling back to `eu-west-1`.

`npx stacktape init` has no `--profile` or `--region` flag — set `AWS_PROFILE` beforehand, or sign in and pick a profile on the wizard's Deploy step.

## Permissions needed

Your IAM user or role needs permission to manage CloudFormation stacks and the AWS resources in your config, including IAM roles, networking, and CloudWatch log groups Stacktape creates for them. Ask your AWS administrator for a deployment role in a development account if access is centrally managed.

## Common errors and fixes

| Error | Cause | Fix |
| --- | --- | --- |
| `AWS_SSO_SIGN_IN_REQUIRED` or `Could not load AWS credentials from ...` / `Could not find the AWS account of ...` | Missing credentials or profile, or expired browser sign-in / SSO session | Create a profile with [`npx stacktape aws-profile create`](/cli/aws-profile-create), pass `--profile <name>`, or run [`npx stacktape aws login --profile <name>`](/cli/aws-login) |
| `AccessDenied` during deploy | Valid identity, but IAM policy or SCP blocks an action | Check the denied action with your AWS administrator (including organization SCPs) |
