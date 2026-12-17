# connect

`stacktape connect` connects the AWS account of your local AWS credentials to your Stacktape organization so stacks you already deployed with the CLI appear in the [Stacktape Console](/stacktape-console/console-overview). It never redeploys, renames, or replaces any AWS resource.

Use it when you started [without a Stacktape account](/without-an-account/overview) and want Console features (deploy history, costs, alerts, error tracking, and team access control). The Console is free up to $200/month of managed AWS spend.

## Usage

```bash
stacktape connect
```

Uses `--profile`, `AWS_PROFILE`, or the standard AWS credential chain.

## What happens

1. **Sign-in:** if this machine isn't signed in, starts browser sign-in like [`stacktape login`](/cli/login) (`--no-browser` prints the URL only; `--organization-id` picks an organization when you belong to several).
2. **AWS account check:** reads the account ID from your local AWS credentials and skips creation if that account is already connected to your organization.
3. **Connection stack:** creates the IAM role CloudFormation stack in `eu-west-1` named `aws-<account ID>` (the same connection as [Connecting your AWS account](/stacktape-console/connecting-your-aws-account)). Requires permission to create CloudFormation stacks with IAM roles; if creation fails, opens the AWS console so you can create it there. Connecting a new AWS account requires an organization Owner or Admin role.
4. **Discover existing stacks:** scans the account for Stacktape stacks, imports them as projects and stages, and prints counts plus any unreadable regions.
5. **Console link:** prints the Console URL for your projects.

Running `stacktape connect` again is safe: it reuses the existing connection and discovers any newly deployed stages.

## In scripts and coding agents

With `--agent`, the command never prompts or opens a browser. It requires an existing login or `STACKTAPE_API_KEY` (failing with `STACKTAPE_API_KEY_MISSING` otherwise), fails with `AWS_ACCOUNT_CONNECTION_FAILED` if stack creation fails, and outputs the organization name, AWS account ID, Console URL, and discovered stacks.

## Go back to working without an account

Run [`stacktape logout`](/cli/logout) (deployed resources aren't affected). To also remove the IAM role from your AWS account, see [Revoking access](/stacktape-console/connecting-your-aws-account#revoking-access).

## Flags reference


## CLI Options: `stacktape connect`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--no-browser` | no | `boolean` | No Browser — Print the URL instead of opening a browser. `init` still starts the wizard, and `login`, `aws login` and `aws-profile create` still wait for sign-in. Useful for a forwarded port, another device, or a different browser. | - |
| `--organization-id` | no | `string` | Organization ID — The ID of the Stacktape organization. | - |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Related commands

- [`login`](/cli/login): sign in to Stacktape without connecting an AWS account.
- [`logout`](/cli/logout): return the CLI to working without an account.
- [`whoami`](/cli/info-whoami): show the current user, organization, and connected AWS accounts.
