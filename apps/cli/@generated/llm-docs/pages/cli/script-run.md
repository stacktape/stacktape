# script run

`stacktape script run` runs a named script from the `scripts` section of your Stacktape configuration without deploying the stack. Use it for one-off migrations, data seeding, exports, or maintenance tasks.

If `sleep` stopped a resource in `connectTo` or the script's bastion, the CLI offers to wake the stage and wait. If it can't prompt or you decline, it stops with `STAGE_ASLEEP`. Run [`stacktape stage wake`](/cli/stage-wake) before retrying.

## Usage

```bash
stacktape script run myMigration --stage production
```

Pass the script name as a positional argument. Include `--stage` unless you've set a default stage. Pass `--region` when it is not set in your config, `AWS_DEFAULT_REGION`, [`defaults set`](/cli/defaults-configure), or your AWS profile.


## CLI Options: `stacktape script run`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--script-name (positional 1)` | yes | `string` | Script Name — The name of the script to run, which must be defined in the `scripts` section of your configuration. | - |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--assume-role-of-resource` | no | `string` | Assume Role of Resource — The name of the deployed resource whose IAM role should be assumed during script execution. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `--env` | no | `array` | Environment Variables — Repeat this option to add `NAME=value` strings to `cliArgs.env`. Your config must map them to the script's `environment`. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `-r, --region` | no | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |


## Examples

Specify a region explicitly:

```bash
stacktape script run migrate --stage staging --region eu-west-1
```

Repeating `--env` passes a list of `NAME=value` strings to `cliArgs.env` in `stacktape.ts`. To expose them to the script, map the entries to the script's `environment` in your config. The runner doesn't add them automatically.

```bash
stacktape script run seed --stage dev --env SEED_FILE=./data/seed.json --env VERBOSE=true
```

Assume a deployed resource's IAM role so the script runs with its AWS permissions. When `assumeRoleOfResource` is also set in the script config, the CLI flag wins:

```bash
stacktape script run exportData --stage production --assume-role-of-resource dataProcessor
```

Point to a config file outside the default location:

```bash
stacktape script run cleanup --stage dev --config ./infra/stacktape.ts
```

## Errors

If the name does not match a key in `scripts`, the command fails with a config validation error stating that the script is not defined in the `scripts` section.

## Related commands

- [`deployment-script run`](/cli/deployment-script-run): runs a [deployment script](/resources/advanced/deployment-scripts) Lambda in AWS (updates its source code only; use [`deploy`](/cli/deploy) to change its environment variables or other settings).
- [`deploy`](/cli/deploy): deploys the stack and runs any scripts attached to `beforeDeploy` and `afterDeploy` hooks.
