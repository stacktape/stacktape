# DynamoDB

A `DynamoDbTable` creates an AWS DynamoDB table (`AWS::DynamoDB::GlobalTable`) with single-digit millisecond reads and writes. In the default on-demand mode, you pay for reads, writes, and storage without planning capacity.

## When to use

Use DynamoDB when your access patterns are known upfront and key-based, where low latency and zero server management matter more than ad-hoc query flexibility:

- User profiles, session stores, and shopping carts (single-key lookups at scale)
- IoT telemetry and time-series data (partition by device ID, sort by timestamp)
- Leaderboards, counters, and real-time analytics that need fast writes
- Event sourcing with [DynamoDB Streams](/resources/triggers/dynamodb-streams) to trigger downstream processing

## When NOT to use

Skip DynamoDB if you need JOINs, complex aggregations, ad-hoc reporting, or full-text search. Use a [relational database](/resources/databases/relational-database) for relational queries, [OpenSearch](/resources/databases/opensearch) for full-text search, or [MongoDB Atlas](/resources/databases/mongodb-atlas) for document workloads that need flexible queries beyond key lookups.

| Consider DynamoDB when | Consider alternatives when |
|---|---|
| Access patterns are known upfront | You need ad-hoc queries or JOINs |
| Single-digit ms latency is critical | Query flexibility matters more than latency |
| Traffic is spiky or unpredictable | You need full-text search |
| You want zero operational overhead | You need complex aggregations or reporting |

## Basic example

A DynamoDB table requires only a primary key definition. The simplest table uses a single partition key, which uniquely identifies each item.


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
    resources: { postsTable }
  };
});
```


This creates a table in on-demand (`PAY_PER_REQUEST`) mode, the default when `provisionedThroughput` is omitted. You pay for reads, writes, and storage without reserving capacity.

## Primary key

Every DynamoDB table requires a primary key that uniquely identifies each item. The primary key **cannot be changed after creation** (changing it requires a new table and data migration).

- **Simple key:** a `partitionKey` alone. Every item has a unique partition key value (for example, `userId`).
- **Composite key:** a `partitionKey` plus a `sortKey`. Multiple items share a partition key and are ordered by the sort key for range queries (for example, all orders for a user sorted by `createdAt`).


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
    resources: { ordersTable }
  };
});
```


The `partitionKey` determines which partition stores the item, so choose a high-cardinality attribute (like `userId` or `orderId`) to spread load evenly. A `sortKey` enables range queries within a partition (for example, orders for one user between two dates).

Each attribute's `type` must be `string`, `number`, or `binary`.

## Capacity modes

DynamoDB supports two billing modes: on-demand and provisioned.

### On-demand mode

On-demand (`PAY_PER_REQUEST`) is the default when you omit `provisionedThroughput`. You pay per request with no capacity planning. Per-request cost is higher than provisioned mode, but you never pay for idle capacity. Start with on-demand and switch to provisioned only once traffic is steady and predictable.

### Provisioned mode

Provisioned mode sets fixed read and write capacity units (`PROVISIONED` billing mode). One read capacity unit (RCU) handles one 4 KB strongly consistent read per second (or two eventually consistent reads). One write capacity unit (WCU) handles one 1 KB write per second. Sustained traffic above the provisioned limit can cause throttling.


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
    resources: { sessionsTable }
  };
});
```


`readUnits` and `writeUnits` set the seed capacity. Without `readScaling` or `writeScaling`, they also act as the fixed minimum and maximum limits.

### Auto-scaling

Add `readScaling` and `writeScaling` to adjust capacity between `minUnits` and `maxUnits` automatically. `keepUtilizationUnder` sets the target utilization percentage (default `90`). A lower target such as `70` leaves more room for spikes.

Auto-scaling takes time. DynamoDB can use [burst capacity](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/burst-adaptive-capacity.html) for short spikes, but requests can still be throttled while capacity increases.

| Mode | Best for | Tradeoff |
|---|---|---|
| On-demand (default) | Variable or unpredictable traffic | Higher per-request cost, zero management |
| Provisioned | Steady, predictable traffic | Lower per-request cost, requires capacity planning |
| Provisioned + auto-scaling | Mostly predictable with occasional spikes | Balance of cost and flexibility |

## Secondary indexes

Without secondary indexes, you can only query by the primary key. `secondaryIndexes` creates global secondary indexes (GSIs) so you can query by other attributes, such as looking up users by `email` when the primary key is `userId`. Local secondary indexes are not exposed on this resource.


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
    resources: { usersTable }
  };
});
```


Each GSI has its own partition key and optional sort key. When `projections` is omitted or empty, Stacktape creates a `KEYS_ONLY` projection containing only the table's primary key and the index keys. A nonempty `projections` list uses an `INCLUDE` projection that copies those extra attributes into the index as well. Only projected attributes are returned when querying the index.

GSIs consume their own read and write capacity (or request units in on-demand mode) and add storage cost because projected data is duplicated. Add an index only when a query needs it.

## Streams

