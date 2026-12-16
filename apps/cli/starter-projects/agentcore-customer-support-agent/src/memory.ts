import { BedrockAgentCoreClient, CreateEventCommand, ListEventsCommand } from '@aws-sdk/client-bedrock-agentcore';

const client = new BedrockAgentCoreClient({});
const memoryId = process.env.STP_AGENTCORE_MEMORY_ID!;
const TURNS_TO_LOAD = 20;

type Conversation = { actorId: string; sessionId: string };

/** The latest turns of a conversation from AgentCore Memory, oldest first. */
export const loadConversation = async (conversation: Conversation) => {
  const { events = [] } = await client.send(
    new ListEventsCommand({ memoryId, ...conversation, includePayloads: true, maxResults: TURNS_TO_LOAD })
  );
  return events
    .toSorted((a, b) => a.eventTimestamp!.getTime() - b.eventTimestamp!.getTime())
    .flatMap(({ payload = [] }) => payload)
    .flatMap(({ conversational }) =>
      conversational?.content?.text
        ? [
            {
              role: conversational.role === 'USER' ? ('user' as const) : ('assistant' as const),
              content: conversational.content.text
            }
          ]
        : []
    );
};

export const rememberTurn = async ({
  message,
  answer,
  ...conversation
}: Conversation & { message: string; answer: string }) => {
  await client.send(
    new CreateEventCommand({
      memoryId,
      ...conversation,
      eventTimestamp: new Date(),
      payload: [
        { conversational: { role: 'USER', content: { text: message } } },
        // An empty text is not a valid event.
        { conversational: { role: 'ASSISTANT', content: { text: answer || '(no answer)' } } }
      ]
    })
  );
};
