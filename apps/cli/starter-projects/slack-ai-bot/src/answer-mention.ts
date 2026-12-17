import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import type { SQSEvent } from 'aws-lambda';
import { generateText } from 'ai';
import { callSlack, type Mention, type SlackMessage } from './slack';

// Signs requests with the function's IAM role, so there is no API key to manage.
const bedrock = createAmazonBedrock({ credentialProvider: fromNodeProviderChain() });

/** The thread as plain text, so the bot knows what people were talking about when they mentioned it. */
const readThread = async ({ channel, ts, thread_ts }: Mention) => {
  const { messages } = await callSlack('conversations.replies', { channel, ts: thread_ts ?? ts, limit: '50' });
  return (messages as SlackMessage[])
    .map(({ user, bot_id, text }) => `${bot_id ? 'You' : `<@${user}>`}: ${text ?? ''}`)
    .join('\n');
};

export const handler = async (event: SQSEvent) => {
  for (const record of event.Records) {
    const mention: Mention = JSON.parse(record.body);
    const { text } = await generateText({
      model: bedrock(process.env.AI_MODEL!),
      instructions:
        'You are a helpful assistant in a Slack workspace. Answer the last message of the thread, which mentions you. Be short. Format with Slack mrkdwn: *bold*, _italic_, `code`, <https://example.com|links>.',
      prompt: `${await readThread(mention)}\n\nWrite your reply to <@${mention.user}>.`,
      maxOutputTokens: 4000
    });
    await callSlack('chat.postMessage', {
      channel: mention.channel,
      thread_ts: mention.thread_ts ?? mention.ts,
      text: text || 'I have no answer to that.'
    });
  }
};
