# DynamoDB

A `DynamoDbTable` deploys an AWS DynamoDB table (`AWS::DynamoDB::GlobalTable`) with single-digit millisecond reads and writes. In the default on-demand mode, you pay for reads, writes, and storage with no capacity planning.

## When to use

- User profiles, session stores, and shopping carts (single-key lookups at scale)
- IoT telemetry and time-series data (partition by device ID, sort by timestamp)
- Leaderboards, counters, and high-write workloads
- Event sourcing with [DynamoDB Streams](/resources/triggers/dynamodb-streams)

## When NOT to use

Skip DynamoDB for JOINs, ad-hoc reporting, or full-text search. Use a [relational database](/resources/databases/relational-database) for SQL and joins, [OpenSearch](/resources/databases/opensearch) for full-text search, or [MongoDB Atlas](/resources/databases/mongodb-atlas) for flexible document queries.

| Consider DynamoDB when | Consider alternatives when |
|---|---|
| Access patterns are known upfront | You need ad-hoc queries or JOINs |
| Single-digit ms latency is critical | Query flexibility matters more than latency |
| Traffic is spiky or unpredictable | You need full-text search |
| You want zero server management | You need complex aggregations or reporting |

## Basic example

Only `primaryKey` is required. Omitting `provisionedThroughput` puts the table in on-demand (`PAY_PER_REQUEST`) mode.


Example (TypeScript):

```typescript
import { defineConfig, DynamoDbTable } from 'stacktape';
export default defineConfig(() => {
  const postsTable = new DynamoDbTable({
    primaryKey: {
      partitionKey: {
        name: 'id',
        type: 'string'
      }
    }
  });

  return {
    resources: {
      postsTable
    }
  };
});
```


## Primary key

The primary key uniquely identifies each item and **cannot be changed after table creation** (changing it requires creating a new table and migrating data). Each key attribute's `type` must be `string`, `number`, or `binary`.

