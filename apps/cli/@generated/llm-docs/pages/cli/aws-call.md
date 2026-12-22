# aws call

`stacktape aws call` runs a reviewed read-only AWS SDK v3 operation against resources in a deployed Stacktape stack. Use it when Stacktape's built-in inspection commands don't expose the AWS API field you need.

## Safety model

### Explicit operation allowlist

Every supported AWS service has an explicit allowlist of reviewed operations, never a verb-prefix check (`Get`, `List`, `Describe`, `Head`, `Batch`). Operations with side effects are rejected (such as DynamoDB `BatchWriteItem`, SQS `ReceiveMessage`, and Step Functions `GetActivityTask`). Unlisted services and operations fail with an error listing the operations allowed for that service.

One accepted operation starts a billable AWS job: CloudWatch Logs `StartQuery` runs a Logs Insights query (billed by data scanned; `StopQuery` is not allowlisted).

### Secret blocking and redaction

Because coding agents often call `aws call`, secret-value reads are excluded from the allowlist: Secrets Manager `GetSecretValue` and SSM Parameter Store `GetParameter`, `GetParameters`, `GetParametersByPath`, and `GetParameterHistory`. Metadata reads (`DescribeSecret`, `ListSecrets`, `DescribeParameters`) stay allowed. To read a secret value in your terminal, run [`secret get --show-secrets`](/cli/secret-get).

Responses also redact sensitive fields automatically:

- **Lambda function configs, ECS task definitions, and Batch job definitions:** environment variable values become `[redacted]` while variable names and other settings stay visible.
- **Cognito `DescribeUserPoolClient`:** redacts the client secret.
- **CloudFormation `GetTemplate`:** returns template structure as JSON (logical IDs, resource types, conditions, dependencies, property names, and intrinsic references `Ref`, `Fn::GetAtt`, `Fn::Sub`, `Fn::If`) with every literal value replaced by `[value]` and only parameter/mapping/output names kept.
- **Application data:** log events, S3 objects, and DynamoDB items return whatever your application wrote.
- **S3 `GetObject`:** returns text objects as `Body`, about 24,000 characters at a time, with a `Note` giving the `Range` that reads the next part. Binary objects return only their metadata. Objects in the stack's deployment bucket are refused because its templates contain literal values.

### Stack-scoped IAM debug role

The allowlist runs wherever the AWS request is sent (including the dev mode agent's [`/aws/sdk` endpoint](/using-with-ai/agent-mode-in-dev#aws-sdk-access)), and AWS enforces permissions through the deployed stack's read-only debug role:

- Your selected AWS credentials assume the stack's debug role, which can read only that stack's resources in that region (matched by CloudFormation's stack-name tag or template identifiers).
- CloudWatch metric and alarm reads cover the region because metrics aren't stack-scoped. Reads of another stack, another region, the account-wide `aws/spans` trace log group, or Secrets Manager/SSM values return `AccessDenied`.
- If the stack has no debug role or it can't be assumed, `aws call` fails with `CLI_DEBUG_AGENT_ROLE_MISSING` or `CLI_DEBUG_AGENT_ROLE_ASSUME_FAILED` instead of falling back to your broader credentials. Redeploy the stack to create or repair the role.
- On a stack whose first deploy failed before producing outputs (so no debug role exists yet), only CloudFormation reads of that stack are accepted, using your selected credentials.

## Target stack and credentials

No local `stacktape.ts` file is required, and an invalid one does not stop the command, but the command must identify an existing deployed stack:

- `--region` is required.
- Pass `--project` and `--stage` unless your configured [defaults](/cli/defaults-configure) identify the stack.
- Use `--aws-account` to pick a connected Stacktape AWS account (or `--profile` for a local AWS profile). Those credentials only assume the stack's debug role.

## Basic usage

Read a Lambda function's configuration:

```bash
stacktape aws call lambda GetFunctionConfiguration \
  --project my-project \
  --stage production \
  --region eu-west-1 \
  --input '{"FunctionName":"my-project-production-api"}'
```

Scan a DynamoDB table:

```bash
stacktape aws call dynamodb Scan \
  --project my-project \
  --stage production \
  --region eu-west-1 \
  --input '{"TableName":"my-table","Limit":10}'
```

Read a CloudWatch metric over a time range:

```bash
stacktape aws call cloudwatch GetMetricStatistics \
  --project my-project \
  --stage production \
  --region eu-west-1 \
  --input '{"Namespace":"AWS/Lambda","MetricName":"Errors","StartTime":"2026-12-08T10:00:00Z","EndTime":"2026-12-08T12:00:00Z","Period":300,"Statistics":["Sum"]}'
```

Write times as ISO 8601 (`2026-12-08T10:00:00Z`, UTC when no time zone is given) or as epoch seconds or milliseconds. CloudWatch Logs also takes ISO 8601 times; its epoch times follow the AWS API: milliseconds, or seconds for `StartQuery`.

Omit `--project` and `--stage` when configured in defaults:

```bash
stacktape aws call logs FilterLogEvents \
  --region eu-west-1 \
  --input '{"logGroupName":"/aws/lambda/my-function","limit":20}'
```

Prints the AWS response as JSON. With `--agent`, the output is wrapped in `{ ok, service, command, data }`. Binary values, such as Kinesis record `Data` and DynamoDB binary attributes, are printed as base64; pass DynamoDB binary keys as base64 too.

## Choosing the right command

Prefer Stacktape's resource-aware commands when one fits, since they resolve Stacktape resource names automatically:

| Task                                    | Preferred command                           |
| --------------------------------------- | ------------------------------------------- |
| Read function or service logs           | [`logs`](/cli/logs)                         |
| Inspect CloudWatch metrics              | [`metrics`](/cli/metrics)                   |
| Inspect a Stacktape DynamoDB table      | [`query dynamodb`](/cli/query-dynamodb)     |
| Inspect a Stacktape relational database | [`query sql`](/cli/query-sql)               |
| Inspect a Stacktape Redis cache       | [`query redis`](/cli/query-redis)           |
| Inspect a Stacktape OpenSearch domain   | [`query opensearch`](/cli/query-opensearch) |
| Call another reviewed read-only AWS API | `aws call`                                  |

## CLI options


## CLI Options: `stacktape aws call`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `--command (positional 2)` | yes | `string` | AWS SDK Command — AWS SDK command name (e.g., ListFunctions, Scan, GetObject). | - |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--service (positional 1)` | yes | `string` | AWS SDK Service — AWS service name (e.g., lambda, dynamodb, s3, logs). | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--input` | no | `string` | AWS SDK Input — JSON string containing the command input parameters. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |


## Troubleshooting

### The service or operation is rejected

Only reviewed service/operation pairs are allowlisted (never inferred from verb prefixes). For an unlisted operation on a supported service, the error lists accepted operations. Use a purpose-built Stacktape command or the AWS CLI for unsupported services.

### The target stack cannot be found

Confirm the stack is deployed in `--region`, then pass `--project` and `--stage` explicitly or set them in defaults.

### The call returns AccessDenied

The stack's debug role only reads resources belonging to the target stack in its region and blocks account-wide list operations (such as `ListFunctions` or `ListTables`). Your own AWS permissions don't change this. To find the names of the stack's resources, list them:

```bash
stacktape aws call cloudformation ListStackResources \
  --project my-project \
  --stage production \
  --region eu-west-1 \
  --input '{"StackName":"my-project-production"}'
```

### Can I use `aws call` without a Stacktape project?

No. A local config file is optional, but a deployed Stacktape stack is required. Use the AWS CLI directly for resources outside Stacktape stacks.
