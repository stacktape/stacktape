# secret delete

`stacktape secret delete` schedules a secret for deletion in AWS Secrets Manager in the selected region. AWS reserves the name during the 30-day recovery window. Use it to clean up retired API keys, rotated credentials, or secrets left over from deleted stages.


> **Warning:** `secret delete` doesn't check which stacks still use the secret. Remove [`$Secret()` references](/configuration/directives) first. During the recovery window, `deploy` and `dev` restore secrets they find scheduled for deletion if the config still references them. Scripts that read the secret directly can fail until it's restored.


## Usage

Without `--agent`, the command always prompts for the secret name:

```bash
stacktape secret delete --region eu-west-1
```

With `--agent` (CI pipelines or coding agents), pass the secret name as a positional argument (required):

```bash
stacktape secret delete my-api-key --region eu-west-1 --agent
```

On success, the CLI prints `Secret "my-api-key" deleted.`

## Arguments reference


## CLI Options: `stacktape secret delete`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--secret-name (positional 1)` | no | `string` | Secret Name — The name of the secret in AWS Secrets Manager. | - |


## Examples

Delete a secret interactively (prompts for the secret name):

```bash
stacktape secret delete --region us-east-1
```

Delete a secret by name in agent mode (no prompt, JSONL output):

```bash
stacktape secret delete stripe-webhook-secret --region us-east-1 --agent
```

Delete a secret using a specific AWS profile:

```bash
stacktape secret delete old-db-password --region eu-west-1 --profile production --agent
```

## Related commands

- [`secret set`](/cli/secret-set): create or update a secret in AWS Secrets Manager.
- [`secret get`](/cli/secret-get): inspect a stored secret's metadata or value.
- [`deploy`](/cli/deploy): deploy a stack that references secrets with `$Secret()`.
