# status

Displays details of a deployed stack recorded in the Stacktape Console: stack outputs (URLs, endpoints, resource identifiers), Stacktape resource properties, and CloudFormation resources. Requires a Console sign-in ([`login`](/cli/login) or `STACKTAPE_API_KEY`).

## Usage

```bash
stacktape status --region eu-west-1 --project my-project --stage prod
```

Alternatively, pass the stack name directly.

```bash
stacktape status --region eu-west-1 --stack-name my-project-prod
```

`--region` is required. Identify the target stack either with `--stack-name` (`<project>-<stage>`) or with both `--project` and `--stage`. Without either, the command fails with `CLI_STACK_TARGET_REQUIRED` (`Provide --stack-name, or provide both --project and --stage.`).

In human-readable output, `status` omits internal `stp*` stack outputs and lists up to 20 CloudFormation resources (showing how many remain if there are more). With `--agent`, `status` skips the formatted output and emits a versioned `stacktape.info-stack.v1` document at `data.result` in the final JSONL `result` event, containing the stack outputs, Stacktape resource map, and CloudFormation resources. If the serialized data exceeds 512,000 characters, the event reports `data.truncated` instead.

Use `--aws-account` to query a specific AWS account connected in the [Stacktape Console](/stacktape-console/connecting-your-aws-account) when the default account selection is not enough.

## Command reference


## CLI Options: `stacktape status`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--stack-name` | no | `string` | Stack Name — The name of the CloudFormation stack (format: projectName-stage). | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |


## Examples

Inspect a production stack to retrieve its outputs (URLs, resource identifiers).

```bash
stacktape status --region us-east-1 --project my-api --stage prod
```

Use the combined stack name instead of separate project and stage flags.

```bash
stacktape status --region us-east-1 --stack-name my-api-prod
```

Get versioned JSONL output for a CI pipeline, coding agent, or script.

```bash
stacktape status --region eu-west-1 --project my-api --stage staging --agent
```

The stable command document is nested in the final event:

```json
{
  "type": "result",
  "ok": true,
  "data": {
    "result": {
      "schemaVersion": "stacktape.info-stack.v1",
      "stackName": "my-api-staging",
      "region": "eu-west-1",
      "description": null,
      "stackOutput": {},
      "stackInfoMap": null,
      "resources": []
    }
  }
}
```

Query a stack in a specific connected AWS account.

```bash
stacktape status --region us-west-2 --project payments --stage prod --aws-account production-account
```

## Related commands

- [`stack list`](/cli/info-stacks): list all CloudFormation stacks deployed in a region.
- [`stack history`](/cli/info-operations): view recent deployment operations and their status for a project or stage.
- [`deploy`](/cli/deploy): deploy or update a stack.
- [`param get`](/cli/param-get): read a single referenceable parameter from a deployed resource.
