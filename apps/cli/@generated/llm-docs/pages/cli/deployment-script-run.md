# deployment-script run

Re-packages and invokes a single [deployment script](/resources/advanced/deployment-scripts) without running a full [`deploy`](/cli/deploy). It rebuilds the script's Lambda function from local source, updates the deployed Lambda code, resolves `parameters` from your local config, invokes the function, and prints its response payload or error.

Only the Lambda code changes (with locally resolved `parameters` sent as the payload). Changes to environment variables, memory, timeout, packaging, or VPC settings require a full [`deploy`](/cli/deploy).

## Usage

```bash
stacktape deployment-script run runMigrations --stage production --region eu-west-1
```

Required arguments:

- `<resource-name>` (positional): deployment script name in your config.
- `--stage`: target stage (for example `production`, `staging`, `dev`).
- `--region`: AWS region of the stack.

The script must already be deployed in that stack; otherwise run [`deploy`](/cli/deploy) first. If stage sleep stopped a resource in the script's `connectTo` list, the CLI offers to wake the stage in a terminal or fails with `STAGE_ASLEEP` non-interactively.

## Arguments reference


## CLI Options: `stacktape deployment-script run`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--resource-name (positional 1)` | yes | `string` | Resource Name — The name of the resource as defined in your Stacktape configuration. | - |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Re-run a database migration script against a staging stack:

```bash
stacktape deployment-script run runMigrations --stage staging --region us-east-1
```

Re-run a seed script with debug-level logging for more detailed CLI logs:

```bash
stacktape deployment-script run seedData --stage dev --region eu-west-1 --debug
```

Point to a non-default config file location:

```bash
stacktape deployment-script run postDeployHook --stage production --region us-west-2 --config ./infra/stacktape.ts
```

## When to use this vs deploy

Use `deployment-script run` while iterating on a migration, seed script, or post-deploy hook without waiting on CloudFormation. Use [`deploy`](/cli/deploy) when adding a new script or changing its Lambda configuration.

## Related commands

- [`deploy`](/cli/deploy): full stack deployment. Creates a new deployment script or updates its Lambda configuration.
- [`script run`](/cli/script-run): runs a local script on your machine rather than as a Lambda function in AWS.
- [`delete`](/cli/delete): deletes the entire stack, including any deployment scripts.
