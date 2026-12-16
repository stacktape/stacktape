- Customer support agent on [Amazon Bedrock AgentCore](https://aws.amazon.com/bedrock/agentcore/). It looks customers up,
  opens tickets and remembers the conversation.
- Its tools are [Lambda functions](https://docs.stacktape.com/resources/compute/lambda-function/) behind an [AgentCore gateway](https://docs.stacktape.com/resources/ai/agentcore-gateway/),
  which any other MCP client can use too. Conversations are in [AgentCore memory](https://docs.stacktape.com/resources/ai/agentcore-memory/).
- Each customer session runs in its own isolated machine, for up to eight hours.
