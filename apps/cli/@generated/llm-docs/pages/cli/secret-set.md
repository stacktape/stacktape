# secret set

`stacktape secret set` creates or updates a secret in AWS Secrets Manager. Reference stored secrets in your config with [`$Secret('secret-name')`](/configuration/directives) so passwords, API keys, and tokens stay out of version control.

## Usage

In a terminal, run without `--agent`, `--value`, or `--file` to follow interactive prompts for the name, input method, and value (pass `<secret-name>` to skip the name prompt):

```bash
stacktape secret set --region eu-west-1
```

Pass the name and value directly (works with or without `--agent`):

```bash
stacktape secret set my-api-key --region eu-west-1 --value sk-abc123 --agent
```

Store a file's exact contents as the secret value:

```bash
stacktape secret set firebase-creds --region eu-west-1 --file ./firebase-service-account.json --agent
```

You can also pipe the value on stdin (`echo "$TOKEN" | stacktape secret set my-api-key --region eu-west-1`); Stacktape strips one trailing newline. Passing both `--value` and `--file` fails with `CLI_SECRET_INPUT_CONFLICT`.

## Interactive vs agent mode

- **Interactive mode (default, without `--value`, `--file`, or piped stdin):** Prompts for the secret name (unless passed on the command line), lets you type the value with masked input or choose a file path, and asks for confirmation before overwriting an existing secret.
- **Direct input without `--agent`:** When you pass `--value`, `--file`, or piped stdin, the secret name is required and Stacktape skips the name and value prompts. If the secret already exists, Stacktape asks to confirm the overwrite unless you pass `--force-update`.
- **Agent mode (`--agent`):** Disables all prompts and emits JSONL output. Requires `<secret-name>` and one of `--value`, `--file`, or piped stdin. Fails with `SECRET_ALREADY_EXISTS` if the secret already exists unless `--force-update` is passed.

## Updating existing secrets

When a secret with the same name already exists in the region:

- Without `--force-update` and without `--agent`, Stacktape prompts to confirm the update.
- With `--agent` and without `--force-update`, the command fails with `SECRET_ALREADY_EXISTS`.
- With `--force-update` (when supplying `--value`, `--file`, or piped stdin), Stacktape overwrites the secret without prompting.

```bash
stacktape secret set my-api-key --region eu-west-1 --value new-value --force-update --agent
```

## Important flags

| Flag | Description |
|---|---|
| `--region` | AWS region where the secret is stored (required unless resolved from config, `AWS_DEFAULT_REGION`, `defaults set`, or your AWS profile). |
| `<secret-name>` | Positional argument. Name of the secret in AWS Secrets Manager. Required with `--agent`, `--value`, `--file`, or piped stdin; prompted otherwise. |
| `--value` | Secret value to store. Cannot be combined with `--file`. |
| `--file` | Path to a file whose exact contents are stored as the secret value. Cannot be combined with `--value`. |
| `--force-update` | Overwrite an existing secret without prompting when passing `--value`, `--file`, or piped stdin. |
| `--agent` | Non-interactive mode with JSONL output. Requires `<secret-name>` and a value source (`--value`, `--file`, or piped stdin). |

## Examples

### Store a database password

```bash
stacktape secret set db-password --region eu-west-1 --value "S3cur3P@ss!" --agent
```

Reference it in your config with `$Secret('db-password')`.

### Store credentials from a JSON file

```bash
stacktape secret set stripe-keys --region eu-west-1 --file ./stripe-credentials.json --agent
```

The file contents are stored verbatim in Secrets Manager. Read individual top-level keys with `$Secret('stripe-keys', 'keyName')`.

### Rotate a secret in CI/CD

```bash
stacktape secret set my-api-key --region eu-west-1 --value "$NEW_API_KEY" --force-update --agent
```

`--force-update` lets the job overwrite the secret without a prompt. Redeploy stacks that reference it with `$Secret()` because their templates pin the secret's `VersionId`.

## Flags reference


## CLI Options: `stacktape secret set`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `--force-update` | no | `boolean` | Force Update — If the secret already exists, update it without prompting for confirmation. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--file` | no | `string` | Secret File — Path to a file whose contents will be stored as the secret value. | - |
| `--secret-name (positional 1)` | no | `string` | Secret Name — The name of the secret in AWS Secrets Manager. | - |
| `--value` | no | `string` | Secret Value — The value to store in the secret. For sensitive values, consider using --file instead. | - |


## Related commands

- [`secret get`](/cli/secret-get): inspect a stored secret's metadata or value.
- [`secret delete`](/cli/secret-delete): delete a secret from AWS Secrets Manager.
- [`deploy`](/cli/deploy): deploy a stack that resolves `$Secret()` references.

See [Secrets](/configuration/secrets) and [Directives](/configuration/directives) for how secrets work in Stacktape configs.
