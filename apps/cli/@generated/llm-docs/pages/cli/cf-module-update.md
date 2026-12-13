# stack update-modules

`stacktape stack update-modules` registers the latest compatible CloudFormation private module types in your AWS account for a single region. Run it when an upstream API change requires updating `atlasMongo`, `upstashRedis`, or `ecsBlueGreen`, or when an error message tells you to update a module.

## Usage

```bash
stacktape stack update-modules --region eu-west-1
```

The command is interactive and prompts you to pick one of the three modules:

- `atlasMongo`
- `upstashRedis`
- `ecsBlueGreen`

There is no flag to pass the module name non-interactively. Updates apply per AWS region, so run the command once for each region where you use that module.

## Arguments reference


## CLI Options: `stacktape stack update-modules`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Update a module in `us-east-1`:

```bash
stacktape stack update-modules --region us-east-1
```

Use a specific AWS profile:

```bash
stacktape stack update-modules --region eu-west-1 --profile my-aws-profile
```

Enable debug logging to troubleshoot registration failures:

```bash
stacktape stack update-modules --region eu-west-1 --debug
```

## Related commands

- [`deploy`](/cli/deploy): deploy your stack using the module types registered in your account.
- [`stack recover`](/cli/cf-rollback): recover a CloudFormation stack stuck in `UPDATE_FAILED` or `UPDATE_ROLLBACK_FAILED`.
- [`synth`](/cli/synth): compile your Stacktape config into a CloudFormation template without deploying.
