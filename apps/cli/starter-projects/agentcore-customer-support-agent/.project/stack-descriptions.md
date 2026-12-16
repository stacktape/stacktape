### 1.1 Agent

An [AgentCore runtime](https://docs.stacktape.com/resources/ai/agentcore-runtime/). Stacktape builds the container from `src/agent.ts`. `useMemory` and
`useGateway` pass the memory's ID and the gateway's URL to the agent.

### 1.2 Gateway and tools

The [gateway](https://docs.stacktape.com/resources/ai/agentcore-gateway/) describes each tool to the model and runs it as a Lambda function.

### 1.3 Memory

[AgentCore memory](https://docs.stacktape.com/resources/ai/agentcore-memory/) keeps every conversation for 60 days.

### 1.4 Tickets

A [DynamoDB table](https://docs.stacktape.com/resources/databases/dynamodb/) with the tickets the agent opened.
