# Kafka topics

A `kafka-topic` trigger configures AWS Lambda to poll a Kafka topic and invoke your function with batches of base64-encoded records.

Kafka is expensive for ordinary background jobs. Prefer an [SQS queue](/resources/messaging/sqs-queue) or [Kinesis stream](/resources/messaging/kinesis-stream) unless you specifically need the Kafka protocol.

## Choosing a Kafka source

| Source | Config property | Auth | Networking |
|---|---|---|---|
| Stacktape [Kafka cluster](/resources/messaging/kafka-cluster) | `kafkaClusterName` | IAM (configured automatically) | Stacktape creates shared Lambda/STS interface VPC endpoints (not supported in reused VPCs) |
| Existing Amazon MSK (same account & region) | `mskClusterArn` | IAM (`cluster` + `topic` scoped) | You manage cluster security groups, subnets, and poller NAT or Lambda/STS endpoints |
| Self-managed Kafka | `customKafkaConfiguration` | `BASIC_AUTH`, `SASL_SCRAM_256_AUTH`, `SASL_SCRAM_512_AUTH`, or `MTLS` via Secrets Manager | You provide poller `vpc.subnetIds` and `vpc.securityGroupIds` |

`startFrom` is required on every `kafka-topic` event:

- **`latest`:** processes only records written after the mapping becomes active.
- **`earliest`:** reads from the oldest retained records (can trigger a large initial burst).

## Stacktape Kafka cluster

The simplest setup pairs a `kafka-topic` trigger with a Stacktape [Kafka cluster](/resources/messaging/kafka-cluster). Stacktape configures IAM access, VPC networking, and the event-source mapping automatically:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  JsBundleLambdaPackaging,
  KafkaTopicIntegration,
  KafkaCluster
} from 'stacktape';

export default defineConfig(() => {
  const events = new KafkaCluster({});

  const consumeOrders = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/consume-orders.ts' }),
    events: [
      new KafkaTopicIntegration({
        kafkaClusterName: events,
        topicName: 'orders',
        startFrom: 'latest'
      })
    ]
  });

  return {
    resources: {
      events,
      consumeOrders
    }
  };
});
```


- **Topic must already exist:** MSK Serverless disables auto-creation and CloudFormation cannot declare Serverless topics. See [Create topics](/resources/messaging/kafka-cluster#create-topics).
- **VPC endpoint charges:** Stacktape creates shared Lambda and STS interface VPC endpoints (with private DNS and default endpoint policy) for the on-demand poller. AWS bills those endpoints hourly plus per-GB data processing in every availability zone. Your Lambda function itself does not need `joinDefaultVpc` to consume the trigger.
- **Reused VPCs:** native Stacktape Kafka clusters in a reused VPC cannot be used as Lambda event sources because Lambda/STS private-DNS endpoints are VPC-global. Use `mskClusterArn` with your own networking, or deploy in a Stacktape-owned VPC outside `us-east-1`.

## Existing Amazon MSK cluster

Point `mskClusterArn` at an IAM-authenticated MSK cluster in the same AWS account and region (cross-account MSK triggers are not supported):


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  JsBundleLambdaPackaging,
  KafkaTopicIntegration
} from 'stacktape';

export default defineConfig(() => {
  const consumeOrders = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/consume-orders.ts' }),
    events: [
      new KafkaTopicIntegration({
        mskClusterArn: 'arn:aws:kafka:eu-west-1:123456789012:cluster/events/cluster-uuid',
        topicName: 'orders',
        startFrom: 'earliest'
      })
    ]
  });

  return {
    resources: {
      consumeOrders
    }
  };
});
```


- Stacktape scopes IAM access to the cluster, topic, and either `consumerGroupId` or all groups on that cluster when omitted.
- You manage the cluster's subnets, routes, security groups, and poller connectivity. A public subnet with an internet gateway alone is not enough, because the poller needs NAT or private Lambda and STS endpoints.
- For SCRAM or mTLS auth against an existing MSK cluster, use the self-managed form below.