- **Simple key (`partitionKey` only):** one item per partition key value (for example, `userId`). Pick a high-cardinality attribute to spread load evenly.
- **Composite key (`partitionKey` + `sortKey`):** multiple items share a partition key and sort by `sortKey` for range queries (for example, one user's orders sorted by `createdAt`).


Example (TypeScript):

```typescript
import { defineConfig, DynamoDbTable } from 'stacktape';
export default defineConfig(() => {
  const ordersTable = new DynamoDbTable({
    primaryKey: {
      partitionKey: {
        name: 'userId',
        type: 'string'
      },
      sortKey: {
        name: 'createdAt',
        type: 'string'
      }
    }
  });

  return {
    resources: {
      ordersTable
    }
  };
});
```


## Capacity modes

| Mode | Best for | Tradeoff |
|---|---|---|
| On-demand (default) | Variable or unpredictable traffic | Higher per-request cost, no idle capacity charges |
| Provisioned | Steady, predictable traffic | Lower per-request cost, can throttle above limits |
| Provisioned + auto-scaling | Mostly steady with occasional spikes | Balances cost and headroom; scaling takes time to react |

### On-demand mode

Default when `provisionedThroughput` is omitted (`PAY_PER_REQUEST`). Start here and switch to provisioned only once traffic is steady: a provisioned unit bills every hour, so it costs less only when the table uses more than about 29% of what you provision.


### Provisioned mode

Sets fixed read/write capacity units (`PROVISIONED`). One RCU handles one 4 KB strongly consistent read/s (or two eventually consistent reads/s); one WCU handles one 1 KB write/s.


Example (TypeScript):

```typescript
import { defineConfig, DynamoDbTable } from 'stacktape';
export default defineConfig(() => {
  const sessionsTable = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'sessionId', type: 'string' }
    },
    provisionedThroughput: {
      readUnits: 50,
      writeUnits: 25,
      readScaling: {
        minUnits: 10,
        maxUnits: 200,
        keepUtilizationUnder: 70
      },
      writeScaling: {
        minUnits: 5,
        maxUnits: 100,
        keepUtilizationUnder: 70
      }
    }
  });

  return {
    resources: {
      sessionsTable
    }
  };
});
```


`readUnits` and `writeUnits` set initial capacity (and fixed limits if scaling is omitted).

### Auto-scaling

Add `readScaling` and `writeScaling` to scale between `minUnits` and `maxUnits`. `keepUtilizationUnder` defaults to `90`%; lower it (such as `70`) to leave headroom for spikes while scaling catches up.

## Secondary indexes

`secondaryIndexes` creates global secondary indexes (GSIs) for querying by non-primary attributes (local secondary indexes are not exposed).


Example (TypeScript):

```typescript
import { defineConfig, DynamoDbTable } from 'stacktape';
export default defineConfig(() => {
  const usersTable = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'userId', type: 'string' }
    },
    secondaryIndexes: [
      {
        name: 'byEmail',
        partitionKey: { name: 'email', type: 'string' }
      },
      {
        name: 'byDepartment',
        partitionKey: { name: 'department', type: 'string' },
        sortKey: { name: 'joinedAt', type: 'string' },
        projections: ['fullName', 'role']
      }
    ]
  });

  return {
    resources: {
      usersTable
    }
  };
});
```


Omitting `projections` creates a `KEYS_ONLY` projection (table primary key + index keys). Passing attribute names uses `INCLUDE` to copy those attributes too. GSIs duplicate projected data and consume their own read/write capacity, so add only the indexes you query.

## Streams

Set `streamType` to capture item-level changes and trigger [Lambda functions](/resources/compute/lambda-function) or [batch jobs](/resources/compute/batch-job) via a [DynamoDB stream trigger](/resources/triggers/dynamodb-streams). Setting `streamType` also exposes the `streamArn` referenceable parameter.


Example (TypeScript):

```typescript
import { defineConfig, DynamoDbTable } from 'stacktape';
export default defineConfig(() => {
  const productsTable = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'productId', type: 'string' }
    },
    streamType: 'NEW_AND_OLD_IMAGES'
  });

  return {
    resources: {
      productsTable
    }
  };
});
```


| Stream type | Payload | Use case |
|---|---|---|
| `KEYS_ONLY` | Key attributes only | Lightweight notifications |
| `NEW_IMAGE` | Full item after change | Downstream sync, projections |
| `OLD_IMAGE` | Full item before change | Undo/restore flows |
| `NEW_AND_OLD_IMAGES` | Both before and after | Audit trails, diffs |

## Backups

Set `enablePointInTimeRecovery: true` on production tables for continuous backups restorable to the second (up to 35 days; restoring creates a new table). AWS bills separately for PITR, so leave it off on dev and staging tables.


Example (TypeScript):

```typescript
import { defineConfig, DynamoDbTable } from 'stacktape';
export default defineConfig(() => {
  const ordersTable = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'orderId', type: 'string' }
    },
    enablePointInTimeRecovery: true
  });

  return {
    resources: {
      ordersTable
    }
  };
});
```


## Connecting to other resources

Adding a table to a workload's [`connectTo`](/configuration/connecting-resources) injects connection variables and grants `BatchGet*`, `BatchWrite*`, `ConditionCheckItem`, `DescribeStream`, `DescribeTable`, `Get*`, `Query`, `Scan`, `PutItem`, `UpdateItem`, and `DeleteItem` on the table and its indexes (`/index/*`). This already covers DynamoDB transactions (`TransactWriteItems` / `TransactGetItems`) when every table in the transaction is in `connectTo`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  DynamoDbTable,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const itemsTable = new DynamoDbTable({
    primaryKey: {
      partitionKey: { name: 'itemId', type: 'string' }
    }
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [itemsTable]
  });

  return {
    resources: {
      itemsTable,
      api
    }
  };
});
```


| Environment variable | Description |
|---|---|
| `STP_ITEMS_TABLE_NAME` | DynamoDB table name |
| `STP_ITEMS_TABLE_ARN` | Table ARN |
| `STP_ITEMS_TABLE_STREAM_ARN` | Stream ARN (only when `streamType` is set) |

Use `STP_ITEMS_TABLE_NAME` with the AWS SDK:

```typescript
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, GetCommand } from '@aws-sdk/lib-dynamodb';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE_NAME = process.env.STP_ITEMS_TABLE_NAME!;

