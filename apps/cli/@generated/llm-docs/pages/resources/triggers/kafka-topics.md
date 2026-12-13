# Kafka topics

A `kafka-topic` event lets AWS Lambda poll one Kafka topic and invoke your function with batches of records. The
simplest source is a Stacktape [Kafka cluster](/resources/messaging/kafka-cluster): Stacktape configures IAM access,
networking, and the Lambda event-source mapping.

Kafka is an expensive choice if you only need background jobs. Prefer an [SQS queue](/resources/messaging/sqs-queue)
or [Kinesis stream](/resources/messaging/kinesis-stream) unless Kafka protocol compatibility is a requirement.

## Stacktape Kafka cluster

```yaml
resources:
  events:
    type: kafka-cluster

  consumeOrders:
    type: function
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: src/consume-orders.ts
      events:
        - type: kafka-topic
          properties:
            kafkaClusterName: events
            topicName: orders
            startFrom: latest
```

`startFrom` is deliberately required:

- `latest` processes records that arrive after the mapping becomes active.
- `earliest` starts from the oldest retained records and can cause a large first processing burst.

Stacktape creates shared Lambda and STS interface VPC endpoints for an on-demand Lambda poller attached to a native
cluster. Those endpoints have their own hourly and data-processing charges in every availability zone. The Lambda
function itself does not need `joinDefaultVpc` merely to consume the trigger; the poller has separate networking.
The endpoints use private DNS for the shared VPC and their default endpoint policy, so ordinary workload calls remain
governed by workload IAM rather than being accidentally blocked at the endpoint.

The topic must already exist. MSK Serverless disables automatic topic creation and CloudFormation does not support
declarative topics for Serverless clusters. See [Create topics](/resources/messaging/kafka-cluster#create-topics).

## Existing Amazon MSK cluster

Use `mskClusterArn` for an existing cluster in the same AWS account and region:

```yaml
events:
  - type: kafka-topic
    properties:
      mskClusterArn: arn:aws:kafka:eu-west-1:123456789012:cluster/events/cluster-uuid
      topicName: orders
      startFrom: earliest
```

This integration assumes the cluster uses IAM authentication. Stacktape scopes access to the cluster and topic.
For consumer groups, the role covers the specified `consumerGroupId` or all groups on that cluster if you omit it.
You remain responsible for the existing cluster's security groups, subnets, routes, and
on-demand poller connectivity. A public subnet and internet gateway alone are not enough: the event-source poller
needs NAT or private Lambda and STS endpoints. Secret-based SCRAM and mTLS for an existing MSK ARN are not exposed
here; use the self-managed form when those credentials are required.

Cross-account MSK event sources require an AWS-managed VPC connection and are not supported.

A native Stacktape cluster in a reused VPC can be used by directly connected workloads, but cannot be a Lambda Kafka
event source. Lambda and STS private-DNS endpoints are VPC-global and Stacktape will not collide with endpoints
owned by another project. Use an existing `mskClusterArn` after providing its networking yourself, or use a
Stacktape-owned VPC outside `us-east-1` for the native cluster-and-trigger path.

## Self-managed Kafka

For Kafka outside Amazon MSK, provide bootstrap brokers and a Secrets Manager authentication secret:

```yaml
events:
  - type: kafka-topic
    properties:
      customKafkaConfiguration:
        bootstrapServers:
          - broker-1.internal.example.com:9096
          - broker-2.internal.example.com:9096
        topicName: orders
        authentication:
          type: SASL_SCRAM_512_AUTH
          properties:
            authenticationSecretArn: arn:aws:secretsmanager:eu-west-1:123456789012:secret:kafka-creds
      startFrom: latest
      vpc:
        subnetIds:
          - subnet-0123456789abcdef0
          - subnet-0123456789abcdef1
        securityGroupIds:
          - sg-0123456789abcdef0
```

The `vpc` block configures the **event-source poller's** network interfaces. Setting `joinDefaultVpc` on the function
does not make the poller able to reach private brokers. Provide broker-reachable subnets and security groups; multi-AZ
placement is recommended. The poller's subnets also need NAT or Lambda and STS interface endpoints; add a Secrets Manager endpoint when
authentication secrets cannot be reached through NAT.

Supported authentication types are `BASIC_AUTH`, `SASL_SCRAM_256_AUTH`, `SASL_SCRAM_512_AUTH`, and `MTLS`. For SASL,
the secret contains `username` and `password`. For mTLS, configure `clientCertificate` and optionally
`serverRootCaCertificate` secret ARNs. Stacktape grants secret reads. If a secret is encrypted with a customer-managed
KMS key, add `kms:Decrypt` for that exact key with `iamRoleStatements`; a key ARN cannot be inferred from the secret ARN.

## Batching and consumer groups

`batchSize` accepts 1–10,000 records. Omit `maxBatchWindowSeconds` to keep Lambda's 500 ms Kafka default. Unlike SQS,
Kinesis, and DynamoDB mappings, Kafka can use a batch larger than 10 while retaining that sub-second default.

Omit `consumerGroupId` for the safe default: AWS assigns a unique group to the mapping. The advanced explicit value is
for retaining an existing group identity or controlled migrations. It is immutable, must be unique across mappings,
and an existing group's committed offsets take precedence over `startFrom`. Sharing an ID with another active consumer
splits partitions instead of duplicating messages.

Changing a source, topic, start position, or explicit group replaces the mapping. AWS can reject create-before-delete
replacement when the old mapping still owns the same explicit group. In that case, remove the mapping in one deployment
and add it back in the next.

```yaml
properties:
  kafkaClusterName: events
  topicName: orders
  startFrom: latest
  batchSize: 100
  maxBatchWindowSeconds: 1
  consumerGroupId: orders-worker-v2
```

Kafka event functions can have a maximum timeout of 840 seconds (14 minutes). Records are delivered at least once;
make handlers idempotent and decode Kafka record keys and values from base64.


### Definition: `KafkaTopicIntegration`

Triggers a function when new messages are available in a Kafka topic.

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/events` with definition name `KafkaTopicIntegration`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `properties` | yes | `option-1 \| option-2 \| option-3` | - |


See [AWS Lambda Kafka event-source documentation](https://docs.aws.amazon.com/lambda/latest/dg/with-kafka.html) for the
runtime event shape and current service constraints.
