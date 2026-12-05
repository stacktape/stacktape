# connect

`stacktape connect` connects the AWS account of your current AWS credentials to your Stacktape organization, so the stacks you deployed with the CLI appear in the [Stacktape Console](/stacktape-console/console-overview). It never redeploys, renames or replaces anything.

Use it when you deployed [without an account](/getting-started/open-source-cli) and want what the Console adds: deploy history, costs, alerts, error tracking and access control. The Console is free while your organization's managed AWS spend is up to $200 a month.

## Usage

```bash
stacktape connect
```

Run it from a terminal where your AWS credentials are set. The command uses `--profile`, `AWS_PROFILE` or the standard AWS credential chain.

## What happens

1. **Sign-in.** If this machine is not signed in, the command starts the browser sign-in that [`stacktape login`](/cli/login) uses, and you can create an account there. `--no-browser` only prints the address, and `--organization-id` picks the organization when your account belongs to several.
2. **AWS account.** The command asks AWS which account your credentials belong to. If that account is already connected to your organization, it says so and skips the next step.
3. **Connection.** The command creates the connection stack in your AWS account, in `eu-west-1`, with your local credentials. The stack creates the IAM role that the Console uses; it is the same connection as [Connecting your AWS account](/stacktape-console/connecting-your-aws-account), named `aws-<account ID>`. Your credentials need permission to create a CloudFormation stack with IAM roles. If creating the stack fails, the command opens the AWS console so you can create it there.
4. **Existing stacks.** The Console looks for the Stacktape stacks already in the account and adds them as projects and stages. The command prints how many stages of how many projects it found, and the regions it could not read.
5. **Console address.** The command prints the address of your projects in the Console.

Connecting a new AWS account needs a role that can manage AWS accounts in the organization. If yours cannot, the command refuses and asks you to have an Owner or Admin run it. An account that is already connected needs no such role.

From then on, the CLI works with the Console: deploys are recorded, and Console features in your configuration can be used. Running `stacktape connect` again is safe: it finds the connection and looks for new stacks again, which picks up stages you deployed since.

## In scripts and coding agents

With `--agent`, the command never prompts and never opens a browser. It needs this machine to be signed in already (or `STACKTAPE_API_KEY`), and fails with `STACKTAPE_API_KEY_MISSING` otherwise. When the connection stack cannot be created with your credentials, it fails with `AWS_ACCOUNT_CONNECTION_FAILED` instead of opening the AWS console. The result contains the organization name, the AWS account ID, the Console address and the stacks found.

## Go back to working without an account

Run [`stacktape logout`](/cli/logout). Nothing you deployed changes. To remove the connection and the IAM role from your AWS account, see [Revoking access](/stacktape-console/connecting-your-aws-account#revoking-access).

## Flags reference


## CLI Options: `stacktape connect`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--no-browser` | no | `boolean` | No Browser — If `true`, prints the address instead of opening a browser: `init` still starts the wizard, and `login` still waits for you to approve the sign-in. Use this when the browser you want is not this machine's default, on another device, or behind a forwarded port. | - |
| `--organization-id` | no | `string` | Organization ID — The ID of the Stacktape organization. | - |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Related commands

- [`login`](/cli/login) — sign in to Stacktape without connecting an AWS account.
- [`logout`](/cli/logout) — return the CLI to working without an account.
- [`whoami`](/cli/info-whoami) — show the current user, organization and connected AWS accounts.
