# query dynamodb

Runs five read-only operations (`sample`, `scan`, `query`, `get`, and `schema`) against a deployed [DynamoDB table](/resources/databases/dynamodb). If the stack's read-only debug agent role is missing or cannot be assumed, the command fails without falling back to your AWS credentials.

## Usage

```bash
stacktape query dynamodb <tableName> --stage <stage> --region <region> --operation <operation>
```

Pass the name of a deployed `dynamo-db-table` resource. Without a local Stacktape config file, use `--project` to identify the project. `--operation` defaults to `sample` and `--limit` defaults to `100`.

## CLI reference


## CLI Options: `stacktape query dynamodb`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--resource-name (positional 1)` | yes | `string` | Resource Name — The name of the resource as defined in your Stacktape configuration. | - |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--index` | no | `string` | Database Index — Index name. For DynamoDB: secondary index to query. For OpenSearch: index to search. | - |
| `--limit` | no | `number` | Limit — Maximum number of items to return. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--operation` | no | `string` | Database Operation — The operation to perform (varies by database type). | - |
| `--pk` | no | `string` | DynamoDB Partition Key — JSON object with partition key name and value (e.g., '{"id": "123"}'). | - |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--sk` | no | `string` | DynamoDB Sort Key — JSON object with sort key name and value (e.g., '{"timestamp": 12345}'). | - |


## Operations

The `query dynamodb` command supports five operations. All are read-only.

### sample

Returns a sample of items from the table (up to `--limit`, default 100). This is the default when `--operation` is omitted.

```bash
stacktape query dynamodb ordersTable --stage prod --region eu-west-1 --operation sample
```

### schema

Returns the primary key names and types, the names of key attributes, and secondary index metadata. Use the key names for `--pk` and `--sk` and the index name for `--index`.

```bash
stacktape query dynamodb ordersTable --stage prod --region eu-west-1 --operation schema
```

### scan

Reads items without a key filter, up to `--limit` (default 100). A scan consumes read capacity based on the data it reads, so keep `--limit` modest on large tables.

```bash
stacktape query dynamodb ordersTable --stage prod --region eu-west-1 --operation scan --limit 20
```

### query

The `query` operation fetches items matching a specific partition key, optionally filtered by sort key. Requires `--pk` with a JSON object mapping the partition key name to its value. Use `--sk` to narrow results by sort key, and `--index` to query a global secondary index instead of the primary table.

```bash
stacktape query dynamodb ordersTable --stage prod --region eu-west-1 --operation query --pk '{"userId": "u-42"}'
```

Query a GSI with a sort key filter:

```bash
stacktape query dynamodb ordersTable --stage prod --region eu-west-1 --operation query --pk '{"status": "shipped"}' --sk '{"createdAt": "2025-01-01"}' --index statusIndex
```

### get

The `get` operation retrieves a single item by its full primary key (partition key + sort key if the table has one). Requires `--pk`; use `--sk` when the table has a composite key. If no item matches, the command prints the result returned by DynamoDB.

```bash
stacktape query dynamodb ordersTable --stage prod --region eu-west-1 --operation get --pk '{"userId": "u-42"}' --sk '{"orderId": "ord-99"}'
```

## Programmatic output

With `--agent`, look for an NDJSON `log` record whose `message` contains JSON with `ok`, `resource`, `operation`, and the operation data. The final `result` record has `data.result` set to `null`.

```bash
stacktape query dynamodb ordersTable --stage prod --region eu-west-1 --operation sample --agent
```

## Examples

Quickly check if a table has data after a fresh deployment:

```bash
stacktape query dynamodb usersTable --stage dev --region us-east-1
```

Inspect the key schema and indexes before writing a query:

```bash
stacktape query dynamodb usersTable --stage prod --region eu-west-1 --operation schema
```

Fetch up to 50 items for a specific user:

```bash
stacktape query dynamodb usersTable --stage prod --region eu-west-1 --operation query --pk '{"userId": "abc-123"}' --limit 50
```

Get a single item by composite key:

```bash
stacktape query dynamodb usersTable --stage prod --region eu-west-1 --operation get --pk '{"userId": "abc-123"}' --sk '{"createdAt": "2025-03-15T10:00:00Z"}'
```

Scan up to 10 items:

```bash
stacktape query dynamodb eventsTable --stage staging --region us-east-1 --operation scan --limit 10
```

## Related commands

- [`query sql`](/cli/query-sql): run read-only SQL queries against deployed PostgreSQL or MySQL databases.
- [`query redis`](/cli/query-redis): inspect keys and values in a deployed Redis cache.
- [`query opensearch`](/cli/query-opensearch): search and inspect deployed OpenSearch domains.

## FAQ

### Can I query a global secondary index?

Yes. Pass `--index <indexName>` with `--operation query`. The `--pk` attribute must match the GSI's partition key rather than the table's primary partition key. Run `--operation schema` to inspect the index key names.

### What format does --pk expect?

Pass a JSON object mapping the table or index partition key name to its value, such as `'{"userId": "abc-123"}'`. The same format applies to `--sk`. Malformed JSON or non-object values fail with `CLI_DYNAMODB_KEY_INVALID`.

### What is the default limit for sample and scan?

Both `sample` and `scan` default to `100` items when `--limit` is omitted.

### Is this command safe to run against production tables?

Yes. All five operations are read-only and run under the stack's read-only debug role. On large tables with provisioned throughput, keep `--limit` bounded when running `scan` because scans consume read capacity proportional to the data scanned.

### How is this different from aws call, and can I use it on tables not managed by Stacktape?

[`aws call`](/cli/aws-call) accepts supported DynamoDB operations with AWS SDK inputs such as the physical table name. `query dynamodb` resolves the Stacktape resource name and adds `schema` and `sample`. Both commands use the stack's debug role, which limits table reads to that stack. For an external table, use the AWS CLI with credentials that can read it.

### Does this command need a bastion tunnel or VPC access?

No. DynamoDB is a regional AWS API reached over HTTPS rather than inside a VPC, so no bastion tunnel is needed.
