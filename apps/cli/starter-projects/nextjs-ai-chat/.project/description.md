- AI chat in [Next.js](https://nextjs.org/) 16 with the [AI SDK](https://ai-sdk.dev/): streamed answers, tool calls and saved
  conversations.
- Uses a model in [Amazon Bedrock](https://aws.amazon.com/bedrock/), for example Claude. The app signs in with its IAM role, so there is no API key.
- Runs serverlessly as a [Next.js web resource](https://docs.stacktape.com/resources/frontend/nextjs/) and keeps chats in [DynamoDB](https://docs.stacktape.com/resources/databases/dynamodb/),
  so it costs almost nothing while nobody uses it.
