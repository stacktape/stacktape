# param get

Reads the runtime value of a [referenceable parameter](/configuration/referenceable-parameters) from a resource in a deployed stack: URLs, connection strings, ARNs, and other stack outputs.

## Usage

```bash
stacktape param get myApi url --region eu-west-1
```

No local Stacktape config file is required. Pass the resource name and parameter name as positional arguments (`param get <resource-name> <param-name>`, or via `--resource-name` and `--param-name`) together with `--region`. If you haven't set defaults and are running outside a project directory, pass both `--project` and `--stage` to identify the stack.

Use `param get` to feed an endpoint URL into a script, grab a database connection string for a migration tool, or read a resource ARN in CI. You can also verify a deployed value after an update. For a broader overview, use [`status`](/cli/info-stack).

## Arguments reference


## CLI Options: `stacktape param get`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--param-name (positional 2)` | yes | `string` | Parameter Name — The name of the resource parameter. | - |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--resource-name (positional 1)` | yes | `string` | Resource Name — The name of the resource as defined in your Stacktape configuration. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--show-secrets` | no | `boolean` | Show Secrets — If `true`, the command includes secret values in its output: database passwords, connection strings with credentials and other stack parameters Stacktape stores as sensitive, and the value a `secret get` reads. Without it, each of them is `<<OMITTED>>` in the terminal, in JSON output and in the stack-info file. Use it only where the output stays private, never in shared CI logs. | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |


## Examples

Retrieve a parameter from a deployed resource.

```bash
stacktape param get api url --region us-east-1
```

Pass `--stage` when you want to target a specific stage explicitly. Include it unless you have set a default stage via [`defaults set`](/cli/defaults-configure).

```bash
stacktape param get mainDatabase connectionString --region eu-west-1 --stage production
```

A parameter that holds a credential, such as a database `password` or a `connectionString` that contains one, comes back as `<<OMITTED>>` unless you pass `--show-secrets`. Use the flag only where the output stays private:

```bash
stacktape param get mainDatabase connectionString --region eu-west-1 --stage production --show-secrets
```

For programmatic consumption in scripts or CI steps, use `--agent` or `--json` to get machine-readable JSONL output. The default interactive output includes formatting that is not suitable for shell variable capture.

```bash
stacktape param get api url --region eu-west-1 --agent
```

Available parameter names depend on the resource type; see [referenceable parameters](/configuration/referenceable-parameters).

## Error handling

- If the resource is not in the deployed stack, the command fails with `DEPLOYED_RESOURCE_NOT_FOUND`. Check that the resource name matches the key in your Stacktape config.
- If the parameter name is not valid for that resource, the command fails with `RESOURCE_PARAMETER_NOT_REFERENCEABLE` and lists the resource's available referenceable parameters in the error hint.

## FAQ

### How do I find the available parameter names for a resource?

See [referenceable parameters](/configuration/referenceable-parameters) for the list by resource type, or pass any unknown parameter name: the `RESOURCE_PARAMETER_NOT_REFERENCEABLE` error lists every valid parameter name for that resource.

### Does param get require a deployed stack?

Yes. Deploy the stack first with [`deploy`](/cli/deploy); `param get` reads runtime values from the deployed stack.

### How do I capture the value in a shell script or CI step?

Pass `--agent` or `--json` for NDJSON output (one JSON object per line). Default terminal output includes formatting and labels not meant for shell variable capture.

### What is the difference between param get and status?

`param get` reads a single parameter from one resource for scripts and automation. [`status`](/cli/info-stack) requires a Console sign-in. It shows stack outputs and up to 20 CloudFormation resources in the terminal. Use `status --agent` for the full resource list.

## Related commands

- [`status`](/cli/info-stack): inspect outputs and resources in a deployed stack.
- [`synth`](/cli/synth): compile your config into a CloudFormation template without deploying.
- [`defaults set`](/cli/defaults-configure): save a default region and stage so you can omit them.
