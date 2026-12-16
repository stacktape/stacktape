import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { isStepCount, streamText, type ModelMessage } from 'ai';
import { agentTools } from './tools';

// Signs requests with the function's IAM role, so there is no API key to manage.
const bedrock = createAmazonBedrock({ credentialProvider: fromNodeProviderChain() });

export const runAgent = (messages: ModelMessage[]) =>
  streamText({
    model: bedrock(process.env.AI_MODEL!),
    instructions: 'You are a helpful AI agent. Use the available tools when they help. Be concise. Answer in plain text, without Markdown.',
    messages,
    tools: agentTools,
    // The model may call tools and read their results up to this many times before it has to answer.
    stopWhen: isStepCount(8),
    maxOutputTokens: 4000,
    onError: ({ error }) => console.error('The model call failed', error)
  });