DynamoDB Streams capture item-level changes and can trigger [Lambda functions](/resources/compute/lambda-function) or [batch jobs](/resources/compute/batch-job) through a [DynamoDB stream trigger](/resources/triggers/dynamodb-streams) for auditing, cache invalidation, or downstream sync.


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
    resources: { productsTable }
  };
});
```


The `streamType` controls what data each stream record contains:

| Stream type | What's included | Use case |
|---|---|---|
| `KEYS_ONLY` | Only key attributes | Lightweight notifications, minimal data transfer |
| `NEW_IMAGE` | Full item after the change | Downstream sync, projections |
| `OLD_IMAGE` | Full item before the change | Undo/restore workflows |
| `NEW_AND_OLD_IMAGES` | Both before and after | Audit trails, change tracking, diff computation |

Once `streamType` is set, Stacktape exposes the table's `streamArn` referenceable parameter for configuring a [DynamoDB stream trigger](/resources/triggers/dynamodb-streams).

## Backups

Set `enablePointInTimeRecovery: true` for continuous backups. You can restore a table to a second within the available recovery window (up to 35 days). Restoring creates a new table. AWS charges separately for backups and restores.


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
    resources: { ordersTable }
  };
});
```


Enable point-in-time recovery for production tables where data loss would be costly. For development or staging tables, skip it to save money.

## Connecting to other resources

Add a DynamoDB table to a workload's [`connectTo`](/configuration/connecting-resources) list to inject connection environment variables and grant IAM access on the table and all of its secondary indexes (`/index/*`). Granted actions: `BatchGet*`, `BatchWrite*`, `ConditionCheckItem`, `DescribeStream`, `DescribeTable`, `Get*`, `Query`, `Scan`, `PutItem`, `UpdateItem`, and `DeleteItem`.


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
    resources: { itemsTable, api }
  };
});
```


`connectTo` injects these environment variables into the consuming workload:

| Environment variable | Description |
|---|---|
| `STP_ITEMS_TABLE_NAME` | The DynamoDB table name |
| `STP_ITEMS_TABLE_ARN` | The table's ARN |
| `STP_ITEMS_TABLE_STREAM_ARN` | The table's stream ARN (only when `streamType` is set) |

Because `connectTo` includes `PutItem`, `UpdateItem`, `DeleteItem`, `ConditionCheckItem`, and `Get*`, [DynamoDB transactions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html) work without extra IAM statements when the workload has access to every table involved. For DynamoDB operations outside that list (such as `TagResource` or table administration), add [`iamRoleStatements`](/configuration/connecting-resources) on the consuming workload.

Use `STP_ITEMS_TABLE_NAME` as the `TableName` value in DynamoDB SDK operations:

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

You can also reference table parameters directly with [`$ResourceParam`](/configuration/directives), such as `$ResourceParam('itemsTable', 'arn')`.

## Dev mode

During [`stacktape dev`](/local-development/dev-mode-overview), DynamoDB tables run locally in Docker by default so you can iterate without deploying to AWS or affecting shared data.

Set `dev.remote: true` to connect to the deployed AWS table instead (the table must already be deployed). Writes in remote mode go straight to the deployed table.

## Overrides

Use `overrides` to set `AWS::DynamoDB::GlobalTable` CloudFormation properties not exposed by `DynamoDbTableProps`, such as TTL or customer-managed KMS encryption.

For the `itemsTable` resource above, use this `overrides` value to enable TTL on `expiresAt`. Replace `ItemsTableGlobalTable` with the logical ID of your table if you used a different resource name.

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

Store `expiresAt` as a number of seconds since the Unix epoch. DynamoDB typically deletes [expired items](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html) within a few days at no write cost in the originating region. Filter out expired items if they must disappear from results immediately.

For a customer-managed KMS key, set `SSESpecification` to `{ "SSEEnabled": true, "SSEType": "KMS" }` and set `KMSMasterKeyId` in [each replica’s `SSESpecification`](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-dynamodb-globaltable-replicassespecification.html). Check the logical ID and properties with [`stacktape synth`](/cli/synth) or look up deployed resource IDs with [`stacktape status`](/cli/info-stack). See [overrides and escape hatches](/configuration/overrides-and-escape-hatches).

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

### When should I use DynamoDB instead of a relational database?

Use DynamoDB when your access patterns are known upfront and key-based (user lookups, session stores, leaderboards, IoT telemetry) and you want low latency with no servers to manage. Choose a [relational database](/resources/databases/relational-database) when you need JOINs, complex aggregations, or ad-hoc queries.

### How much does DynamoDB cost?

On-demand mode charges for the reads and writes you make. Provisioned mode charges for allocated capacity and can cost less with steady traffic. Storage and continuous backups still cost money when the table is idle. Secondary indexes add storage and consume their own capacity.

### Can I change the primary key after creating a table?

No. Partition keys and sort keys cannot be modified after creation. Changing the primary key requires creating a new table and migrating your data.

### How do DynamoDB Streams work with Stacktape?

Set `streamType` (`KEYS_ONLY`, `NEW_IMAGE`, `OLD_IMAGE`, or `NEW_AND_OLD_IMAGES`) on the table, then configure a [DynamoDB stream trigger](/resources/triggers/dynamodb-streams) on a [Lambda function](/resources/compute/lambda-function) or [batch job](/resources/compute/batch-job) referencing `$ResourceParam('<tableName>', 'streamArn')`.

### Does `connectTo` grant permission for DynamoDB transactions?

Yes. AWS checks `dynamodb:PutItem`, `dynamodb:UpdateItem`, `dynamodb:DeleteItem`, and `dynamodb:ConditionCheckItem` for `TransactWriteItems`, and `dynamodb:GetItem` for `TransactGetItems`, all of which `connectTo` grants on the table. Include each table the transaction accesses in `connectTo`. AWS bills transactional operations at twice the normal read or write capacity.

### How do I enable TTL so items expire automatically?

Set `TimeToLiveSpecification` in `overrides` with `Enabled: true` and the name of the attribute holding the expiration time in Unix seconds. Deletion can take several days. See [Overrides](#overrides).
