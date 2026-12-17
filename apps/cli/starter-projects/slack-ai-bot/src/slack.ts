import { createHmac, timingSafeEqual } from 'node:crypto';

/** The part of Slack's `app_mention` event that the bot uses. */
export type Mention = { channel: string; ts: string; thread_ts?: string | undefined; user: string; text: string };

export type SlackMessage = { user?: string; bot_id?: string; text?: string };

/** Checks that a request came from Slack and is recent: https://api.slack.com/authentication/verifying-requests-from-slack */
export const isFromSlack = ({
  body,
  timestamp,
  signature,
  signingSecret
}: {
  body: string;
  timestamp: string | undefined;
  signature: string | undefined;
  signingSecret: string;
}) => {
  if (!timestamp || !signature || !(Math.abs(Date.now() / 1000 - Number(timestamp)) < 300)) return false;
  const expected = Buffer.from(
    `v0=${createHmac('sha256', signingSecret).update(`v0:${timestamp}:${body}`).digest('hex')}`
  );
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
};

/** Calls a Slack Web API method. Slack reports most errors in the body of a 200 response. */
export const callSlack = async (method: string, parameters: Record<string, string>): Promise<Record<string, any>> => {
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` },
    body: new URLSearchParams(parameters)
  });
  const result = (await response.json()) as Record<string, any>;
  if (!result.ok) throw new Error(`Slack refused ${method}: ${result.error}`);
  return result;
};
