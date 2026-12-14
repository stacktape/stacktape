# AWS credentials

Reviewing a proposal in `npx stacktape init` needs no AWS credentials. Deploying, running `npx stacktape dev`, reading logs, and deleting stacks all need credentials for your target AWS account.

If `aws sts get-caller-identity` already works in your terminal, you can usually skip credential setup. Without a Console sign-in, Stacktape uses local AWS credentials. Check [how Stacktape picks credentials](#how-stacktape-picks-credentials) if you have multiple profiles.

## Check which account you deploy to

On the wizard's Deploy step, check **Where it deploys** for the account ID, profile, region and stack name. If you have the AWS CLI installed, replace `my-dev-account` with your profile and check it in your terminal.

```bash
aws sts get-caller-identity --profile my-dev-account
```

This prints the 12-digit `Account` ID and IAM user or role `Arn`. A successful check doesn’t guarantee permission to create every resource in your config. If your profile already points to the right account, skip to [How Stacktape picks credentials](#how-stacktape-picks-credentials).

## Set up local credentials

No Stacktape account is needed. Configure credentials on your machine using whichever sign-in method your AWS account uses.

### AWS IAM Identity Center (SSO)

For company accounts using AWS SSO, configure a named profile once and sign in:

```bash
aws configure sso --profile my-dev-account
aws sso login --profile my-dev-account
```

Use the same profile name (such as `my-dev-account`) with Stacktape. When the session expires later, re-run `aws sso login --profile my-dev-account`, or click **Sign in to AWS** in the `init` wizard if the AWS CLI is installed.

### IAM access keys

For a personal account or an IAM user with access keys, save them locally in `~/.aws/credentials` with [`npx stacktape aws-profile create`](/cli/aws-profile-create):

```bash
npx stacktape aws-profile create
```

It prompts for a new profile name (enter `my-dev-account` for these examples or leave blank for `default`), `AWS_ACCESS_KEY_ID`, and `AWS_SECRET_ACCESS_KEY`. Run [`npx stacktape aws-profile list`](/cli/aws-profile-list) to inspect saved profiles.

You can also paste keys into the `init` wizard under **With an access key**; the wizard saves them to `~/.aws` locally and never sends them to Stacktape. Without an AWS account yet, open **No AWS account yet?** on the Deploy step for setup links. Never commit keys to Git or inline them in shell commands.

## How Stacktape picks credentials

Without a Stacktape Console login, the CLI checks credentials in this order:

1. `--profile <name>` (`-p`) on the command
2. `AWS_PROFILE` environment variable
3. Environment credentials (`AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY`, with `AWS_SESSION_TOKEN` for temporary keys; `AWS_WEB_IDENTITY_TOKEN_FILE` for OIDC; or `AWS_CONTAINER_CREDENTIALS_*`). When set, these suppress a saved Stacktape default profile.
4. Default profile saved with [`npx stacktape defaults set`](/cli/defaults-configure)
5. Standard AWS SDK chain (`default` profile in `~/.aws`, SSO, assumed roles, instance profiles)

Stacktape picks the AWS **region** in this order: `--region` (`-r`), `region` in your config, `AWS_DEFAULT_REGION`, the default from `npx stacktape defaults set`, then your AWS profile. During `init`, `AWS_REGION` is also checked, falling back to `eu-west-1` if no supported region is found.

`npx stacktape init` has no `--profile` or `--region` flag. Pick a profile on the Deploy step, or set `AWS_PROFILE` before running `init`.

## Permissions needed

The deployment role needs permission to manage CloudFormation stacks and the resources in your config, including any IAM roles, networking and log groups Stacktape creates for them. If your organization manages AWS access, ask for a deployment role in a development account. For Console deployments, see [AWS permissions needed](/stacktape-console/aws-permissions).

## Wizard "Connect AWS" vs `npx stacktape connect`

- **Connect AWS** in the `init` wizard configures **local AWS credentials on your machine** (SSO or a local profile).
- **`npx stacktape connect`** connects your AWS account to the **Stacktape Console**. It signs you in if needed and discovers existing stacks without redeploying. A new connection creates a cross-account IAM role stack in `eu-west-1`.

When signed in to the Console, pass `--aws-account <connection-name>` to pick a connected account explicitly. If you pass `--profile` or set `AWS_PROFILE` / `AWS_ACCESS_KEY_ID` without `--aws-account`, Stacktape matches that local account ID against your organization's connected accounts and stops if it isn't connected. See [Choosing the account for a CLI command](/stacktape-console/connecting-your-aws-account#choosing-the-account-for-a-cli-command).

## Common errors and fixes

| Error | Cause | Fix |
| --- | --- | --- |
| `Could not load AWS credentials from ...` or `Could not find the AWS account of ...` | Missing credentials, or expired SSO / temporary session | Configure a profile above, pass `--profile <name>`, or run `aws sso login --profile <name>` |
| `AWS profile "<name>" (...) does not exist` | Profile from `--profile` or `AWS_PROFILE` isn't in `~/.aws` | Fix the name, check `npx stacktape aws-profile list`, or run `npx stacktape aws-profile create` |
| `... belongs to AWS account <id>, but AWS_ACCESS_KEY_ID belongs to <id>` | Signed in with a profile and environment keys for different accounts | Drop `--profile` / unset `AWS_PROFILE`, or unset `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` |
| `AccessDenied` during deploy | Valid identity, but IAM policy or SCP blocks an action | Check the denied action with your AWS administrator, including any organization service control policies |
| `There is no AWS account connected to your organization ...` | Signed in to Console with no connected AWS account | Run `npx stacktape connect --profile <name>` or connect in the Console |
| `... belongs to AWS account <id>, which is not connected to organization ...` | Signed in to Console while local credentials point to another account | Unset `AWS_PROFILE` / `AWS_ACCESS_KEY_ID`, pass `--aws-account <name>`, or run `npx stacktape connect` |

Return to [Deploy in the wizard](/getting-started/quickstart#3-deploy-optional), or read [Configure your stack](/getting-started/configure-your-stack) to understand and edit the config file `init` wrote.
