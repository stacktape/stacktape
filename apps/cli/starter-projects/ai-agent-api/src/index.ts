import { runAgent } from './agent';
import { loadConversation, saveMessage } from './conversation';
import { page } from './page';

const MAX_MESSAGE_LENGTH = 10_000;

// Lambda drops a response that has only an `end` call, so the body always goes through `write`.
const respond = (stream: awslambda.ResponseStream, statusCode: number, contentType: string) =>
  awslambda.HttpResponseStream.from(stream, { statusCode, headers: { 'content-type': contentType } });

const parseBody = (event: awslambda.UrlEvent): { message?: unknown; conversationId?: unknown } => {
  try {
    const text = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body;
    return JSON.parse(text ?? '{}') ?? {};
  } catch {
    return {};
  }
};

export const handler = awslambda.streamifyResponse(async (event, responseStream) => {
  const route = `${event.requestContext.http.method} ${event.rawPath}`;

  if (route === 'GET /') {
    const stream = respond(responseStream, 200, 'text/html; charset=utf-8');
    stream.write(page);
    stream.end();
    return;
  }

  if (route !== 'POST /chat') {
    const stream = respond(responseStream, 404, 'application/json');
    stream.write(JSON.stringify({ error: 'Not found' }));
    stream.end();
    return;
  }

  const { message, conversationId } = parseBody(event);
  if (
    typeof message !== 'string' ||
    !message.trim() ||
    message.length > MAX_MESSAGE_LENGTH ||
    typeof conversationId !== 'string' ||
    !conversationId
  ) {
    const stream = respond(responseStream, 400, 'application/json');
    stream.write(JSON.stringify({ error: 'Send JSON with a "message" and a "conversationId".' }));
    stream.end();
    return;
  }

  const history = await loadConversation(conversationId);
  const result = runAgent([...history, { role: 'user', content: message }]);

  const stream = respond(responseStream, 200, 'text/plain; charset=utf-8');
  let answer = '';
  for await (const chunk of result.textStream) {
    answer += chunk;
    stream.write(chunk);
  }
  if (answer) {
    await saveMessage(conversationId, { role: 'user', content: message });
    await saveMessage(conversationId, { role: 'assistant', content: answer });
  } else {
    stream.write('The model did not answer. The reason is in the logs of the function.');
  }
  stream.end();
});
