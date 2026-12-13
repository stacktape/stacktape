# bastion shell

`stacktape bastion shell` opens an interactive shell on a deployed [bastion host](/resources/security/bastion-host) over AWS SSM Session Manager. No SSH keys or open inbound ports are required.

## Usage

```bash
stacktape bastion shell --stage production --region eu-west-1
```

Your stack needs a running `bastion`. By default the CLI picks the first bastion in the deployed stack. Use `--bastion-resource` to choose another one.

```bash
stacktape bastion shell --stage production --region eu-west-1 --bastion-resource myBastion
```

You don't need a local Stacktape configuration file.

## How it works

Stacktape looks up the bastion's EC2 instance ID from the deployed stack and opens an SSM Session Manager shell in your terminal.

## CLI reference


## CLI Options: `stacktape bastion shell`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `--bastion-resource` | no | `string` | Bastion Resource Name — The name of the bastion resource as defined in your Stacktape configuration. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

### Connect to the only bastion in a stack

```bash
stacktape bastion shell --stage dev --region us-east-1
```

### Connect to a specific bastion by name

```bash
stacktape bastion shell --stage production --region eu-west-1 --bastion-resource vpnBastion
```

### Use a specific AWS profile

```bash
stacktape bastion shell --stage staging --region eu-central-1 --profile my-aws-profile
```

## Troubleshooting

- **Bastion not found:** confirm the target stack has a deployed `bastion` resource, and that `--bastion-resource` matches its exact name in your config.
- **Bastion stopped by stage sleep:** the CLI offers to wake the stage in an interactive terminal. If you get `STAGE_ASLEEP`, run [`stage wake`](/cli/stage-wake) and retry.

## Related commands

- [`bastion tunnel`](/cli/bastion-tunnel): forward local ports through a bastion to a private database, Redis cache, load balancer, or private service.
- [`query sql`](/cli/query-sql): run read-only SQL queries against a deployed database (supports `--bastion-resource`).
- [`query redis`](/cli/query-redis): query a deployed Redis cache (supports `--bastion-resource`).
