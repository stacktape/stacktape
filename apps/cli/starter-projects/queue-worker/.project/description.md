- Background job processing with [SQS queue](https://docs.stacktape.com/resources/messaging/sqs-queue/) and
  [Lambda](https://docs.stacktape.com/resources/compute/lambda-function/) consumer.
- Includes an HTTP API to enqueue jobs and a worker function that processes them. Supports batch processing with
  per-message error handling.
