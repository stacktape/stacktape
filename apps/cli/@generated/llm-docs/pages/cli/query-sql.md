# query sql

Runs a single read-only SQL query against a deployed [relational database](/resources/databases/relational-database) (PostgreSQL or MySQL) directly from the command line, without setting up a local database client. Without a local Stacktape config file, use `--project` to identify the project.

## Usage

Query a table in a deployed database:

```bash
stacktape query sql myDatabase "SELECT * FROM users LIMIT 10" --stage prod --region eu-west-1
```

Query a database through a [bastion host](/resources/security/bastion-host):

```bash
stacktape query sql myDatabase "SHOW TABLES" --stage prod --region eu-west-1 --bastion-resource myBastion
```

## What it does

`query sql` runs the query in a read-only transaction and prints the results. It reads the connection string (host, port, username, and password) from SSM Parameter Store. For PostgreSQL the CLI enables SSL without verifying the server certificate. The MySQL client does not enable SSL.

Stacktape checks the SQL against both PostgreSQL and MySQL syntax. It accepts a single statement starting with `SELECT`, `WITH`, `VALUES`, `SHOW`, `DESCRIBE`, `DESC`, or `EXPLAIN`. The check rejects multiple statements, write statements, transaction commands, locking reads such as `FOR UPDATE`, and calls to specific functions such as `nextval` and `sleep`. A failed check returns `CLI_SQL_QUERY_NOT_READ_ONLY`.

When the deployed database exposes a `readerConnectionString` SSM parameter, `query sql` uses it instead of the primary `connectionString` when connecting directly. If the stage is asleep and stopped the database or bastion, the command offers to wake the stage in a terminal (or fails with `STAGE_ASLEEP` non-interactively).

For a `SELECT` without a numeric `LIMIT`, the CLI returns up to `1000` rows by default. For bulk exports, write statements, or interactive sessions with `psql` or DataGrip, use [`bastion tunnel`](/cli/bastion-tunnel) instead.

## Important flags

### `<sql>` (required)

The SQL query to execute, passed as the second positional argument (wrap it in quotes in your shell). Must be a single read-only statement starting with `SELECT`, `WITH`, `VALUES`, `SHOW`, `DESCRIBE`, `DESC`, or `EXPLAIN`.

Select specific columns:

```bash
stacktape query sql myDatabase "SELECT id, email, created_at FROM users WHERE active = true LIMIT 20" --stage prod --region eu-west-1
```

Inspect table structure in PostgreSQL:

```bash
stacktape query sql myDatabase "SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'users'" --stage prod --region eu-west-1
```

List tables in MySQL:

```bash
stacktape query sql myDatabase "SHOW TABLES" --stage prod --region eu-west-1
```

### `<resource-name>` (required)

The first positional argument: the name of a deployed `relational-database` resource from your Stacktape config. Other resource types are rejected with `CLI_SQL_RESOURCE_TYPE_INVALID`.

### `--bastion-resource`

Name of a [bastion host](/resources/security/bastion-host) resource to tunnel through. Use `--bastion-resource` when you want `query sql` to tunnel through a Stacktape bastion host to reach a VPC-only database. Stacktape opens an SSM port-forwarding session for the duration of the query and tears it down automatically afterward.

```bash
stacktape query sql myDatabase "SELECT count(*) FROM orders" --stage prod --region eu-west-1 --bastion-resource myBastion
```

If you need a persistent tunnel (for example, to connect a local GUI client), use [`bastion tunnel`](/cli/bastion-tunnel) instead.

### `--limit`

Caps the rows returned for SQL that starts with `SELECT` and contains no numeric `LIMIT`. The default is `1000`. An explicit `LIMIT` takes precedence. For statements starting with `WITH`, set the limit in the SQL itself.

```bash
stacktape query sql myDatabase "SELECT * FROM events" --stage prod --region eu-west-1 --limit 50
```

### `--timeout`

Sets the PostgreSQL query timeout in milliseconds (default `30000`, or 30 seconds). The MySQL client ignores this flag.

```bash
stacktape query sql myDatabase "SELECT * FROM large_table" --stage prod --region eu-west-1 --timeout 60000
```

### `--agent`

Emits NDJSON. The query output is JSON text in a `log` record's `message` field. The final `result` record has `data.result` set to `null`.

```bash
stacktape query sql myDatabase "SELECT * FROM users LIMIT 5" --stage prod --region eu-west-1 --agent
```

## Examples

### Check if a migration ran

```bash
stacktape query sql mainDb "SELECT * FROM _prisma_migrations ORDER BY finished_at DESC LIMIT 5" --stage staging --region eu-west-1
```