export const handler = async (event: any) => {
  await client.send(new PutCommand({
    TableName: TABLE_NAME,
    Item: { itemId: '123', title: 'Hello', createdAt: new Date().toISOString() }
  }));

  const result = await client.send(new GetCommand({
    TableName: TABLE_NAME,
    Key: { itemId: '123' }
  }));

  return { statusCode: 200, body: JSON.stringify(result.Item) };
};
```

For operations outside the granted actions (such as `TagResource`), add `iamRoleStatements` on the workload.

## Browsing items and metrics

Open the table in the Console to inspect data and capacity without opening AWS:

- **Items** tab: choose the table or a secondary index under **Read from**, search by key with **Find** (or browse scanned rows), and use **Add item**, **Edit**, or **Delete** directly. Production writes ask for confirmation and are recorded in the audit log.
- **Metrics** tab: monitor read and write capacity used.


From the CLI, query a table with [`stacktape query dynamodb`](/cli/query-dynamodb).

## Dev mode

During [`stacktape dev`](/local-development/dev-mode-overview), DynamoDB runs locally in Docker by default. Set `dev.remote: true` to connect to the deployed AWS table instead (writes go directly to AWS).

## Overrides

Use `overrides` for `AWS::DynamoDB::GlobalTable` properties not exposed on `DynamoDbTableProps`, such as TTL or customer-managed KMS keys.

To enable TTL on `expiresAt` (stored in Unix seconds; AWS deletes expired items within a few days at no write cost, so filter them out in queries if expiry must be immediate), replace `ItemsTableGlobalTable` with your table's logical ID:

```json
{
  "ItemsTableGlobalTable": {
    "TimeToLiveSpecification": {
      "Enabled": true,
      "AttributeName": "expiresAt"
    }
  }
}
```

For a customer-managed KMS key, set `SSESpecification: { "SSEEnabled": true, "SSEType": "KMS" }` and `KMSMasterKeyId` in [each replica's `SSESpecification`](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-dynamodb-globaltable-replicassespecification.html). Inspect logical IDs with [`stacktape synth`](/cli/synth) or see [overrides and escape hatches](/configuration/overrides-and-escape-hatches).

## Referenceable parameters


## Referenceable Parameters: `dynamo-db-table`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `name` | AWS (physical) name of the table | `$ResourceParam("<<resource-name>>", "name")` |
| `arn` | Arn of the table | `$ResourceParam("<<resource-name>>", "arn")` |
| `streamArn` | Arn of [DynamoDb stream](/resources/databases/dynamodb/#streams) (available only if `streamType` is configured) | `$ResourceParam("<<resource-name>>", "streamArn")` |


## API Reference


### Definition: `DynamoDbTableProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/dynamo-db-table` with definition name `DynamoDbTableProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `primaryKey` | yes | `DynamoDbTablePrimaryKey` | - |
| `dev` | no | `DevModeConfig` | - |
| `enablePointInTimeRecovery` | no | `boolean` | - |
| `provisionedThroughput` | no | `DynamoDbProvisionedThroughput` | - |
| `secondaryIndexes` | no | `Array<DynamoDbTableGlobalSecondaryIndex>` | - |
| `streamType` | no | `string: "KEYS_ONLY" \| "NEW_AND_OLD_IMAGES" \| "NEW_IMAGE" \| "OLD_IMAGE"` | - |


## FAQ

### How much does DynamoDB cost?

On-demand mode bills per read and write request; provisioned mode bills for allocated capacity and can cost less under steady traffic. Storage and continuous backups still bill when idle, and secondary indexes add their own storage and capacity charges.

### Can I change the primary key after creating a table?

No. Partition keys and sort keys cannot be modified in place; changing them requires creating a new table and migrating your data.

### How do I enable TTL so items expire automatically?

Set `TimeToLiveSpecification` in `overrides` with `Enabled: true` and the attribute holding Unix epoch seconds (see [Overrides](#overrides)). AWS deletes expired items within a few days.
