- Pub/sub notification fan-out using [SNS topics](https://docs.stacktape.com/resources/messaging/sns-topic/).
- Publish a notification and multiple [Lambda](https://docs.stacktape.com/resources/compute/lambda-function/)
  subscribers process it independently — one logs it, another stores it in
  [DynamoDB](https://docs.stacktape.com/resources/databases/dynamodb/).
- Demonstrates the fan-out pattern for decoupled event processing.
