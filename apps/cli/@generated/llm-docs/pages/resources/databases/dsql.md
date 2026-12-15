# Aurora DSQL

`DsqlDatabase` (`dsql-database`) creates an Amazon Aurora DSQL cluster: a serverless, PostgreSQL-compatible database with no instances, capacity, passwords, or VPC rules to configure. Connections use TLS and a short-lived IAM authentication token.

## When to use

Use Aurora DSQL for new applications that want relational SQL and automatic scaling without sizing instances, managing passwords, or configuring failover. A cluster needs no required properties:


Example (TypeScript):

```typescript
import { defineConfig, DsqlDatabase } from 'stacktape';

export default defineConfig(() => {
  const database = new DsqlDatabase({});

  return {
    resources: {
      database
    }
  };
});
```


Example (YAML):

```yaml
resources:
  database:
    type: dsql-database
```


## When not to use

DSQL supports a PostgreSQL-compatible subset rather than full PostgreSQL. Check the [Aurora DSQL PostgreSQL compatibility guide](https://docs.aws.amazon.com/aurora-dsql/latest/userguide/working-with-postgresql-compatibility-migration-guide.html) before migrating an existing app.

Use a [relational database](/resources/databases/relational-database) instead when you need:

- Full PostgreSQL (including extensions), MySQL, MariaDB, Oracle, or SQL Server compatibility
- A VPC-only private endpoint managed directly by Stacktape
- Standard password authentication
- Built-in Stacktape backup and restore settings

## Connect a workload

Add the cluster to `connectTo` to inject non-secret connection details and grant the workload `dsql:DbConnectAdmin` on this cluster only.


Example (TypeScript):

```typescript
import {
  defineConfig,
  DsqlDatabase,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const database = new DsqlDatabase({
    deletionProtection: true
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [database]
  });

  return {
    resources: {
      database,
      api
    }
  };
});
```


Example (YAML):

```yaml
resources:
  database:
    type: dsql-database
    properties:
      deletionProtection: true

  api:
    type: function
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./src/handler.ts
      connectTo:
        - database
```


`connectTo` injects these environment variables:

| Variable | Value |
|---|---|
| `STP_DATABASE_ENDPOINT` | Cluster hostname |
| `STP_DATABASE_PORT` | `5432` |
| `STP_DATABASE_DATABASE_NAME` | `postgres` |
| `STP_DATABASE_USERNAME` | `admin` |
| `STP_DATABASE_REGION` | Deployment region |
| `STP_DATABASE_ID` | Cluster ID |
| `STP_DATABASE_ARN` | Cluster ARN |

There is no password or connection string. Generate an IAM token per connection and pass it as the PostgreSQL password. Because `connectTo` injects `admin`, raw signers must call `getDbConnectAdminAuthToken` (JS SDK) or `generate-db-connect-admin-auth-token` (AWS CLI); the regular `DbConnect` token only works for custom database roles.

In Node.js, the [official Aurora DSQL connector](https://docs.aws.amazon.com/aurora-dsql/latest/userguide/SECTION_program-with-dsql-connector-for-node-postgres.html) handles admin-token selection and pool token refresh automatically:

```ts
import { AuroraDSQLPool } from '@aws/aurora-dsql-node-postgres-connector';

const pool = new AuroraDSQLPool({
  host: process.env.STP_DATABASE_ENDPOINT!,
  user: process.env.STP_DATABASE_USERNAME!,
  database: process.env.STP_DATABASE_DATABASE_NAME!
});
```

Keep TLS enabled with any other PostgreSQL client. DSQL caps sessions at 60 minutes, so recycle pooled connections before that limit and never reuse one startup token indefinitely.

## Least-privilege access

`connectTo` uses the built-in `admin` role (full database access). To narrow a production workload's permissions:

1. Connect as `admin`, create an application database role, and map it to an IAM principal with DSQL's `AWS IAM GRANT` SQL command.
2. Pass `endpoint`, `region`, and other values via `$ResourceParam()` instead of `connectTo` (leaving `connectTo` attached keeps `dsql:DbConnectAdmin`).
3. Grant only `dsql:DbConnect` on the cluster ARN in the workload's `iamRoleStatements`.

## Data protection

Set `deletionProtection: true` for production (also satisfies the `require-deletion-protection` guardrail). AWS blocks cluster deletion until you redeploy with `deletionProtection: false`.

Deletion protection is not a backup. `dsql-database` does not configure AWS Backup, point-in-time recovery, or final snapshots, so deleting a cluster can lose data permanently unless you set up AWS Backup separately. Restoring an AWS Backup recovery point creates a new cluster.

## Encryption

DSQL uses an AWS-owned key by default. Set `kmsKeyArn` only when you need custom key policies or lifecycle control:

```yaml
resources:
  database:
    type: dsql-database
    properties:
      deletionProtection: true
      kmsKeyArn: arn:aws:kms:eu-west-1:123456789012:key/example
```

## Current boundaries

- **Single-region public endpoint only:** does not configure multi-region peering, PrivateLink VPC endpoints, AWS Backup plans, adopting existing clusters, local emulation, or `query sql`.
- **Guardrails:** fails `require-vpc-databases` and `require-data-backups` closed so a short config never silently provisions cross-region or account-level backup resources.
- **Supported regions:** Stacktape validates region support before deploy. Supported regions are US East (N. Virginia, Ohio), US West (Oregon), Hong Kong, Mumbai, Osaka, Seoul, Singapore, Sydney, Tokyo, Canada Central, Frankfurt, Ireland, London, Paris, Stockholm, and São Paulo.
- **Escape hatch:** configure unexposed CloudFormation properties on the `cluster` child via [overrides and transforms](/configuration/overrides-and-escape-hatches).

## Referenceable parameters


## Referenceable Parameters: `dsql-database`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `endpoint` | TLS endpoint of the DSQL cluster. | `$ResourceParam("<<resource-name>>", "endpoint")` |
| `port` | PostgreSQL port (5432). | `$ResourceParam("<<resource-name>>", "port")` |
| `databaseName` | Default database name (postgres). | `$ResourceParam("<<resource-name>>", "databaseName")` |
| `username` | Built-in database role used by connectTo (admin). | `$ResourceParam("<<resource-name>>", "username")` |
| `region` | AWS region containing the cluster. | `$ResourceParam("<<resource-name>>", "region")` |
| `id` | DSQL cluster ID. | `$ResourceParam("<<resource-name>>", "id")` |
| `arn` | DSQL cluster ARN. | `$ResourceParam("<<resource-name>>", "arn")` |


## API Reference


### Definition: `DsqlDatabaseProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/dsql-database` with definition name `DsqlDatabaseProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `deletionProtection` | no | `boolean` | `false` |
| `kmsKeyArn` | no | `string` | - |
