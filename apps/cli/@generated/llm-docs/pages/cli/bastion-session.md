# bastion shell

`stacktape bastion shell` opens an interactive shell on a deployed [bastion host](/resources/security/bastion-host) over AWS SSM Session Manager, with no SSH keys or open inbound ports required. No local Stacktape config file is needed.

## Usage

```bash
stacktape bastion shell --stage production --region eu-west-1
```

By default, Stacktape picks the first `bastion` resource in the deployed stack. Pass `--bastion-resource` to pick another:

```bash
stacktape bastion shell --stage production --region eu-west-1 --bastion-resource myBastion
```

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

Connect to the stack's bastion:

```bash
stacktape bastion shell --stage dev --region us-east-1
```

Connect to a specific bastion by name:

```bash
stacktape bastion shell --stage production --region eu-west-1 --bastion-resource vpnBastion
```

Use a specific local AWS profile:

```bash
stacktape bastion shell --stage staging --region eu-central-1 --profile my-aws-profile
```

## Troubleshooting

- **Bastion not found:** confirm the stack has a deployed `bastion` resource and `--bastion-resource` matches its config key.
- **Bastion stopped by stage sleep:** accept the interactive prompt to wake the stage, or run [`stage wake`](/cli/stage-wake) if you hit `STAGE_ASLEEP`.

## Related commands

- [`bastion tunnel`](/cli/bastion-tunnel): forward local ports through a bastion to a private database, Redis cache, load balancer, or private service.
- [`query sql`](/cli/query-sql): run read-only SQL queries against a deployed database (supports `--bastion-resource`).
- [`query redis`](/cli/query-redis): query a deployed Redis cache (supports `--bastion-resource`).
