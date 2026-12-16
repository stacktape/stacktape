import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import type { LambdaFunctionURLEvent } from 'aws-lambda';
import { isFromSlack, type Mention } from './slack';

const sqs = new SQSClient({});

export const handler = async (event: LambdaFunctionURLEvent) => {
  const body = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
  const trusted = isFromSlack({
    body,
    timestamp: event.headers['x-slack-request-timestamp'],
    signature: event.headers['x-slack-signature'],
    signingSecret: process.env.SLACK_SIGNING_SECRET!
  });
  if (!trusted) return { statusCode: 401, body: 'This request was not signed by Slack.' };

  const payload = JSON.parse(body);

  // Slack sends this once, when you enter the URL in the settings of the app.
  if (payload.type === 'url_verification') return { statusCode: 200, body: payload.challenge };

  // Slack sends an event again when it got no answer in time. The first copy is already in the queue.
  const isRepeated = event.headers['x-slack-retry-reason'] === 'http_timeout';

  if (payload.event?.type === 'app_mention' && !isRepeated) {
    const { channel, ts, thread_ts, user, text }: Mention = payload.event;
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: process.env.STP_MENTIONS_URL!,
        MessageBody: JSON.stringify({ channel, ts, thread_ts, user, text } satisfies Mention)
      })
    );
  }
  return { statusCode: 200, body: '' };
};
