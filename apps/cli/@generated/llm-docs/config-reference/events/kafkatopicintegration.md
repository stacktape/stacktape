# KafkaTopicIntegration API Reference

Triggers a function when new messages are available in a Kafka topic.

## TypeScript definition

```typescript
type KafkaTopicIntegration = {
  properties: KafkaTopicIntegrationProperties;
};

/** Union choices used by the properties above. */
type KafkaTopicIntegrationProperties =
  | object;
```

## Property: `properties`

- Required: yes
- Type: `{ kafkaClusterName, … } | { mskClusterArn, … } | { customKafkaConfiguration, … }`

Choices:
- `{ kafkaClusterName, … }`. Properties: `kafkaClusterName: string`, `topicName: string`, `startFrom: string: "earliest" | "latest"`, `batchSize?: number`, `maxBatchWindowSeconds?: number`, `consumerGroupId?: string`.
- `{ mskClusterArn, … }`. Properties: `mskClusterArn: string`, `topicName: string`, `startFrom: string: "earliest" | "latest"`, `batchSize?: number`, `maxBatchWindowSeconds?: number`, `consumerGroupId?: string`.
- `{ customKafkaConfiguration, … }`. Properties: `customKafkaConfiguration: CustomKafkaEventSource`, `vpc?: KafkaEventSourceVpcConfig`, `startFrom: string: "earliest" | "latest"`, `batchSize?: number`, `maxBatchWindowSeconds?: number`, `consumerGroupId?: string`.
