import { createServer, type IncomingMessage } from 'node:http';
import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import { createMCPClient } from '@ai-sdk/mcp';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { generateText, isStepCount } from 'ai';
import { loadConversation, rememberTurn } from './memory';

// Signs requests with the runtime's IAM role, so there is no API key to manage.
const bedrock = createAmazonBedrock({ credentialProvider: fromNodeProviderChain() });

const INSTRUCTIONS = `You are the customer support agent of an online software company.
Look the customer up before you answer a question about their account. Create a ticket when a person has to act, and
tell the customer the ticket ID. Never invent account details. Keep answers short.`;

/**
 * The gateway puts its own name and three underscores before each tool. Models accept at most 64 characters, so the
 * model sees only the part you chose.
 */
const withShortNames = <Tool>(tools: Record<string, Tool>) =>
  Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name.split('___').at(-1)!, tool]));

/** Answers one message. The tools come from the AgentCore gateway, which runs each of them as a Lambda function. */
const answerMessage = async ({ customerId, sessionId, message }: Record<string, string>) => {
  const gateway = await createMCPClient({
    transport: { type: 'http', url: process.env.STP_AGENTCORE_GATEWAY_URL! }
  });
  try {
    const conversation = { actorId: customerId!, sessionId: sessionId! };
    const { text } = await generateText({
      model: bedrock(process.env.AI_MODEL!),
      instructions: `${INSTRUCTIONS}\nYou are talking to the customer with the ID ${customerId}.`,
      messages: [...(await loadConversation(conversation)), { role: 'user', content: message! }],
      tools: withShortNames(await gateway.tools()),
      stopWhen: isStepCount(8),
      maxOutputTokens: 4000
    });
    await rememberTurn({ ...conversation, message: message!, answer: text });
    return text;
  } finally {
    await gateway.close();
  }
};

const readJson = async (request: IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) ?? {};
  } catch {
    return {};
  }
};

// AgentCore Runtime calls `GET /ping` to check the container and `POST /invocations` for every request, on port 8080.
createServer(async (request, response) => {
  const reply = (statusCode: number, body: unknown) => {
    response.writeHead(statusCode, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  };

  if (request.url === '/ping') return reply(200, { status: 'Healthy' });
  if (request.method !== 'POST' || request.url !== '/invocations') return reply(404, { error: 'Not found' });

  const { customerId, message } = await readJson(request);
  const sessionId = request.headers['x-amzn-bedrock-agentcore-runtime-session-id'];
  if (typeof customerId !== 'string' || typeof message !== 'string' || typeof sessionId !== 'string') {
    return reply(400, { error: 'Send JSON with a "customerId" and a "message", and a runtime session ID.' });
  }

  try {
    return reply(200, { answer: await answerMessage({ customerId, sessionId, message }) });
  } catch (error) {
    console.error('The agent failed to answer', error);
    return reply(500, { error: 'The agent failed to answer. The reason is in its logs.' });
  }
}).listen(8080, '0.0.0.0', () => console.info('The agent listens on port 8080.'));
