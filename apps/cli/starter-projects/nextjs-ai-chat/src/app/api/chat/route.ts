import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import {
  consumeStream,
  convertToModelMessages,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
  toUIMessageStream,
  type UIMessage
} from 'ai';
import { loadChat, saveChat } from '@/lib/chat-store';
import { tools } from '@/lib/tools';

// Signs requests with the IAM role of the app, so there is no API key to manage.
const bedrock = createAmazonBedrock({ credentialProvider: fromNodeProviderChain() });

export async function POST(request: Request) {
  const { id, text } = await request.json();
  if (typeof id !== 'string' || typeof text !== 'string' || !text.trim() || text.length > 10_000) {
    return Response.json({ error: 'Send an "id" and a "text".' }, { status: 400 });
  }

  const messages: UIMessage[] = [
    ...(await loadChat(id)),
    { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }] }
  ];

  const result = streamText({
    model: bedrock(process.env.AI_MODEL!),
    instructions: 'You are a helpful assistant. Be concise.',
    messages: await convertToModelMessages(messages),
    tools,
    // The model may call tools and read their results up to this many times before it has to answer.
    stopWhen: isStepCount(5),
    maxOutputTokens: 4000
  });

  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream,
      originalMessages: messages,
      generateMessageId: () => crypto.randomUUID(),
      onEnd: ({ messages: finished }) => saveChat(id, finished),
      onError: (error) => {
        console.error('The model call failed', error);
        return 'The model did not answer. The reason is in the logs of the app.';
      }
    }),
    // Finishes and saves the answer even when the reader closes the page.
    consumeSseStream: consumeStream
  });
}
