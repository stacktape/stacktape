- AI agent that calls tools, remembers the conversation and streams its answers. It includes a chat page.
- Built with the [AI SDK](https://ai-sdk.dev/) and a model in [Amazon Bedrock](https://aws.amazon.com/bedrock/). The
  function signs in with its IAM role, so there is no API key.
- Runs in a [Lambda function](https://docs.stacktape.com/resources/compute/lambda-function/) and keeps conversations in [DynamoDB](https://docs.stacktape.com/resources/databases/dynamodb/).