### Count rows in a table

```bash
stacktape query sql mainDb "SELECT count(*) FROM orders WHERE created_at > '2025-01-01'" --stage prod --region eu-west-1
```

### Describe a PostgreSQL table

```bash
stacktape query sql mainDb "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'users'" --stage prod --region eu-west-1
```

### Explain a slow query

```bash
stacktape query sql mainDb "EXPLAIN ANALYZE SELECT * FROM orders JOIN users ON orders.user_id = users.id WHERE users.email LIKE '%@example.com'" --stage prod --region eu-west-1
```

### Query through a bastion host

```bash
stacktape query sql mainDb "SELECT * FROM products WHERE stock = 0" --stage prod --region eu-west-1 --bastion-resource bastion
```

## Output

In interactive mode, `query sql` prints an ASCII table with column headers, or `No rows returned.` when the result is empty.

With `--agent`, the JSON in the query's log message contains these fields.

- `ok`: `true` on success
- `resource`: the resource name argument
- `engine`: `postgres` or `mysql`
- `sql`: the original query string, before any `LIMIT` added by the CLI
- `rows`: array of row objects
- `fields`: array of column name strings
- `rowCount`: number of rows returned
- `truncated`: `true` when the CLI omitted rows beyond `--limit`

## Flags reference


## CLI Options: `stacktape query sql`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--resource-name (positional 1)` | yes | `string` | Resource Name — The name of the resource as defined in your Stacktape configuration. | - |
| `--sql (positional 2)` | yes | `string` | SQL Query — One read-only statement starting with SELECT, WITH, VALUES, SHOW, DESCRIBE, DESC, or EXPLAIN. | - |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `--bastion-resource` | no | `string` | Bastion Resource Name — The name of the bastion resource as defined in your Stacktape configuration. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--limit` | no | `number` | Limit — Maximum number of items to return. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--timeout` | no | `number` | Query Timeout — Time in milliseconds to wait for a PostgreSQL query (default 30000). MySQL ignores this option. | - |


## Related commands

- [`bastion tunnel`](/cli/bastion-tunnel): open a persistent tunnel to a VPC resource for a local client like `psql`, `mysql`, or DataGrip.
- [`logs`](/cli/logs): fetch and analyze logs from deployed resources.
- [`query dynamodb`](/cli/query-dynamodb): run read-only queries against a deployed DynamoDB table.
- [`query redis`](/cli/query-redis): inspect keys and values in a deployed Redis cache.
- [`query opensearch`](/cli/query-opensearch): search and inspect a deployed OpenSearch domain.

## FAQ

### What SQL statements does `query sql` accept?

A single read-only statement starting with `SELECT`, `WITH`, `VALUES`, `SHOW`, `DESCRIBE`, `DESC`, or `EXPLAIN`. The CLI also checks for writes such as `SELECT INTO` and row locks such as `FOR SHARE`. It allows metadata queries such as `SHOW CREATE TABLE`. Your database must support the statement. For PostgreSQL, query `information_schema` instead of using `psql` meta-commands like `\d`.

### What database types does it work with?

Deployed Stacktape `relational-database` resources whose SSM connection string uses `postgresql://` or `mysql://`. The driver is selected automatically from the protocol.

### Do I need to know the database password?

No. Stacktape reads the connection string from the deployed stack's SSM parameters.

### When should I use `query sql` vs `bastion tunnel`?

Use `query sql` for quick, one-off read-only checks. Use [`bastion tunnel`](/cli/bastion-tunnel) for a persistent connection with a local client (`psql`, DataGrip, TablePlus), bulk exports, or write queries.

### Can I query a database that is only reachable inside a VPC?

Yes. If your machine can reach the database directly, no tunnel is needed. Otherwise, pass `--bastion-resource` to open a temporary SSM port-forwarding session through a [bastion host](/resources/security/bastion-host) in the stack.

### What happens if my query returns too many rows?

For a `SELECT` without a numeric `LIMIT`, the CLI requests one extra row to detect truncation. If that row exists, it returns only the first `--limit` rows (default `1000`) and marks the result as truncated. For bulk exports, use [`bastion tunnel`](/cli/bastion-tunnel) with a local client.

### Does `query sql` use the reader or writer endpoint?

The CLI uses `readerConnectionString` when available and `connectionString` otherwise. With a bastion, it looks for the corresponding reader or primary tunnel target. If there is no match, it uses the first available target.

### How do I get machine-readable output for scripts or AI agents?

Pass `--agent`. Parse stdout one JSON record per line, then parse the `message` of the `log` record containing the query results to read `rows`, `fields`, `rowCount`, and `truncated`.