## Self-managed Kafka

Supply `bootstrapServers`, `topicName`, Secrets Manager authentication, and the **poller's** `vpc` subnets and security groups:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  JsBundleLambdaPackaging,
  KafkaTopicIntegration,
  KafkaSaslScram512Auth
} from 'stacktape';

export default defineConfig(() => {
  const consumeOrders = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/consume-orders.ts' }),
    events: [
      new KafkaTopicIntegration({
        customKafkaConfiguration: {
          bootstrapServers: [
            'broker-1.internal.example.com:9096',
            'broker-2.internal.example.com:9096'
          ],
          topicName: 'orders',
          authentication: new KafkaSaslScram512Auth({
            authenticationSecretArn: 'arn:aws:secretsmanager:eu-west-1:123456789012:secret:kafka-creds'
          })
        },
        startFrom: 'latest',
        vpc: {
          subnetIds: ['subnet-0123456789abcdef0', 'subnet-0123456789abcdef1'],
          securityGroupIds: ['sg-0123456789abcdef0']
        }
      })
    ]
  });

  return {
    resources: {
      consumeOrders
    }
  };
});
```


- **Poller networking:** `vpc` configures the event-source poller's network interfaces (`joinDefaultVpc` on the function does not help the poller reach private brokers). Use multi-AZ broker-reachable subnets with NAT or Lambda/STS interface endpoints (plus a Secrets Manager endpoint if secrets aren't reachable via NAT).
- **Authentication:** supports `BASIC_AUTH`, `SASL_SCRAM_256_AUTH`, `SASL_SCRAM_512_AUTH` (secret with `username` and `password`), and `MTLS` (`clientCertificate` and optional `serverRootCaCertificate` secret ARNs). Stacktape grants secret read permissions; if encrypted with a customer-managed KMS key, add `kms:Decrypt` for that exact key via `iamRoleStatements`.

## Batching and consumer groups


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  JsBundleLambdaPackaging,
  KafkaTopicIntegration,
  KafkaCluster
} from 'stacktape';

export default defineConfig(() => {
  const events = new KafkaCluster({});

  const consumeOrders = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/consume-orders.ts' }),
    events: [
      new KafkaTopicIntegration({
        kafkaClusterName: events,
        topicName: 'orders',
        startFrom: 'latest',
        batchSize: 100,
        maxBatchWindowSeconds: 1,
        consumerGroupId: 'orders-worker-v2'
      })
    ]
  });

  return {
    resources: {
      events,
      consumeOrders
    }
  };
});
```


- **`batchSize`:** 1–10,000 records. Omit `maxBatchWindowSeconds` to keep Lambda's 500 ms Kafka default (unlike SQS/Kinesis/DynamoDB, Kafka allows `batchSize > 10` without raising the batch window).
- **`consumerGroupId`:** omit for the safe AWS-generated unique group. Set it explicitly only when keeping an existing group's committed offsets (which override `startFrom`). Explicit IDs are immutable and unique per mapping; sharing one across active consumers splits partitions rather than duplicating messages.
- **Mapping replacements:** changing the source, topic, `startFrom`, or `consumerGroupId` replaces the mapping. If AWS rejects create-before-delete because the old mapping still holds an explicit `consumerGroupId`, remove the trigger in one deploy and re-add it in the next.
- **Handler rules:** max function timeout is 840 seconds (14 minutes). Delivery is at-least-once, so keep handlers idempotent and base64-decode record keys and values.


### Definition: `KafkaTopicIntegration`

Triggers a function when new messages are available in a Kafka topic.

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `KafkaTopicIntegration`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `properties` | yes | `{ kafkaClusterName, … } \| { mskClusterArn, … } \| { customKafkaConfiguration, … }` | - |


See [AWS Lambda with Kafka](https://docs.aws.amazon.com/lambda/latest/dg/with-kafka.html) for the runtime event shape and service limits.
