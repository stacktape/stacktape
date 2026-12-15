# Kafka cluster

Creates an IAM-authenticated Amazon MSK Serverless cluster in Stacktape's default VPC with a dedicated security group. There are no broker sizes, capacity units, authentication, or network knobs to configure.


> **Cost warning:** MSK Serverless bills continuously. AWS's US East (Ohio) example is about **$0.75/cluster-hour (~$558/month)** before partition, data, transfer, and storage fees, and every stage creates its own cluster. Lambda Kafka triggers also add Lambda and STS interface endpoints (billed hourly per AZ plus data processed). Use [SQS](/resources/messaging/sqs-queue) or [Kinesis](/resources/messaging/kinesis-stream) unless Kafka compatibility is required.

## Basic example


Example (TypeScript):

```typescript
import {
  defineConfig,
  KafkaCluster,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';

export default defineConfig(() => {
  const events = new KafkaCluster({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: 'src/api.ts'
    }),
    joinDefaultVpc: true,
    connectTo: [events]
  });

  return {
    resources: {
      events,
      api
    }
  };
});
```


Adding a cluster to `connectTo` injects three environment variables (`STP_<NAME>_ARN`, `STP_<NAME>_NAME`, and comma-separated `STP_<NAME>_BOOTSTRAP_SERVERS`) and grants IAM Kafka connect, topic, group, and `CreateTopic` permissions (not `AlterTopic` or `DeleteTopic`).

- **Lambda clients** connecting directly need `joinDefaultVpc: true`.
- **Container workloads** already run inside Stacktape's VPC.
- **`kafka-topic` Lambda triggers** use an AWS-managed poller with its own networking, so the triggered function doesn't need `joinDefaultVpc: true`.

## Create topics

MSK Serverless disables automatic topic creation, and `AWS::MSK::Topic` doesn't support Serverless clusters. Create topics from app startup code or a setup script using a Kafka `AdminClient`:

```bash
pnpm add kafkajs aws-msk-iam-sasl-signer-js
```

```ts
import { Kafka } from 'kafkajs';
import { generateAuthToken } from 'aws-msk-iam-sasl-signer-js';

const region = process.env.AWS_REGION!;
const kafka = new Kafka({
  clientId: 'topic-setup',
  brokers: process.env.STP_EVENTS_BOOTSTRAP_SERVERS!.split(','),
  ssl: true,
  sasl: {
    mechanism: 'oauthbearer',
    oauthBearerProvider: async () => ({ value: (await generateAuthToken({ region })).token })
  }
});

const admin = kafka.admin();
await admin.connect();
await admin.createTopics({ topics: [{ topic: 'orders', numPartitions: 3 }] });
await admin.disconnect();
```

Keep topic creation idempotent and size partition counts carefully, since MSK Serverless bills per partition-hour.

## Development mode

`stacktape dev` skips `kafka-cluster` by default and doesn't emulate Kafka locally. Opt in only when a dev session needs a real AWS cluster (normal AWS charges apply):


Example (TypeScript):

```typescript
import { defineConfig, KafkaCluster } from 'stacktape';

export default defineConfig(() => {
  const events = new KafkaCluster({
    dev: { remote: true }
  });

  return {
    resources: {
      events
    }
  };
});
```


Or enable it for one session with `--remote-resources events`. Locally running containers don't automatically reach the private cluster; use a deployed workload or connect privately to the VPC.

## Regions and lifecycle

- **Supported regions**: Stacktape checks MSK Serverless availability before deploy (US East N. Virginia/Ohio, US West Oregon, Canada Central, Mumbai, Singapore, Sydney, Tokyo, Seoul, Frankfurt, Stockholm, Ireland, London, Paris). Unsupported regions fail with the valid list.
- **`us-east-1` caveat**: Amazon MSK doesn't support physical zone `use1-az3`, so native Kafka in `us-east-1` requires `stackConfig.vpc.reuseVpc` (Stacktape selects one public subnet per supported AZ, minimum two, excluding `use1-az3`). Use another supported region if you want Stacktape to create the default VPC.
- **Stage deletion**: deleting the stage deletes the cluster and all topic data. Stacktape doesn't retain it so you're not left paying ~$558/month for an orphan. Back up data first.
- **Replacements**: every CloudFormation property on an MSK Serverless cluster requires replacement, and AWS requires a fixed cluster name, so replacements can require deleting the old cluster first. Stacktape flags replacement or deletion as destructive and exposes no raw capacity, network, auth, tag, or CloudFormation override surface.

Check current rates before deploying: [Amazon MSK pricing](https://aws.amazon.com/msk/pricing/) and [AWS PrivateLink pricing](https://aws.amazon.com/privatelink/pricing/).


### Definition: `KafkaClusterProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/kafka-clusters` with definition name `KafkaClusterProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `dev` | no | `DevModeConfig` | - |
